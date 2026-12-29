-- BI Imobiliária Maciel - Schema
-- Tabelas otimizadas para o dashboard, extraídas do KSI

-- Corretores/Usuários
CREATE TABLE IF NOT EXISTS corretores (
  id INTEGER PRIMARY KEY,
  nome VARCHAR(255) NOT NULL,
  nome_comercial VARCHAR(200),
  email VARCHAR(60),
  celular VARCHAR(15),
  departamento_id INTEGER,
  funcao INTEGER,
  ativo SMALLINT DEFAULT 1,
  empresa SMALLINT DEFAULT 0,
  data_admissao DATE,
  data_demissao DATE
);

-- Clientes
CREATE TABLE IF NOT EXISTS clientes (
  id BIGINT PRIMARY KEY,
  nome VARCHAR(255) NOT NULL,
  email VARCHAR(60),
  celular VARCHAR(20),
  telefone VARCHAR(20),
  cidade VARCHAR(255),
  estado VARCHAR(255),
  bairro VARCHAR(255),
  sexo SMALLINT DEFAULT 0,
  data_cadastro TIMESTAMP
);

-- Imóveis
CREATE TABLE IF NOT EXISTS imoveis (
  id INTEGER PRIMARY KEY,
  codigo VARCHAR(240),
  titulo VARCHAR(255),
  tipo_mae VARCHAR(40),
  tipo_imovel VARCHAR(200),
  locacao_venda VARCHAR(3),
  endereco VARCHAR(250),
  bairro VARCHAR(240),
  cidade VARCHAR(255),
  estado VARCHAR(255),
  dormitorios INTEGER DEFAULT 0,
  suites INTEGER DEFAULT 0,
  banheiros SMALLINT DEFAULT 0,
  area_util DECIMAL(20,2) DEFAULT 0,
  area_total DECIMAL(20,2) DEFAULT 0,
  valor DECIMAL(18,2) DEFAULT 0,
  valor_locacao DECIMAL(18,2) DEFAULT 0,
  edificio_id INTEGER,
  data_cadastro TIMESTAMP
);

-- Leads / Ordens de Atendimento
CREATE TABLE IF NOT EXISTS leads (
  id INTEGER PRIMARY KEY,
  corretor_id INTEGER REFERENCES corretores(id),
  cliente_id INTEGER,
  empresa_id SMALLINT,
  locacao_venda VARCHAR(1),
  origem VARCHAR(200),
  origem_fonte VARCHAR(150),
  temperatura_id INTEGER,
  tipo_imovel TEXT,
  bairros TEXT,
  cidades TEXT,
  dormitorios INTEGER DEFAULT 0,
  valor_aluguel INTEGER DEFAULT 0,
  valor_venda INTEGER DEFAULT 0,
  data_inicio TIMESTAMP NOT NULL,
  data_fim TIMESTAMP,
  status VARCHAR(20) DEFAULT 'aberto',
  observacoes TEXT
);

-- Atividades dos Leads (follow-up)
CREATE TABLE IF NOT EXISTS lead_atividades (
  id BIGINT PRIMARY KEY,
  lead_id INTEGER REFERENCES leads(id),
  corretor_id INTEGER REFERENCES corretores(id),
  descricao TEXT,
  temperatura_id INTEGER,
  data TIMESTAMP NOT NULL,
  tempo_retorno INTEGER DEFAULT 0
);

-- Propostas
CREATE TABLE IF NOT EXISTS propostas (
  id INTEGER PRIMARY KEY,
  imovel_id INTEGER REFERENCES imoveis(id),
  cliente_id INTEGER,
  corretor_id INTEGER REFERENCES corretores(id),
  lead_id INTEGER,
  locacao_venda VARCHAR(2),
  valor_pedido DECIMAL(18,2) DEFAULT 0,
  valor_proposto DECIMAL(18,2) DEFAULT 0,
  data TIMESTAMP NOT NULL
);

