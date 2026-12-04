import { NextRequest, NextResponse } from "next/server";
import { getDb } from "@/lib/db";
import { getSession } from "@/lib/auth";
import { corretoresDaUnidade, unidadeDoCorretor, IDS_DIRETORIA } from "@/lib/unidade";
import { parseDateRange } from "@/lib/date-utils";

export async function GET(req: NextRequest) {
  const session = getSession(req);
  if (!session) return NextResponse.json({ error: "unauthorized" }, { status: 401 });

  const sql = getDb();
  // Só as duas seções novas (saídas de Disponível e novas captações) usam
  // isto — o resto da tela é foto do momento, de propósito (ver comentário
  // abaixo em `porTipo`).
  const { since, until } = parseDateRange(req.nextUrl.searchParams);
  // Sem faixa de datas: estoque é foto do momento. O `since/until` que havia
  // aqui só servia aos gráficos de visita no site, que saíram por falta de dado.
  const corretorIds = await corretoresDaUnidade(sql, session.unidade, session.tipo);
  // A diretoria (admin) enxerga as próprias captações; só os gerentes não veem.
  const idsExcluirDiretoria = session.role === "admin" ? [] : IDS_DIRETORIA;

  // Imóvel não tem unidade própria no schema — o escopo é "captado pelo time
  // dele" (imovel_captadores), único vínculo que existe entre imóvel e corretor.
  // `removido_em IS NULL` entra junto do escopo: imovel apagado no Kurole sai
  // da tela inteira de uma vez, em vez de precisar ser lembrado consulta a
  // consulta. Idem para o captador, que tambem some quando a linha e apagada.
  const doTime = sql`i.removido_em IS NULL AND (${corretorIds}::int[] IS NULL OR i.id IN (
    SELECT imovel_id FROM imovel_captadores
    WHERE removido_em IS NULL AND corretor_id = ANY(${corretorIds}::int[])
  ))`;

  /*
   * DISPONÍVEL no Kurole: situacao_codigo 1 na ponta que interessa
   * (confirmado em 15/09/2026 contra a planilha que o Jonatan mandava pros
   * gerentes). Vale para o estoque inteiro desta tela desde 28/09, a pedido
   * dele — antes os cards contavam a base toda, e 35.655 imóveis incluíam
   * vendido, alugado e reservado: quase 2/3 do número era estoque que não
   * está mais à venda.
   */
  const disponivel = sql`(
    (i.locacao_venda LIKE '%V%' AND i.situacao_codigo_venda = 1) OR
    (i.locacao_venda LIKE '%L%' AND i.situacao_codigo_locacao = 1)
  )`;

  /*
   * QUEM RESPONDE POR UM IMÓVEL PARADO — só quem captou a finalidade que está
   * NO AR (01/12/2026).
   *
   * O imóvel pode ter duas captações, uma de locação e uma de venda, com
   * donos diferentes. Antes a consulta pegava um captador qualquer, ordenando
   * por percentual e data sem olhar a finalidade — e cobrava a pessoa errada.
   *
   * O caso que mostrou isto foi a ref 300: locação da Cecília (captada em
   * 2024, situação 25, ou seja FORA do ar) e venda da Secretaria Comercial
   * (2026, situação 1, no ar). O anúncio parado é o de venda; a lista
   * aparecia no BI da Cecília.
   *
   * E fechava a armadilha o fato de a Secretaria Comercial estar em
   * IDS_DIRETORIA: removida da disputa na visão de gerente, sobrava só a
   * Cecília e o imóvel caía no colo dela por eliminação. Agora, se o captador
   * da finalidade no ar é da diretoria, o imóvel fica SEM captador — que é a
   * verdade — em vez de ser debitado de alguém de outra vertical.
   *
   * ⚠️ O Kurole guarda UMA data de atualização por imóvel, não uma por
   * captação: não dá para dizer "a locação está em dia e a venda não". O que
   * dá, e é o que isto faz, é cobrar a pessoa certa.
   *
   * `removido_em IS NULL` entra junto para casar com o escopo `doTime` logo
   * acima, que já ignorava captação apagada — sem isso o imóvel entrava pelo
   * time certo e saía atribuído a um captador que não existe mais.
   */
  const captouAFinalidadeNoAr = sql`(
    (ic.locacao_venda = 'V' AND im.locacao_venda LIKE '%V%' AND im.situacao_codigo_venda = 1) OR
    (ic.locacao_venda = 'L' AND im.locacao_venda LIKE '%L%' AND im.situacao_codigo_locacao = 1)
  )`;


  /*
   * "Mais visitados no site" e "visitas por dia" saíram em 28/09/2026: a
   * tabela `imovel_visitas` está VAZIA — a importação do KSI nunca a trouxe,
   * então os dois nasceram e morreram sem número. Gráfico vazio na tela
   * parece falha do BI, e o Jonatan pediu para tirar em vez de fingir.
   *
   * Para trazer de volta: importar `imoveis_visitas_site` (ou equivalente) no
   * import-ksi-fast.js e recolocar as consultas.
   */
  const porTipo = await sql`
    SELECT COALESCE(tipo_imovel, 'Outros') as tipo, COUNT(*) as total,
      AVG(valor) as valor_medio
    FROM imoveis i WHERE valor > 0 AND ${doTime} AND ${disponivel}
    GROUP BY COALESCE(tipo_imovel, 'Outros') ORDER BY total DESC LIMIT 15`;

  const porBairro = await sql`
    SELECT COALESCE(bairro, 'N/A') as bairro, COUNT(*) as total,
      AVG(valor) FILTER (WHERE locacao_venda IN ('V', 'VE', 'LV', 'LVE')) as valor_medio_venda,
      AVG(valor) FILTER (WHERE locacao_venda IN ('L', 'LE', 'LV', 'LVE')) as valor_medio_locacao
    FROM imoveis i WHERE valor > 0 AND ${doTime} AND ${disponivel}
    GROUP BY COALESCE(bairro, 'N/A') ORDER BY total DESC LIMIT 20`;

  /*
   * Cada contador confere a disponibilidade da SUA ponta, não a do imóvel.
   * Imóvel anunciado para os dois ("LV") pode estar disponível só para venda —
   * contá-lo em Locação porque o imóvel "é de locação também" punha 733
   * imóveis já alugados dentro do estoque de locação.
   */
  const estoque = await sql`
    SELECT
      COUNT(*) as total,
      COUNT(*) FILTER (WHERE i.locacao_venda LIKE '%V%' AND i.situacao_codigo_venda = 1) as venda,
      COUNT(*) FILTER (WHERE i.locacao_venda LIKE '%L%' AND i.situacao_codigo_locacao = 1) as locacao,
      AVG(valor) FILTER (WHERE valor > 0) as valor_medio
    FROM imoveis i WHERE ${doTime} AND ${disponivel}`;


  // Imóveis parados: sem atualização de cadastro há mais de 90 dias E ainda
  // com status "Disponível" no Kurole (situacao_codigo_venda/locacao = 1 —
  // confirmado em 15/09/2026 comparando contra a planilha que o Jonatan já
  // mandava pros gerentes). Sem esse filtro o número mistura estoque
  // vendido/alugado/reservado com o que ainda está disponível — inflava de
  // ~3.200 pra ~28.600. Fonte: imoveis.data_atualizacao (já vem do dump),
  // não depende de export manual do Kurole como a skill `unidade-captacao`.
  // Sem data de atualização não entra — não dá pra afirmar que está
  // desatualizado sem saber quando foi a última vez.

  const desatualizadosRaw = await sql`
    WITH captador_principal AS (
      SELECT DISTINCT ON (ic.imovel_id) ic.imovel_id, ic.corretor_id
      FROM imovel_captadores ic
      JOIN imoveis im ON im.id = ic.imovel_id
      WHERE ic.corretor_id != ALL(${idsExcluirDiretoria})
        AND ic.removido_em IS NULL
        AND ${captouAFinalidadeNoAr}
      ORDER BY ic.imovel_id, ic.percentual DESC NULLS LAST, ic.data DESC NULLS LAST
    )
    SELECT i.id,
      -- imoveis.codigo está gravado como "0" na maioria das linhas (ver
      -- scripts/visitas-lais-gerentes.js) — cai pra "V"/"L" + id, igual a
      -- referência que a Lais usa, quando o código não existe de verdade.
      COALESCE(NULLIF(i.codigo, '0'), LEFT(i.locacao_venda, 1) || i.id::text) AS codigo,
      i.titulo, i.bairro, i.cidade, i.locacao_venda, i.valor,
      i.data_atualizacao,
      EXTRACT(DAY FROM NOW() - i.data_atualizacao)::int AS dias_sem_atualizar,
      cp.corretor_id, u.departamento_id AS dep_captador,
      COALESCE(
        NULLIF(TRIM(u.nome_comercial),''), NULLIF(TRIM(u.nome),''),
        NULLIF(initcap(replace(split_part(COALESCE(u.email,''),'@',1),'.',' ')),'')
      ) AS captador,
      COUNT(*) OVER() AS total_geral
    FROM imoveis i
    LEFT JOIN captador_principal cp ON cp.imovel_id = i.id
    LEFT JOIN corretores u ON u.id = cp.corretor_id
    WHERE i.data_atualizacao IS NOT NULL
      AND i.data_atualizacao < NOW() - INTERVAL '90 days'
      AND ${disponivel}
      AND (${corretorIds}::int[] IS NULL OR cp.corretor_id = ANY(${corretorIds}::int[]))
    ORDER BY i.data_atualizacao ASC
    LIMIT 500`;

  const totalGeralDesatualizados = desatualizadosRaw.length ? Number(desatualizadosRaw[0].total_geral) : 0;

  // Contagem por unidade não pode vir só dos 500 da lista (subrepresenta) —
  // busca todos os departamento_id que batem no filtro, sem o LIMIT.
  const departamentosDesatualizados = await sql`
    WITH captador_principal AS (
      SELECT DISTINCT ON (ic.imovel_id) ic.imovel_id, ic.corretor_id
      FROM imovel_captadores ic
      JOIN imoveis im ON im.id = ic.imovel_id
      WHERE ic.corretor_id != ALL(${idsExcluirDiretoria})
        AND ic.removido_em IS NULL
        AND ${captouAFinalidadeNoAr}
      ORDER BY ic.imovel_id, ic.percentual DESC NULLS LAST, ic.data DESC NULLS LAST
    )
    SELECT cp.corretor_id, u.departamento_id AS dep_captador
    FROM imoveis i
    LEFT JOIN captador_principal cp ON cp.imovel_id = i.id
    LEFT JOIN corretores u ON u.id = cp.corretor_id
    WHERE i.data_atualizacao IS NOT NULL
      AND i.data_atualizacao < NOW() - INTERVAL '90 days'
      AND ${disponivel}
      AND (${corretorIds}::int[] IS NULL OR cp.corretor_id = ANY(${corretorIds}::int[]))`;

  const desatualizados = desatualizadosRaw.map((r) => ({
    id: r.id,
    codigo: r.codigo,
    titulo: r.titulo,
    bairro: r.bairro,
    cidade: r.cidade,
    locacao_venda: r.locacao_venda,
    valor: Number(r.valor),
    dias_sem_atualizar: Number(r.dias_sem_atualizar),
    captador: r.captador,
    corretor_id: r.corretor_id,
    unidade: unidadeDoCorretor(r.corretor_id, r.dep_captador),
  }));

  const porUnidadeDesatualizados = new Map<string, number>();
  for (const d of departamentosDesatualizados) {
    const u = unidadeDoCorretor(d.corretor_id, d.dep_captador);
    porUnidadeDesatualizados.set(u, (porUnidadeDesatualizados.get(u) || 0) + 1);
  }

  /*
   * NOVAS CAPTAÇÕES (04/12/2026) — mesma regra já validada em
   * scripts/produtividade-mes.js: por CABEÇA (um captador = uma linha) e só
   * conta se o IMÓVEL também foi CADASTRADO no período. Sem a segunda regra,
   * remanejamento de carteira (imóvel antigo trocando de captador) apareceria
   * como captação nova. `ic.data` é a data da captação no Kurole — por isso
   * esta seção já segue o filtro temporal da tela sem precisar de histórico
   * próprio, diferente de "saíram de Disponível" abaixo.
   */
  const novasCaptacoesRaw = await sql`
    SELECT ic.imovel_id, ic.corretor_id, ic.locacao_venda AS operacao, ic.data AS data_evento,
      i.codigo, i.endereco, i.bairro, i.valor, i.valor_locacao,
      u.departamento_id AS dep_captador,
      COUNT(*) OVER() AS total_geral
    FROM imovel_captadores ic
    JOIN imoveis i ON i.id = ic.imovel_id
    LEFT JOIN corretores u ON u.id = ic.corretor_id
    WHERE ic.removido_em IS NULL
      AND ic.corretor_id != ALL(${idsExcluirDiretoria})
      AND ic.data >= ${since} AND ic.data < ${until}::date + 1
      AND i.data_cadastro >= ${since} AND i.data_cadastro < ${until}::date + 1
      AND (${corretorIds}::int[] IS NULL OR ic.corretor_id = ANY(${corretorIds}::int[]))
    ORDER BY ic.data DESC
    LIMIT 500`;

  const departamentosNovasCaptacoes = await sql`
    SELECT ic.corretor_id, u.departamento_id AS dep_captador
    FROM imovel_captadores ic
    JOIN imoveis i ON i.id = ic.imovel_id
    LEFT JOIN corretores u ON u.id = ic.corretor_id
    WHERE ic.removido_em IS NULL
      AND ic.corretor_id != ALL(${idsExcluirDiretoria})
      AND ic.data >= ${since} AND ic.data < ${until}::date + 1
      AND i.data_cadastro >= ${since} AND i.data_cadastro < ${until}::date + 1
      AND (${corretorIds}::int[] IS NULL OR ic.corretor_id = ANY(${corretorIds}::int[]))`;

  const totalGeralNovasCaptacoes = novasCaptacoesRaw.length ? Number(novasCaptacoesRaw[0].total_geral) : 0;

  const novasCaptacoes = novasCaptacoesRaw.map((r) => ({
    imovel_id: r.imovel_id,
    ref: r.operacao + (r.codigo && r.codigo !== "0" ? r.codigo : String(r.imovel_id)),
    endereco: [r.endereco, r.bairro].filter(Boolean).join(" - ") || null,
    valor: Number(r.operacao === "V" ? r.valor : r.valor_locacao) || 0,
    operacao: r.operacao,
    data: r.data_evento,
    unidade: unidadeDoCorretor(r.corretor_id, r.dep_captador),
  }));

  const porUnidadeNovasCaptacoes = new Map<string, number>();
  for (const d of departamentosNovasCaptacoes) {
    const u = unidadeDoCorretor(d.corretor_id, d.dep_captador);
    porUnidadeNovasCaptacoes.set(u, (porUnidadeNovasCaptacoes.get(u) || 0) + 1);
  }

  /*
   * SAÍRAM DE DISPONÍVEL (04/12/2026) — lê `imovel_eventos`, gravado pelo
   * importador (scripts/import-ksi-fast.js, `detectarSaidasDisponivel`) por
   * diff contra a foto do import anterior. `detectado_em` é a data em que O
   * BI percebeu a mudança (quando rodou o import), não uma data do Kurole —
   * ele não guarda quando um imóvel deixou de estar disponível.
   *
   * O captador aqui é o da FINALIDADE que saiu, não o "captador principal"
   * usado em Desatualizados (que exige a finalidade estar NO AR — aqui ela
   * já não está mais, é o evento em si).
   */
  const saidasDisponivelRaw = await sql`
    WITH captador_evento AS (
      SELECT DISTINCT ON (ic.imovel_id, ic.locacao_venda) ic.imovel_id, ic.locacao_venda, ic.corretor_id
      FROM imovel_captadores ic
      WHERE ic.removido_em IS NULL AND ic.corretor_id != ALL(${idsExcluirDiretoria})
      ORDER BY ic.imovel_id, ic.locacao_venda, ic.percentual DESC NULLS LAST, ic.data DESC NULLS LAST
    )
    SELECT ev.imovel_id, ev.operacao, ev.detectado_em,
      i.codigo, i.endereco, i.bairro, i.valor, i.valor_locacao,
      ce.corretor_id, u.departamento_id AS dep_captador,
      COUNT(*) OVER() AS total_geral
    FROM imovel_eventos ev
    JOIN imoveis i ON i.id = ev.imovel_id
    LEFT JOIN captador_evento ce ON ce.imovel_id = ev.imovel_id AND ce.locacao_venda = ev.operacao
    LEFT JOIN corretores u ON u.id = ce.corretor_id
    WHERE ev.tipo = 'saiu_disponivel'
      AND ev.detectado_em >= ${since} AND ev.detectado_em < ${until}::date + 1
      AND (${corretorIds}::int[] IS NULL OR ce.corretor_id = ANY(${corretorIds}::int[]))
    ORDER BY ev.detectado_em DESC
    LIMIT 500`;

  const departamentosSaidasDisponivel = await sql`
    WITH captador_evento AS (
      SELECT DISTINCT ON (ic.imovel_id, ic.locacao_venda) ic.imovel_id, ic.locacao_venda, ic.corretor_id
      FROM imovel_captadores ic
      WHERE ic.removido_em IS NULL AND ic.corretor_id != ALL(${idsExcluirDiretoria})
      ORDER BY ic.imovel_id, ic.locacao_venda, ic.percentual DESC NULLS LAST, ic.data DESC NULLS LAST
    )
    SELECT ce.corretor_id, u.departamento_id AS dep_captador
    FROM imovel_eventos ev
    LEFT JOIN captador_evento ce ON ce.imovel_id = ev.imovel_id AND ce.locacao_venda = ev.operacao
    LEFT JOIN corretores u ON u.id = ce.corretor_id
    WHERE ev.tipo = 'saiu_disponivel'
      AND ev.detectado_em >= ${since} AND ev.detectado_em < ${until}::date + 1
      AND (${corretorIds}::int[] IS NULL OR ce.corretor_id = ANY(${corretorIds}::int[]))`;

  const totalGeralSaidasDisponivel = saidasDisponivelRaw.length ? Number(saidasDisponivelRaw[0].total_geral) : 0;

  const saidasDisponivel = saidasDisponivelRaw.map((r) => ({
    imovel_id: r.imovel_id,
    ref: r.operacao + (r.codigo && r.codigo !== "0" ? r.codigo : String(r.imovel_id)),
    endereco: [r.endereco, r.bairro].filter(Boolean).join(" - ") || null,
    valor: Number(r.operacao === "V" ? r.valor : r.valor_locacao) || 0,
    operacao: r.operacao,
    data: r.detectado_em,
    unidade: unidadeDoCorretor(r.corretor_id, r.dep_captador),
  }));

  const porUnidadeSaidasDisponivel = new Map<string, number>();
  for (const d of departamentosSaidasDisponivel) {
    const u = unidadeDoCorretor(d.corretor_id, d.dep_captador);
    porUnidadeSaidasDisponivel.set(u, (porUnidadeSaidasDisponivel.get(u) || 0) + 1);
  }

  return NextResponse.json({
    periodo: { since, until },
    por_tipo: porTipo,
    por_bairro: porBairro,
    estoque: estoque[0],
    desatualizados: {
      total: totalGeralDesatualizados,
      por_unidade: [...porUnidadeDesatualizados.entries()].map(([unidade, total]) => ({ unidade, total })).sort((a, b) => b.total - a.total),
      lista: desatualizados,
    },
    novas_captacoes: {
      total: totalGeralNovasCaptacoes,
      por_unidade: [...porUnidadeNovasCaptacoes.entries()].map(([unidade, total]) => ({ unidade, total })).sort((a, b) => b.total - a.total),
      lista: novasCaptacoes,
    },
    saidas_disponivel: {
      total: totalGeralSaidasDisponivel,
      por_unidade: [...porUnidadeSaidasDisponivel.entries()].map(([unidade, total]) => ({ unidade, total })).sort((a, b) => b.total - a.total),
      lista: saidasDisponivel,
    },
  });
}
