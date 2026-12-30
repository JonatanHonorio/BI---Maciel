import { NextRequest, NextResponse } from "next/server";
import { getDb } from "@/lib/db";
import { parseDateRange } from "@/lib/date-utils";
import { getSession } from "@/lib/auth";
import { corretoresDaUnidade, correcoesManuais } from "@/lib/unidade";
import { unidadesFechamento, tiposFechamento } from "@/lib/permissoes";
import { UNIDADES_FECHAMENTO } from "@/lib/fechamento";

const EMPRESA_UNIDADE: Record<number, string> = {
  1: "Satélite",
  2: "Esplanada",
  3: "Pq. Industrial",
  4: "Vista Verde",
  5: "Dutra",
  6: "Aquarius",
  9: "Urbanova",
};

export async function GET(req: NextRequest) {
  const session = getSession(req);
  if (!session) return NextResponse.json({ error: "unauthorized" }, { status: 401 });

  const sql = getDb();
  const { since, until } = parseDateRange(req.nextUrl.searchParams);
  const corretorIds = await corretoresDaUnidade(sql, session.unidade, session.tipo);
  const semRestricao = corretorIds === null;

  /*
   * CONVERSÃO tem escopo próprio, mais largo que o do resto da tela: a UNIDADE
   * inteira, sem separar a vertical do corretor.
   *
   * Motivo (28/09/2026, conferido com o Jonatan no caso Satélite/Locação):
   * corretor de vendas fecha locação e vice-versa — é regra da casa, não
   * exceção. Escopando pelo departamento do corretor, três locações fechadas
   * por gente de Vendas do Satélite (R$ 6.512) sumiam do número do gerente de
   * Locação, e o BI mostrava R$ 29.950 contra os R$ 34.862 que o Kurole dava
   * na mesma janela. O contrato é da unidade, quem fechou não muda isso.
   *
   * O que continua separando venda de locação é o TIPO DO CONTRATO
   * (`locacao_venda`), aplicado logo abaixo — o gerente de locação não passa a
   * ver as vendas da unidade.
   *
   * Leads, propostas e produtividade seguem com o escopo do departamento: lá a
   * pergunta é o que o time DELE fez, não o que aconteceu na unidade.
   */
  const corretorIdsUnidade = await corretoresDaUnidade(sql, session.unidade, null);
  const tipoContrato = session.tipo === "venda" ? "V" : session.tipo === "locacao" ? "L" : null;

  // `responsavel_atual` = corretor mais recente por lead (mesma regra do resto do BI —
  // ver comentário em lead_responsaveis no schema.sql). É por aí que "leads" é escopado,
  // nunca por leads.corretor_id (aponta pra caixa da unidade, não pra pessoa).
  const [leads] = await sql`
    WITH responsavel_atual AS (
      SELECT DISTINCT ON (lead_id) lead_id, corretor_id
      FROM lead_responsaveis WHERE corretor_id > 0
      ORDER BY lead_id, data DESC NULLS LAST, id DESC
    )
    SELECT
      COUNT(*) as total,
      COUNT(*) FILTER (WHERE l.locacao_venda = 'V') as venda,
      COUNT(*) FILTER (WHERE l.locacao_venda = 'L') as locacao
    FROM leads l
    LEFT JOIN responsavel_atual ra ON ra.lead_id = l.id
    WHERE l.data_inicio >= ${since} AND l.data_inicio <= ${until}::date + 1
      AND (${corretorIds}::int[] IS NULL OR ra.corretor_id = ANY(${corretorIds}::int[]))`;

  const [propostas] = await sql`
    SELECT COUNT(*) as total FROM propostas
    WHERE data >= ${since} AND data <= ${until}::date + 1
      AND (${corretorIds}::int[] IS NULL OR corretor_id = ANY(${corretorIds}::int[]))`;

  const [conversoes] = await sql`
    SELECT
      COUNT(*) as total,
      COALESCE(SUM(valor), 0) as receita,
      COALESCE(SUM(valor) FILTER (WHERE locacao_venda = 'V'), 0) as receita_venda,
      COALESCE(SUM(valor) FILTER (WHERE locacao_venda = 'L'), 0) as receita_locacao,
      COUNT(*) FILTER (WHERE locacao_venda = 'V') as vendas,
      COUNT(*) FILTER (WHERE locacao_venda = 'L') as locacoes
    FROM conversoes c
    -- Contrato apagado no Kurole nao conta: a marca removido_em entrou em
    -- 28/09/2026 e e o que fecha o BI com o funil de la.
    WHERE c.removido_em IS NULL
      AND c.data_assinatura >= ${since} AND c.data_assinatura <= ${until}
      AND (${tipoContrato}::text IS NULL OR c.locacao_venda = ${tipoContrato})
      AND (${corretorIdsUnidade}::int[] IS NULL OR EXISTS (
        SELECT 1 FROM conversao_corretores cc
        WHERE cc.conversao_id = c.id AND cc.corretor_id = ANY(${corretorIdsUnidade}::int[])
      ))`;

  // Marketing é bloco à parte: quem não tem acesso a tráfego nem consulta o gasto.
  let trafego = null;
  if (session.marketing) {
    const [t] = await sql`
      SELECT
        COALESCE(SUM(gasto), 0) as investimento,
        COALESCE(SUM(impressoes), 0) as impressoes,
        COALESCE(SUM(cliques), 0) as cliques,
        COALESCE(SUM(leads), 0) as leads_trafego,
        COALESCE(SUM(conversas_iniciadas), 0) as conversas
      FROM meta_insights_diarios WHERE data >= ${since} AND data <= ${until}`;
    const investimento = Number(t.investimento);
    const leadsTotal = Number(leads.total);
    trafego = {
      investimento,
      impressoes: Number(t.impressoes),
      cliques: Number(t.cliques),
      leads: Number(t.leads_trafego),
      conversas: Number(t.conversas),
      cpl: leadsTotal > 0 ? investimento / leadsTotal : 0,
      roas: investimento > 0 ? Number(conversoes.receita) / investimento : 0,
    };
  }

  // Site de visitas não tem corretor/unidade no schema — só faz sentido pro admin.
  let visitasSite = 0;
  if (semRestricao) {
    const [visitas] = await sql`
      SELECT COUNT(*) as total FROM imovel_visitas
      WHERE data >= ${since} AND data <= ${until}::date + 1`;
    visitasSite = Number(visitas.total);
  }

  // Metas são da empresa inteira, sem quebra por unidade — não é "número dele".
  let metas = null;
  if (session.role === "admin") {
    const [m] = await sql`
      SELECT * FROM metas WHERE mes = date_trunc('month', ${since}::date) LIMIT 1`;
    metas = m || null;
  }

  // DISTINCT: protege contra linha de rateio duplicada em conversao_corretores
  // (mesmo corretor lançado 2x no mesmo negócio) — sem isso o valor da
  // conversão entra 2x na soma.
  const receitaUnidadeRows = await sql`
    SELECT DISTINCT c.id as conversao_id, c.valor, c.locacao_venda,
      cor.id as corretor_id, cor.empresa
    FROM conversoes c
    JOIN conversao_corretores cc ON cc.conversao_id = c.id
    JOIN corretores cor ON cor.id = cc.corretor_id
    WHERE c.removido_em IS NULL
      AND c.data_assinatura >= ${since} AND c.data_assinatura <= ${until}
      AND (${tipoContrato}::text IS NULL OR c.locacao_venda = ${tipoContrato})
      AND (${corretorIdsUnidade}::int[] IS NULL OR cc.corretor_id = ANY(${corretorIdsUnidade}::int[]))`;

  // Agrupa por unidade "corrigida": parte da empresa cadastrada no Kurole,
  // mas aplica correcoes_manuais.json (mesma correção usada em
  // corretoresDaUnidade/unidadeDoCorretor) — sem isso um corretor que já foi
  // realocado pra outra unidade (ex: cadastro errado no Kurole) aparece com
  // a receita num card de unidade errada.
  const correcoes = correcoesManuais().unidade_por_corretor;
  const porUnidade = new Map<
    string,
    { receita: number; receita_venda: number; receita_locacao: number; conversoes: number }
  >();
  const conversoesVistas = new Set<string>();
  for (const r of receitaUnidadeRows) {
    let unidade = EMPRESA_UNIDADE[r.empresa as number] ?? "Outro";
    const correcao = correcoes[String(r.corretor_id)];
    if (correcao && unidade === correcao.de) unidade = correcao.para;

    // Uma conversão só conta 1x pra cada unidade, mesmo com 2+ corretores
    // dela no rateio (ex: levantamento + fechamento do mesmo escritório).
    const chave = `${r.conversao_id}|${unidade}`;
    if (conversoesVistas.has(chave)) continue;
    conversoesVistas.add(chave);

    const acc = porUnidade.get(unidade) ?? { receita: 0, receita_venda: 0, receita_locacao: 0, conversoes: 0 };
    const valor = Number(r.valor);
    acc.receita += valor;
    if (r.locacao_venda === "V") acc.receita_venda += valor;
    else acc.receita_locacao += valor;
    acc.conversoes += 1;
    porUnidade.set(unidade, acc);
  }
  const receitaUnidade = [...porUnidade.entries()]
    .map(([unidade, v]) => ({ unidade, ...v }))
    .sort((a, b) => b.receita - a.receita);

  /*
   * FECHAMENTO — o resultado que os gerentes lançam, que é o que a diretoria
   * acompanha no Resumo desde 30/12/2026 (pedido do Jonatan).
   *
   * Por que não serve o número do Kurole, logo acima: `conversoes` só muda
   * quando alguém importa o dump do KSI nesta máquina. Entre uma importação e
   * a seguinte os cards ficam parados, e a diretoria via ontem o que já era
   * verdade anteontem. O fechamento é digitado direto no BI, então o card se
   * mexe no instante em que o gerente lança — sem depender de dump nenhum.
   *
   * Os dois convivem: `conversoes` continua intacto no retorno porque
   * /estrategico e /funil leem de lá, e porque o ROAS do tráfego é calculado
   * sobre a receita do Kurole. Quem muda de fonte é só a tela do Resumo.
   *
   * JANELA: `data_contrato`, não a competência do período. É o que faz sentido
   * com um filtro de datas que tem "Hoje", "Ontem" e "7d" — competência só
   * responderia a mês inteiro. O efeito colateral é que negócio com a data
   * digitada errada cai no mês errado aqui (há 86 de 1.128 com data fora da
   * própria competência, quase todos da Satélite em novembro/dezembro). É
   * fidelidade ao que foi lançado, não conserto: consertar é decisão da
   * diretoria, e o Jonatan travou qualquer alteração em fechamento até lá.
   *
   * ESCOPO: `unidadesFechamento`/`tiposFechamento`, os mesmos da aba de
   * Fechamento — não o escopo por corretor usado acima. Aqui a unidade é a do
   * ENVELOPE que o gerente preencheu, que é justamente o que ele reconhece
   * como "o meu número"; o departamento do corretor no Kurole não entra.
   */
  const unidadesOk = unidadesFechamento(session); // null = todas
  const tiposOk = tiposFechamento(session); // null = as duas verticais

  const fechRows = await sql`
    SELECT p.unidade, p.tipo,
      COUNT(*)::int AS qtd,
      COALESCE(SUM(n.valor), 0) AS valor,
      COALESCE(SUM(n.comissao), 0) AS comissao
    FROM fechamento_negocios n
    JOIN fechamento_periodos p ON p.id = n.periodo_id
    WHERE n.data_contrato >= ${since} AND n.data_contrato <= ${until}
      AND (${unidadesOk}::text[] IS NULL OR p.unidade = ANY(${unidadesOk}::text[]))
      AND (${tiposOk}::text[] IS NULL OR p.tipo = ANY(${tiposOk}::text[]))
    GROUP BY p.unidade, p.tipo`;

  /*
   * As colunas de data são TIMESTAMP sem fuso e guardam UTC (o NOW() da Neon
   * roda com TimeZone=GMT). Converter aqui, no banco, evita que a hora apareça
   * 3 h adiantada na tela — foi o que o teste mostrou em 30/12.
   */
  const [fechUltimo] = await sql`
    SELECT to_char(
             MAX(GREATEST(n.criado_em, COALESCE(n.atualizado_em, n.criado_em)))
               AT TIME ZONE 'UTC' AT TIME ZONE 'America/Sao_Paulo',
             'DD/MM "às" HH24:MI') AS quando
    FROM fechamento_negocios n
    JOIN fechamento_periodos p ON p.id = n.periodo_id
    WHERE n.data_contrato >= ${since} AND n.data_contrato <= ${until}
      AND (${unidadesOk}::text[] IS NULL OR p.unidade = ANY(${unidadesOk}::text[]))
      AND (${tiposOk}::text[] IS NULL OR p.tipo = ANY(${tiposOk}::text[]))`;

  /*
   * Unidade sem lançamento no período continua aparecendo, zerada — a Dutra em
   * dezembro é o caso que motivou isso: card sumido é ambíguo (não lançou? ou
   * perdi o card?), card em R$ 0,00 é informação.
   *
   * A base são os pares unidade+vertical que JÁ tiveram negócio alguma vez.
   * Sem isso, Diretoria e Lançamento — que têm período de locação aberto e
   * nunca um negócio — virariam dois cards eternamente vazios na tela de quem
   * só vê locação.
   */
  const paresComHistorico = await sql`
    SELECT DISTINCT p.unidade, p.tipo
    FROM fechamento_periodos p
    WHERE EXISTS (SELECT 1 FROM fechamento_negocios n WHERE n.periodo_id = p.id)`;

  interface LinhaFech {
    unidade: string;
    qtd_venda: number;
    valor_venda: number;
    comissao_venda: number;
    qtd_locacao: number;
    valor_locacao: number;
  }
  const vazia = (unidade: string): LinhaFech => ({
    unidade, qtd_venda: 0, valor_venda: 0, comissao_venda: 0, qtd_locacao: 0, valor_locacao: 0,
  });
  const noEscopo = (unidade: string, tipo: string) =>
    (unidadesOk === null || unidadesOk.includes(unidade)) &&
    (tiposOk === null || tiposOk.includes(tipo as "venda" | "locacao"));

  const fechPorUnidade = new Map<string, LinhaFech>();
  for (const r of paresComHistorico) {
    const unidade = String(r.unidade);
    if (!noEscopo(unidade, String(r.tipo))) continue;
    if (!fechPorUnidade.has(unidade)) fechPorUnidade.set(unidade, vazia(unidade));
  }
  for (const r of fechRows) {
    const unidade = String(r.unidade);
    const acc = fechPorUnidade.get(unidade) ?? vazia(unidade);
    if (r.tipo === "venda") {
      acc.qtd_venda += Number(r.qtd);
      acc.valor_venda += Number(r.valor);
      acc.comissao_venda += Number(r.comissao);
    } else {
      acc.qtd_locacao += Number(r.qtd);
      acc.valor_locacao += Number(r.valor);
    }
    fechPorUnidade.set(unidade, acc);
  }

  // Empate (duas unidades zeradas) cai na ordem fixa de UNIDADES_FECHAMENTO —
  // sem isso o Postgres devolve a ordem que quiser e os cards dançam de lugar
  // a cada atualização da tela.
  const ordemFixa = (u: string) => {
    const i = (UNIDADES_FECHAMENTO as readonly string[]).indexOf(u);
    return i < 0 ? UNIDADES_FECHAMENTO.length : i;
  };
  const fechUnidades = [...fechPorUnidade.values()].sort((a, b) => {
    const d = b.valor_venda + b.valor_locacao - (a.valor_venda + a.valor_locacao);
    return d !== 0 ? d : ordemFixa(a.unidade) - ordemFixa(b.unidade);
  });

  const fechamento = {
    vendas: fechUnidades.reduce((t, u) => t + u.qtd_venda, 0),
    locacoes: fechUnidades.reduce((t, u) => t + u.qtd_locacao, 0),
    valor_venda: fechUnidades.reduce((t, u) => t + u.valor_venda, 0),
    valor_locacao: fechUnidades.reduce((t, u) => t + u.valor_locacao, 0),
    comissao_venda: fechUnidades.reduce((t, u) => t + u.comissao_venda, 0),
    ultimo_lancamento: (fechUltimo?.quando as string | null) ?? null,
    por_unidade: fechUnidades,
  };

  return NextResponse.json({
    periodo: { since, until },
    leads: {
      total: Number(leads.total),
      venda: Number(leads.venda),
      locacao: Number(leads.locacao),
    },
    propostas: Number(propostas.total),
    conversoes: {
      total: Number(conversoes.total),
      vendas: Number(conversoes.vendas),
      locacoes: Number(conversoes.locacoes),
      receita: Number(conversoes.receita),
      receita_venda: Number(conversoes.receita_venda),
      receita_locacao: Number(conversoes.receita_locacao),
    },
    trafego,
    visitas_site: visitasSite,
    receita_unidade: receitaUnidade.map((r) => ({
      unidade: r.unidade,
      receita: Number(r.receita),
      receita_venda: Number(r.receita_venda),
      receita_locacao: Number(r.receita_locacao),
      conversoes: Number(r.conversoes),
    })),
    fechamento,
    metas,
  });
}
