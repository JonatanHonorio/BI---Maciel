#!/usr/bin/env node
/**
 * DEVOLVE UM CARD ARQUIVADO AO QUADRO DE CONTRATOS.
 *
 * Arquivar era um clique sem confirmação, e a tela não tem (ainda) a visão de
 * arquivados — a API aceita `?arquivados=1`, mas a página nunca usa. Resultado:
 * card arquivado por engano some para o setor, sem caminho de volta pela
 * interface. Foi o que aconteceu com o CT 537 em 25/11/2026.
 *
 * A confirmação na tela entrou no mesmo dia; este script é para os casos que
 * já aconteceram e para quando faltar a tela de arquivados.
 *
 * O arquivamento NÃO é registrado em `contrato_eventos` (que guarda só
 * mudança de fase, de -> para), então não há o que reverter lá: o card volta
 * exatamente na fase em que estava.
 *
 * Uso:
 *   node scripts/desarquivar-contrato.js <id-do-card> [--aplicar] [--por <id-usuario>]
 *
 * Sem --aplicar só mostra o que faria. `--por` grava quem pediu em
 * `atualizado_por` (padrão 1, Jonatan): o arquivamento foi ação de uma pessoa
 * e a volta também precisa ter dono no registro.
 */
require("dotenv").config({ path: ".env.local", quiet: true });
const { Pool } = require("pg");

const ID = Number(process.argv[2]);
const APLICAR = process.argv.includes("--aplicar");
const iPor = process.argv.indexOf("--por");
const POR = iPor > -1 && process.argv[iPor + 1] ? Number(process.argv[iPor + 1]) : 1;
if (!Number.isInteger(ID)) {
  console.error("uso: node scripts/desarquivar-contrato.js <id-do-card> [--aplicar] [--por <id-usuario>]");
  process.exit(1);
}

const pool = new Pool({ connectionString: process.env.DATABASE_URL, max: 1, keepAlive: true });
const q = async (s, p) => {
  for (let i = 0; i < 8; i++) {
    try { return await pool.query(s, p); }
    catch (e) { if (i === 7) throw e; await new Promise(r => setTimeout(r, 2500)); }
  }
};

(async () => {
  const { rows } = await q(`
    SELECT c.id, c.ref, c.contrato, c.fase, c.arquivado, c.unidade, c.tipo, c.imovel_endereco,
           to_char(c.atualizado_em,'DD/MM/YYYY HH24:MI') AS quando, u.nome AS por
    FROM contratos c LEFT JOIN usuarios_bi u ON u.id = c.atualizado_por
    WHERE c.id = $1`, [ID]);
  if (!rows.length) { console.error(`card ${ID} não existe`); process.exit(1); }
  const c = rows[0];
  const nome = c.contrato ? `CT ${c.contrato}` : `card ${c.id}`;
  console.log(`${nome} · ref ${c.ref} · ${c.unidade}/${c.tipo} · fase ${c.fase}`);
  console.log(`  ${c.imovel_endereco || "(sem endereço)"}`);
  console.log(`  arquivado: ${c.arquivado} · última alteração ${c.quando} UTC por ${c.por || "?"}`);

  if (!c.arquivado) { console.log("\njá está no quadro — nada a fazer."); await pool.end(); return; }
  if (!APLICAR) { console.log("\n(simulação — rode com --aplicar)"); await pool.end(); return; }

  await q(`UPDATE contratos SET arquivado = false, atualizado_em = now(), atualizado_por = $2 WHERE id = $1`, [ID, POR]);
  const { rows: [depois] } = await q(`SELECT arquivado, fase FROM contratos WHERE id = $1`, [ID]);
  console.log(`\n✅ ${nome} voltou ao quadro na fase ${depois.fase} (arquivado = ${depois.arquivado}).`);
  await pool.end();
})().catch(e => { console.error("ERRO:", e.message); process.exit(1); });
