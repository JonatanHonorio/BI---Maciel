#!/usr/bin/env node
/**
 * PLANILHAS DO ÉDER (gerente de vendas do Satélite) GERADAS PELO BI.
 *
 * O Éder mantém dois controles manuais em Excel:
 *   1. "FECHAMENTO ANDROMEDA ANUAL" — um bloco por mês, uma linha por pessoa
 *      do rateio, com REF / ENDEREÇO / LEVANTAMENTO / % / FECHAMENTO / % /
 *      COMISSÃO / VALOR, subtotal mensal e um rodapé anual.
 *   2. "RANKING ANUAL CORRETORES" — corretor × mês, em duas visões
 *      (quem fechou e quem levantou), com total, comissão e pódio.
 *
 * Este script reproduz os dois a partir das tabelas `fechamento_*` do BI.
 *
 * ⚠️ VALOR = COMISSÃO ÷ 6%. É a regra do Sr. Maciel, não é defeito — é a
 *    mesma conta que o Éder faz na planilha dele e a que o BI já usa.
 *
 * ⚠️ RATEIO COM MAIS DE UMA PESSOA NO MESMO PAPEL: no ranking o valor do
 *    negócio é dividido em partes iguais entre elas (mesma convenção do
 *    /ranking do BI: parceria conta por cabeça, não pelo % do rateio). Assim
 *    a soma da coluna de um mês bate com o total vendido no mês. Na planilha
 *    de fechamento, igual ao Éder, o valor aparece só na primeira linha do
 *    negócio.
 *
 * Negócio cancelado (`fechamento_negocios.cancelado`) fica de fora dos dois.
 *
 * Uso:
 *   node scripts/fechamento-eder-excel.js
 *   node scripts/fechamento-eder-excel.js --unidade "Satélite" --de 2025-12 --ate 2026-11
 *   node scripts/fechamento-eder-excel.js --out "C:\\caminho\\da\\pasta"
 */
require("dotenv").config({ path: ".env.local", quiet: true });
const fs = require("fs");
const path = require("path");
const ExcelJS = require("exceljs");
const { Pool } = require("pg");

// ------------------------------------------------------------------ args
function arg(nome, padrao) {
  const i = process.argv.indexOf("--" + nome);
  return i > -1 && process.argv[i + 1] ? process.argv[i + 1] : padrao;
}
const UNIDADE = arg("unidade", "Satélite");
const DE = arg("de", "2025-12");
const ATE = arg("ate", "2026-11");
const OUT = arg("out", path.join(process.env.USERPROFILE || process.env.HOME, "Downloads", "Eder"));

if (!/^\d{4}-\d{2}$/.test(DE) || !/^\d{4}-\d{2}$/.test(ATE)) {
  console.error("--de e --ate no formato AAAA-MM");
  process.exit(1);
}

const pool = new Pool({ connectionString: process.env.DATABASE_URL, max: 1, keepAlive: true });
const q = async (s, p) => {
  for (let i = 0; i < 8; i++) {
    try { return await pool.query(s, p); }
    catch (e) { if (i === 7) throw e; await new Promise((r) => setTimeout(r, 2500)); }
  }
};

const MESES = ["JANEIRO", "FEVEREIRO", "MARÇO", "ABRIL", "MAIO", "JUNHO",
  "JULHO", "AGOSTO", "SETEMBRO", "OUTUBRO", "NOVEMBRO", "DEZEMBRO"];
const rotulo = (comp) => MESES[Number(comp.slice(5, 7)) - 1] + " DE " + comp.slice(0, 4);

// paleta
const TINTA = "FF1B1714", VINHO = "FFC62020", CREME = "FFF6F2EE", ZEBRA = "FFFBF9F7";
const borda = { style: "thin", color: { argb: "FFD8D0C4" } };
const TODAS = { top: borda, left: borda, bottom: borda, right: borda };
const MOEDA = '#,##0.00';

function cab(ws, linha, textos, larguras) {
  const r = ws.getRow(linha);
  textos.forEach((t, i) => {
    const c = r.getCell(i + 1);
    c.value = t;
    c.font = { name: "Calibri", size: 10, bold: true, color: { argb: "FFFFFFFF" } };
    c.fill = { type: "pattern", pattern: "solid", fgColor: { argb: TINTA } };
    c.alignment = { vertical: "middle", horizontal: i >= larguras.alinhaDireitaA ? "right" : "left" };
    c.border = TODAS;
  });
  r.height = 20;
}

