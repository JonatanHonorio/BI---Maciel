/**
 * RELATÓRIO DE PREMIAÇÃO — festa anual da Maciel.
 *
 * Pedido da Tatiane (07/12/2026, WhatsApp): oito categorias, todas com 1º, 2º
 * e 3º lugar, mais a lista de todos os meses em que uma unidade bateu cota
 * (R$ 3 milhões em venda, R$ 30 mil em locação) com o pódio daquele mês,
 * captador incluído.
 *
 *   node scripts/premiacao-ano.js --ano 2026 --logo <url> --saida <arq.html>
 *
 * Ano comercial: dezembro a novembro, igual ao relatorio-ano.js.
 *
 * As contas são as MESMAS do pódio do CPD (0,5 por cabeça, diretoria fora),
 * com uma diferença deliberada: aqui, nas categorias de corretor e captador,
 * NÃO se aplica o corte "só negócio da própria unidade". Esse corte existe
 * para o pódio mensal DA UNIDADE; num prêmio da casa inteira ele apagaria
 * negócio de verdade só porque foi lançado no fechamento de outra unidade.
 * No pódio mês a mês, que é por unidade, o corte vale — lá ele é a regra.
 */
require("dotenv").config({ path: ".env.local" });
const fs = require("fs");
const { Pool } = require("pg");

const arg = (n, d) => { const i = process.argv.indexOf(n); return i > 0 ? process.argv[i + 1] : d; };
const ANO = Number(arg("--ano", 2026));
const LOGO = arg("--logo", "");
const SAIDA = arg("--saida", "premiacao.html");
const INI = `${ANO - 1}-12-01`, FIM = `${ANO}-12-01`;

const COTA_VENDA = 3_000_000, COTA_LOCACAO = 30_000;
const SEM_COTA = ["Diretoria", "Lançamento", "Lançamentos"];
const IDS_DIRETORIA = [775, 279, 182, 272];

const MAPA_DEP = JSON.parse(fs.readFileSync("src/lib/departamentos.json", "utf-8")).departamentos;
const CM = JSON.parse(fs.readFileSync("scripts/correcoes_manuais.json", "utf-8"));
const EXCLUIDOS = new Set(Object.keys(CM.corretores_excluidos || {}).map(Number));

/** "Gerente Vendas Aquarius" -> { unidade, tipo, gerente } */
const separar = nome => {
  if (!nome) return null;
  const m = nome.match(/^(Gerente\s+)?(Loca[cç][aã]o|Vendas?)\s+(.+)$/i);
  return m ? { unidade: m[3].trim(), tipo: /loca/i.test(m[2]) ? "locacao" : "venda", gerente: !!m[1] } : null;
};
/** Lotação do corretor já com as correções manuais de cadastro do Kurole. */
const lotacao = (id, dep) => {
  const s = separar(MAPA_DEP[String(dep)]);
  if (!s) return null;
  const c = CM.unidade_por_corretor?.[String(id)];
  if (c && s.unidade === c.de && (!c.de_tipo || s.tipo === c.de_tipo)) {
    return { ...s, unidade: c.para, tipo: c.para_tipo || s.tipo };
  }
  return s;
};
const nomeOk = (id, n) => { const c = CM.nome_por_corretor?.[String(id)]; return c && c.de === n ? c.para : n; };

/* Nome em caixa alta é como veio do Kurole, não é grito. Num relatório que vai
 * para a festa, "PEDRO CHAFFY..." ao lado de "Paulo Madeira" fica feio. */
const MINUSCULAS = new Set(["de", "da", "do", "das", "dos", "e"]);
const titulo = s => String(s || "").toLowerCase().split(/\s+/)
  .map((p, i) => (i > 0 && MINUSCULAS.has(p)) ? p : p.charAt(0).toUpperCase() + p.slice(1)).join(" ");
/** Nome curto para tabela apertada: primeiro + último, sem partículas. */
const curto = nome => {
  const t = titulo(nome);
  if (t.length <= 20) return t;
  const p = t.split(" ").filter(x => !MINUSCULAS.has(x.toLowerCase()));
  return p.length > 1 ? `${p[0]} ${p[p.length - 1]}` : t;
};

