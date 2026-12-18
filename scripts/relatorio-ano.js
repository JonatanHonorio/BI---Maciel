/**
 * Relatório do ANO COMERCIAL da Maciel — vendas e locação no MESMO arquivo.
 *
 * O ano comercial da casa vai de DEZEMBRO a NOVEMBRO, não de janeiro a
 * dezembro. `--ano 2026` significa dez/2025 → nov/2026.
 *
 * Público restrito: Jonatan, Tatiane, Pietra e o Sr. Maciel. Por isso aqui
 * entra comissão e ranking individual, que não vão para os gerentes.
 *
 *   node scripts/relatorio-ano.js --ano 2026 --logo <png> --saida <arquivo.html>
 *
 * Depois o PDF pelo Chrome headless, como nas apresentações mensais.
 */
require("dotenv").config({ path: ".env.local" });
const fs = require("fs");
const { Pool } = require("pg");

const arg = (n, d) => { const i = process.argv.indexOf(n); return i > 0 ? process.argv[i + 1] : d; };
const ANO = Number(arg("--ano", 2026));
const LOGO = arg("--logo", "");
const SAIDA = arg("--saida", "relatorio-ano.html");
const INI = `${ANO - 1}-12-01`, FIM = `${ANO}-12-01`;

const COTA_VENDA = 3_000_000, COTA_LOCACAO = 30_000, MESES = 12;
const SEM_COTA = ["Diretoria", "Lançamento", "Lançamentos"];

/*
 * Quem NÃO entra em ranking por pessoa: a diretoria (é a regra que o próprio
 * CPD usa no pódio do fechamento) e quem não tem departamento de UNIDADE no
 * Kurole — Contratos, CPD, Secretaria Comercial. Sem isso "Secretaria
 * Comercial" aparecia como 2ª maior captadora do ano, o que não é produção de
 * corretor. A produção da diretoria continua visível, na linha Diretoria da
 * tabela por unidade.
 */
const IDS_DIRETORIA = [775, 279, 182, 272];
const MAPA_DEP = JSON.parse(fs.readFileSync("src/lib/departamentos.json", "utf-8")).departamentos;
const ehDeUnidade = dep => {
  const nome = MAPA_DEP[String(dep)];
  return !!nome && /^(?:Gerente\s+)?(?:Loca[cç][aã]o|Vendas?)\s+.+$/i.test(nome);
};

/*
 * Lead do ano por ENTRADA — a métrica oficial desde out/2026: ordem aberta no
 * mês, creditada à unidade do PRIMEIRO responsável.
 *
 * ⚠️ Aqui ela é recalculada para os 12 meses, inclusive os que a
 * planilha-mestre publicou por ATRIBUIÇÃO (até set/2026). Dentro deste
 * relatório a série é coerente de ponta a ponta; o que ela NÃO faz é bater
 * com a coluna Leads da planilha-mestre nos meses antigos.
 *
 * ⚠️ O Kurole guarda só a lotação ATUAL do corretor. Quem trocou de unidade
 * leva o histórico junto, então a correção tem de ser à mão — mesma lista de
 * `leads-periodo.js`.
 */
const MUDOU_DE_UNIDADE = [
  { corretor: 927, quem: "Samuel Felix de Paula", ate: "2026-11-16", departamento: 48 },
];
const depNaEpoca = (corretorId, dia, depAtual) => {
  for (const m of MUDOU_DE_UNIDADE) {
    if (m.corretor === Number(corretorId) && dia && dia < m.ate) return m.departamento;
  }
  return depAtual;
};
/** "Gerente Vendas Aquarius" -> ["VENDAS","Aquarius"]; Diretoria/CPD -> null. */
const unidadeDoDep = dep => {
  const nome = MAPA_DEP[String(dep)];
  if (!nome) return null;
  const m = nome.match(/^(?:Gerente\s+)?(Loca[cç][aã]o|Vendas?)\s+(.+)$/i);
  return m ? [/^loca/i.test(m[1]) ? "locacao" : "venda", m[2].trim()] : null;
};

const pool = new Pool({ connectionString: process.env.DATABASE_URL, max: 1 });
const q = (sql, p = []) => pool.query(sql, p).then(r => r.rows);