// ------------------------------------------------------------------ dados
async function carregar() {
  const negs = await q(
    `SELECT to_char(p.competencia,'YYYY-MM') AS comp, p.status,
            n.id, n.ref, n.contrato, n.endereco, n.data_contrato,
            n.valor::float8 AS valor, n.comissao::float8 AS comissao
       FROM fechamento_periodos p
       JOIN fechamento_negocios n ON n.periodo_id = p.id
      WHERE p.unidade = $1 AND p.tipo = 'venda'
        AND p.competencia BETWEEN ($2||'-01')::date AND ($3||'-01')::date
        AND NOT n.cancelado
      ORDER BY p.competencia, n.data_contrato NULLS LAST, n.id`,
    [UNIDADE, DE, ATE]
  );

  const rat = await q(
    `SELECT fc.negocio_id, fc.papel, fc.percentual::float8 AS pct,
            COALESCE(NULLIF(TRIM(c.nome_comercial),''), NULLIF(TRIM(c.nome),''),
                     NULLIF(TRIM(fc.nome_livre),''),
                     INITCAP(REPLACE(SPLIT_PART(c.email,'@',1),'.',' '))) AS nome
       FROM fechamento_periodos p
       JOIN fechamento_negocios n ON n.periodo_id = p.id
       JOIN fechamento_negocio_corretores fc ON fc.negocio_id = n.id
       LEFT JOIN corretores c ON c.id = fc.corretor_id
      WHERE p.unidade = $1 AND p.tipo = 'venda'
        AND p.competencia BETWEEN ($2||'-01')::date AND ($3||'-01')::date
        AND NOT n.cancelado
      ORDER BY fc.negocio_id, fc.id`,
    [UNIDADE, DE, ATE]
  );

  const porNeg = new Map();
  for (const n of negs.rows) {
    porNeg.set(n.id, { ...n, levantamento: [], fechamento: [], gerencia: 0, diretoria: 0 });
  }
  for (const x of rat.rows) {
    const n = porNeg.get(x.negocio_id);
    if (!n) continue;
    if (x.papel === "levantamento" || x.papel === "fechamento") {
      n[x.papel].push({ nome: x.nome || "(sem nome)", pct: x.pct });
    } else if (x.papel === "gerencia") {
      n.gerencia += n.comissao * (x.pct || 0);
    } else if (x.papel.startsWith("diretoria")) {
      n.diretoria += n.comissao * (x.pct || 0);
    }
  }

  // competências na ordem, inclusive as vazias
  const comps = [];
  let [a, m] = DE.split("-").map(Number);
  const [fa, fm] = ATE.split("-").map(Number);
  while (a < fa || (a === fa && m <= fm)) {
    comps.push(String(a) + "-" + String(m).padStart(2, "0"));
    m++; if (m > 12) { m = 1; a++; }
  }
  return { negocios: [...porNeg.values()], comps, status: new Map(negs.rows.map((r) => [r.comp, r.status])) };
}

