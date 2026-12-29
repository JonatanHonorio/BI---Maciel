/**
 * Quanto a leitura de documentos consumiu do crédito pré-pago da Claude API
 * (29/12/2026, pedido do Jonatan).
 *
 * Entra na rotina diária. Olha o dia anterior, o mês e o acumulado desde o
 * ponto de referência em `credito-ia.json`, e estima o que sobrou.
 *
 * ⚠️ O SALDO AQUI É CONTA NOSSA, não é o número da Anthropic. Eles não
 * expõem saldo por API, e o relatório de custo deles exige chave de
 * ADMINISTRADOR, que conta individual não pode criar (testado em 29/12/2026:
 * devolve 401). Então somamos os tokens que cada chamada gastou e aplicamos
 * a tabela de preços gravada em `src/lib/extrair-documento.ts`. Bate com a
 * realidade enquanto ninguém usar a mesma chave por fora do BI.
 *
 *   node scripts/custo-ia.js            → dia anterior, mês e acumulado
 *   node scripts/custo-ia.js --dias 7   → outra janela para o "dia"
 *   node scripts/custo-ia.js --json     → para a rotina decidir se avisa
 */

require("dotenv").config({ path: ".env.local" });
const fs = require("fs");
const path = require("path");
const { Pool } = require("pg");

/** Abaixo disto o aviso vira urgente: recarregar antes de a leitura parar. */
const PISO_DE_ALERTA_USD = 1.0;

const args = process.argv.slice(2);
const comoJson = args.includes("--json");
const dias = Number(args[args.indexOf("--dias") + 1]) || 1;

const brl = (n) => n.toLocaleString("pt-BR", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const plural = (n, um, muitos) => `${n} ${n === 1 ? um : muitos}`;
const usd = (n) => "US$ " + n.toLocaleString("en-US", { minimumFractionDigits: 4, maximumFractionDigits: 4 });

async function main() {
  const ref = JSON.parse(
    fs.readFileSync(path.join(__dirname, "credito-ia.json"), "utf-8")
  );

  const pool = new Pool({
    connectionString: process.env.DATABASE_URL,
    ssl: { rejectUnauthorized: false },
  });

  try {
    const q = async (texto, params) => (await pool.query(texto, params)).rows;

    const [periodo] = await q(
      `SELECT COALESCE(SUM(custo_centavos),0)::float AS centavos,
              COALESCE(SUM(tokens_entrada),0)::int AS entrada,
              COALESCE(SUM(tokens_saida),0)::int AS saida,
              count(*)::int AS chamadas
         FROM uso_ia WHERE em >= NOW() - ($1 || ' days')::interval`,
      [dias]
    );

    const [mes] = await q(
      `SELECT COALESCE(SUM(custo_centavos),0)::float AS centavos, count(*)::int AS chamadas
         FROM uso_ia WHERE em >= date_trunc('month', NOW())`
    );

    const [desdeRef] = await q(
      `SELECT COALESCE(SUM(custo_centavos),0)::float AS centavos, count(*)::int AS chamadas
         FROM uso_ia WHERE em >= $1::date`,
      [ref.conferido_em]
    );

    const porDia = await q(
      `SELECT to_char(em::date,'DD/MM') AS dia,
              count(*)::int AS chamadas,
              SUM(custo_centavos)::float AS centavos
         FROM uso_ia WHERE em >= NOW() - INTERVAL '14 days'
         GROUP BY em::date ORDER BY em::date DESC`
    );

    const gastoDesdeRef = desdeRef.centavos / 100;
    const saldo = ref.saldo_usd - gastoDesdeRef;
    const custoPorChamada = periodo.chamadas ? periodo.centavos / 100 / periodo.chamadas : 0;

    /*
     * Quantos dias o saldo aguenta no ritmo das últimas duas semanas. Sem
     * consumo nenhum não há ritmo — e dizer "infinito" seria pior do que
     * não dizer nada.
     */
    const gasto14 = porDia.reduce((s, d) => s + d.centavos, 0) / 100;
    const mediaDia = gasto14 / 14;
    const diasRestantes = mediaDia > 0 ? Math.floor(saldo / mediaDia) : null;

    const resumo = {
      periodo_dias: dias,
      chamadas_periodo: periodo.chamadas,
      custo_periodo_usd: periodo.centavos / 100,
      tokens_periodo: { entrada: periodo.entrada, saida: periodo.saida },
      chamadas_mes: mes.chamadas,
      custo_mes_usd: mes.centavos / 100,
      gasto_desde_referencia_usd: gastoDesdeRef,
      saldo_referencia_usd: ref.saldo_usd,
      saldo_estimado_usd: saldo,
      conferido_em: ref.conferido_em,
      custo_medio_por_leitura_usd: custoPorChamada,
      dias_restantes_no_ritmo: diasRestantes,
      alerta: saldo < PISO_DE_ALERTA_USD,
      vale_avisar: periodo.chamadas > 0 || saldo < PISO_DE_ALERTA_USD,
    };

    if (comoJson) {
      console.log(JSON.stringify(resumo, null, 2));
      return;
    }

    const rotulo = dias === 1 ? "últimas 24 h" : `últimos ${dias} dias`;
    console.log(`\nCRÉDITO DA LEITURA DE DOCUMENTOS — ${rotulo}\n`);
    if (!periodo.chamadas) {
      console.log("  Nenhum documento foi lido no período.");
    } else {
      console.log(`  Documentos lidos:   ${plural(periodo.chamadas, "documento", "documentos")}`);
      console.log(`  Custo:              ${usd(periodo.centavos / 100)}`);
      console.log(`  Tokens:             ${periodo.entrada.toLocaleString("pt-BR")} de entrada, ${periodo.saida.toLocaleString("pt-BR")} de saída`);
      console.log(`  Média por leitura:  ${usd(custoPorChamada)}`);
    }

    console.log(`\n  No mês:             ${plural(mes.chamadas, "leitura", "leituras")}, ${usd(mes.centavos / 100)}`);
    console.log(`  Desde ${ref.conferido_em}:   ${plural(desdeRef.chamadas, "leitura", "leituras")}, ${usd(gastoDesdeRef)}`);
    console.log(`\n  Saldo estimado:     US$ ${brl(saldo)}  (de US$ ${brl(ref.saldo_usd)} conferidos em ${ref.conferido_em})`);
    if (diasRestantes != null) {
      /*
       * Acima de um ano o número vira piada ("mais 261.570 dias") e some a
       * informação que importa: não é para se preocupar.
       */
      console.log(
        diasRestantes > 365
          ? "  No ritmo atual:     dá para mais de um ano"
          : `  No ritmo atual:     dá para mais ~${diasRestantes} dias`
      );
    }
    if (resumo.alerta) {
      console.log(`\n  ⚠ ABAIXO DE US$ ${brl(PISO_DE_ALERTA_USD)} — recarregue antes que a leitura pare.`);
    }

    if (porDia.length) {
      console.log("\n  Por dia (14 dias):");
      for (const d of porDia) {
        const rot = d.chamadas === 1 ? "leitura " : "leituras";
        console.log(`    ${d.dia}  ${String(d.chamadas).padStart(3)} ${rot}  ${usd(d.centavos / 100)}`);
      }
    }

    console.log(
      "\n  Esta é a nossa conta, não o número da Anthropic: eles não expõem\n" +
      "  saldo por API. O valor oficial está em " + ref.onde_conferir + "\n" +
      "  Depois de recarregar, atualize scripts/credito-ia.json.\n"
    );
  } finally {
    await pool.end();
  }
}

main().catch((e) => {
  console.error("ERRO:", e.message);
  process.exit(1);
});
