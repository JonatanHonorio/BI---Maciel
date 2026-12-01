import { NextRequest, NextResponse } from "next/server";
import { getDb } from "@/lib/db";
import { getSession } from "@/lib/auth";
import { podeOperarManutencao, ehExecutor, CATEGORIAS, PRIORIDADES } from "@/lib/manutencao";

/**
 * Setor de manutenção — lista e abertura de ordem de serviço.
 *
 * O escopo é aplicado no SQL, não peneirando depois: o funcionário executor
 * só pode ver as OS atribuídas a ele, e é o banco que garante isso.
 */
export async function GET(req: NextRequest) {
  const session = getSession(req);
  if (!session) return NextResponse.json({ error: "unauthorized" }, { status: 401 });

  const opera = podeOperarManutencao(session);
  const executor = ehExecutor(session);
  if (!opera && !executor) return NextResponse.json({ error: "sem acesso" }, { status: 403 });

  const sql = getDb();
  const q = req.nextUrl.searchParams;
  const arquivadas = q.get("arquivadas") === "1";

  const soData = (v: string | null) => (v && /^\d{4}-\d{2}-\d{2}$/.test(v) ? v : null);
  const desde = soData(q.get("desde"));
  const ate = soData(q.get("ate"));
  const status = q.get("status") || null;
  const unidade = q.get("unidade") || null;
  const busca = q.get("busca")?.trim() || null;
  // Executor nunca enxerga OS de outro; para quem opera, é filtro opcional.
  const funcionario = executor ? session.id : Number(q.get("funcionario")) || null;

  const linhas = (await sql`
    SELECT o.*,
           uc.nome AS criado_por_nome,
           uf.nome AS funcionario_nome
      FROM manutencao_os o
      LEFT JOIN usuarios_bi uc ON uc.id = o.criado_por
      LEFT JOIN usuarios_bi uf ON uf.id = o.funcionario_id
     WHERE o.arquivada = ${arquivadas}
       AND (${funcionario}::int IS NULL OR o.funcionario_id = ${funcionario}::int)
       AND (${status}::text IS NULL OR o.status = ${status}::text)
       AND (${unidade}::text IS NULL OR o.unidade = ${unidade}::text)
       AND (${desde}::date IS NULL OR o.criado_em >= ${desde}::date)
       AND (${ate}::date IS NULL OR o.criado_em < ${ate}::date + 1)
       AND (${busca}::text IS NULL
            OR o.imovel_ref ILIKE '%' || ${busca}::text || '%'
            OR o.contrato ILIKE '%' || ${busca}::text || '%'
            OR o.endereco ILIKE '%' || ${busca}::text || '%'
            OR o.inquilino_nome ILIKE '%' || ${busca}::text || '%'
            OR o.descricao ILIKE '%' || ${busca}::text || '%')
     ORDER BY
       -- urgente primeiro, depois o compromisso mais próximo (orçamento ou
       -- execução), depois a mais recente. Quem abre a tela quer ver o que
       -- aperta hoje, não a ordem de cadastro.
       CASE WHEN o.prioridade = 'urgente' THEN 0 ELSE 1 END,
       COALESCE(o.execucao_em, o.orcamento_em) ASC NULLS LAST,
       o.criado_em DESC
  `) as Record<string, unknown>[];

  /*
   * Resumo do canal. Vale sempre o mesmo recorte de filtros da lista, menos o
   * de status — senão escolher uma coluna do quadro mudaria o faturamento do
   * mês, que não é o que ninguém espera de um cabeçalho de totais.
   *
   * `executada` entra no resumo junto com `paga`: o serviço já foi feito e a
   * receita é devida, mesmo que o dinheiro ainda não tenha entrado. Por isso
   * `a_receber` sai separado.
   */
  const [resumo] = (await sql`
    SELECT
      count(*)::int AS total,
      count(*) FILTER (WHERE status = 'paga')::int AS pagas,
      count(*) FILTER (WHERE status = 'executada')::int AS executadas,
      COALESCE(sum(valor_cobrado) FILTER (WHERE status IN ('executada','paga')), 0)::float8 AS receita,
      COALESCE(sum(COALESCE(custo_material,0) + COALESCE(custo_mao_obra,0))
               FILTER (WHERE status IN ('executada','paga')), 0)::float8 AS custo,
      COALESCE(sum(valor_cobrado) FILTER (WHERE status = 'executada'), 0)::float8 AS a_receber
    FROM manutencao_os
    WHERE arquivada = ${arquivadas}
      AND (${funcionario}::int IS NULL OR funcionario_id = ${funcionario}::int)
      AND (${unidade}::text IS NULL OR unidade = ${unidade}::text)
      AND (${desde}::date IS NULL OR criado_em >= ${desde}::date)
      AND (${ate}::date IS NULL OR criado_em < ${ate}::date + 1)
  `) as { total: number; pagas: number; executadas: number; receita: number; custo: number; a_receber: number }[];

  // Opções dos seletores: de TODAS as OS no escopo, não das filtradas — tiradas
  // da lista filtrada, escolher um valor esvaziaria o próprio seletor.
  const unidades = (await sql`
    SELECT DISTINCT unidade FROM manutencao_os
    WHERE unidade IS NOT NULL AND unidade <> ''
      AND (${funcionario}::int IS NULL OR funcionario_id = ${funcionario}::int)
    ORDER BY 1
  `) as { unidade: string }[];

  const funcionarios = opera
    ? ((await sql`
        SELECT id, nome FROM usuarios_bi
        WHERE role = 'manutencao' AND ativo = true ORDER BY nome
      `) as { id: number; nome: string }[])
    : [];

  return NextResponse.json({
    ordens: linhas,
    resumo: { ...resumo, margem: resumo.receita - resumo.custo },
    unidades: unidades.map((u) => u.unidade),
    funcionarios,
    permissoes: { opera, executor },
  });
}