// ------------------------------------------------- planilha 1: fechamento
async function planilhaFechamento({ negocios, comps, status }) {
  const wb = new ExcelJS.Workbook();
  wb.creator = "BI Maciel";
  const ws = wb.addWorksheet(UNIDADE.toUpperCase(), {
    views: [{ state: "frozen", ySplit: 5 }],
    pageSetup: { orientation: "landscape", fitToPage: true, fitToWidth: 1, fitToHeight: 0, paperSize: 9 },
  });
  ws.columns = [
    { width: 10 }, { width: 46 }, { width: 26 }, { width: 7 },
    { width: 26 }, { width: 7 }, { width: 14 }, { width: 16 },
  ];

  let L = 1;
  ws.mergeCells(L, 1, L, 8);
  const t = ws.getCell(L, 1);
  t.value = "FECHAMENTO DE VENDAS " + UNIDADE.toUpperCase() + " — " + rotulo(DE) + " A " + rotulo(ATE);
  t.font = { name: "Calibri", size: 14, bold: true, color: { argb: "FFFFFFFF" } };
  t.fill = { type: "pattern", pattern: "solid", fgColor: { argb: TINTA } };
  t.alignment = { vertical: "middle", horizontal: "center" };
  ws.getRow(L).height = 26;
  L++;
  ws.mergeCells(L, 1, L, 8);
  const sub = ws.getCell(L, 1);
  sub.value = "Gerado pelo BI Maciel em " + new Date().toLocaleDateString("pt-BR") +
    "  ·  VALOR = COMISSÃO ÷ 6%  ·  negócios cancelados excluídos";
  sub.font = { name: "Calibri", size: 9, italic: true, color: { argb: "FF6B6258" } };
  sub.alignment = { horizontal: "center" };
  L += 2;

  cab(ws, L, ["REF.", "ENDEREÇO", "LEVANTAMENTO", "%", "FECHAMENTO", "%", "COMISSÃO", "VALOR"],
    { alinhaDireitaA: 6 });
  L++;

  let totV = 0, totC = 0, totImov = 0, totGer = 0, totDir = 0;

  for (const comp of comps) {
    const doMes = negocios.filter((n) => n.comp === comp);

    ws.mergeCells(L, 1, L, 8);
    const h = ws.getCell(L, 1);
    const st = status.get(comp);
    h.value = rotulo(comp) + (st === "aberto" ? "   (período ainda ABERTO no BI)" : "");
    h.font = { name: "Calibri", size: 11, bold: true, color: { argb: VINHO } };
    h.fill = { type: "pattern", pattern: "solid", fgColor: { argb: CREME } };
    h.alignment = { vertical: "middle" };
    ws.getRow(L).height = 19;
    L++;

    let mV = 0, mC = 0;
    doMes.forEach((n, idx) => {
      const linhas = Math.max(1, n.levantamento.length, n.fechamento.length);
      for (let i = 0; i < linhas; i++) {
        const lev = n.levantamento[i], fec = n.fechamento[i];
        const r = ws.getRow(L);
        r.getCell(1).value = i === 0 ? (n.ref || "") : "";
        r.getCell(2).value = i === 0 ? (n.endereco || "") : "";
        r.getCell(3).value = lev ? lev.nome : "";
        r.getCell(4).value = lev && lev.pct != null ? Math.round(lev.pct * 100) : "";
        r.getCell(5).value = fec ? fec.nome : "";
        r.getCell(6).value = fec && fec.pct != null ? Math.round(fec.pct * 100) : "";
        r.getCell(7).value = i === 0 ? n.comissao : null;
        r.getCell(8).value = i === 0 ? n.valor : null;
        for (let c = 1; c <= 8; c++) {
          const cel = r.getCell(c);
          cel.font = { name: "Calibri", size: 10 };
          cel.border = TODAS;
          if (idx % 2 === 1) cel.fill = { type: "pattern", pattern: "solid", fgColor: { argb: ZEBRA } };
          if (c >= 7) { cel.numFmt = MOEDA; cel.alignment = { horizontal: "right" }; }
          if (c === 4 || c === 6) cel.alignment = { horizontal: "center" };
        }
        L++;
      }
      mV += n.valor; mC += n.comissao;
      totGer += n.gerencia; totDir += n.diretoria;
    });
    totImov += doMes.length;

    const r = ws.getRow(L);
    r.getCell(2).value = doMes.length + (doMes.length === 1 ? " imóvel vendido" : " imóveis vendidos");
    r.getCell(7).value = mC;
    r.getCell(8).value = mV;
    for (let c = 1; c <= 8; c++) {
      const cel = r.getCell(c);
      cel.font = { name: "Calibri", size: 10, bold: true, color: { argb: "FFFFFFFF" } };
      cel.fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FF4A4038" } };
      cel.border = TODAS;
      if (c >= 7) { cel.numFmt = MOEDA; cel.alignment = { horizontal: "right" }; }
    }
    L++; L++;
    totV += mV; totC += mC;
  }

  // o Éder conta "imóveis vendidos"; o BI conta negócios. O mesmo imóvel pode
  // ter mais de um negócio no período (é o caso do Parque Floresta), então os
  // dois números saem na planilha para ninguém achar que um está errado.
  const refsDistintas = new Set(negocios.map((n) => String(n.ref || "").trim()).filter(Boolean)).size;
  const rodape = [
    ["VALOR TOTAL DE VENDAS NO PERÍODO", totV],
    ["ENTRADA COMISSÃO (6%)", totC],
    ["COMISSÃO GERÊNCIA", totGer],
    ["COMISSÃO DIRETORIA", totDir],
    ["NEGÓCIOS FECHADOS", totImov],
    ["IMÓVEIS DISTINTOS (por referência)", refsDistintas],
  ];
  for (const [rot, val] of rodape) {
    const r = ws.getRow(L);
    ws.mergeCells(L, 1, L, 6);
    r.getCell(1).value = rot;
    r.getCell(7).value = val;
    r.getCell(1).font = { name: "Calibri", size: 11, bold: true, color: { argb: "FFFFFFFF" } };
    r.getCell(7).font = { name: "Calibri", size: 11, bold: true, color: { argb: "FFE8C96A" } };
    r.getCell(7).numFmt = typeof val === "number" && Number.isInteger(val) && rot.startsWith("NEGÓCIOS") ? "0"
      : rot.startsWith("IMÓVEIS DISTINTOS") ? "0" : MOEDA;
    r.getCell(7).alignment = { horizontal: "right" };
    for (let c = 1; c <= 8; c++) {
      ws.getCell(L, c).fill = { type: "pattern", pattern: "solid", fgColor: { argb: TINTA } };
      ws.getCell(L, c).border = TODAS;
    }
    ws.getRow(L).height = 19;
    L++;
  }
  return wb;
}

