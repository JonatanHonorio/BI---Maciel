// Cria as tabelas que rastreiam mudanças de imóvel entre importações
// (04/12/2026): imóveis que saem do status Disponível e novas captações.
// Idempotente (CREATE TABLE IF NOT EXISTS) — seguro rodar de novo.
require("dotenv").config({ path: ".env.local" });
const { Pool } = require("pg");
const pool = new Pool({ connectionString: process.env.DATABASE_URL });

(async () => {
  // Foto do último estado conhecido (situação Venda/Locação) de cada imóvel.
  // O import de hoje SOBRESCREVE imoveis.situacao_codigo_* — por isso o
  // importador precisa comparar contra ESTA tabela (preenchida no fim do
  // import anterior) antes de atualizar, nunca contra o próprio `imoveis`.
  await pool.query(`
    CREATE TABLE IF NOT EXISTS imovel_situacao_snapshot (
      imovel_id             BIGINT PRIMARY KEY,
      locacao_venda         VARCHAR(4),
      situacao_codigo_venda SMALLINT,
      situacao_codigo_locacao SMALLINT,
      atualizado_em         TIMESTAMP DEFAULT NOW()
    )
  `);
  console.log("ok: imovel_situacao_snapshot");

  // Log de transições detectadas por diff entre importações. 'nova_captacao'
  // não precisa de evento aqui — já vem de imovel_captadores.data +
  // imoveis.data_cadastro, ambos no dump; a coluna existe só para o caso de
  // precisarmos logar outro tipo de evento no futuro.
  await pool.query(`
    CREATE TABLE IF NOT EXISTS imovel_eventos (
      id            SERIAL PRIMARY KEY,
      imovel_id     BIGINT NOT NULL,
      tipo          VARCHAR(20) NOT NULL,
      operacao      CHAR(1),
      detectado_em  TIMESTAMP NOT NULL DEFAULT NOW()
    )
  `);
  await pool.query(`CREATE INDEX IF NOT EXISTS idx_imovel_eventos_detectado ON imovel_eventos(detectado_em)`);
  await pool.query(`CREATE INDEX IF NOT EXISTS idx_imovel_eventos_imovel ON imovel_eventos(imovel_id)`);
  await pool.query(`CREATE INDEX IF NOT EXISTS idx_imovel_eventos_tipo ON imovel_eventos(tipo)`);
  console.log("ok: imovel_eventos");

  await pool.end();
})();
