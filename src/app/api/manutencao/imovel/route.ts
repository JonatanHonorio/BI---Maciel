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
   * Sem captador de locação, cai no captador de VENDA (30/11/2026). Antes o
   * campo simplesmente vinha vazio e a Erika ficava adivinhando — a ref 56125
   * é cadastrada só para venda e foi o caso que levantou isto. O palpite vai
   * marcado em `unidade_origem` para a tela poder avisar de onde veio.
   *
   * ⚠️ `corretores.departamento_id` é a lotação de HOJE, não a da época da
   * captação — quem troca de unidade leva o histórico junto. Para esta tela
   * isso é aceitável (a OS é de agora), mas o campo fica editável na mão
   * justamente porque o palpite pode vir errado.
   */
  const captadores = (await sql`
    SELECT ic.locacao_venda, c.departamento_id
    FROM imovel_captadores ic
    JOIN corretores c ON c.id = ic.corretor_id
    WHERE ic.imovel_id = ${id} AND ic.locacao_venda IN ('L', 'V')
    ORDER BY
      -- locação primeiro; dentro de cada um, quem tem a maior fatia
      CASE WHEN ic.locacao_venda = 'L' THEN 0 ELSE 1 END,
      ic.percentual DESC NULLS LAST
  `) as { locacao_venda: string; departamento_id: number | null }[];

  /*
   * Número do contrato de locação (01/12/2026). Vem do Kanban de contratos,
   * que é o único lugar do BI que liga imóvel a número de CT — o dump do
   * Kurole não traz contrato de locação. Só existe para quem passou pelo
   * Kanban (de 25/09/2026 em diante), então na maior parte dos imóveis vem
   * vazio e a Erika digita. Pega o mais recente que não foi arquivado.
   */
  const [ct] = (await sql`
    SELECT contrato FROM contratos
    WHERE imovel_id = ${id} AND tipo = 'locacao' AND arquivado = false
      AND contrato IS NOT NULL AND TRIM(contrato) <> ''
    ORDER BY criado_em DESC LIMIT 1
  `) as { contrato: string }[];

  const escolhido = captadores[0] ?? null;
  const unidade = escolhido ? unidadeDoDepartamento(escolhido.departamento_id) : "";
  const temCaptadorLocacao = captadores.some((c) => c.locacao_venda === "L");

  /*
   * O imóvel tem lado de locação? Três sinais, qualquer um serve: a finalidade
   * do cadastro ("L" ou "LV"), uma situação de locação de verdade (0 e nulo
   * não são situação) ou um captador de locação.
   *
   * Importa porque o setor é exclusivo de imóvel alugado: sem nenhum desses,
   * é quase certo que a referência está errada.
   */
  const finalidade = String(imovel.locacao_venda ?? "").toUpperCase();
  const temLocacao =
    finalidade.includes("L") ||
    Number(imovel.situacao_codigo_locacao) > 0 ||
    temCaptadorLocacao;

  return NextResponse.json({
    ref: String(id),
    contrato: ct?.contrato ?? null,
    endereco: montarEndereco(imovel as unknown as ImovelEndereco),
    cidade: imovel.cidade ?? null,
    unidade: unidade || null,
    /** "locacao" | "venda" | null — de onde a unidade foi deduzida. */
    unidade_origem: escolhido ? (escolhido.locacao_venda === "L" ? "locacao" : "venda") : null,
    valor_locacao: imovel.valor_locacao ?? null,
    tem_locacao: temLocacao,
    // 1 = disponível para locação, ou seja, NÃO está alugado. O serviço é
    // exclusivo de imóvel alugado, então vale um aviso na tela — aviso, não
    // bloqueio: imóvel entre inquilinos também precisa de reparo.
    disponivel_para_alugar: Number(imovel.situacao_codigo_locacao) === 1,
  });
}