const pool = new Pool({ connectionString: process.env.DATABASE_URL, max: 1 });
const q = (sql, p = []) => pool.query(sql, p).then(r => r.rows);

const esc = s => String(s ?? "").replace(/[&<>"]/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
const brl = n => n == null ? "—" : Number(n).toLocaleString("pt-BR", { style: "currency", currency: "BRL" });
const brl0 = n => n == null ? "—" : Number(n).toLocaleString("pt-BR", { style: "currency", currency: "BRL", maximumFractionDigits: 0 });
const num = n => Number(n || 0).toLocaleString("pt-BR");
/** 57 vira "57", 10,5 vira "10,5" — meia venda é meia venda. */
const numM = n => Number(n || 0).toLocaleString("pt-BR", { maximumFractionDigits: 1 });
const MES_CURTO = ["jan", "fev", "mar", "abr", "mai", "jun", "jul", "ago", "set", "out", "nov", "dez"];
const rotuloMes = ym => { const [a, m] = ym.split("-"); return `${MES_CURTO[Number(m) - 1]}/${a.slice(2)}`; };

const DENTRO = `p.competencia >= $1 AND p.competencia < $2 AND NOT coalesce(n.cancelado,false)`;

(async () => {
  // ─────────── unidades: valor e quantidade por vertical
  const porUnidade = await q(`
    SELECT p.unidade, p.tipo, count(n.id)::int neg, coalesce(sum(n.valor),0)::float valor
      FROM fechamento_periodos p JOIN fechamento_negocios n ON n.periodo_id = p.id
     WHERE ${DENTRO} GROUP BY 1,2`, [INI, FIM]);

  // ─────────── rateio do ano inteiro: fechamento e levantamento
  const rateio = await q(`
    SELECT n.id negocio, p.tipo, p.unidade, to_char(p.competencia,'YYYY-MM') ym, rc.papel,
           n.valor::float valor, coalesce(c.nome_comercial, c.nome, rc.nome_livre) nome,
           rc.corretor_id, c.departamento_id dep
      FROM fechamento_periodos p
      JOIN fechamento_negocios n ON n.periodo_id = p.id
      JOIN fechamento_negocio_corretores rc ON rc.negocio_id = n.id
      LEFT JOIN corretores c ON c.id = rc.corretor_id
     WHERE ${DENTRO} AND rc.papel IN ('fechamento','levantamento')`, [INI, FIM]);

  // ─────────── mês a mês por unidade, para achar quem bateu cota
  const mesUnidade = await q(`
    SELECT to_char(p.competencia,'YYYY-MM') ym, p.unidade, p.tipo,
           count(n.id)::int neg, coalesce(sum(n.valor),0)::float valor
      FROM fechamento_periodos p JOIN fechamento_negocios n ON n.periodo_id = p.id
     WHERE ${DENTRO} GROUP BY 1,2,3 ORDER BY 1`, [INI, FIM]);

  await pool.end();

  // Cabeças por linha de papel: negócio a dois vale meio para cada.
  const cabecas = new Map();
  for (const r of rateio) {
    const k = `${r.negocio}|${r.papel}`;
    cabecas.set(k, (cabecas.get(k) || 0) + 1);
  }

  /**
   * @param filtro    recorte extra (mês, unidade)
   * @param mesma     exige que a lotação do corretor seja a unidade do período
   *                  (regra do pódio mensal do CPD)
   * @param soCadastro nome digitado não concorre (também regra do CPD)
   */
  const somar = (tipo, papel, { filtro = () => true, mesma = false, soCadastro = false } = {}) => {
    const acc = new Map();
    for (const r of rateio) {
      if (r.tipo !== tipo || r.papel !== papel || !filtro(r)) continue;
      if (r.corretor_id == null) { if (soCadastro) continue; }
      else {
        if (EXCLUIDOS.has(Number(r.corretor_id))) continue;
        if (IDS_DIRETORIA.includes(Number(r.corretor_id))) continue;
      }
      const lot = r.corretor_id == null ? null : lotacao(r.corretor_id, r.dep);
      if (r.corretor_id != null && !lot) continue;             // CPD, Contratos, Secretaria
      if (mesma && (!lot || lot.unidade !== r.unidade)) continue;
      const cab = cabecas.get(`${r.negocio}|${r.papel}`) || 1;
      const nome = titulo(nomeOk(r.corretor_id, (r.nome || "(sem nome)").trim()));
      const a = acc.get(nome) || {
        nome, neg: 0, valor: 0,
        unidade: lot ? lot.unidade : "digitado",
        gerente: !!(lot && lot.gerente),
        semCadastro: r.corretor_id == null,
      };
      a.neg += 1 / cab;
      a.valor += Number(r.valor) / cab;
      acc.set(nome, a);
    }
    return [...acc.values()];
  };
  const porValor = l => [...l].sort((a, b) => b.valor - a.valor || b.neg - a.neg);
  const porQtd = l => [...l].sort((a, b) => b.neg - a.neg || b.valor - a.valor);

  // ─────────── as 8 categorias
  const GERENTE = {           // quem respondeu pela unidade no ano comercial
    venda: { "Vista Verde": "Patricia Generoso", "Satélite": "Eder Ribeiro", "Aquarius": "Andre Rodrigues",
             "Urbanova": "Bruno Guimarães", "Esplanada": "Lilian Prieto", "Dutra": "Daniel Santos" },
    locacao: { "Vista Verde": "Gisela Lima", "Satélite": "João Marcondes", "Aquarius": "Fabio Lucio",
               "Urbanova": "Cecilia Paula", "Esplanada": "Wellington Oliveira", "Dutra": "Jessica Piemontez" },
  };
  const unidades = tipo => porUnidade.filter(r => r.tipo === tipo && !SEM_COTA.includes(r.unidade))
    .map(r => ({ ...r, gerenteNome: GERENTE[tipo][r.unidade] || "—" }));

  const cat = (n, titulo_, criterio, linhas, campo) => ({ n, titulo: titulo_, criterio, linhas, campo });
  const categorias = [
    cat(1, "Gerente campeão de LOCAÇÃO", "VGV alugado no ano", porValor(unidades("locacao").map(u => ({ ...u, nome: u.gerenteNome }))), "valor"),
    cat(2, "Gerente campeão de LOCAÇÃO", "quantidade de imóveis alugados", porQtd(unidades("locacao").map(u => ({ ...u, nome: u.gerenteNome }))), "neg"),
    cat(3, "Gerente campeão de VENDA", "VGV vendido no ano", porValor(unidades("venda").map(u => ({ ...u, nome: u.gerenteNome }))), "valor"),
    cat(4, "Gerente campeão de VENDA", "quantidade de imóveis vendidos", porQtd(unidades("venda").map(u => ({ ...u, nome: u.gerenteNome }))), "neg"),
    cat(5, "Corretor campeão de VENDA", "VGV vendido no ano", porValor(somar("venda", "fechamento")), "valor"),
    cat(6, "Corretor campeão de LOCAÇÃO", "valor de locação no ano", porValor(somar("locacao", "fechamento")), "valor"),
    cat(7, "Captador campeão de LOCAÇÃO", "quantidade de imóveis alugados", porQtd(somar("locacao", "levantamento")), "neg"),
    cat(8, "Captador campeão de VENDA", "quantidade de imóveis vendidos", porQtd(somar("venda", "levantamento")), "neg"),
  ];

  // ─────────── meses que bateram cota, com o pódio daquele mês
  const bateu = mesUnidade
    .filter(r => !SEM_COTA.includes(r.unidade) && r.valor >= (r.tipo === "venda" ? COTA_VENDA : COTA_LOCACAO))
    .map(r => {
      const f = x => x.ym === r.ym && x.unidade === r.unidade;
      const opt = { filtro: f, mesma: true, soCadastro: true };
      return {
        ...r,
        podio: porValor(somar(r.tipo, "fechamento", opt)).slice(0, 3),
        captador: porQtd(somar(r.tipo, "levantamento", opt)).slice(0, 1)[0] || null,
      };
    });

  // ═══════════ montagem
  const medalha = ["1º", "2º", "3º"];
  const tabela = (cols, linhas) =>
    `<table><thead><tr>${cols.map(c => `<th class="${c[1] || ""}">${c[0]}</th>`).join("")}</tr></thead><tbody>` +
    linhas.map(l => `<tr class="${l.__cls || ""}">` +
      (l.__cls ? l.slice(0) : l).filter(x => x !== undefined)
        .map((c, j) => `<td class="${cols[j] && cols[j][1] || ""}">${c}</td>`).join("") + `</tr>`).join("") +
    `</tbody></table>`;

  const slide = (titulo_, sub, corpo, pagina) => `
<div class="slide">
  <header><div><h2>${titulo_}</h2>${sub ? `<p class="sub">${sub}</p>` : ""}</div>
    ${LOGO ? `<img class="marca" src="${LOGO}">` : ""}</header>
  <div class="corpo">${corpo}</div>
  <footer><span>PREMIAÇÃO ${ANO - 1}/${ANO} · ano comercial de dezembro a novembro</span><span>${pagina}</span></footer>
</div>`;

  /** Pódio de 3 em cartões, com o 4º e o 5º numa linha discreta embaixo. */
  const podio = (c) => {
    const tres = c.linhas.slice(0, 3);
    const resto = c.linhas.slice(3, 5);
    const valorDe = x => c.campo === "valor" ? brl(x.valor) : `${numM(x.neg)} ${c.titulo.includes("LOCAÇÃO") ? "imóveis" : "imóveis"}`;
    const apoio = x => c.campo === "valor"
      ? `${numM(x.neg)} negócio${x.neg === 1 ? "" : "s"}${x.unidade ? " · " + x.unidade : ""}`
      : `${brl0(x.valor)}${x.unidade ? " · " + x.unidade : ""}`;
    return `<div class="podio">` + tres.map((x, i) => `
      <div class="lugar l${i + 1}">
        <span class="pos">${medalha[i]}</span>
        <strong class="quem">${esc(x.nome)}${x.gerente ? ` <span class="tag">gerente</span>` : ""}${x.semCadastro ? ` <span class="tag">digitado</span>` : ""}</strong>
        <span class="marca-valor">${valorDe(x)}</span>
        <span class="apoio">${esc(apoio(x))}</span>
      </div>`).join("") + `</div>` +
      (resto.length ? `<p class="logo-atras">Logo atrás: ${resto.map((x, i) =>
        `<b>${i + 4}º</b> ${esc(x.nome)} (${c.campo === "valor" ? brl0(x.valor) : numM(x.neg)})`).join(" · ")}</p>` : "");
  };

  const slides = [];

  // ── capa
  const V = porUnidade.filter(r => r.tipo === "venda").reduce((s, r) => ({ neg: s.neg + r.neg, valor: s.valor + r.valor }), { neg: 0, valor: 0 });
  const L = porUnidade.filter(r => r.tipo === "locacao").reduce((s, r) => ({ neg: s.neg + r.neg, valor: s.valor + r.valor }), { neg: 0, valor: 0 });
  slides.push(`
<div class="slide capa">
  ${LOGO ? `<img class="marca-grande" src="${LOGO}">` : ""}
  <h1>PREMIAÇÃO</h1>
  <p class="mes">Festa anual · ano comercial ${ANO - 1}/${ANO} · dezembro de ${ANO - 1} a novembro de ${ANO}</p>
  <div class="capa-numeros">
    <div class="cartao"><span class="rot">Categorias</span><strong>8</strong><span class="obs">1º, 2º e 3º lugar em cada</span></div>
    <div class="cartao"><span class="rot">VGV vendido</span><strong>${brl0(V.valor)}</strong><span class="obs">${num(V.neg)} vendas</span></div>
    <div class="cartao"><span class="rot">Locação</span><strong>${brl0(L.valor)}</strong><span class="obs">${num(L.neg)} contratos</span></div>
    <div class="cartao"><span class="rot">Cotas batidas</span><strong>${bateu.length}</strong><span class="obs">mês × unidade</span></div>
  </div>
  <p class="confid">Documento interno · apuração do BI · ${new Date().toLocaleDateString("pt-BR")}</p>
</div>`);

  // ── índice das categorias
  slides.push(slide("As oito categorias", "Como a Tatiane pediu — todas com pódio de três",
    `<div class="indice">` + categorias.map(c => `
      <div class="item">
        <span class="n">${c.n}</span>
        <div><b>${c.titulo}</b><span class="crit">${c.criterio}</span></div>
        <span class="campeao">${esc(c.linhas[0] ? c.linhas[0].nome : "—")}</span>
      </div>`).join("") + `</div>
     <p class="nota">Gerente concorre pela <b>unidade inteira</b>: o prêmio é da unidade e vai para quem a dirigiu. Corretor e captador concorrem pela <b>própria produção</b>, com negócio fechado a dois valendo meio para cada.</p>`, 1));

  // ── uma página por par de categorias
  const paginaCat = (a, b, pagina) => slide(
    `${a.titulo}`,
    `Categoria ${a.n} por ${a.criterio} · categoria ${b.n} por ${b.criterio}`,
    `<div class="duas-linhas">
       <div><h3>${a.n}. Por ${a.criterio}</h3>${podio(a)}</div>
       <div><h3>${b.n}. Por ${b.criterio}</h3>${podio(b)}</div>
     </div>`, pagina);

  slides.push(paginaCat(categorias[0], categorias[1], 2));
  slides.push(paginaCat(categorias[2], categorias[3], 3));

  slides.push(slide("Corretor campeão", "Categoria 5 — venda · categoria 6 — locação · produção individual no ano",
    `<div class="duas-linhas">
       <div><h3>5. Venda — por VGV</h3>${podio(categorias[4])}</div>
       <div><h3>6. Locação — por valor de locação</h3>${podio(categorias[5])}</div>
     </div>`, 4));

  slides.push(slide("Captador campeão", "Categoria 7 — locação · categoria 8 — venda · contados por QUANTIDADE de imóveis negociados",
    `<div class="duas-linhas">
       <div><h3>7. Locação — imóveis alugados</h3>${podio(categorias[6])}</div>
       <div><h3>8. Venda — imóveis vendidos</h3>${podio(categorias[7])}</div>
     </div>`, 5));

  // ── quadro das unidades (de onde saem as categorias 1 a 4)
  const quadro = tipo => {
    const l = porValor(unidades(tipo));
    const maxV = Math.max(...l.map(x => x.valor), 1);
    const cota = tipo === "venda" ? COTA_VENDA * 12 : COTA_LOCACAO * 12;
    return tabela([["#", "c"], ["Unidade"], ["Gerente"], [tipo === "venda" ? "VGV" : "Valor", "r"], ["", ""], ["Nº", "r"], ["% da cota", "r"]],
      l.map((x, i) => Object.assign([
        `<b>${i + 1}</b>`, `<b>${esc(x.unidade)}</b>`, esc(x.gerenteNome),
        `<span class="nq">${brl(x.valor)}</span>`,
        `<span class="barra"><i style="width:${Math.max(2, 100 * x.valor / maxV)}%"></i></span>`,
        num(x.neg), ((100 * x.valor / cota).toFixed(1).replace(".", ",")) + "%",
      ], { __cls: i === 0 ? "primeiro" : "" })));
  };
  slides.push(slide("O quadro das unidades no ano", "É daqui que saem as categorias 1 a 4 — o prêmio do gerente é o resultado da unidade",
    `<div class="duas-iguais">
       <div><h3>Vendas · cota de ${brl0(COTA_VENDA * 12)} no ano</h3>${quadro("venda")}</div>
       <div><h3>Locação · cota de ${brl0(COTA_LOCACAO * 12)} no ano</h3>${quadro("locacao")}</div>
     </div>
     <p class="nota">Diretoria e Lançamento ficam fora: não são unidade com gerente nem têm cota. A Dutra trocou as duas gerências no fim do ano — <b>Anderson Montenegro</b> assumiu vendas em 01/12/2026 e <b>Samuel Felix</b> a locação em 13/11/2026, já fora do ano premiado.</p>`, 6));

  // ── meses que bateram cota
  const vezes = tipo => {
    const c = new Map();
    for (const b of bateu.filter(x => x.tipo === tipo)) c.set(b.unidade, (c.get(b.unidade) || 0) + 1);
    return [...c.entries()].sort((a, b) => b[1] - a[1]);
  };
  const cartoesVezes = tipo => `<div class="cartoes">` + vezes(tipo).map(([u, n]) =>
    `<div class="cartao mini"><span class="rot">${esc(u)}</span><strong>${n}</strong><span class="obs">${n === 1 ? "mês" : "meses"}</span></div>`).join("") + `</div>`;

  const tabelaBateu = (linhas, tipo) => tabela(
    [["Mês", ""], ["Unidade"], [tipo === "venda" ? "VGV do mês" : "Valor do mês", "r"], ["Nº", "r"],
     ["1º lugar"], ["2º lugar"], ["3º lugar"], ["Captador"]],
    linhas.map(b => [
      `<b>${rotuloMes(b.ym)}</b>`, esc(b.unidade),
      `<span class="nq">${brl(b.valor)}</span>`, num(b.neg),
      ...[0, 1, 2].map(i => b.podio[i] ? `${esc(curto(b.podio[i].nome))} <span class="peq">${brl0(b.podio[i].valor)}</span>` : "—"),
      b.captador ? `${esc(curto(b.captador.nome))} <span class="peq">${numM(b.captador.neg)}</span>` : "—",
    ]));

  const bV = bateu.filter(b => b.tipo === "venda"), bL = bateu.filter(b => b.tipo === "locacao");
  const meio = Math.ceil(bV.length / 2);
  slides.push(slide("Meses em que a unidade bateu a cota — VENDAS",
    `Cota de ${brl0(COTA_VENDA)} no mês · ${bV.length} vezes no ano · com o pódio daquele mês`,
    cartoesVezes("venda") + tabelaBateu(bV.slice(0, meio), "venda"), 7));
  slides.push(slide("Meses em que a unidade bateu a cota — VENDAS",
    `Continuação · ${bV.length - meio} de ${bV.length}`,
    tabelaBateu(bV.slice(meio), "venda"), 8));
  slides.push(slide("Meses em que a unidade bateu a cota — LOCAÇÃO",
    `Cota de ${brl0(COTA_LOCACAO)} no mês · ${bL.length} vezes no ano · com o pódio daquele mês`,
    cartoesVezes("locacao") + tabelaBateu(bL, "locacao"), 9));

  // ── como foi apurado
  // O que mudaria se o corte "só negócio da própria unidade" valesse também aqui.
  const soUnidade8 = porQtd(somar("venda", "levantamento", { mesma: true })).slice(0, 3)
    .map((x, i) => `${i + 1}º ${x.nome} (${numM(x.neg)})`).join(" · ");
  const semGer = c => {
    const l = c.linhas.filter(x => !x.gerente).slice(0, 3);
    return l.map((x, i) => `${i + 1}º ${x.nome}`).join(" · ");
  };
  slides.push(slide("Como os nomes foram apurados", "Para quem for conferir antes de mandar gravar a placa",
    `<div class="notas">
      <p><b>Fonte.</b> O que cada unidade lançou na tela de Fechamento do BI, negócio a negócio, de dezembro de ${ANO - 1} a novembro de ${ANO}. Negócio cancelado não conta; negócio lançado e não enviado conta (sua regra de 28/09/2026).</p>
      <p><b>Negócio a dois vale meio para cada.</b> A divisão é pelo número de nomes na linha, não pelo percentual do rateio — a mesma regra do pódio do CPD e do /ranking.</p>
      <p><b>Diretoria fora.</b> Sr. Maciel, Daniella, Secretaria Comercial e Jonatan não concorrem, nem quem não tem departamento de unidade (CPD, Contratos).</p>
      <p><b>Gerente concorre como corretor?</b> Hoje sim — ele aparece no pódio de corretor e de captador marcado com <span class="tag">gerente</span>, porque ele fecha e capta de verdade. Se a diretoria decidir que não, o pódio de <b>corretor de venda</b> fica ${esc(semGer(categorias[4]))}; o de <b>corretor de locação</b>, ${esc(semGer(categorias[5]))}; o de <b>captador de locação</b>, ${esc(semGer(categorias[6]))}.</p>
      <p><b>Categorias 5 a 8 contam a casa inteira.</b> O corte "só vale negócio da sua unidade", que existe no pódio mensal, não se aplica num prêmio da casa — ele apagaria negócio de verdade lançado no fechamento de outra unidade. Se fosse aplicado, o <b>captador de venda</b> mudaria de dono: ${esc(soUnidade8)}.</p>
      <p><b>Pódio mês a mês.</b> Esse sim é por unidade, e segue o CPD à risca: só corretor lotado na unidade, só quem tem cadastro, três maiores por valor e o captador pelo <b>número</b> de negócios.</p>
      <p><b>Valor da venda.</b> Onde a unidade informou só a comissão, o valor do imóvel foi reconstruído por comissão ÷ 6% — regra do Sr. Maciel. Em venda fechada a 4% isso infla aquela linha.</p>
      <p><b>⚠ Satélite, novembro.</b> Quatro vendas daquele mês (ref 62969, três linhas, e ref 66677) foram fechadas a <b>4%</b> e o BI calculou o valor do imóvel a 6% — a pendência que está na sua mesa desde 02/12. Com o valor do papel, o <b>Eder Ribeiro</b> sobe para 2º lugar naquele mês, na frente do Anderson Olimpio. É o único mês de cota em que o pódio depende dessa decisão.</p>
      <p><b>Nomes.</b> Escritos como estão no Kurole, só com a caixa arrumada. Satélite aparece como Andrômeda e Esplanada como São João em planilhas antigas.</p>
     </div>`, 10));

  const html = `<!doctype html><html lang="pt-BR"><head><meta charset="utf-8">
<title>Premiação ${ANO - 1}/${ANO} — Maciel</title>
<style>
  @page { size: 1280px 720px; margin: 0; }
  * { box-sizing: border-box; }
  body { margin: 0; font-family: "Segoe UI", system-ui, -apple-system, Arial, sans-serif;
         color: #363335; background: #fff; -webkit-print-color-adjust: exact; print-color-adjust: exact; }
  .slide { width: 1280px; height: 720px; padding: 44px 56px 0; page-break-after: always;
           position: relative; display: flex; flex-direction: column; overflow: hidden; }
  .slide:last-child { page-break-after: auto; }
  header { display: flex; justify-content: space-between; align-items: flex-start;
           border-bottom: 3px solid #EC3037; padding-bottom: 14px; margin-bottom: 20px; }
  h2 { font-size: 34px; margin: 0; font-weight: 700; letter-spacing: -.5px; }
  .sub { margin: 6px 0 0; font-size: 15px; color: #6b6568; }
  .marca { height: 42px; }
  .corpo { flex: 1; min-height: 0; display: flex; flex-direction: column; justify-content: center; }
  footer { display: flex; justify-content: space-between; align-items: center;
           font-size: 12px; color: #9b9598; padding: 10px 0 14px; letter-spacing: .4px; }
  .capa { justify-content: center; align-items: center; text-align: center;
          background: linear-gradient(160deg, #fff 0%, #fff 55%, #fdf2f2 100%); }
  .marca-grande { width: 320px; margin-bottom: 30px; }
  .capa h1 { font-size: 68px; margin: 0; letter-spacing: 8px; color: #EC3037; font-weight: 800; }
  .capa .mes { font-size: 21px; color: #6b6568; margin: 10px 0 38px; }
  .capa-numeros { display: flex; gap: 18px; }
  .confid { margin-top: 36px; font-size: 12.5px; color: #9b9598; letter-spacing: 1.2px;
            text-transform: uppercase; }
  .cartoes { display: flex; gap: 12px; margin-bottom: 16px; }
  .cartao { background: #faf8f8; border: 1px solid #ebe6e7; border-left: 4px solid #EC3037;
            border-radius: 7px; padding: 14px 20px; min-width: 190px; text-align: left; }
  .cartao.mini { min-width: 0; flex: 1; padding: 9px 14px; }
  .cartao .rot { display: block; font-size: 11.5px; text-transform: uppercase;
                 letter-spacing: 1px; color: #8b8588; margin-bottom: 5px; }
  .cartao strong { display: block; font-size: 26px; font-weight: 700; letter-spacing: -.5px; }
  .cartao.mini strong { font-size: 21px; }
  .cartao .obs { display: block; font-size: 11.5px; color: #8b8588; margin-top: 3px; }
  h3 { font-size: 13px; text-transform: uppercase; letter-spacing: 1.4px;
       color: #8b8588; margin: 0 0 10px; font-weight: 700; }
  table { width: 100%; border-collapse: collapse; font-size: 13.5px; }
  th { text-align: left; font-size: 10.5px; text-transform: uppercase; letter-spacing: .9px;
       color: #8b8588; font-weight: 700; padding: 0 8px 7px; border-bottom: 1.5px solid #ddd7d8; }
  td { padding: 5.5px 8px; border-bottom: 1px solid #f0ebec; }
  th.r, td.r { text-align: right; } th.c, td.c { text-align: center; }
  tbody tr:last-child td { border-bottom: none; }
  tr.primeiro td { background: #fdf4f4; }
  .peq { font-size: 11px; color: #9b9598; }
  .nq { white-space: nowrap; }
  .barra { display: inline-block; width: 60px; height: 6px; background: #f0ebec;
           border-radius: 3px; vertical-align: middle; overflow: hidden; }
  .barra i { display: block; height: 100%; background: #EC3037; border-radius: 3px; }
  .duas-iguais { display: grid; grid-template-columns: 1fr 1fr; gap: 38px; }
  .duas-linhas { display: grid; grid-template-rows: 1fr 1fr; gap: 20px; }
  .podio { display: grid; grid-template-columns: 1.15fr 1fr 1fr; gap: 14px; }
  .lugar { border: 1px solid #ebe6e7; border-radius: 8px; padding: 11px 16px 13px;
           background: #fbf9f9; position: relative; }
  .lugar.l1 { background: #fdf0f0; border-color: #f3c9cb; }
  .lugar .pos { display: inline-block; font-size: 12px; font-weight: 800; color: #EC3037;
                letter-spacing: 1px; margin-bottom: 4px; }
  .lugar.l2 .pos, .lugar.l3 .pos { color: #a8a2a4; }
  .quem { display: block; font-size: 19px; font-weight: 700; letter-spacing: -.3px; line-height: 1.15;
          white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  .lugar.l1 .quem { font-size: 22px; }
  .marca-valor { display: block; font-size: 17px; font-weight: 700; color: #EC3037; margin-top: 5px; }
  .apoio { display: block; font-size: 12px; color: #8b8588; margin-top: 2px; }
  .tag { font-size: 9.5px; color: #b08900; background: #fdf6e3; border-radius: 3px;
         padding: 1px 5px; letter-spacing: .4px; text-transform: uppercase; vertical-align: middle; }
  .logo-atras { font-size: 11.5px; color: #8b8588; margin: 7px 0 0; }
  .logo-atras b { color: #363335; }
  .indice { display: grid; grid-template-columns: 1fr 1fr; gap: 10px 32px; }
  .indice .item { display: grid; grid-template-columns: 30px 1fr auto; align-items: center;
                  gap: 10px; border-bottom: 1px solid #f0ebec; padding: 9px 0; }
  .indice .n { font-size: 19px; font-weight: 800; color: #EC3037; text-align: center; }
  .indice b { display: block; font-size: 15px; }
  .indice .crit { display: block; font-size: 11.5px; color: #8b8588; }
  .indice .campeao { font-size: 13.5px; font-weight: 700; color: #363335; max-width: 190px;
                     white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  .nota { font-size: 12px; color: #8b8588; margin: 14px 0 0; line-height: 1.5; }
  .notas p { font-size: 13.5px; line-height: 1.5; margin: 0 0 9px; max-width: 1130px; }
  .notas b { color: #363335; }
</style></head><body>
${slides.join("\n")}
</body></html>`;

  fs.writeFileSync(SAIDA, html, "utf-8");
  console.log(`gravado: ${SAIDA} · ${slides.length} páginas`);
  for (const c of categorias) {
    console.log(`  ${c.n}. ${c.titulo} (${c.criterio})`);
    c.linhas.slice(0, 3).forEach((x, i) => console.log(`     ${medalha[i]} ${x.nome} — ${c.campo === "valor" ? brl(x.valor) : numM(x.neg)}${x.gerente ? " [gerente]" : ""}`));
  }
  console.log(`  cotas batidas: ${bateu.length} (venda ${bV.length}, locação ${bL.length})`);
})().catch(e => { console.error("ERRO:", e.message); process.exit(1); });