const esc = s => String(s ?? "").replace(/[&<>"]/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
const brl = n => n == null ? "—" : Number(n).toLocaleString("pt-BR", { style: "currency", currency: "BRL" });
const brl0 = n => n == null ? "—" : Number(n).toLocaleString("pt-BR", { style: "currency", currency: "BRL", maximumFractionDigits: 0 });
const num = n => Number(n || 0).toLocaleString("pt-BR");
const num1 = n => Number(n || 0).toLocaleString("pt-BR", { minimumFractionDigits: 1, maximumFractionDigits: 1 });
const pct = n => n == null ? "—" : (100 * n).toLocaleString("pt-BR", { minimumFractionDigits: 2, maximumFractionDigits: 2 }) + "%";
const barra = (v, max) => `<span class="barra"><i style="width:${max ? Math.max(2, 100 * v / max) : 0}%"></i></span>`;
const MES_CURTO = ["jan", "fev", "mar", "abr", "mai", "jun", "jul", "ago", "set", "out", "nov", "dez"];
const rotuloMes = ym => { const [a, m] = ym.split("-"); return `${MES_CURTO[Number(m) - 1]}/${a.slice(2)}`; };

/** Linha de negócio não cancelado dentro do ano. */
const DENTRO = `p.competencia >= $1 AND p.competencia < $2 AND NOT coalesce(n.cancelado,false)`;

(async () => {
  // ─────────── 1. mês a mês, por vertical
  const mensal = await q(`
    SELECT to_char(p.competencia,'YYYY-MM') ym, p.tipo,
           count(n.id)::int neg, coalesce(sum(n.valor),0)::float valor,
           coalesce(sum(n.comissao),0)::float comissao
      FROM fechamento_periodos p JOIN fechamento_negocios n ON n.periodo_id = p.id
     WHERE ${DENTRO} GROUP BY 1,2 ORDER BY 1`, [INI, FIM]);

  // ─────────── 2. por unidade, por vertical
  const porUnidade = await q(`
    SELECT p.unidade, p.tipo, count(n.id)::int neg,
           coalesce(sum(n.valor),0)::float valor, coalesce(sum(n.comissao),0)::float comissao
      FROM fechamento_periodos p JOIN fechamento_negocios n ON n.periodo_id = p.id
     WHERE ${DENTRO} GROUP BY 1,2`, [INI, FIM]);

  // ─────────── 3. ranking por pessoa — 1/n por CABEÇA, nunca pelo % do rateio
  //
  // A mesma regra do /ranking e do pódio do CPD: negócio fechado a dois vale
  // meio para cada. Somar pelo percentual contaria o negócio mais de uma vez.
  const rateio = await q(`
    SELECT n.id negocio, p.tipo, rc.papel, n.valor::float valor,
           coalesce(c.nome_comercial, c.nome, rc.nome_livre) nome,
           rc.corretor_id, c.departamento_id dep, c.ativo
      FROM fechamento_periodos p
      JOIN fechamento_negocios n ON n.periodo_id = p.id
      JOIN fechamento_negocio_corretores rc ON rc.negocio_id = n.id
      LEFT JOIN corretores c ON c.id = rc.corretor_id
     WHERE ${DENTRO} AND rc.papel IN ('fechamento','levantamento')`, [INI, FIM]);

  // negocio|papel -> nº de cabeças. Conta PESSOA, não linha: a mesma pessoa
  // lançada duas vezes no mesmo papel do mesmo negócio vale uma. Acontece (a
  // MICAELE MOSTI está em dobro em três negócios de set/26) e, contando linha,
  // ela ficava com 2/3 do negócio e a parceira com 1/3 em vez de meio a meio.
  const chavePessoa = r => r.corretor_id != null
    ? `id:${r.corretor_id}`
    : `nome:${String(r.nome || "").trim().toLowerCase()}`;
  const pessoasPorPapel = new Map();
  for (const r of rateio) {
    const k = `${r.negocio}|${r.papel}`;
    if (!pessoasPorPapel.has(k)) pessoasPorPapel.set(k, new Set());
    pessoasPorPapel.get(k).add(chavePessoa(r));
  }
  const porPapel = new Map([...pessoasPorPapel].map(([k, pessoas]) => [k, pessoas.size]));
  /* Empate exato acontece: em jan/26 a captação de venda do Vista Verde deu o
   * mesmo número e o mesmo centavo para a Suely Andrade e para a Fabiana
   * Oliveira (as 31 vendas do Parque Floresta são todas barrinha entre as
   * duas). Sem desempate a ordem era a que o banco devolvesse. Regra do
   * Jonatan (09/12/2026): no empate fica na frente quem continua na casa;
   * depois, ordem alfabética. */
  const desempate = (a, b) =>
    Number(b.ativo !== false) - Number(a.ativo !== false) ||
    String(a.nome).localeCompare(String(b.nome), "pt-BR");
  const ranking = (tipo, papel) => {
    const acc = new Map();
    const vistos = new Set();
    for (const r of rateio) {
      if (r.tipo !== tipo || r.papel !== papel) continue;
      // Nome digitado (sem cadastro) FICA: é produção real de quem saiu da
      // casa ou de freelance de Lançamento. O que sai é diretoria e quem tem
      // departamento que não é de unidade.
      if (r.corretor_id != null &&
          (IDS_DIRETORIA.includes(Number(r.corretor_id)) || !ehDeUnidade(r.dep))) continue;
      const k = `${r.negocio}|${r.papel}`;
      const vez = `${k}|${chavePessoa(r)}`;
      if (vistos.has(vez)) continue;              // linha em dobro no papel
      vistos.add(vez);
      const cabecas = porPapel.get(k) || 1;
      const nome = (r.nome || "(sem nome)").trim();
      const a = acc.get(nome) || {
        nome, neg: 0, valor: 0,
        semCadastro: r.corretor_id == null,
        ativo: r.corretor_id == null ? true : Number(r.ativo) === 1,
      };
      a.neg += 1 / cabecas;
      a.valor += Number(r.valor) / cabecas;
      acc.set(nome, a);
    }
    return [...acc.values()].sort((x, y) => y.valor - x.valor || y.neg - x.neg || desempate(x, y));
  };

  // ─────────── 4. períodos que nunca foram enviados
  const abertos = await q(`
    SELECT to_char(p.competencia,'YYYY-MM') ym, p.unidade, p.tipo,
           count(n.id)::int neg, coalesce(sum(n.valor),0)::float valor
      FROM fechamento_periodos p JOIN fechamento_negocios n ON n.periodo_id = p.id
     WHERE ${DENTRO} AND p.status <> 'enviado'
     GROUP BY 1,2,3 HAVING count(n.id) > 0 ORDER BY 1`, [INI, FIM]);

  // ─────────── 5. origem dos negócios no ano
  const origem = await q(`
    SELECT p.tipo, coalesce(nullif(trim(n.origem),''),'(em branco)') origem, count(*)::int n
      FROM fechamento_periodos p JOIN fechamento_negocios n ON n.periodo_id = p.id
     WHERE ${DENTRO} GROUP BY 1,2 ORDER BY 3 DESC`, [INI, FIM]);

  // ─────────── 6. leads por ENTRADA, mês a mês e por unidade
  const leadsBrutos = await q(`
    SELECT to_char(l.data_inicio,'YYYY-MM') ym,
           to_char(l.data_inicio,'YYYY-MM-DD') dia,
           pr.corretor_id, u.departamento_id dep
      FROM leads l
      LEFT JOIN LATERAL (SELECT r.corretor_id FROM lead_responsaveis r
                          WHERE r.lead_id = l.id
                          ORDER BY r.data ASC, r.id ASC LIMIT 1) pr ON true
      LEFT JOIN corretores u ON u.id = pr.corretor_id
     WHERE l.data_inicio >= $1 AND l.data_inicio < $2`, [INI, FIM]);

  const leadsUnidade = new Map();   // tipo|unidade -> n
  const leadsMes = new Map();       // tipo|ym -> n
  let leadsSemUnidade = 0;
  for (const l of leadsBrutos) {
    const k = unidadeDoDep(depNaEpoca(l.corretor_id, l.dia, l.dep));
    if (!k) { leadsSemUnidade++; continue; }
    const [tipo, unidade] = k;
    leadsUnidade.set(`${tipo}|${unidade}`, (leadsUnidade.get(`${tipo}|${unidade}`) || 0) + 1);
    leadsMes.set(`${tipo}|${l.ym}`, (leadsMes.get(`${tipo}|${l.ym}`) || 0) + 1);
  }

  await pool.end();

  // ═══════════ montagem
  const tipoDe = v => v === "VENDAS" ? "venda" : "locacao";
  const resumo = {};
  for (const v of ["VENDAS", "LOCAÇÃO"]) {
    const t = tipoDe(v);
    const linhas = porUnidade.filter(r => r.tipo === t)
      .map(r => ({ ...r, cota: SEM_COTA.includes(r.unidade) ? null : COTA_VENDA }))
      .sort((a, b) => b.valor - a.valor);
    const comCota = linhas.filter(l => !SEM_COTA.includes(l.unidade)).length;
    resumo[v] = {
      linhas,
      comCota,
      cotaAno: (t === "venda" ? COTA_VENDA : COTA_LOCACAO) * MESES,
      neg: linhas.reduce((s, l) => s + l.neg, 0),
      valor: linhas.reduce((s, l) => s + l.valor, 0),
      comissao: linhas.reduce((s, l) => s + l.comissao, 0),
      meses: mensal.filter(r => r.tipo === t),
    };
  }

  const tabela = (cols, linhas, { destaque = false } = {}) =>
    `<table><thead><tr>${cols.map(c => `<th class="${c[1] || ""}">${c[0]}</th>`).join("")}</tr></thead><tbody>` +
    linhas.map((l, i) => `<tr class="${destaque && i === 0 ? "primeiro" : ""}${l.__total ? " total" : ""}">` +
      l.filter(x => x !== undefined).map((c, j) => `<td class="${cols[j] && cols[j][1] || ""}">${c}</td>`).join("") +
      `</tr>`).join("") + `</tbody></table>`;

  const slide = (titulo, sub, corpo, pagina) => `
<div class="slide">
  <header><div><h2>${titulo}</h2>${sub ? `<p class="sub">${sub}</p>` : ""}</div>
    ${LOGO ? `<img class="marca" src="${LOGO}">` : ""}</header>
  <div class="corpo">${corpo}</div>
  <footer><span>ANO COMERCIAL ${ANO - 1}/${ANO} · dezembro a novembro</span><span>${pagina}</span></footer>
</div>`;

  const V = resumo["VENDAS"], L = resumo["LOCAÇÃO"];
  const slides = [];

  // ── capa
  slides.push(`
<div class="slide capa">
  ${LOGO ? `<img class="marca-grande" src="${LOGO}">` : ""}
  <h1>O ANO</h1>
  <p class="mes">Ano comercial ${ANO - 1}/${ANO} · dezembro de ${ANO - 1} a novembro de ${ANO}</p>
  <div class="capa-numeros">
    <div class="cartao"><span class="rot">VGV vendido</span><strong>${brl0(V.valor)}</strong><span class="obs">${num(V.neg)} vendas</span></div>
    <div class="cartao"><span class="rot">Comissão de vendas</span><strong>${brl0(V.comissao)}</strong><span class="obs">${pct(V.comissao / V.valor)} do VGV</span></div>
    <div class="cartao"><span class="rot">Locação</span><strong>${brl0(L.valor)}</strong><span class="obs">${num(L.neg)} contratos</span></div>
    <div class="cartao"><span class="rot">Negócios no ano</span><strong>${num(V.neg + L.neg)}</strong><span class="obs">vendas + locação</span></div>
  </div>
  <p class="confid">Documento interno · Jonatan · Tatiane · Pietra · Sr. Maciel</p>
</div>`);

  // ── 1. o ano nas duas verticais
  const linhaResumo = (rot, v, unidadeLabel) => [
    `<b>${rot}</b>`, num(v.neg), brl(v.valor),
    pct(v.valor / (v.cotaAno * v.comCota)), brl(v.valor / v.neg),
  ];
  slides.push(slide("O ano nas duas verticais",
    `Cota anual: ${brl0(COTA_VENDA * MESES)} por unidade em vendas · ${brl0(COTA_LOCACAO * MESES)} em locação · ${V.comCota} unidades com cota`,
    `<div class="cartoes">
      <div class="cartao"><span class="rot">VGV vendido</span><strong>${brl0(V.valor)}</strong><span class="obs">${pct(V.valor / (V.cotaAno * V.comCota))} da cota do ano</span></div>
      <div class="cartao"><span class="rot">Vendas</span><strong>${num(V.neg)}</strong><span class="obs">${num1(V.neg / MESES)} por mês</span></div>
      <div class="cartao"><span class="rot">Locação</span><strong>${brl0(L.valor)}</strong><span class="obs">${pct(L.valor / (L.cotaAno * L.comCota))} da cota do ano</span></div>
      <div class="cartao"><span class="rot">Contratos</span><strong>${num(L.neg)}</strong><span class="obs">${num1(L.neg / MESES)} por mês</span></div>
     </div>
     ${tabela([["Vertical"], ["Negócios", "r"], ["Valor", "r"], ["% da cota do ano", "r"], ["Ticket médio", "r"]],
       [linhaResumo("VENDAS", V), linhaResumo("LOCAÇÃO", L)])}
     <p class="nota">Em vendas o valor é o <b>VGV</b> (valor do imóvel) e a comissão vem à parte. Em locação o valor já <b>é</b> a prestação de serviço da imobiliária — por isso a coluna de comissão não se aplica e as duas verticais não se somam.</p>`, 1));

  // ── 2. mês a mês
  const graficoMes = (serie, campo, fmt) => {
    const max = Math.max(...serie.map(r => r[campo]), 1);
    return `<div class="grafico">` + serie.map(r =>
      `<div class="g-linha"><span class="g-rot">${rotuloMes(r.ym)}</span>
       <span class="g-trilho"><i style="width:${Math.max(1.5, 100 * r[campo] / max)}%;background:#EC3037"></i></span>
       <span class="g-val">${fmt(r[campo])}</span></div>`).join("") + `</div>`;
  };
  const melhor = (s, c) => s.reduce((a, b) => b[c] > a[c] ? b : a);
  const pior = (s, c) => s.reduce((a, b) => b[c] < a[c] ? b : a);
  slides.push(slide("Vendas mês a mês",
    `VGV por mês · melhor ${rotuloMes(melhor(V.meses, "valor").ym)} com ${brl0(melhor(V.meses, "valor").valor)} · pior ${rotuloMes(pior(V.meses, "valor").ym)} com ${brl0(pior(V.meses, "valor").valor)}`,
    `<div class="duas-iguais">
       <div><h3>VGV</h3>${graficoMes(V.meses, "valor", brl0)}</div>
       <div><h3>Nº de vendas</h3>${graficoMes(V.meses, "neg", num)}</div>
     </div>
     <p class="nota">A média do ano foi de ${brl0(V.valor / MESES)} e ${num1(V.neg / MESES)} vendas por mês.</p>`, 2));

  slides.push(slide("Locação mês a mês",
    `Prestação de serviço por mês · melhor ${rotuloMes(melhor(L.meses, "valor").ym)} com ${brl0(melhor(L.meses, "valor").valor)} · pior ${rotuloMes(pior(L.meses, "valor").ym)} com ${brl0(pior(L.meses, "valor").valor)}`,
    `<div class="duas-iguais">
       <div><h3>Valor</h3>${graficoMes(L.meses, "valor", brl0)}</div>
       <div><h3>Nº de contratos</h3>${graficoMes(L.meses, "neg", num)}</div>
     </div>
     <p class="nota">A média do ano foi de ${brl0(L.valor / MESES)} e ${num1(L.neg / MESES)} contratos por mês.</p>`, 3));

  // ── 3. unidades
  const tabelaUnidade = (r, cotaAno, tipo) => {
    const max = Math.max(...r.linhas.map(l => l.valor), 1);
    const leadsDe = u => leadsUnidade.get(`${tipo}|${u}`) ?? null;
    const totalLeads = r.linhas.reduce((s2, l) => s2 + (leadsDe(l.unidade) || 0), 0);
    const linhas = r.linhas.map(l => {
      const lead = SEM_COTA.includes(l.unidade) ? null : leadsDe(l.unidade);
      return [
        `<b>${esc(l.unidade)}</b>`, num(l.neg), brl(l.valor) + barra(l.valor, max),
        SEM_COTA.includes(l.unidade) ? "—" : pct(l.valor / cotaAno),
        lead == null ? "—" : num(lead),
        lead ? pct(l.neg / lead) : "—",
        brl(l.neg ? l.valor / l.neg : null),
      ];
    });
    linhas.push(Object.assign([`<b>MACIEL</b>`, `<b>${num(r.neg)}</b>`, `<b>${brl(r.valor)}</b>`,
      `<b>${pct(r.valor / (cotaAno * r.comCota))}</b>`, `<b>${num(totalLeads)}</b>`,
      `<b>${pct(r.neg / totalLeads)}</b>`, `<b>${brl(r.valor / r.neg)}</b>`], { __total: true }));
    return tabela([["Unidade"], ["Negócios", "r"], ["Valor", "r"], ["% da cota", "r"],
                   ["Leads novos", "r"], ["Conversão", "r"], ["Ticket médio", "r"]], linhas, { destaque: true });
  };
  slides.push(slide("Vendas por unidade no ano", `Cota de ${brl0(COTA_VENDA * MESES)} por unidade · ${V.comCota} unidades com cota`,
    tabelaUnidade(V, V.cotaAno, "venda") +
    `<p class="nota">Diretoria e Lançamento entram no total mas não têm cota nem roleta de lead — por isso o <b>—</b> nas colunas. A linha MACIEL divide <b>todas</b> as ${num(V.neg)} vendas pelos leads das unidades — como Diretoria e Lançamento vendem sem lead, ela sai acima da conversão de quase toda unidade.</p>`, 4));
  slides.push(slide("Locação por unidade no ano", `Cota de ${brl0(COTA_LOCACAO * MESES)} por unidade · ${L.comCota} unidades com cota`,
    tabelaUnidade(L, L.cotaAno, "locacao") +
    `<p class="nota">Conversão = contratos fechados ÷ leads novos recebidos pela unidade no ano.</p>`, 5));

  // ── 4. rankings
  const tabelaPessoas = (lista, rotulo) => {
    const top = lista.slice(0, 10);
    const max = Math.max(...top.map(x => x.valor), 1);
    return tabela([["#", "c"], ["Nome", "nome"], [rotulo, "r"], ["Valor", "r"]],
      top.map((x, i) => [i + 1, esc(x.nome) + (x.semCadastro ? ' <span class="aviso">digitado</span>' : ""),
                         num1(x.neg), `<span class="nq">${brl(x.valor)}${barra(x.valor, max)}</span>`]), { destaque: true });
  };
  slides.push(slide("Quem mais vendeu no ano", "Top 10 por VGV · negócio fechado a dois vale meio para cada",
    `<div class="duas-iguais"><div><h3>Vendedores (fechamento)</h3>${tabelaPessoas(ranking("venda", "fechamento"), "Vendas")}</div>
      <div><h3>Captadores (levantamento)</h3>${tabelaPessoas(ranking("venda", "levantamento"), "Captações")}</div></div>
     <p class="nota">A divisão é por <b>cabeça</b>, não pelo percentual do rateio: dois nomes no fechamento valem 0,5 cada. <b>Diretoria e quem não é de unidade</b> (Secretaria Comercial, Contratos, CPD) ficam fora deste ranking — é a mesma regra do pódio do CPD; a produção deles está na linha Diretoria da tabela por unidade.</p>`, 6));

  slides.push(slide("Locação — quem mais fechou e captou no ano", "Top 10 por valor de prestação de serviço",
    `<div class="duas-iguais"><div><h3>Fechamento</h3>${tabelaPessoas(ranking("locacao", "fechamento"), "Contratos")}</div>
      <div><h3>Captação</h3>${tabelaPessoas(ranking("locacao", "levantamento"), "Captações")}</div></div>`, 7));

  // ── leads e conversão mês a mês
  const serieLeads = tipo => (tipo === "venda" ? V : L).meses.map(m => ({
    ym: m.ym, neg: m.neg, leads: leadsMes.get(`${tipo}|${m.ym}`) || 0,
  }));
  const graficoConversao = tipo => {
    const serie = serieLeads(tipo);
    const max = Math.max(...serie.map(r => r.leads), 1);
    return `<div class="grafico">` + serie.map(r =>
      `<div class="g-linha"><span class="g-rot">${rotuloMes(r.ym)}</span>
       <span class="g-trilho"><i style="width:${Math.max(1.5, 100 * r.leads / max)}%;background:#1F6FEB"></i></span>
       <span class="g-val">${num(r.leads)} <i class="g-tx">${r.leads ? pct(r.neg / r.leads) : "—"}</i></span></div>`).join("") + `</div>`;
  };
  const totLeads = tipo => serieLeads(tipo).reduce((s2, r) => s2 + r.leads, 0);
  slides.push(slide("Leads e conversão mês a mês",
    `Lead novo = ordem aberta no mês, creditada à unidade do primeiro responsável · número em azul, conversão à direita`,
    `<div class="duas-iguais">
       <div><h3>Vendas · ${num(totLeads("venda"))} leads no ano · ${pct(V.neg / totLeads("venda"))}</h3>${graficoConversao("venda")}</div>
       <div><h3>Locação · ${num(totLeads("locacao"))} leads no ano · ${pct(L.neg / totLeads("locacao"))}</h3>${graficoConversao("locacao")}</div>
     </div>
     <p class="nota">⚠ Estes números foram <b>recalculados</b> pela métrica nova para os 12 meses. Até setembro/2026 a planilha-mestre publicou a métrica antiga (atribuição), que contava também lead antigo repescado — <b>a coluna Leads daqueles meses na planilha não bate com esta</b>, e é esta aqui que compara mês com mês.</p>`, 8));

  // ── 5. origem
  const graficoOrigem = (tipo, total) => {
    const lista = origem.filter(o => o.tipo === tipo).slice(0, 10);
    const max = Math.max(...lista.map(o => o.n), 1);
    return `<div class="grafico">` + lista.map(o =>
      `<div class="g-linha"><span class="g-rot">${esc(o.origem)}</span>
       <span class="g-trilho"><i style="width:${Math.max(1.5, 100 * o.n / max)}%;background:#EC3037"></i></span>
       <span class="g-val">${o.n}</span></div>`).join("") + `</div>`;
  };
  slides.push(slide("De onde vieram os negócios no ano", "Origem lançada no fechamento · top 10 de cada vertical",
    `<div class="duas-iguais"><div><h3>Vendas · ${num(V.neg)} negócios</h3>${graficoOrigem("venda")}</div>
      <div><h3>Locação · ${num(L.neg)} contratos</h3>${graficoOrigem("locacao")}</div></div>
     <p class="nota">A origem válida é a <b>lista do BI</b>. O que as unidades escrevem à mão fora dessa lista não é categoria — é anotação, e some aqui.</p>`, 9));

  // ── 6. qualidade do dado
  const totalAberto = abertos.reduce((s, a) => s + a.valor, 0);
  slides.push(slide("Como os números foram apurados", "Para quem for conferir depois",
    `<div class="notas">
      <p><b>Ano comercial.</b> Dezembro de ${ANO - 1} a novembro de ${ANO} — é o ano da casa, não o calendário civil.</p>
      <p><b>Fonte.</b> O que cada unidade lançou na tela de Fechamento do BI, negócio a negócio. Nada de planilha paralela.</p>
      <p><b>Negócio cancelado não conta.</b> Negócio lançado e não cancelado conta, <b>mesmo que o período não tenha sido enviado</b> — regra sua, de 28/09/2026, porque havia mês inteiro lançado e nunca enviado.</p>
      ${abertos.length ? `<p><b>⚠ ${abertos.length} períodos nunca foram enviados</b> e mesmo assim estão aqui, somando ${brl0(totalAberto)}: ${abertos.map(a => `${esc(a.unidade)}/${a.tipo === "venda" ? "vendas" : "locação"} ${rotuloMes(a.ym)}`).join(" · ")}.</p>` : ""}
      <p><b>Vendas e locação não se somam.</b> Em vendas o valor é o do imóvel; em locação é a prestação de serviço que fica com a imobiliária.</p>
      <p><b>Valor da venda.</b> Onde a unidade informou só a comissão, o valor do imóvel foi reconstruído por <b>comissão ÷ 6%</b> — regra do Sr. Maciel. Em venda fechada a 4% isso infla o VGV daquela linha.</p>
      <p><b>Ranking por pessoa.</b> Divisão por cabeça (0,5 cada em dupla). Fora dele: diretoria (Sr. Maciel, Daniella, Jonatan) e quem não tem departamento de unidade, como Secretaria Comercial — mesma regra do pódio do CPD. Quem aparece marcado como <span class="aviso">digitado</span> não tem cadastro no Kurole — é gente que passou pela casa ou freelance de Lançamento, e não entra no ranking do sistema.</p>
      <p><b>Nomes das unidades.</b> Os atuais. Na planilha-mestre Satélite ainda aparece como Andrômeda e Esplanada como São João.</p>
      <p><b>Leads e conversão.</b> Métrica <b>lead novo</b> (ordem aberta no mês, unidade do primeiro responsável), recalculada para os 12 meses. Dentro deste relatório a série é coerente; ela <b>não bate</b> com a coluna Leads da planilha-mestre até set/2026, que usou atribuição e contava lead antigo repescado. ${num(leadsSemUnidade)} leads do ano ficaram sem unidade — primeiro responsável de Diretoria, CPD ou sem cadastro.</p>
      <p><b>⚠ Quem trocou de unidade leva o histórico junto.</b> O Kurole guarda só a lotação atual, então um corretor que mudou de unidade no meio do ano tem os leads antigos creditados à unidade nova. Está corrigido à mão apenas para <b>Samuel Felix de Paula</b> (Locação Vista Verde → Dutra, 16/11); outras trocas que ninguém registrou passam despercebidas.</p>
     </div>`, 10));

  const html = `<!doctype html>
<html lang="pt-BR"><head><meta charset="utf-8">
<title>Maciel — Ano comercial ${ANO - 1}/${ANO}</title>
<style>
  @page { size: 1280px 720px; margin: 0; }
  * { box-sizing: border-box; }
  html, body { margin: 0; padding: 0; }
  body { font-family: "Segoe UI", system-ui, -apple-system, Arial, sans-serif;
         color: #363335; background: #fff; -webkit-print-color-adjust: exact; print-color-adjust: exact; }
  .slide { width: 1280px; height: 720px; padding: 44px 56px 0; page-break-after: always;
           position: relative; display: flex; flex-direction: column; overflow: hidden; }
  .slide:last-child { page-break-after: auto; }
  header { display: flex; justify-content: space-between; align-items: flex-start;
           border-bottom: 3px solid #EC3037; padding-bottom: 14px; margin-bottom: 22px; }
  h2 { font-size: 34px; margin: 0; font-weight: 700; letter-spacing: -.5px; }
  .sub { margin: 6px 0 0; font-size: 15px; color: #6b6568; }
  .marca { height: 42px; }
  .corpo { flex: 1; min-height: 0; }
  footer { display: flex; justify-content: space-between; align-items: center;
           font-size: 12px; color: #9b9598; padding: 10px 0 14px; letter-spacing: .4px; }
  .capa { justify-content: center; align-items: center; text-align: center;
          background: linear-gradient(160deg, #fff 0%, #fff 55%, #fdf2f2 100%); }
  .marca-grande { width: 340px; margin-bottom: 36px; }
  .capa h1 { font-size: 72px; margin: 0; letter-spacing: 8px; color: #EC3037; font-weight: 800; }
  .capa .mes { font-size: 23px; color: #6b6568; margin: 10px 0 42px; }
  .capa-numeros { display: flex; gap: 18px; }
  .confid { margin-top: 40px; font-size: 12.5px; color: #9b9598; letter-spacing: 1.2px;
            text-transform: uppercase; }
  .cartoes { display: flex; gap: 18px; margin-bottom: 22px; }
  .cartao { background: #faf8f8; border: 1px solid #ebe6e7; border-left: 4px solid #EC3037;
            border-radius: 7px; padding: 14px 20px; min-width: 190px; text-align: left; }
  .cartao .rot { display: block; font-size: 11.5px; text-transform: uppercase;
                 letter-spacing: 1px; color: #8b8588; margin-bottom: 5px; }
  .cartao strong { display: block; font-size: 27px; font-weight: 700; letter-spacing: -.5px; }
  .cartao .obs { display: block; font-size: 11.5px; color: #8b8588; margin-top: 3px; }
  h3 { font-size: 13px; text-transform: uppercase; letter-spacing: 1.4px;
       color: #8b8588; margin: 0 0 11px; font-weight: 700; }
  table { width: 100%; border-collapse: collapse; font-size: 15px; }
  th { text-align: left; font-size: 11px; text-transform: uppercase; letter-spacing: .9px;
       color: #8b8588; font-weight: 700; padding: 0 10px 8px; border-bottom: 1.5px solid #ddd7d8; }
  td { padding: 7px 10px; border-bottom: 1px solid #f0ebec; }
  th.r, td.r { text-align: right; } th.c, td.c { text-align: center; }
  tbody tr:last-child td { border-bottom: none; }
  tr.primeiro td { background: #fdf4f4; }
  tr.total td { border-top: 2px solid #ddd7d8; padding-top: 10px; }
  tr.total td b { color: #EC3037; }
  .barra { display: inline-block; width: 52px; height: 6px; background: #f0ebec;
           border-radius: 3px; margin-left: 9px; vertical-align: middle; overflow: hidden; }
  .barra i { display: block; height: 100%; background: #EC3037; border-radius: 3px; }
  .duas-iguais { display: grid; grid-template-columns: 1fr 1fr; gap: 42px; }
  .grafico { display: flex; flex-direction: column; gap: 6px; }
  .g-linha { display: grid; grid-template-columns: 74px 1fr 128px; align-items: center; gap: 10px; }
  .g-rot { font-size: 13px; color: #363335; text-align: right; line-height: 1.2; }
  .g-trilho { height: 14px; background: #f4eff0; border-radius: 4px; overflow: hidden; }
  .g-trilho i { display: block; height: 100%; border-radius: 4px; }
  .g-tx { font-style: normal; color: #1F6FEB; font-weight: 700; margin-left: 6px; }
  .g-val { font-size: 13px; font-weight: 700; color: #363335; text-align: right; }
  .nq { white-space: nowrap; }
  td.nome { max-width: 320px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .aviso { font-size: 10.5px; color: #b08900; background: #fdf6e3; border-radius: 3px;
           padding: 1px 5px; letter-spacing: .3px; text-transform: uppercase; }
  .nota { font-size: 12px; color: #8b8588; margin: 14px 0 0; line-height: 1.5; }
  .notas p { font-size: 13.5px; line-height: 1.5; margin: 0 0 8px; max-width: 1120px; }
  .notas b { color: #363335; }
</style></head><body>
${slides.join("\n")}
</body></html>`;

  fs.writeFileSync(SAIDA, html, "utf-8");
  console.log(`gravado: ${SAIDA} · ${slides.length} páginas`);
  console.log(`  VENDAS  ${V.neg} neg · R$ ${V.valor.toLocaleString("pt-BR", { minimumFractionDigits: 2 })} · ${pct(V.valor / (V.cotaAno * V.comCota))}`);
  console.log(`  LOCAÇÃO ${L.neg} neg · R$ ${L.valor.toLocaleString("pt-BR", { minimumFractionDigits: 2 })} · ${pct(L.valor / (L.cotaAno * L.comCota))}`);
})().catch(e => { console.error("ERRO:", e.message); process.exit(1); });