// ---------------------------------------------------- planilha 2: ranking
function matriz(negocios, comps, papel) {
  // nome -> { comp -> valor }  (valor do negócio dividido entre quem divide o papel)
  const m = new Map();
  for (const n of negocios) {
    const gente = n[papel];
    if (!gente.length) continue;
    const fatia = n.valor / gente.length;
    for (const p of gente) {
      if (!m.has(p.nome)) m.set(p.nome, {});
      m.get(p.nome)[n.comp] = (m.get(p.nome)[n.comp] || 0) + fatia;
    }
  }
  const linhas = [...m.entries()].map(([nome, porMes]) => {
    const vals = comps.map((c) => porMes[c] || 0);
    return { nome, vals, total: vals.reduce((a, b) => a + b, 0) };
  });
  linhas.sort((a, b) => b.total - a.total);
  return linhas;
}

function abaRanking(wb, titulo, linhas, comps, pctPapel, nota) {
  const ws = wb.addWorksheet(titulo, {
    views: [{ state: "frozen", xSplit: 1, ySplit: 4 }],
    pageSetup: { orientation: "landscape", fitToPage: true, fitToWidth: 1, fitToHeight: 0, paperSize: 9 },
  });
  ws.columns = [{ width: 28 }, ...comps.map(() => ({ width: 14 })),
    { width: 16 }, { width: 14 }, { width: 14 }];

  let L = 1;
  const nCols = 1 + comps.length + 3;
  ws.mergeCells(L, 1, L, nCols);
  const t = ws.getCell(L, 1);
  t.value = titulo + " — " + UNIDADE.toUpperCase() + " · " + rotulo(DE) + " A " + rotulo(ATE);
  t.font = { name: "Calibri", size: 13, bold: true, color: { argb: "FFFFFFFF" } };
  t.fill = { type: "pattern", pattern: "solid", fgColor: { argb: TINTA } };
  t.alignment = { horizontal: "center", vertical: "middle" };
  ws.getRow(L).height = 24;
  L++;
  ws.mergeCells(L, 1, L, nCols);
  const s = ws.getCell(L, 1);
  s.value = nota;
  s.font = { name: "Calibri", size: 9, italic: true, color: { argb: "FF6B6258" } };
  s.alignment = { horizontal: "center" };
  L += 2;

  const heads = ["CORRETOR", ...comps.map((c) => MESES[Number(c.slice(5, 7)) - 1].slice(0, 3) + "/" + c.slice(2, 4)),
    "TOTAL DE VENDAS", "COMISSÃO 6%", "PARTE " + Math.round(pctPapel * 100) + "%"];
  cab(ws, L, heads, { alinhaDireitaA: 1 });
  L++;

  const somaMes = comps.map(() => 0);
  linhas.forEach((ln, i) => {
    const r = ws.getRow(L);
    r.getCell(1).value = ln.nome;
    ln.vals.forEach((v, j) => { r.getCell(2 + j).value = v || null; somaMes[j] += v; });
    r.getCell(2 + comps.length).value = ln.total;
    r.getCell(3 + comps.length).value = ln.total * 0.06;
    r.getCell(4 + comps.length).value = ln.total * 0.06 * pctPapel;
    for (let c = 1; c <= nCols; c++) {
      const cel = r.getCell(c);
      cel.font = { name: "Calibri", size: 10, bold: c > 1 + comps.length };
      cel.border = TODAS;
      if (i % 2 === 1) cel.fill = { type: "pattern", pattern: "solid", fgColor: { argb: ZEBRA } };
      if (c > 1) { cel.numFmt = MOEDA; cel.alignment = { horizontal: "right" }; }
    }
    L++;
  });

  const r = ws.getRow(L);
  r.getCell(1).value = "TOTAL";
  somaMes.forEach((v, j) => { r.getCell(2 + j).value = v || null; });
  const geral = somaMes.reduce((a, b) => a + b, 0);
  r.getCell(2 + comps.length).value = geral;
  r.getCell(3 + comps.length).value = geral * 0.06;
  r.getCell(4 + comps.length).value = geral * 0.06 * pctPapel;
  for (let c = 1; c <= nCols; c++) {
    const cel = r.getCell(c);
    cel.font = { name: "Calibri", size: 10, bold: true, color: { argb: "FFFFFFFF" } };
    cel.fill = { type: "pattern", pattern: "solid", fgColor: { argb: TINTA } };
    cel.border = TODAS;
    if (c > 1) { cel.numFmt = MOEDA; cel.alignment = { horizontal: "right" }; }
  }
  L += 2;

  ws.getCell(L, 1).value = "PÓDIO";
  ws.getCell(L, 1).font = { name: "Calibri", size: 11, bold: true, color: { argb: VINHO } };
  L++;
  linhas.forEach((ln, i) => {
    const rr = ws.getRow(L);
    rr.getCell(1).value = (i + 1) + "º";
    rr.getCell(2).value = ln.nome;
    rr.getCell(3).value = ln.total;
    rr.getCell(1).font = { name: "Calibri", size: 10, bold: true, color: { argb: i < 3 ? VINHO : "FF5C5349" } };
    rr.getCell(2).font = { name: "Calibri", size: 10, bold: i < 3 };
    rr.getCell(3).font = { name: "Calibri", size: 10, bold: i < 3 };
    rr.getCell(3).numFmt = MOEDA;
    L++;
  });
  return ws;
}

