import { NextRequest, NextResponse } from "next/server";
import { get } from "@vercel/blob";
import { getDb } from "@/lib/db";
import { getSession } from "@/lib/auth";
import { podeEditarContrato } from "@/lib/contratos";

/** Next 16: `params` chega como Promise nas rotas dinâmicas. */
type Ctx = { params: Promise<{ id: string }> };

/**
 * A única porta de saída dos documentos que o corretor mandou em /venda e
 * /locacao (29/12/2026).
 *
 * O Blob `maciel-documentos` é PRIVADO de propósito: não existe URL que abra
 * um RG para quem a receber por engano. O arquivo passa por aqui, e aqui
 * passa pelo mesmo crivo do card — `podeEditarContrato`, que é o setor de
 * contratos, a adm e a diretoria. Gerente de unidade NÃO abre documento de
 * cliente, pela mesma razão que não vê o bloco bancário.
 */
export async function GET(req: NextRequest, ctx: Ctx) {
  const session = getSession(req);
  if (!session) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  if (!podeEditarContrato(session)) {
    return NextResponse.json({ error: "sem acesso" }, { status: 403 });
  }

  const id = Number((await ctx.params).id);
  if (!id) return NextResponse.json({ error: "id inválido" }, { status: 400 });

  const sql = getDb();
  const [doc] = (await sql`
    SELECT pathname, nome_arquivo, mime FROM contrato_documentos WHERE id = ${id}
  `) as { pathname: string; nome_arquivo: string; mime: string | null }[];
  if (!doc) return NextResponse.json({ error: "não encontrado" }, { status: 404 });

  let arquivo;
  try {
    arquivo = await get(doc.pathname, { access: "private" });
  } catch (e) {
    console.error(`documento ${id}: falha ao ler o blob`, e);
    return NextResponse.json({ error: "arquivo indisponível" }, { status: 502 });
  }
  if (!arquivo) return NextResponse.json({ error: "arquivo indisponível" }, { status: 404 });

  /*
   * `inline` para a adm ver a foto na própria aba, sem baixar para a pasta
   * de Downloads da máquina dela — documento de cliente espalhado em disco é
   * o que a gente está justamente evitando.
   */
  return new Response(arquivo.stream, {
    headers: {
      "Content-Type": doc.mime || "application/octet-stream",
      "Content-Disposition": `inline; filename="${doc.nome_arquivo.replace(/"/g, "")}"`,
      "Cache-Control": "private, max-age=300",
    },
  });
}