-- Conversões (Vendas/Locações fechadas)
CREATE TABLE IF NOT EXISTS conversoes (
  id INTEGER PRIMARY KEY,
  imovel_id INTEGER DEFAULT 0,
  midia_id INTEGER,
  locacao_venda VARCHAR(1),
  valor DECIMAL(15,2) DEFAULT 0,
  taxa DECIMAL(10,2) DEFAULT 0,
  data_inicio DATE,
  data_assinatura DATE,
  data_efetivacao DATE,
  finalidade VARCHAR(20)
);

-- Corretores por conversão
CREATE TABLE IF NOT EXISTS conversao_corretores (
  id INTEGER PRIMARY KEY,
  conversao_id INTEGER REFERENCES conversoes(id),
  corretor_id INTEGER REFERENCES corretores(id),
  percentual DECIMAL(10,4) DEFAULT 0
);

-- Visitas de imóveis no site
CREATE TABLE IF NOT EXISTS imovel_visitas (
  id INTEGER PRIMARY KEY,
  imovel_id INTEGER,
  data TIMESTAMP NOT NULL
);

-- Canais de mídia
CREATE TABLE IF NOT EXISTS midias (
  id INTEGER PRIMARY KEY,
  nome VARCHAR(255) NOT NULL,
  ativo BOOLEAN DEFAULT true
);

-- Temperaturas
CREATE TABLE IF NOT EXISTS temperaturas (
  id INTEGER PRIMARY KEY,
  nome VARCHAR(200),
  cor VARCHAR(20),
  ordem INTEGER
);

-- UTM dos leads
CREATE TABLE IF NOT EXISTS lead_utms (
  id INTEGER PRIMARY KEY,
  lead_id INTEGER REFERENCES leads(id),
  utm_source VARCHAR(220),
  utm_medium VARCHAR(220),
  utm_campaign VARCHAR(220),
  utm_term VARCHAR(250),
  utm_content VARCHAR(250),
  data TIMESTAMP
);

-- Pré-atendimentos
CREATE TABLE IF NOT EXISTS pre_atendimentos (
  id INTEGER PRIMARY KEY,
  origem_id INTEGER,
  finalidade_id INTEGER,
  corretor_destino_id INTEGER,
  cliente_id INTEGER,
  lead_id INTEGER,
  descricao TEXT,
  data TIMESTAMP,
  pendente BOOLEAN DEFAULT false
);

-- Edifícios / Empreendimentos
CREATE TABLE IF NOT EXISTS empreendimentos (
  id INTEGER PRIMARY KEY,
  nome VARCHAR(255) NOT NULL,
  endereco VARCHAR(255),
  bairro VARCHAR(255),
  cidade VARCHAR(255),
  estado VARCHAR(2),
  tipo INTEGER,
  lancamento BOOLEAN DEFAULT false,
  status_id INTEGER,
  valor_condominio INTEGER DEFAULT 0
);

-- === META ADS ===

