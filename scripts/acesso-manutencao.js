#!/usr/bin/env node
/**
 * ACESSO À ABA DE MANUTENÇÃO (27/11/2026).
 *
 * Duas coisas distintas, e o script faz as duas:
 *
 * 1. Liga a permissão avulsa `usuarios_bi.manutencao` para quem OPERA o setor
 *    — hoje a Erika e a Lucélia. Elas são `gerente_adm`, papel que outras
 *    cinco adms também têm e que NÃO devem enxergar o setor; por isso a
 *    permissão é por pessoa, e não pelo papel.
 *
 * 2. Cadastra o PRESTADOR que executa, com o papel `manutencao`: ele só abre
 *    a aba de Manutenção e, lá dentro, só vê as OS atribuídas a ele. Pode
 *    usar e-mail pessoal — não precisa ser funcionário da Maciel.
 *
 * 3. Cadastra AUXILIAR do administrativo, com `manutencao_adm`: vê a aba de
 *    Manutenção inteira (abre OS, agenda, recebe) e NADA além dela.
 *
 * A diretoria (Jonatan, Tatiane, Pietra) já entra pelo papel `admin`, sem
 * precisar de nada aqui. ⚠️ A Suzana (adm@mtorre.com.br) também é admin e
 * portanto enxerga o setor — se não puder, o caminho é tirar o admin dela,
 * não mexer nesta permissão.
 *
 * Sem --aplicar é simulação.
 *
 * Uso:
 *   node scripts/acesso-manutencao.js
 *   node scripts/acesso-manutencao.js --aplicar
 *   node scripts/acesso-manutencao.js --funcionario "Nome do Faz-Tudo" email@dominio.com --aplicar
 */
require("dotenv").config({ path: ".env.local", quiet: true });
const { Pool } = require("pg");

const pool = new Pool({ connectionString: process.env.DATABASE_URL, max: 1, keepAlive: true });
const q = async (s, p) => {
  for (let i = 0; i < 8; i++) {
    try { return await pool.query(s, p); }
    catch (e) { if (i === 7) throw e; await new Promise((r) => setTimeout(r, 2500)); }
  }
};

const APLICAR = process.argv.includes("--aplicar");

// Quem opera o setor. E-mail é a chave — nome muda, e-mail não.
const OPERADORES = [
  "admandromeda@imobiliariamaciel.com.br",   // Erika
  "adm1.andromeda@imobiliariamaciel.com.br", // Lucelia
];

/** `--funcionario` vira papel `manutencao`; `--auxiliar`, `manutencao_adm`. */
function pessoaDosArgs() {
  const mapa = [["--funcionario", "manutencao"], ["--auxiliar", "manutencao_adm"]];
  for (const [flag, role] of mapa) {
    const i = process.argv.indexOf(flag);
    if (i === -1) continue;
    const nome = process.argv[i + 1];
    const email = process.argv[i + 2];
    if (!nome || !email || !email.includes("@")) {
      console.error(`uso: ${flag} "Nome Completo" email@dominio.com`);
      process.exit(1);
    }
    return { nome, email: email.toLowerCase(), role };
  }
  return null;
}

(async () => {
  console.log(APLICAR ? "== APLICANDO ==\n" : "== SIMULAÇÃO (use --aplicar) ==\n");

  // 1. permissão das operadoras
  for (const email of OPERADORES) {
    const [u] = (await q(`SELECT id, nome, role, manutencao FROM usuarios_bi WHERE lower(email) = $1`, [email])).rows;
    if (!u) { console.log(`  ⚠ não achei ${email} — pulando`); continue; }
    if (u.manutencao) { console.log(`  = ${u.nome} já tem acesso`); continue; }
    if (APLICAR) await q(`UPDATE usuarios_bi SET manutencao = true WHERE id = $1`, [u.id]);
    console.log(`  ${APLICAR ? "✓" : "→"} ${u.nome} (${u.role}) ganha a aba de Manutenção`);
  }

  // 2. prestador que executa, ou auxiliar do administrativo que abre a OS
  const f = pessoaDosArgs();
  if (!f) {
    console.log("\n  (ninguém informado — use --funcionario ou --auxiliar \"Nome\" email@dominio.com)");
  } else {
    const [existe] = (await q(`SELECT id, nome, role FROM usuarios_bi WHERE lower(email) = $1`, [f.email])).rows;
    if (existe) {
      /*
       * ⚠️ O e-mail é o login e é ÚNICO: duas pessoas com o mesmo e-mail não
       * podem ter contas separadas. E o histórico da OS guarda quem fez cada
       * passo — numa conta compartilhada as duas viram a mesma pessoa. Por
       * isso aqui só avisa, nunca renomeia por cima de quem já existe.
       */
      console.log(`  ⚠ ${f.email} JÁ EXISTE (${existe.nome}, papel ${existe.role})`);
      console.log(`     "${f.nome}" NÃO foi criada — e-mail é o login e não pode repetir.`);
    } else {
      if (APLICAR) {
        /*
         * Entra SEM senha (senha_hash nulo). Quem define a senha é a própria
         * pessoa, pelo link de "esqueci minha senha" — nunca uma senha
         * provisória combinada por fora, que acaba virando a senha definitiva
         * e circulando no WhatsApp.
         */
        await q(
          `INSERT INTO usuarios_bi (email, nome, role, unidade, tipo, marketing, ativo)
           VALUES ($1, $2, $3, NULL, NULL, false, true)`,
          [f.email, f.nome, f.role]
        );
      }
      console.log(`  ${APLICAR ? "✓" : "→"} cria ${f.nome} <${f.email}> com papel '${f.role}'`);
      console.log(`     depois: node scripts/link-definir-senha.js ${f.email} --aplicar`);
    }
  }

  console.log("\nQuem enxerga a aba hoje:");
  const r = await q(
    `SELECT nome, email, role, manutencao FROM usuarios_bi
      WHERE ativo AND (role IN ('admin','manutencao','manutencao_adm') OR manutencao = true)
      ORDER BY role, nome`
  );
  for (const u of r.rows) {
    const via = u.role === "admin" ? "admin"
      : u.role === "manutencao" ? "prestador (executa)"
      : u.role === "manutencao_adm" ? "auxiliar (abre OS)"
      : "permissão avulsa";
    console.log(`  ${u.nome.padEnd(20)} ${via.padEnd(16)} ${u.email}`);
  }

  await pool.end();
})().catch((e) => { console.error(e); process.exit(1); });
