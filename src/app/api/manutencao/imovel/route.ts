import { NextRequest, NextResponse } from "next/server";
import { getDb } from "@/lib/db";
import { getSession } from "@/lib/auth";
import { podeOperarManutencao } from "@/lib/manutencao";
import { montarEndereco, type ImovelEndereco } from "@/lib/imovel-endereco";
import { unidadeDoDepartamento } from "@/lib/unidade";

/**
 * Dados do imóvel pela referência, para a Erika não redigitar o endereço ao
 * abrir a ordem de serviço.
 *
 * Mesma regra do resto do BI: a ref que o time usa é `imoveis.id`
 * (`imoveis.codigo` está gravado como "0" na maior parte da base), e ela é
 * digitada de jeitos diferentes — "58298", "L58808", "V 58298" —, então só o
 * número importa.
 *
 * ⚠️ Inquilino NÃO vem daqui: o dump do Kurole não traz locatário, o BI não
 * tem essa tabela. Quem digita é a Erika.
 */
export async function GET(req: NextRequest) {
  const session = getSession(req);
  if (!session) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  if (!podeOperarManutencao(session)) return NextResponse.json({ error: "sem acesso" }, { status: 403 });

  const ref = req.nextUrl.searchParams.get("ref") || "";
  const id = Number(ref.replace(/\D/g, ""));
  if (!id) return NextResponse.json({ error: "ref inválida" }, { status: 400 });

  const sql = getDb();
  const [imovel] = await sql`
    SELECT id, endereco, numero, complemento, compl_blocos, unidade_imovel,
           quadra, lote, bairro, cidade, valor_locacao, situacao_codigo_locacao
    FROM imoveis WHERE id = ${id}
  `;
  if (!imovel) return NextResponse.json({ error: "imóvel não encontrado" }, { status: 404 });

  /*
   * Unidade: sai do departamento de quem captou o imóvel PARA LOCAÇÃO
   * (`locacao_venda = 'L'`), que é a unidade que administra o aluguel.
   *
   * ⚠️ `corretores.departamento_id` é a lotação de HOJE, não a da época da
   * captação — quem troca de unidade leva o histórico junto. Para esta tela
   * isso é aceitável (a OS é de agora), mas o campo fica editável na mão
   * justamente porque o palpite pode vir errado.
   */
  const captadores = (await sql`
    SELECT c.departamento_id
    FROM imovel_captadores ic
    JOIN corretores c ON c.id = ic.corretor_id
    WHERE ic.imovel_id = ${id} AND ic.locacao_venda = 'L'
    ORDER BY ic.percentual DESC NULLS LAST
    LIMIT 1
  `) as { departamento_id: number | null }[];

  const unidade = captadores.length ? unidadeDoDepartamento(captadores[0].departamento_id) : "";

  return NextResponse.json({
    ref: String(id),
    endereco: montarEndereco(imovel as unknown as ImovelEndereco),
    cidade: imovel.cidade ?? null,
    unidade: unidade || null,
    valor_locacao: imovel.valor_locacao ?? null,
    // 1 = disponível para locação, ou seja, NÃO está alugado. O serviço é
    // exclusivo de imóvel alugado, então vale um aviso na tela — aviso, não
    // bloqueio: imóvel entre inquilinos também precisa de reparo.
    disponivel_para_alugar: Number(imovel.situacao_codigo_locacao) === 1,
  });
}