async function planilhaRanking(dados) {
  const wb = new ExcelJS.Workbook();
  wb.creator = "BI Maciel";
  const nota = "Gerado pelo BI Maciel em " + new Date().toLocaleDateString("pt-BR") +
    "  ·  VALOR = COMISSÃO ÷ 6%  ·  negócio com duas pessoas no mesmo papel entra dividido em partes iguais";
  abaRanking(wb, "RANKING FECHAMENTO", matriz(dados.negocios, dados.comps, "fechamento"), dados.comps, 0.30, nota);
  abaRanking(wb, "LEVANTAMENTO", matriz(dados.negocios, dados.comps, "levantamento"), dados.comps, 0.10, nota);
  return wb;
}

// ------------------------------------------------------------------ main
(async () => {
  const dados = await carregar();
  fs.mkdirSync(OUT, { recursive: true });
  const ano = ATE.slice(0, 4);
  const base = UNIDADE.toUpperCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "");

  const f1 = path.join(OUT, `FECHAMENTO ${base} ${ano} - BI.xlsx`);
  await (await planilhaFechamento(dados)).xlsx.writeFile(f1);
  console.log("gravado:", f1);

  const f2 = path.join(OUT, `RANKING ANUAL CORRETORES ${base} ${ano} - BI.xlsx`);
  await (await planilhaRanking(dados)).xlsx.writeFile(f2);
  console.log("gravado:", f2);

  const tv = dados.negocios.reduce((a, n) => a + n.valor, 0);
  const tc = dados.negocios.reduce((a, n) => a + n.comissao, 0);
  console.log(`\n${dados.negocios.length} negócios · R$ ${tv.toLocaleString("pt-BR", { minimumFractionDigits: 2 })} vendidos · R$ ${tc.toLocaleString("pt-BR", { minimumFractionDigits: 2 })} de comissão`);
  await pool.end();
})().catch((e) => { console.error(e); process.exit(1); });
