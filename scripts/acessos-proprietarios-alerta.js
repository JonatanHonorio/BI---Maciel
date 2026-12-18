#!/usr/bin/env node
/**
 * Aviso diário de SEGURANÇA: quem abriu o contato de muitos proprietários
 * num dia só (18/12/2026, pedido do Jonatan).
 *
 * Uso:
 *   node scripts/acessos-proprietarios-alerta.js                 # ontem
 *   node scripts/acessos-proprietarios-alerta.js --dia 2026-12-17
 *   node scripts/acessos-proprietarios-alerta.js --dia 2026-12-17 --limite 20
 *
 * Por que existe: contato de proprietário é dado sensível, a casa contrata
 * corretor o ano todo e o Kurole limita ~30 visualizações por pessoa por dia.
 * O limite sozinho não avisa ninguém — esta é a parte que avisa.
 *
 * TRÊS ARMADILHAS DO DADO, todas conferidas em 18/12/2026:
 *
 * 1. `proprietario_id` vem ZERADO em 82% das linhas (todo o caminho
 *    "KSI - Prop. List."). Contar proprietário por esse id dá quase sempre 1.
 *    A contagem que vale — e a que a tela do Kurole mostra — é IMÓVEL
 *    DISTINTO no dia.
 *
 * 2. São DUAS portas. "KSI - Prop. List." (a lista de proprietários) é onde
 *    o teto de 30 é aplicado; "KSI - Ctr. Loc." (a tela do contrato de
 *    locação) NÃO tem teto nenhum — em nov/dez duas pessoas do
 *    Administrativo fizeram 52 e 53 aberturas por ali num dia. Por isso o
 *    aviso separa os caminhos em vez de somar tudo num número só.
 *
 * 3. Mais de 20 num dia é RARO (0,7% dos dias-corretor), e dois dias
 *    seguidos é o sinal de verdade: aconteceu 11 vezes em 6 meses e meio.
 *    Por isso cada linha traz a reincidência dos últimos 30 dias.
 */
require('dotenv').config({ path: '.env.local' });
const fs = require('fs');
const path = require('path');
const { Pool } = require('pg');
const pool = new Pool({ connectionString: process.env.DATABASE_URL });

const MAPA = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'src', 'lib', 'departamentos.json'), 'utf-8'));

const args = process.argv.slice(2);
const opcao = (nome) => { const i = args.indexOf('--' + nome); return i >= 0 ? args[i + 1] : null; };
const LIMITE = Number(opcao('limite') || 20);
const TETO_KUROLE = 30;
const DIA = opcao('dia') || new Date(Date.now() - 24 * 3600 * 1000).toISOString().slice(0, 10);

const dataBR = (d) => d.split('-').reverse().join('/');
const refImovel = (lv, codigo, id) => (lv && lv.includes('L') && !lv.includes('V') ? 'L' : 'V') +
  ((codigo && String(codigo) !== '0') ? codigo : String(id));

async function q(sql, p) {
  for (let i = 0; i < 8; i++) {
    try { return await pool.query(sql, p); }
    catch (e) { if (i === 7) throw e; await new Promise((r) => setTimeout(r, 2500)); }
  }
}

/** Dias úteis seguidos: sexta -> segunda conta como seguida. */
function diasSeguidos(dias) {
  const ord = [...dias].sort();
  let melhor = 1, atual = 1;
  for (let i = 1; i < ord.length; i++) {
    const ant = new Date(ord[i - 1] + 'T00:00:00Z');
    const cur = new Date(ord[i] + 'T00:00:00Z');
    const dif = (cur - ant) / 86400000;
    const dow = ant.getUTCDay();
    const emenda = dif === 1 || (dow === 5 && dif <= 3) || (dow === 6 && dif === 2);
    atual = emenda ? atual + 1 : 1;
    if (atual > melhor) melhor = atual;
  }
  return melhor;
}

