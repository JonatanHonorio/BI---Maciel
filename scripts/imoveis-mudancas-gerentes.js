#!/usr/bin/env node
/**
 * Relatório diário de "novas captações" e "imóveis que saíram de Disponível",
 * separado por unidade/tipo, para o e-mail de todos os gerentes (04/12/2026).
 *
 * Uso:
 *   node scripts/imoveis-mudancas-gerentes.js --desde 2026-12-03 --ate 2026-12-04
 *
 * Diferente da Lais, não depende de coleta nenhuma — os dois dados vêm só do
 * banco (mesma regra de scripts/produtividade-mes.js para captação; "saiu de
 * Disponível" vem de `imovel_eventos`, gravado pelo importador por diff
 * contra a foto do import anterior — ver `detectarSaidasDisponivel` em
 * import-ksi-fast.js).
 *
 * Pedido do Jonatan: TODOS os gerentes recebem isso todo dia, mesmo quem não
 * tem visita da Lais — por isso a rotina diária junta este e-mail com o das
 * visitas quando o gerente tem as duas coisas, e manda SÓ este quando não tem
 * visita (nunca um e-mail vazio "sem nada").
 */
require('dotenv').config({ path: '.env.local' });
const fs = require('fs');
const path = require('path');
const { Pool } = require('pg');
const pool = new Pool({ connectionString: process.env.DATABASE_URL });

const MAPA = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'src', 'lib', 'departamentos.json'), 'utf-8'));
const _CM = JSON.parse(fs.readFileSync(path.join(__dirname, 'correcoes_manuais.json'), 'utf-8'));
const UNIDADE_CORRETOR = _CM.unidade_por_corretor || {};

// Mesma lista de scripts/unidade_captacao.py / src/lib/unidade.ts — login da
// diretoria não conta como captação/saída de unidade nenhuma.
const IDS_DIRETORIA = [775, 279, 182, 272];

const args = process.argv.slice(2);
const opcao = (nome) => { const i = args.indexOf('--' + nome); return i >= 0 ? args[i + 1] : null; };
const DESDE = opcao('desde');
const ATE = opcao('ate');
if (!DESDE || !ATE) {
  console.error('Uso: node scripts/imoveis-mudancas-gerentes.js --desde AAAA-MM-DD --ate AAAA-MM-DD');
  process.exit(1);
}
// Filtro é [DESDE, ATE) — ATE exclusivo, mesma convenção do resto do BI.

/** "Locação Vista Verde" -> { unidade: "Vista Verde", vertical: "Locação" } */
function separarDepartamento(nome) {
  if (!nome) return null;
  const m = nome.match(/^(Gerente\s+)?(Loca[cç][aã]o|Vendas?)\s+(.+)$/i);
  if (!m) return null;
  const vertical = /loca/i.test(m[2]) ? 'Locação' : 'Vendas';
  return { unidade: m[3].trim(), vertical };
}

function unidadeDoCorretor(corretorId, depId) {
  const dep = depId != null ? MAPA.departamentos[String(depId)] : null;
  let sep = separarDepartamento(dep);
  if (sep && corretorId != null) {
    const uc = UNIDADE_CORRETOR[String(corretorId)];
    if (uc && sep.unidade === uc.de) sep = { ...sep, unidade: uc.para };
  }
  return sep; // null quando não casa com "Locação X"/"Vendas X" (ex: diretoria)
}

const fmtMoney = (v) => 'R$ ' + Number(v || 0).toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const ref = (operacao, codigo, imovelId) => operacao + ((codigo && codigo !== '0') ? codigo : String(imovelId));

const SQL_NOVAS_CAPTACOES = `
  WITH captacao_evento AS (
    SELECT DISTINCT ON (ic.imovel_id, ic.locacao_venda) ic.imovel_id, ic.locacao_venda, ic.corretor_id, ic.data
    FROM imovel_captadores ic
    WHERE ic.removido_em IS NULL
      AND ic.corretor_id != ALL($3::int[])
      AND ic.data >= $1 AND ic.data < $2
    ORDER BY ic.imovel_id, ic.locacao_venda, ic.percentual DESC NULLS LAST, ic.data DESC NULLS LAST
  )
  SELECT ce.imovel_id, ce.corretor_id, ce.locacao_venda AS operacao, ce.data AS data_evento,
    i.codigo, i.endereco, i.bairro, i.valor, i.valor_locacao,
    u.departamento_id AS dep_captador
  FROM captacao_evento ce
  JOIN imoveis i ON i.id = ce.imovel_id
  LEFT JOIN corretores u ON u.id = ce.corretor_id
  WHERE i.data_cadastro >= $1 AND i.data_cadastro < $2
  ORDER BY ce.data DESC`;

const SQL_SAIDAS_DISPONIVEL = `
  WITH captador_evento AS (
    SELECT DISTINCT ON (ic.imovel_id, ic.locacao_venda) ic.imovel_id, ic.locacao_venda, ic.corretor_id
    FROM imovel_captadores ic
    WHERE ic.removido_em IS NULL AND ic.corretor_id != ALL($3::int[])
    ORDER BY ic.imovel_id, ic.locacao_venda, ic.percentual DESC NULLS LAST, ic.data DESC NULLS LAST
  )
  SELECT ev.imovel_id, ev.operacao, ev.detectado_em AS data_evento,
    i.codigo, i.endereco, i.bairro, i.valor, i.valor_locacao,
    ce.corretor_id, u.departamento_id AS dep_captador
  FROM imovel_eventos ev
  JOIN imoveis i ON i.id = ev.imovel_id
  LEFT JOIN captador_evento ce ON ce.imovel_id = ev.imovel_id AND ce.locacao_venda = ev.operacao
  LEFT JOIN corretores u ON u.id = ce.corretor_id
  WHERE ev.tipo = 'saiu_disponivel'
    AND ev.detectado_em >= $1 AND ev.detectado_em < $2
  ORDER BY ev.detectado_em DESC`;