CREATE TABLE IF NOT EXISTS meta_campanhas (
  id VARCHAR(50) PRIMARY KEY,
  nome VARCHAR(500) NOT NULL,
  status VARCHAR(20),
  objetivo VARCHAR(100),
  budget_diario DECIMAL(12,2) DEFAULT 0,
  budget_total DECIMAL(12,2) DEFAULT 0,
  updated_at TIMESTAMP DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS meta_conjuntos (
  id VARCHAR(50) PRIMARY KEY,
  campanha_id VARCHAR(50) REFERENCES meta_campanhas(id),
  nome VARCHAR(500) NOT NULL,
  status VARCHAR(20),
  budget_diario DECIMAL(12,2) DEFAULT 0,
  updated_at TIMESTAMP DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS meta_insights_diarios (
  id SERIAL PRIMARY KEY,
  campanha_id VARCHAR(50),
  conjunto_id VARCHAR(50),
  data DATE NOT NULL,
  impressoes INTEGER DEFAULT 0,
  cliques INTEGER DEFAULT 0,
  gasto DECIMAL(12,2) DEFAULT 0,
  cpc DECIMAL(10,4) DEFAULT 0,
  cpm DECIMAL(10,4) DEFAULT 0,
  ctr DECIMAL(10,4) DEFAULT 0,
  alcance INTEGER DEFAULT 0,
  leads INTEGER DEFAULT 0,
  conversas_iniciadas INTEGER DEFAULT 0,
  link_clicks INTEGER DEFAULT 0,
  video_views INTEGER DEFAULT 0,
  UNIQUE(campanha_id, conjunto_id, data)
);

-- === METAS ===

CREATE TABLE IF NOT EXISTS metas (
  id SERIAL PRIMARY KEY,
  mes DATE NOT NULL,
  leads_meta INTEGER DEFAULT 0,
  visitas_meta INTEGER DEFAULT 0,
  propostas_meta INTEGER DEFAULT 0,
  vendas_meta INTEGER DEFAULT 0,
  locacoes_meta INTEGER DEFAULT 0,
  receita_meta DECIMAL(15,2) DEFAULT 0,
  budget_meta DECIMAL(12,2) DEFAULT 0,
  cpl_meta DECIMAL(10,2) DEFAULT 0,
  UNIQUE(mes)
);

-- === CONTROLE DE IMPORTAÇÃO ===

CREATE TABLE IF NOT EXISTS importacoes (
  id SERIAL PRIMARY KEY,
  tipo VARCHAR(20) NOT NULL,
  arquivo VARCHAR(500),
  registros INTEGER DEFAULT 0,
  data TIMESTAMP DEFAULT NOW(),
  status VARCHAR(20) DEFAULT 'ok'
);

-- === ÍNDICES ===

CREATE INDEX IF NOT EXISTS idx_leads_data ON leads(data_inicio);
CREATE INDEX IF NOT EXISTS idx_leads_corretor ON leads(corretor_id);
CREATE INDEX IF NOT EXISTS idx_leads_origem ON leads(origem_fonte);
CREATE INDEX IF NOT EXISTS idx_atividades_data ON lead_atividades(data);
CREATE INDEX IF NOT EXISTS idx_atividades_lead ON lead_atividades(lead_id);
CREATE INDEX IF NOT EXISTS idx_propostas_data ON propostas(data);
CREATE INDEX IF NOT EXISTS idx_conversoes_data ON conversoes(data_assinatura);
CREATE INDEX IF NOT EXISTS idx_visitas_data ON imovel_visitas(data);
CREATE INDEX IF NOT EXISTS idx_visitas_imovel ON imovel_visitas(imovel_id);
CREATE INDEX IF NOT EXISTS idx_meta_insights_data ON meta_insights_diarios(data);
CREATE INDEX IF NOT EXISTS idx_meta_insights_campanha ON meta_insights_diarios(campanha_id);
CREATE INDEX IF NOT EXISTS idx_pre_atend_data ON pre_atendimentos(data);

-- Responsáveis da ordem de atendimento (ordem_atendimento_responsaveis do KSI)
-- Fonte REAL do corretor responsável — leads.corretor_id (id_usuario_resp) aponta
-- para a caixa da unidade, não para a pessoa. O registro mais antigo por lead é o
-- primeiro responsável; o mais recente é o atual.
-- Sem FK de propósito: as FKs do Neon foram dropadas em 16/07/2026 (ver memória).
CREATE TABLE IF NOT EXISTS lead_responsaveis (
  id BIGINT PRIMARY KEY,
  lead_id INTEGER,
  corretor_id INTEGER,
  data TIMESTAMP,
  atribuido_por_id INTEGER
);
CREATE INDEX IF NOT EXISTS idx_lead_resp_lead ON lead_responsaveis(lead_id);
CREATE INDEX IF NOT EXISTS idx_lead_resp_corretor ON lead_responsaveis(corretor_id);

-- Captação com rateio (KSI: imoveis_cadastrador). O mesmo imóvel pode ter dois
-- captadores com percentuais diferentes — por isso não cabe em imoveis.corretor_id.
CREATE TABLE IF NOT EXISTS imovel_captadores (
  id            BIGINT PRIMARY KEY,
  imovel_id     BIGINT,
  corretor_id   BIGINT,
  percentual    NUMERIC(6,2),
  locacao_venda VARCHAR(4),
  data          TIMESTAMP
);
CREATE INDEX IF NOT EXISTS idx_imovel_capt_imovel ON imovel_captadores(imovel_id);
CREATE INDEX IF NOT EXISTS idx_imovel_capt_corretor ON imovel_captadores(corretor_id);
CREATE INDEX IF NOT EXISTS idx_imovel_capt_data ON imovel_captadores(data);

-- Log de atualização de imóvel (KSI: atualizacoes). Base da campanha
-- "corretor que atualiza ganha a captação": diz QUEM mexeu e QUANDO.
CREATE TABLE IF NOT EXISTS imovel_atualizacoes (
  id                 BIGINT PRIMARY KEY,
  imovel_id          BIGINT,
  corretor_id        BIGINT,
  corretor_trocou_id BIGINT,
  descricao          TEXT,
  data               TIMESTAMP
);
CREATE INDEX IF NOT EXISTS idx_imov_atu_imovel ON imovel_atualizacoes(imovel_id);
CREATE INDEX IF NOT EXISTS idx_imov_atu_corretor ON imovel_atualizacoes(corretor_id);

-- Foto do último estado conhecido (04/12/2026) — o importador compara a
-- situação nova contra ESTA tabela (não contra `imoveis`, já sobrescrito) pra
-- detectar quem saiu de Disponível. Ver scripts/add-imovel-eventos.js.
CREATE TABLE IF NOT EXISTS imovel_situacao_snapshot (
  imovel_id                BIGINT PRIMARY KEY,
  locacao_venda            VARCHAR(4),
  situacao_codigo_venda    SMALLINT,
  situacao_codigo_locacao  SMALLINT,
  atualizado_em            TIMESTAMP DEFAULT NOW()
);

-- Transições detectadas por diff entre importações (hoje só 'saiu_disponivel';
-- novas captações não precisam de log, vêm direto de imovel_captadores.data).
CREATE TABLE IF NOT EXISTS imovel_eventos (
  id            SERIAL PRIMARY KEY,
  imovel_id     BIGINT NOT NULL,
  tipo          VARCHAR(20) NOT NULL,
  operacao      CHAR(1),
  detectado_em  TIMESTAMP NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_imovel_eventos_detectado ON imovel_eventos(detectado_em);
CREATE INDEX IF NOT EXISTS idx_imovel_eventos_imovel ON imovel_eventos(imovel_id);
CREATE INDEX IF NOT EXISTS idx_imovel_eventos_tipo ON imovel_eventos(tipo);
CREATE INDEX IF NOT EXISTS idx_imov_atu_data ON imovel_atualizacoes(data);

-- Formulário de atualização (KSI: imoveis_alt_temp). `altera_cadastrador` é a
-- própria regra da campanha implementada no sistema.
CREATE TABLE IF NOT EXISTS imovel_atualizacao_form (
  id                   BIGINT PRIMARY KEY,
  imovel_id            BIGINT,
  altera_cadastrador   SMALLINT,
  atualizado           SMALLINT,
  atualizado_em        TIMESTAMP,
  atualizado_por_id    BIGINT,
  nao_atualizou_por_id BIGINT,
  nao_atualizou_motivo TEXT,
  data                 TIMESTAMP
);
CREATE INDEX IF NOT EXISTS idx_imov_form_imovel ON imovel_atualizacao_form(imovel_id);

ALTER TABLE imoveis ADD COLUMN IF NOT EXISTS data_atualizacao TIMESTAMP;
CREATE INDEX IF NOT EXISTS idx_imoveis_data_atualizacao ON imoveis(data_atualizacao);

-- Status do imóvel no Kurole (KSI: situacao_codigo_venda/situacao_codigo_locacao).
-- 1 = Disponível; outros códigos (25, 50, ...) = reservado/vendido/alugado/etc.
-- É o campo que o Jonatan usa pra filtrar "imóveis desatualizados" — sem ele o
-- relatório mistura estoque vendido/alugado com o que ainda está disponível.
ALTER TABLE imoveis ADD COLUMN IF NOT EXISTS situacao_codigo_venda SMALLINT;
ALTER TABLE imoveis ADD COLUMN IF NOT EXISTS situacao_codigo_locacao SMALLINT;

-- Login individual do BI (15/09/2026) — substitui a senha unica compartilhada.
-- unidade/tipo NULL = sem restricao nessa dimensao (admin: os dois NULL;
-- Daniela/diretora de vendas: unidade NULL, tipo 'venda').
CREATE TABLE IF NOT EXISTS usuarios_bi (
  id SERIAL PRIMARY KEY,
  email VARCHAR(120) UNIQUE NOT NULL,
  nome VARCHAR(120) NOT NULL,
  senha_hash VARCHAR(200),
  role VARCHAR(20) NOT NULL DEFAULT 'gerente',
  unidade VARCHAR(60),
  -- Unidades de quem cobre mais de uma (gerente administrativa da Urbanova
  -- cobre Urbanova + Diretoria + Lançamento). NULL = usa só `unidade`.
  -- `unidade` continua preenchida (a principal) porque as rotas fora do
  -- fechamento ainda escopam por ela.
  unidades TEXT[],
  tipo VARCHAR(10),
  marketing BOOLEAN NOT NULL DEFAULT false,
  ativo BOOLEAN NOT NULL DEFAULT true,
  reset_token_hash VARCHAR(200),
  reset_token_expires TIMESTAMP,
  created_at TIMESTAMP DEFAULT NOW()
);

-- Sistema de fechamento mensal (17/09/2026) — substitui a planilha Excel que
-- cada gerente preenchia à mão. Ver plano completo em
-- C:\Users\Jonatan Honório\.claude\plans\glimmering-toasting-harbor.md.
--
-- Envelope do mês por unidade+tipo — controla o status enviado/travado.
CREATE TABLE IF NOT EXISTS fechamento_periodos (
  id SERIAL PRIMARY KEY,
  competencia DATE NOT NULL,
  unidade VARCHAR(60) NOT NULL,
  tipo VARCHAR(10) NOT NULL,
  status VARCHAR(10) NOT NULL DEFAULT 'aberto',
  enviado_por INTEGER REFERENCES usuarios_bi(id),
  enviado_em TIMESTAMP,
  criado_em TIMESTAMP DEFAULT NOW(),
  UNIQUE (competencia, unidade, tipo)
);

-- Um negócio = uma linha real (QTDE = COUNT(*), sem a ambiguidade da "linha
-- fantasma de R$0" do Excel antigo — rateio vira linhas filhas abaixo).
-- Vendas: comissão é o dado digitado (6% fixo), valor = comissao/0.06 calculado.
-- Locação: só existe "valor" (prestação de serviço), comissao fica NULL.
CREATE TABLE IF NOT EXISTS fechamento_negocios (
  id SERIAL PRIMARY KEY,
  periodo_id INTEGER NOT NULL REFERENCES fechamento_periodos(id),
  data_contrato DATE,
  ref VARCHAR(30),
  contrato VARCHAR(30),
  endereco TEXT,
  origem VARCHAR(60),
  valor DECIMAL(15,2),
  comissao DECIMAL(15,2),
  pagamento VARCHAR(30),
  observacao TEXT,
  comissao_paga BOOLEAN NOT NULL DEFAULT false,
  comissao_paga_em TIMESTAMP,
  comissao_paga_por INTEGER REFERENCES usuarios_bi(id),
  criado_em TIMESTAMP DEFAULT NOW(),
  criado_por INTEGER REFERENCES usuarios_bi(id),
  atualizado_em TIMESTAMP,
  atualizado_por INTEGER REFERENCES usuarios_bi(id)
);
CREATE INDEX IF NOT EXISTS idx_fneg_periodo ON fechamento_negocios(periodo_id);

-- Rateio N-a-N por papel (Levantamento/Fechamento) — mesmo padrão relacional
-- que conversao_corretores já usa. corretor_id inclui "Secretaria Comercial"
-- (id 272), normalmente excluída em outras telas via IDS_DIRETORIA.
CREATE TABLE IF NOT EXISTS fechamento_negocio_corretores (
  id SERIAL PRIMARY KEY,
  negocio_id INTEGER NOT NULL REFERENCES fechamento_negocios(id) ON DELETE CASCADE,
  papel VARCHAR(12) NOT NULL,
  corretor_id INTEGER NOT NULL REFERENCES corretores(id),
  percentual DECIMAL(6,4)
);
CREATE INDEX IF NOT EXISTS idx_fnegcorr_negocio ON fechamento_negocio_corretores(negocio_id);
CREATE INDEX IF NOT EXISTS idx_fnegcorr_corretor ON fechamento_negocio_corretores(corretor_id);

-- Ledger de pagamento de comissão por destinatário do rateio (18/09/2026) —
-- substitui o flag booleano comissao_paga em fechamento_negocios (colunas
-- ficam no lugar, sem migração destrutiva, só param de ser lidas/escritas).
-- Um negócio pode ter vários destinatários (levantamento/fechamento/captação,
-- pessoas diferentes) pagos em momentos e valores diferentes — por isso o
-- ledger é por linha de rateio (fechamento_negocio_corretores), não por
-- negócio.
CREATE TABLE IF NOT EXISTS fechamento_pagamentos (
  id SERIAL PRIMARY KEY,
  negocio_corretor_id INTEGER NOT NULL REFERENCES fechamento_negocio_corretores(id) ON DELETE CASCADE,
  valor DECIMAL(15,2) NOT NULL,
  data_pagamento DATE NOT NULL,
  observacao TEXT,
  criado_em TIMESTAMP DEFAULT NOW(),
  criado_por INTEGER REFERENCES usuarios_bi(id)
);
CREATE INDEX IF NOT EXISTS idx_fpag_negcorr ON fechamento_pagamentos(negocio_corretor_id);

-- Log de acesso ao CONTATO DO PROPRIETÁRIO (18/12/2026). Vem de
-- `log_colab_prop` no Kurole ("log de acesso dos colab. aos proprietarios
-- dos imoveis"), a tabela por trás da tela "Acesso aos proprietários".
-- Serve ao aviso diário de segurança: a Maciel limita ~30 visualizações por
-- corretor por dia e quer saber quem passou de 20, porque contato de
-- proprietário é dado sensível e a casa contrata corretor o ano todo.
--
-- Só os últimos 120 dias entram, e o importador apaga o que fica para trás
-- (ver PODA em import-ksi-fast.js): o histórico inteiro são 377 mil linhas
-- desde 2022 e o projeto Neon está em 82% do teto de 512 MB.
--
-- `proprietario_id` vem ZERADO em 82% das linhas (todo o caminho
-- "KSI - Prop. List."), então contar proprietário por esse id não funciona —
-- a contagem que vale é imóveis distintos no dia, que é também o que a tela
-- do Kurole mostra.
CREATE TABLE IF NOT EXISTS acessos_proprietario (
  id INTEGER PRIMARY KEY,
  imovel_id INTEGER,
  proprietario_id INTEGER,
  corretor_id INTEGER,
  unidade_id INTEGER,
  departamento_id INTEGER,
  ordem_id INTEGER,
  locacao_venda VARCHAR(16),
  data TIMESTAMP,
  ip VARCHAR(45),
  app BOOLEAN DEFAULT false,
  origem VARCHAR(100)
);
CREATE INDEX IF NOT EXISTS idx_acessoprop_data ON acessos_proprietario(data);
CREATE INDEX IF NOT EXISTS idx_acessoprop_corretor_data ON acessos_proprietario(corretor_id, data);

-- ---------------------------------------------------------------------------
-- Documentos que o corretor manda junto da solicitação de contrato
-- (/venda e /locacao), 29/12/2026 — pedido do Jonatan.
--
-- O ARQUIVO não mora aqui: vai para o Vercel Blob `maciel-documentos`, que é
-- PRIVADO, e só sai de lá por `/api/contratos/documento/[id]`, que confere a
-- sessão. Nesta tabela ficam só os ponteiros. Imagem em Postgres estouraria o
-- Neon em semanas — o banco já está perto do teto.
--
-- O corretor manda os documentos ANTES de o card existir: por isso cada envio
-- carrega um `envio_id` sorteado no celular dele, e o POST de /api/venda
-- adota as linhas daquele envio quando cria o card. Linha com `contrato_id`
-- nulo e mais de um dia é rascunho abandonado — some na faxina.
CREATE TABLE IF NOT EXISTS contrato_documentos (
  id SERIAL PRIMARY KEY,
  contrato_id INTEGER REFERENCES contratos(id) ON DELETE CASCADE,
  envio_id VARCHAR(40) NOT NULL,
  lado VARCHAR(12),            -- vendedor | comprador | negocio
  pessoa SMALLINT,             -- 1ª, 2ª pessoa da lista; nulo quando é do negócio
  rotulo VARCHAR(40),          -- RG/CNH, CPF, Comprovante de endereço, Certidão…
  nome_arquivo TEXT NOT NULL,
  pathname TEXT NOT NULL,
  mime VARCHAR(80),
  tamanho INTEGER,
  corretor_id INTEGER,
  criado_em TIMESTAMP DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_contrdoc_contrato ON contrato_documentos(contrato_id);
CREATE INDEX IF NOT EXISTS idx_contrdoc_envio ON contrato_documentos(envio_id);

-- ---------------------------------------------------------------------------
-- Consumo da Claude API, usado para ler os documentos do contrato
-- (29/12/2026, pedido do Jonatan: saber o que saiu do crédito pré-pago).
--
-- Por que contar aqui em vez de perguntar à Anthropic: o relatório de custo
-- deles exige chave de ADMINISTRADOR, que conta individual não pode criar
-- (testado, devolve 401), e não existe endpoint nenhum de saldo. Então a
-- conta é nossa: guardamos os tokens que cada chamada gastou e aplicamos a
-- tabela de preços.
--
-- `custo_centavos` é NUMERIC porque uma leitura custa fração de centavo —
-- em inteiro, toda chamada arredondaria para zero.
CREATE TABLE IF NOT EXISTS uso_ia (
  id SERIAL PRIMARY KEY,
  em TIMESTAMP DEFAULT NOW(),
  origem VARCHAR(30) NOT NULL,        -- 'documento-contrato'
  modelo VARCHAR(40) NOT NULL,
  tokens_entrada INTEGER DEFAULT 0,
  tokens_saida INTEGER DEFAULT 0,
  tokens_cache_leitura INTEGER DEFAULT 0,
  custo_centavos NUMERIC(12,6) DEFAULT 0,
  referencia INTEGER                  -- id do documento, quando houver
);
CREATE INDEX IF NOT EXISTS idx_usoia_em ON uso_ia(em);