/** Abertura da OS — só quem opera o setor (Erika, Lucélia, diretoria). */
export async function POST(req: NextRequest) {
  const session = getSession(req);
  if (!session) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  if (!podeOperarManutencao(session)) {
    return NextResponse.json({ error: "Só o administrativo abre ordem de serviço." }, { status: 403 });
  }

  const b = await req.json().catch(() => null);
  if (!b) return NextResponse.json({ error: "corpo inválido" }, { status: 400 });

  const ref = String(b.imovel_ref ?? "").trim();
  const descricao = String(b.descricao ?? "").trim();
  if (!ref) return NextResponse.json({ error: "Informe a referência do imóvel." }, { status: 400 });
  if (!descricao) return NextResponse.json({ error: "Descreva o serviço." }, { status: 400 });

  const categoria = CATEGORIAS.includes(String(b.categoria)) ? String(b.categoria) : null;
  const prioridade = PRIORIDADES.some((p) => p.id === b.prioridade) ? String(b.prioridade) : "normal";
  const texto = (v: unknown) => {
    const t = String(v ?? "").trim();
    return t === "" ? null : t;
  };

  const sql = getDb();

  /*
   * Responsável: enquanto houver UM único prestador ativo, a OS já nasce no
   * nome dele (01/12/2026, pedido do Jonatan — hoje é só o Emilton). A tela
   * também pré-seleciona, mas a regra mora aqui para valer mesmo que a OS
   * venha por outro caminho. No dia em que houver dois, o automático se
   * desliga sozinho e o campo volta a ser escolha de quem abre.
   */
  let funcionarioId = Number(b.funcionario_id) || null;
  if (!funcionarioId) {
    const executores = (await sql`
      SELECT id FROM usuarios_bi WHERE role = 'manutencao' AND ativo = true LIMIT 2
    `) as { id: number }[];
    if (executores.length === 1) funcionarioId = Number(executores[0].id);
  }

  const [os] = (await sql`
    INSERT INTO manutencao_os
      (imovel_ref, contrato, endereco, unidade, inquilino_nome, inquilino_telefone,
       categoria, descricao, prioridade, funcionario_id, criado_por)
    VALUES
      (${ref}, ${texto(b.contrato)}, ${texto(b.endereco)}, ${texto(b.unidade)},
       ${texto(b.inquilino_nome)}, ${texto(b.inquilino_telefone)}, ${categoria},
       ${descricao}, ${prioridade}, ${funcionarioId}, ${session.id})
    RETURNING *
  `) as Record<string, unknown>[];

  await sql`
    INSERT INTO manutencao_eventos (os_id, para_status, texto, usuario_id)
    VALUES (${os.id as number}, 'solicitada', 'Ordem de serviço aberta.', ${session.id})
  `;

  return NextResponse.json(os, { status: 201 });
}