function paraItem(r) {
  return {
    ref: ref(r.operacao, r.codigo, r.imovel_id),
    endereco: [r.endereco, r.bairro].filter(Boolean).join(' - ') || '(sem endereço)',
    valor: Number(r.operacao === 'V' ? r.valor : r.valor_locacao) || 0,
    operacao: r.operacao === 'V' ? 'Venda' : 'Locação',
    corretor_id: r.corretor_id,
    dep_captador: r.dep_captador,
  };
}

/** Agrupa uma lista de itens (já com unidade/vertical resolvidos) em Map "Unidade|Vertical" -> itens[]. */
function agrupar(itens) {
  const grupos = new Map();
  const semUnidade = [];
  for (const it of itens) {
    const sep = unidadeDoCorretor(it.corretor_id, it.dep_captador);
    if (!sep) { semUnidade.push(it); continue; }
    const chave = `${sep.unidade}|${sep.vertical}`;
    if (!grupos.has(chave)) grupos.set(chave, []);
    grupos.get(chave).push(it);
  }
  return { grupos, semUnidade };
}

(async () => {
  const [capRaw, saiRaw] = await Promise.all([
    pool.query(SQL_NOVAS_CAPTACOES, [DESDE, ATE, IDS_DIRETORIA]),
    pool.query(SQL_SAIDAS_DISPONIVEL, [DESDE, ATE, IDS_DIRETORIA]),
  ]);

  const captacoes = capRaw.rows.map(paraItem);
  const saidas = saiRaw.rows.map(paraItem);

  const { grupos: gCap, semUnidade: semUnidadeCap } = agrupar(captacoes);
  const { grupos: gSai, semUnidade: semUnidadeSai } = agrupar(saidas);

  const todasChaves = new Set([...gCap.keys(), ...gSai.keys()]);

  console.log(`PERÍODO: ${DESDE} a ${ATE} (exclusivo) — novas captações: ${captacoes.length} · saíram de Disponível: ${saidas.length}\n`);
  console.log('='.repeat(64));

  for (const chave of [...todasChaves].sort()) {
    const [unidade, vertical] = chave.split('|');
    const cap = gCap.get(chave) || [];
    const sai = gSai.get(chave) || [];
    console.log(`\n### ${unidade.toUpperCase()} — ${vertical} — ${cap.length} captação(ões) nova(s), ${sai.length} saída(s) de Disponível\n`);
    if (cap.length) {
      console.log('  NOVAS CAPTAÇÕES:');
      for (const i of cap) console.log(`  • ${i.ref} — ${i.endereco} — ${fmtMoney(i.valor)}`);
    }
    if (sai.length) {
      console.log('  SAÍRAM DE DISPONÍVEL:');
      for (const i of sai) console.log(`  • ${i.ref} — ${i.endereco} — ${fmtMoney(i.valor)}`);
    }
  }

  // Daniela: consolidado só de Vendas, todas as unidades juntas.
  const capVendas = captacoes.filter((i) => i.operacao === 'Venda' && unidadeDoCorretor(i.corretor_id, i.dep_captador));
  const saiVendas = saidas.filter((i) => i.operacao === 'Venda' && unidadeDoCorretor(i.corretor_id, i.dep_captador));
  console.log(`\n${'='.repeat(64)}`);
  console.log(`\n### DANIELA (consolidado Vendas) — ${capVendas.length} captação(ões), ${saiVendas.length} saída(s)\n`);
  for (const i of capVendas) { const s = unidadeDoCorretor(i.corretor_id, i.dep_captador); console.log(`  • [CAPTAÇÃO] ${s.unidade} — ${i.ref} — ${i.endereco} — ${fmtMoney(i.valor)}`); }
  for (const i of saiVendas) { const s = unidadeDoCorretor(i.corretor_id, i.dep_captador); console.log(`  • [SAIU] ${s.unidade} — ${i.ref} — ${i.endereco} — ${fmtMoney(i.valor)}`); }

  // SEM UNIDADE (inclui captação/saída da Diretoria e corretor sem departamento mapeável).
  const semUnidade = [...semUnidadeCap.map((i) => ({ ...i, tipoEvento: 'CAPTAÇÃO' })), ...semUnidadeSai.map((i) => ({ ...i, tipoEvento: 'SAIU' }))];
  if (semUnidade.length) {
    console.log(`\n${'='.repeat(64)}`);
    console.log(`\n### SEM UNIDADE — ${semUnidade.length} item(ns)\n`);
    for (const i of semUnidade) console.log(`  • [${i.tipoEvento}] ${i.ref} — ${i.endereco} — ${fmtMoney(i.valor)}`);
  }

  console.log(`\n${'='.repeat(64)}`);
  console.log(`\n### ADMIN (Jonatan/Tatiane) — tudo — ${captacoes.length} captação(ões), ${saidas.length} saída(s)\n`);

  await pool.end();
})().catch((e) => { console.error('ERRO: ' + e.message); process.exit(1); });