(async () => {
  // 1) o dia pedido, pessoa a pessoa
  const { rows: doDia } = await q(`
    SELECT a.corretor_id,
           COALESCE(NULLIF(TRIM(c.nome_comercial), ''), NULLIF(TRIM(c.nome), ''), 'id ' || a.corretor_id) AS nome,
           c.departamento_id, c.ativo, c.data_admissao::text AS data_admissao,
           COUNT(DISTINCT a.imovel_id)::int AS imoveis,
           COUNT(*)::int AS aberturas,
           COUNT(*) FILTER (WHERE a.origem = 'KSI - Prop. List.')::int AS via_lista,
           COUNT(*) FILTER (WHERE a.origem = 'KSI - Ctr. Loc.')::int  AS via_contrato,
           COUNT(*) FILTER (WHERE a.app)::int AS via_app,
           MIN(a.data)::text AS primeiro, MAX(a.data)::text AS ultimo,
           COUNT(DISTINCT a.ip)::int AS ips
    FROM acessos_proprietario a
    LEFT JOIN corretores c ON c.id = a.corretor_id
    WHERE a.data >= $1::date AND a.data < $1::date + 1
    GROUP BY a.corretor_id, c.nome_comercial, c.nome, c.departamento_id, c.ativo, c.data_admissao
    ORDER BY imoveis DESC`, [DIA]);

  const acima = doDia.filter((r) => r.imoveis > LIMITE);

  // 2) reincidencia: todos os dias acima do limite nos 30 dias ate o dia pedido
  const { rows: hist } = await q(`
    SELECT corretor_id, dia::text AS dia, imoveis FROM (
      SELECT a.corretor_id, a.data::date AS dia, COUNT(DISTINCT a.imovel_id)::int AS imoveis
      FROM acessos_proprietario a
      WHERE a.data >= $1::date - 29 AND a.data < $1::date + 1
      GROUP BY 1, 2
    ) t WHERE imoveis > $2`, [DIA, LIMITE]);

  const porPessoa = new Map();
  for (const h of hist) {
    if (!porPessoa.has(h.corretor_id)) porPessoa.set(h.corretor_id, []);
    porPessoa.get(h.corretor_id).push(h);
  }

  // 3) os imoveis abertos, para a conferencia
  const { rows: refs } = acima.length ? await q(`
    SELECT a.corretor_id, i.id, i.codigo, a.locacao_venda, i.cidade
    FROM (SELECT DISTINCT corretor_id, imovel_id, locacao_venda FROM acessos_proprietario
          WHERE data >= $1::date AND data < $1::date + 1 AND corretor_id = ANY($2::int[])) a
    JOIN imoveis i ON i.id = a.imovel_id
    ORDER BY a.corretor_id, i.id`, [DIA, acima.map((r) => r.corretor_id)]) : { rows: [] };

  const totalPessoas = doDia.length;
  const totalAberturas = doDia.reduce((s, r) => s + r.aberturas, 0);

  console.log(`\n=== ACESSO A CONTATO DE PROPRIETÁRIO — ${dataBR(DIA)} ===`);
  console.log(`${totalPessoas} pessoa(s) abriram ${totalAberturas} contato(s) no dia.`);
  console.log(`Alerta: mais de ${LIMITE} imóveis distintos por pessoa no dia.\n`);

  if (!acima.length) {
    console.log('Ninguém passou do limite. (nada a enviar)');
    await pool.end();
    return;
  }

  for (const r of acima) {
    const dep = r.departamento_id != null ? (MAPA.departamentos[String(r.departamento_id)] || '?') : '?';
    const dias = (porPessoa.get(r.corretor_id) || []).map((h) => h.dia);
    const seq = diasSeguidos(dias);
    const meus = refs.filter((x) => x.corretor_id === r.corretor_id)
      .map((x) => refImovel(x.locacao_venda, x.codigo, x.id));

    console.log(`• ${r.nome} — ${dep}${r.ativo ? '' : ' [INATIVO]'}`);
    console.log(`  ${r.imoveis} imóveis distintos / ${r.aberturas} aberturas` +
      `  (lista ${r.via_lista} · contrato de locação ${r.via_contrato}${r.via_app ? ` · app ${r.via_app}` : ''})`);
    console.log(`  das ${r.primeiro.slice(11, 16)} às ${r.ultimo.slice(11, 16)}` +
      `${r.ips > 1 ? ` · ${r.ips} IPs diferentes` : ''}` +
      `${r.data_admissao ? ` · na casa desde ${dataBR(r.data_admissao.slice(0, 10))}` : ''}`);
    if (r.via_lista > TETO_KUROLE) {
      console.log(`  ⚠️ passou do teto de ${TETO_KUROLE}/dia do Kurole pela lista de proprietários (${r.via_lista})`);
    } else if (r.via_lista === TETO_KUROLE) {
      console.log(`  ⚠️ bateu exatamente no teto de ${TETO_KUROLE}/dia — a trava pode ter cortado o resto`);
    }
    if (r.via_contrato > LIMITE) {
      console.log(`  ⚠️ ${r.via_contrato} aberturas pela tela do contrato de locação, que não tem teto`);
    }
    if (dias.length > 1) {
      const outros = dias.filter((d) => d !== DIA).sort().map(dataBR);
      console.log(`  ⚠️ REINCIDENTE: ${dias.length} dias acima de ${LIMITE} nos últimos 30` +
        `${seq > 1 ? ` — ${seq} dias úteis SEGUIDOS` : ''}`);
      console.log(`     outros dias: ${outros.join(', ')}`);
    } else {
      console.log(`  primeira vez acima de ${LIMITE} nos últimos 30 dias`);
    }
    console.log(`  refs: ${meus.join(' ')}`);
    console.log('');
  }
  await pool.end();
})().catch((e) => { console.error('ERRO:', e.message); process.exit(1); });
