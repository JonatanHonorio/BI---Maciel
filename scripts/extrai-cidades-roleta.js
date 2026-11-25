#!/usr/bin/env node
/**
 * Tira do dump do KSI as tabelas que o import não traz e que decidem para
 * onde um lead vai: `cidades` (id -> nome) e `roleta_cidades` (quais cidades
 * entram no rodízio das unidades).
 *
 * `leads.cidades` guarda IDs, não nomes — sem esse de-para não dá para dizer
 * se um lead é de fora da área das unidades.
 *
 * Uso: node scripts/extrai-cidades-roleta.js <dump.sql.gz> <saida.json>
 */
const fs = require("fs");
const zlib = require("zlib");
const readline = require("readline");

const [, , dump, saida] = process.argv;
if (!dump || !saida) {
  console.error("Uso: node scripts/extrai-cidades-roleta.js <dump.sql.gz> <saida.json>");
  process.exit(1);
}

/** Quebra "(1,'a','b'),(2,'c','d')" em arrays, respeitando aspas e escapes. */
function tuplas(s) {
  const out = [];
  let i = 0;
  while (i < s.length) {
    while (i < s.length && s[i] !== "(") i++;
    if (i >= s.length) break;
    i++;
    const campos = [];
    let atual = "", aspas = false;
    while (i < s.length) {
      const c = s[i];
      if (aspas) {
        if (c === "\\") { atual += s[i + 1] === "'" ? "'" : c + s[i + 1]; i += 2; continue; }
        if (c === "'") { aspas = false; i++; continue; }
        atual += c; i++; continue;
      }
      if (c === "'") { aspas = true; i++; continue; }
      if (c === ",") { campos.push(atual.trim()); atual = ""; i++; continue; }
      if (c === ")") { campos.push(atual.trim()); i++; break; }
      atual += c; i++;
    }
    out.push(campos);
  }
  return out;
}

const ALVO = new Set(["cidades", "bairros", "zona", "roleta_cidades", "roleta_parametros", "roleta_bairros"]);
const dados = {};
for (const t of ALVO) dados[t] = [];

/*
 * O dump sai em LATIN1. Lido como UTF-8, cada acento vira U+FFFD e o nome se
 * perde de vez ("São José" -> "S�o Jos�") — não dá para consertar depois.
 * Lê como latin1 e converte na saída.
 */
const entrada = fs.createReadStream(dump).pipe(zlib.createGunzip());
entrada.setEncoding("latin1");
const rl = readline.createInterface({ input: entrada, crlfDelay: Infinity });

let lidas = 0;
rl.on("line", (linha) => {
  lidas++;
  if (!linha.startsWith("INSERT INTO ")) return;
  const m = linha.match(/^INSERT INTO `?([a-z_]+)`?/i);
  if (!m || !ALVO.has(m[1])) return;
  const vi = linha.indexOf(" VALUES ");
  if (vi < 0) return;
  dados[m[1]].push(...tuplas(linha.slice(vi + 8)));
});

rl.on("close", () => {
  const resumo = {};
  for (const t of ALVO) resumo[t] = dados[t].length;
  console.log(`linhas lidas: ${lidas}`);
  console.log("registros:", JSON.stringify(resumo));
  fs.writeFileSync(saida, JSON.stringify(dados), "utf-8");
  console.log(`-> ${saida}`);

  // amostra, para conferir a ordem das colunas antes de confiar nos índices
  for (const t of ALVO) {
    if (dados[t].length) console.log(`\n${t}[0]: ${JSON.stringify(dados[t][0])}`);
  }
});
