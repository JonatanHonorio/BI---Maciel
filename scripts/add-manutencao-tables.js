// Tabelas do setor de MANUTENÇÃO — consertos e melhorias nos imóveis alugados
// (27/11/2026). Novo canal de faturamento: a Erika abre a ordem de serviço, o
// funcionário visita para orçar, o orçamento é aprovado, o serviço é executado
// e o pagador (inquilino, proprietário ou a própria imobiliária) paga.
//
// Idempotente (CREATE TABLE / ADD COLUMN IF NOT EXISTS) — seguro rodar de novo.
require("dotenv").config({ path: ".env.local" });
const { Pool } = require("pg");
const pool = new Pool({ connectionString: process.env.DATABASE_URL });

(async () => {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS manutencao_os (
      id SERIAL PRIMARY KEY,

      -- imóvel: a referência que o time usa é imoveis.id (imoveis.codigo vem
      -- zerado na base). O endereço é gravado como retrato do momento, igual
      -- o card de contrato faz — se o cadastro mudar depois, a OS antiga
      -- continua dizendo onde o serviço foi feito.
      imovel_ref VARCHAR(30) NOT NULL,
      endereco TEXT,
      unidade VARCHAR(60),

      -- O BI NÃO tem cadastro de inquilino: o dump do Kurole não traz locatário.
      -- Por isso estes dois são digitados pela Erika, não preenchidos sozinhos.
      inquilino_nome TEXT,
      inquilino_telefone VARCHAR(30),

      categoria VARCHAR(30),
      descricao TEXT NOT NULL,
      status VARCHAR(25) NOT NULL DEFAULT 'solicitada',
      prioridade VARCHAR(10) NOT NULL DEFAULT 'normal',

      funcionario_id INTEGER REFERENCES usuarios_bi(id),

      -- ⚠️ As datas são TIMESTAMPTZ, não TIMESTAMP. Isto é agenda: a visita
      -- marcada para as 09:30 tem de voltar 09:30. Com TIMESTAMP puro o
      -- horário é gravado em UTC e lido como se fosse local — a visita
      -- reaparece às 12:30. Foi exatamente o que aconteceu no primeiro teste.
      -- agenda 1: visita para orçar
      orcamento_em TIMESTAMPTZ,
      orcamento_valor DECIMAL(12,2),
      orcamento_prazo_dias INTEGER,
      orcamento_observacao TEXT,
      aprovado_em TIMESTAMPTZ,

      -- agenda 2: execução
      execucao_em TIMESTAMPTZ,
      executado_em TIMESTAMPTZ,
      resultado TEXT,

      -- dinheiro. valor_cobrado é o que o pagador paga; os dois custos são o
      -- que a empresa gasta. margem = valor_cobrado - material - mão de obra.
      pagador VARCHAR(15),
      valor_cobrado DECIMAL(12,2),
      custo_material DECIMAL(12,2),
      custo_mao_obra DECIMAL(12,2),
      pago_em DATE,

      motivo TEXT,
      arquivada BOOLEAN NOT NULL DEFAULT false,

      criado_em TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      criado_por INTEGER REFERENCES usuarios_bi(id),
      atualizado_em TIMESTAMPTZ,
      atualizado_por INTEGER REFERENCES usuarios_bi(id)
    )
  `);
  await pool.query(`CREATE INDEX IF NOT EXISTS idx_manut_status ON manutencao_os(status)`);
  await pool.query(`CREATE INDEX IF NOT EXISTS idx_manut_func ON manutencao_os(funcionario_id)`);
  await pool.query(`CREATE INDEX IF NOT EXISTS idx_manut_ref ON manutencao_os(imovel_ref)`);
  // A agenda consulta as duas datas juntas; um índice por coluna resolve as duas telas.
  await pool.query(`CREATE INDEX IF NOT EXISTS idx_manut_orc_em ON manutencao_os(orcamento_em)`);
  await pool.query(`CREATE INDEX IF NOT EXISTS idx_manut_exec_em ON manutencao_os(execucao_em)`);
  console.log("ok: manutencao_os");

  // Histórico — mesma ideia de contrato_eventos: quem mudou o quê e quando.
  // Sem isto, "a OS pulou de fase e ninguém sabe quem mexeu" vira discussão.
  await pool.query(`
    CREATE TABLE IF NOT EXISTS manutencao_eventos (
      id SERIAL PRIMARY KEY,
      os_id INTEGER NOT NULL REFERENCES manutencao_os(id) ON DELETE CASCADE,
      de_status VARCHAR(25),
      para_status VARCHAR(25),
      texto TEXT,
      usuario_id INTEGER REFERENCES usuarios_bi(id),
      criado_em TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
  `);
  await pool.query(`CREATE INDEX IF NOT EXISTS idx_manut_ev_os ON manutencao_eventos(os_id)`);
  console.log("ok: manutencao_eventos");

  /*
   * Conserto para quem criou as tabelas na primeira versão deste script, que
   * usava TIMESTAMP sem fuso. O conteúdo gravado já é UTC (veio de
   * `toISOString()`), então a conversão certa é lê-lo COMO UTC — ler como
   * hora local adiantaria tudo em 3 horas. Não faz nada se já for TIMESTAMPTZ.
   */
  for (const [tabela, coluna] of [
    ["manutencao_os", "orcamento_em"], ["manutencao_os", "aprovado_em"],
    ["manutencao_os", "execucao_em"], ["manutencao_os", "executado_em"],
    ["manutencao_os", "criado_em"], ["manutencao_os", "atualizado_em"],
    ["manutencao_eventos", "criado_em"],
  ]) {
    const { rows } = await pool.query(
      `SELECT data_type FROM information_schema.columns WHERE table_name = $1 AND column_name = $2`,
      [tabela, coluna]
    );
    if (rows[0]?.data_type === "timestamp without time zone") {
      await pool.query(
        `ALTER TABLE ${tabela} ALTER COLUMN ${coluna} TYPE TIMESTAMPTZ USING ${coluna} AT TIME ZONE 'UTC'`
      );
      console.log(`ok: ${tabela}.${coluna} -> timestamptz`);
    }
  }

  /*
   * Permissão avulsa de abrir a aba de Manutenção, no mesmo molde de
   * `ranking` e `contratos`.
   *
   * Precisa ser avulsa e não vir do papel: a Erika e a Lucélia são
   * `gerente_adm`, e existem outras cinco gerentes administrativas no BI que
   * NÃO devem enxergar o setor. Admin entra pelo papel, como em todo o resto.
   */
  await pool.query(`ALTER TABLE usuarios_bi ADD COLUMN IF NOT EXISTS manutencao BOOLEAN NOT NULL DEFAULT false`);
  console.log("ok: usuarios_bi.manutencao");

  /*
   * Número do contrato de locação (01/12/2026, pedido da Erika). No card ela
   * quer ver o CONTRATO, não a referência do imóvel — é por contrato que o
   * administrativo conversa com o inquilino.
   *
   * A referência continua existindo e continua sendo o que o formulário pede
   * primeiro: é ela que preenche endereço e unidade sozinha. O contrato vem
   * junto quando o imóvel tem um card no Kanban de contratos; fora disso, a
   * Erika digita.
   */
  await pool.query(`ALTER TABLE manutencao_os ADD COLUMN IF NOT EXISTS contrato VARCHAR(30)`);
  await pool.query(`CREATE INDEX IF NOT EXISTS idx_manut_contrato ON manutencao_os(contrato)`);
  console.log("ok: manutencao_os.contrato");

  await pool.end();
})().catch((e) => { console.error(e); process.exit(1); });
