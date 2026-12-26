#!/usr/bin/env node
/**
 * Importador RÁPIDO do backup KSI (.sql.gz) para o BI Maciel
 * Usa batch inserts para velocidade 50-100x maior
 * Uso: node scripts/import-ksi-fast.js caminho/para/backup.sql.gz
 */

const fs = require("fs");
const zlib = require("zlib");
const readline = require("readline");
const { Client } = require("pg");
require("dotenv").config({ path: ".env.local" });

let client;
const BATCH_SIZE = 100;

// Janela do BI: 12 meses. O que e mais velho nao entra nas tabelas de log —
// o painel mostra a operacao atual, e o espaco do Neon e limitado (512 MB).
const CORTE_HISTORICO = new Date(Date.now() - 365 * 24 * 3600 * 1000)
  .toISOString().slice(0, 10);

// Log de acesso ao contato do proprietario: janela mais curta ainda (120
// dias). Sao 377 mil linhas desde 2022 e o aviso diario de seguranca so
// precisa do mes corrente mais a folga para comparar com as semanas
// anteriores. O que fica para tras e APAGADO no fim da importacao (ver
// podarAcessos), senao a tabela cresceria para sempre mesmo com o corte na
// entrada.
const CORTE_ACESSOS = new Date(Date.now() - 120 * 24 * 3600 * 1000)
  .toISOString().slice(0, 10);

const TABLES_TO_IMPORT = [
  "usuarios", "clientes", "imoveis", "ordem_atendimento",
  "ordem_atendimento_releases", "ordem_atendimento_utm",
  "saidadeproposta", "conversao", "conversao_aten",
  "midia", "temperatura", "pre_aten", "edificio",
  "ordem_atendimento_responsaveis", "imoveis_cadastrador",
  "atualizacoes", "imoveis_alt_temp",
  // Proprietario do imovel + dado civil/bancario do cliente: entraram em
  // 25/09/2026 para o Kanban de contratos preencher o vendedor pela referencia.
  "clientes_imoveis", "estado_civil",
  // Acesso ao contato do proprietario: entrou em 18/12/2026 para o aviso
  // diario de seguranca (quem passou de 20 proprietarios no dia).
  "log_colab_prop",
];

/*
 * Tabelas que vem INTEIRAS no dump: o que nao aparece nelas foi APAGADO no
 * Kurole, e o BI marca com `removido_em`. Antes nada era removido daqui, e
 * registro excluido la sobrevivia para sempre — foi o que criou um contrato
 * fantasma no funil do Satelite (12 no BI contra 11 no Kurole).
 *
 * `atualizacoes` e `ordem_atendimento_releases` NAO entram: sao importadas
 * com corte de 12 meses, entao "nao veio no dump" ali quer dizer "e antigo",
 * nao "foi apagado". Marca-las esvaziaria meia base a cada importacao.
 */
const TABELAS_COMPLETAS = {
  conversao: "conversoes",
  conversao_aten: "conversao_corretores",
  imoveis: "imoveis",
  imoveis_cadastrador: "imovel_captadores",
};
const idsVistos = {};

let tableColumns = {};
let currentTable = null;
let currentColumns = [];
let stats = {};
let errors = 0;
let batches = {};
let loggedErrors = {};

function parseInsertLine(line) {
  const valuesMatch = line.match(/VALUES\s*(.+)/i);
  if (!valuesMatch) return [];
  const rows = [];
  let current = "";
  let inString = false;
  let escaped = false;
  let depth = 0;
  for (let i = 0; i < valuesMatch[1].length; i++) {
    const ch = valuesMatch[1][i];
    if (escaped) { current += ch; escaped = false; continue; }
    if (ch === "\\") { current += ch; escaped = true; continue; }
    if (ch === "'" && !escaped) { inString = !inString; current += ch; continue; }
    if (!inString) {
      if (ch === "(") { depth++; if (depth === 1) { current = ""; continue; } }
      else if (ch === ")") { depth--; if (depth === 0) { rows.push(parseRow(current)); current = ""; continue; } }
    }
    current += ch;
  }
  return rows;
}

function parseRow(rowStr) {
  const values = [];
  let current = "";
  let inString = false;
  let escaped = false;
  for (let i = 0; i < rowStr.length; i++) {
    const ch = rowStr[i];
    if (escaped) {
      if (ch === "n") current += "\n"; else if (ch === "r") current += "\r";
      else if (ch === "t") current += "\t"; else if (ch === "0") current += "";
      else current += ch;
      escaped = false; continue;
    }
    if (ch === "\\" && inString) { escaped = true; continue; }
    if (ch === "'") {
      if (inString && rowStr[i + 1] === "'") { current += "'"; i++; continue; }
      inString = !inString; continue;
    }
    if (ch === "," && !inString) { values.push(current.trim() === "NULL" ? null : current.trim()); current = ""; continue; }
    current += ch;
  }
  values.push(current.trim() === "NULL" ? null : current.trim());
  return values;
}

function col(columns, name) { return columns.indexOf(name); }
function sv(values, idx) { if (idx === -1 || idx >= values.length) return null; return values[idx]; }
function sn(values, idx) { const v = sv(values, idx); if (v === null || v === "") return 0; const n = Number(v); return isNaN(n) ? 0 : n; }
function sd(values, idx) { const v = sv(values, idx); if (!v || v === "0000-00-00" || v === "0000-00-00 00:00:00") return null; return v; }

function mapRow(table, columns, v) {
  const c = (name) => col(columns, name);

  if (table === "usuarios") {
    return [sn(v,c("id")), sv(v,c("nome"))||"", sv(v,c("nome_comercial")), sv(v,c("email")), sv(v,c("celular")), sn(v,c("id_departamento")), sn(v,c("funcao")), sn(v,c("ativo")), sn(v,c("empresa")), sd(v,c("data_admissao")), sd(v,c("data_demissao"))];
  } else if (table === "clientes") {
    /*
     * Alem do contato, os campos que o contrato exige: documento, dado civil,
     * endereco completo e conta bancaria. Entraram em 25/09/2026 — sem eles a
     * Ana redigitaria, da tela do Kurole, o que o Kurole ja sabe.
     *
     * Sao dados pessoais de verdade. Quem le isso e SO a rota de contratos, e
     * a conta bancaria sai mascarada para quem nao for a Ana ou a diretoria.
     */
    return [sn(v,c("id")), sv(v,c("nome"))||"", sv(v,c("email")), sv(v,c("celular")), sv(v,c("fone")), sv(v,c("cidade")), sv(v,c("estado")), sv(v,c("bairro")), sn(v,c("sexo")),
            sv(v,c("cpf")), sv(v,c("rg")), sv(v,c("rg_emissor")), sd(v,c("data_nascimento")), sv(v,c("nacionalidade")), sv(v,c("profissao")), sn(v,c("id_estado_civil")), sv(v,c("endereco")), sv(v,c("numero")), sv(v,c("complemento")), sv(v,c("cep")), sv(v,c("banco")), sv(v,c("agencia")), sv(v,c("conta"))];
  } else if (table === "clientes_imoveis") {
    // Proprietario do imovel, com percentual (imovel de casal vem em duas
    // linhas). E a fonte do bloco "dados do vendedor" no card de contrato.
    return [sn(v,c("id")), sn(v,c("id_imovel")), sn(v,c("id_cliente")), sn(v,c("percentual"))];
  } else if (table === "estado_civil") {
    // A coluna do rotulo se chama `descricao` aqui (nao `nome`, como nas
    // outras tabelas de apoio do Kurole).
    return [sn(v,c("id")), sv(v,c("descricao"))||""];
  } else if (table === "imoveis") {
    return [sn(v,c("id")), sv(v,c("codigo")), sv(v,c("titulo")), sv(v,c("tipo_mae")), sv(v,c("tipo_imovel")), sv(v,c("locacao_venda")), sv(v,c("endereco")), sv(v,c("numero")), sv(v,c("complemento")), sv(v,c("compl_blocos")), sv(v,c("unidade")), sv(v,c("quadra")), sv(v,c("lote")), sv(v,c("cep")), sv(v,c("bairro_nome")), sv(v,c("cidade")), sv(v,c("estado")), sn(v,c("dormitorios")), sn(v,c("suites")), sn(v,c("banheiros")), sn(v,c("a_util")), sn(v,c("a_total")), sn(v,c("valor")), sn(v,c("valor_aluguel")), sn(v,c("id_edi_cond")), sd(v,c("data")), sd(v,c("data_atualizacao")), (sv(v,c("observacoes"))||"").substring(0,10000), (sv(v,c("dado_proprietario"))||"").substring(0,5000), (sv(v,c("v_dado_proprietario"))||"").substring(0,5000), (sv(v,c("descricao"))||"").substring(0,10000), (sv(v,c("observacoes_locacao"))||"").substring(0,10000), sn(v,c("id_usuario")), sn(v,c("situacao_codigo_venda")), sn(v,c("situacao_codigo_locacao"))];
  } else if (table === "ordem_atendimento") {
    const status = sv(v,c("pq_fechou")) ? "fechado" : "aberto";
    const corrId = sn(v,c("id_usuario_resp")) || sn(v,c("id_usuario"));
    return [sn(v,c("id")), corrId, sn(v,c("id_cliente")), sn(v,c("id_empresa")), sv(v,c("locacao_venda")), sv(v,c("origem")), sv(v,c("origem_fonte")), sn(v,c("id_temperatura")), sv(v,c("tipo_imovel")), sv(v,c("bairros")), sv(v,c("cidades")), sn(v,c("dormitorios")), sn(v,c("valor_aluguel")), sn(v,c("valor_venda")), sd(v,c("data_inicio")), sd(v,c("data_fim")), status, sv(v,c("observacoes"))];
  } else if (table === "ordem_atendimento_releases") {
    // Janela de 12 meses: era a MAIOR tabela do banco (209 MB, 998 mil linhas,
    // 41% do projeto Neon inteiro) e o BI mostra a operacao atual, nao arquivo.
    const dr = sd(v,c("data"));
    if (!dr || dr < CORTE_HISTORICO) return null;
    return [sn(v,c("id")), sn(v,c("id_ordem_atendimento")), sn(v,c("id_usuario")), (sv(v,c("descricao"))||"").substring(0,5000), sn(v,c("id_temperatura")), dr, sn(v,c("tempo_retorno"))];
  } else if (table === "atualizacoes") {
    /*
     * Log de atualizacao de imovel: quem mexeu, quando, e se trocou o captador.
     * Fonte da campanha "atualizou, ganha a captacao".
     *
     * SEM a coluna `descricao` e SO os ultimos 12 meses — nao e economia
     * opcional: com descricao (HTML, 303 mil linhas) o Neon estourou o teto de
     * 512 MB do projeto e a tabela nao entrou. E o BI mostra a operacao de
     * agora, nao arquivo historico.
     */
    const d = sd(v,c("data"));
    if (!d || d < CORTE_HISTORICO) return null;
    return [sn(v,c("id")), sn(v,c("id_imovel")), sn(v,c("id_usuario")), sn(v,c("id_usuario_trocou")), d];
  } else if (table === "log_colab_prop") {
    /*
     * Log de quem abriu o CONTATO DO PROPRIETARIO, por imovel e por dia.
     * E a tabela da tela "Acesso aos proprietarios" do Kurole e a fonte do
     * aviso diario de seguranca (scripts/acessos-proprietarios-alerta.js).
     *
     * `id_proprietario` vem ZERADO em 82% das linhas — todo o caminho
     * "KSI - Prop. List." grava 0 ali. Quem conta proprietario por esse id
     * acha que ninguem abriu nada: a contagem que vale e imovel distinto,
     * que e tambem o que a tela do Kurole mostra.
     *
     * `origem` separa as duas portas: "KSI - Prop. List." (a lista, onde o
     * teto de 30/dia e aplicado) e "KSI - Ctr. Loc." (a tela do contrato de
     * locacao, que nao tem teto nenhum).
     */
    const d = sd(v,c("data_now"));
    if (!d || d < CORTE_ACESSOS) return null;
    return [sn(v,c("id")), sn(v,c("id_imovel")), sn(v,c("id_proprietario")), sn(v,c("id_usuario")), sn(v,c("id_unidade")), sn(v,c("id_departamento")), sn(v,c("id_ordem")), sv(v,c("locacao_venda")), d, sv(v,c("ip")), !!sn(v,c("flag_app")), sv(v,c("origem"))];
  } else if (table === "imoveis_alt_temp") {
    // Formulario de atualizacao. `altera_cadastrador` indica que a atualizacao
    // transfere a captacao — a regra da campanha esta implementada aqui dentro.
    return [sn(v,c("id")), sn(v,c("id_imovel")), sn(v,c("altera_cadastrador")), sn(v,c("atualizado_flag")), sd(v,c("atualizado_data_now")), sn(v,c("atualizado_usuario")), sn(v,c("nao_atualizou_id_usuario")), (sv(v,c("nao_atualizou_motivo"))||"").substring(0,500), sd(v,c("data"))];
  } else if (table === "imoveis_cadastrador") {
    // Captacao com RATEIO: o mesmo imovel pode ter dois captadores com
    // percentuais diferentes. E a fonte boa para "captacoes por corretor" —
    // melhor que imoveis.corretor_id, que guarda um so.
    return [sn(v,c("id")), sn(v,c("id_imovel")), sn(v,c("id_usuario")), sn(v,c("percentual")), sv(v,c("locacao_venda")), sd(v,c("data"))];
  } else if (table === "ordem_atendimento_responsaveis") {
    // Responsável REAL da ordem (o que a tela do Kurole mostra em RESPONSÁVEIS).
    // Não confundir com ordem_atendimento.id_usuario_resp, que aponta pra caixa da unidade.
    return [sn(v,c("id")), sn(v,c("id_ordem_atendimento")), sn(v,c("id_usuario")), sd(v,c("data_now")), sn(v,c("id_usuario_now"))];
  } else if (table === "ordem_atendimento_utm") {
    return [sn(v,c("id")), sn(v,c("id_ordem_atendimento")), sv(v,c("utm_source")), sv(v,c("utm_medium")), sv(v,c("utm_campaign")), sv(v,c("utm_term")), sv(v,c("utm_content")), sd(v,c("data_now"))];
  } else if (table === "saidadeproposta") {
    return [sn(v,c("id")), sn(v,c("id_imovel")), sn(v,c("id_cliente")), sn(v,c("id_usuario")), sn(v,c("id_ordem_atendimento")), sv(v,c("locacao_venda")), sn(v,c("valor")), sn(v,c("valor_proposto")), sd(v,c("data"))];
  } else if (table === "conversao") {
    // CtrCod = NUMERO DO CONTRATO do Kurole (o da tela de funil), nao o id da
    // conversao: a conversao 10703 e o contrato 4415. Venda e locacao tem
    // sequencias separadas, entao a chave unica e numero + vertical.
    return [sn(v,c("id")), sn(v,c("id_imovel")), sn(v,c("id_midia")), sv(v,c("locacao_venda")), sn(v,c("valor")), sn(v,c("taxa")), sd(v,c("data_inicio")), sd(v,c("data_assinatura")), sd(v,c("data_efetivacao")), sv(v,c("finalidade")), sn(v,c("CtrCod")), sn(v,c("id_unidade")), sn(v,c("taxa_valor"))];
  } else if (table === "conversao_aten") {
    return [sn(v,c("id")), sn(v,c("id_conversao")), sn(v,c("id_usuario")), sn(v,c("percentual"))];
  } else if (table === "midia") {
    return [sn(v,c("id")), sv(v,c("nome"))||"", !sn(v,c("flag_inativo"))];
  } else if (table === "temperatura") {
    return [sn(v,c("id")), sv(v,c("nome")), sv(v,c("cor")), sn(v,c("ordem"))];
  } else if (table === "pre_aten") {
    return [sn(v,c("id")), sn(v,c("id_origem")), sn(v,c("id_finalidade")), sn(v,c("id_usuario_para")), sn(v,c("id_cliente")), sn(v,c("id_ordem_atendimento")), (sv(v,c("descricao"))||"").substring(0,5000), sd(v,c("data_now")), !!sn(v,c("flag_pendente"))];
  } else if (table === "edificio") {
    return [sn(v,c("id")), sv(v,c("nome_edificio"))||"", sv(v,c("endereco")), sv(v,c("bairro")), sv(v,c("cidade")), sv(v,c("estado")), sn(v,c("edi_tipo")), !!sn(v,c("lancamento_flag")), sn(v,c("id_edificio_status")), sn(v,c("valor_condominio"))];
  }
  return null;
}

const QUERIES = {
  // DEPARTAMENTO_ID entrou no DO UPDATE em 28/09/2026, e a falta dele era um
  // bug silencioso: coluna fora desta lista NUNCA e reescrita, entao corretor
  // que mudava de departamento no Kurole ficava congelado no BI com a lotacao
  // da PRIMEIRA importacao. Foi o que aconteceu com o Pedro Felix — corrigido
  // no Kurole para Locacao Satelite e ainda aparecendo como Locacao Urbanova
  // aqui. Pior: as correcoes de scripts/correcoes_manuais.json foram escritas
  // para morrer sozinhas quando o dump trouxesse o dado certo, e sem isto elas
  // nunca morriam.
  usuarios: { cols: 11, sql: (n) => `INSERT INTO corretores (id,nome,nome_comercial,email,celular,departamento_id,funcao,ativo,empresa,data_admissao,data_demissao) VALUES ${n} ON CONFLICT (id) DO UPDATE SET nome=EXCLUDED.nome,nome_comercial=EXCLUDED.nome_comercial,ativo=EXCLUDED.ativo,departamento_id=EXCLUDED.departamento_id,funcao=EXCLUDED.funcao,empresa=EXCLUDED.empresa,email=EXCLUDED.email,celular=EXCLUDED.celular,data_admissao=EXCLUDED.data_admissao,data_demissao=EXCLUDED.data_demissao` },
  clientes: { cols: 23, sql: (n) => `INSERT INTO clientes (id,nome,email,celular,telefone,cidade,estado,bairro,sexo,cpf,rg,rg_emissor,data_nascimento,nacionalidade,profissao,estado_civil_id,endereco,numero,complemento,cep,banco,agencia,conta) VALUES ${n} ON CONFLICT (id) DO UPDATE SET nome=EXCLUDED.nome,email=EXCLUDED.email,celular=EXCLUDED.celular,telefone=EXCLUDED.telefone,cidade=EXCLUDED.cidade,estado=EXCLUDED.estado,bairro=EXCLUDED.bairro,cpf=EXCLUDED.cpf,rg=EXCLUDED.rg,rg_emissor=EXCLUDED.rg_emissor,data_nascimento=EXCLUDED.data_nascimento,nacionalidade=EXCLUDED.nacionalidade,profissao=EXCLUDED.profissao,estado_civil_id=EXCLUDED.estado_civil_id,endereco=EXCLUDED.endereco,numero=EXCLUDED.numero,complemento=EXCLUDED.complemento,cep=EXCLUDED.cep,banco=EXCLUDED.banco,agencia=EXCLUDED.agencia,conta=EXCLUDED.conta` },
  // Proprietario troca (venda muda o dono), entao o DO UPDATE reescreve —
  // DO NOTHING deixaria o card preencher o vendedor antigo depois da venda.
  clientes_imoveis: { cols: 4, sql: (n) => `INSERT INTO imovel_proprietarios (id,imovel_id,cliente_id,percentual) VALUES ${n} ON CONFLICT (id) DO UPDATE SET imovel_id=EXCLUDED.imovel_id,cliente_id=EXCLUDED.cliente_id,percentual=EXCLUDED.percentual` },
  estado_civil: { cols: 2, sql: (n) => `INSERT INTO estados_civis (id,nome) VALUES ${n} ON CONFLICT (id) DO UPDATE SET nome=EXCLUDED.nome` },
  // Coluna que não estiver no DO UPDATE SET nunca é reescrita: as linhas antigas
  // ficam congeladas com o texto que entrou na primeira importação. Foi assim que
  // endereco/bairro/cidade continuaram corrompidos em latin1 mesmo depois do
  // conserto de encoding de 25/08 (24.773 cidades quebradas ainda em 10/09/2026),
  // enquanto titulo e descricao — que estavam na lista — saíram limpos.
  imoveis: { cols: 35, sql: (n) => `INSERT INTO imoveis (id,codigo,titulo,tipo_mae,tipo_imovel,locacao_venda,endereco,numero,complemento,compl_blocos,unidade_imovel,quadra,lote,cep,bairro,cidade,estado,dormitorios,suites,banheiros,area_util,area_total,valor,valor_locacao,edificio_id,data_cadastro,data_atualizacao,observacoes,dado_proprietario,v_dado_proprietario,descricao,observacoes_locacao,corretor_id,situacao_codigo_venda,situacao_codigo_locacao) VALUES ${n} ON CONFLICT (id) DO UPDATE SET valor=EXCLUDED.valor,valor_locacao=EXCLUDED.valor_locacao,titulo=EXCLUDED.titulo,locacao_venda=EXCLUDED.locacao_venda,observacoes=EXCLUDED.observacoes,dado_proprietario=EXCLUDED.dado_proprietario,v_dado_proprietario=EXCLUDED.v_dado_proprietario,descricao=EXCLUDED.descricao,observacoes_locacao=EXCLUDED.observacoes_locacao,corretor_id=EXCLUDED.corretor_id,data_atualizacao=EXCLUDED.data_atualizacao,endereco=EXCLUDED.endereco,numero=EXCLUDED.numero,complemento=EXCLUDED.complemento,compl_blocos=EXCLUDED.compl_blocos,unidade_imovel=EXCLUDED.unidade_imovel,quadra=EXCLUDED.quadra,lote=EXCLUDED.lote,cep=EXCLUDED.cep,bairro=EXCLUDED.bairro,cidade=EXCLUDED.cidade,estado=EXCLUDED.estado,situacao_codigo_venda=EXCLUDED.situacao_codigo_venda,situacao_codigo_locacao=EXCLUDED.situacao_codigo_locacao,tipo_mae=EXCLUDED.tipo_mae,tipo_imovel=EXCLUDED.tipo_imovel,edificio_id=EXCLUDED.edificio_id,dormitorios=EXCLUDED.dormitorios,suites=EXCLUDED.suites,banheiros=EXCLUDED.banheiros,area_util=EXCLUDED.area_util,area_total=EXCLUDED.area_total` },
  ordem_atendimento: { cols: 18, sql: (n) => `INSERT INTO leads (id,corretor_id,cliente_id,empresa_id,locacao_venda,origem,origem_fonte,temperatura_id,tipo_imovel,bairros,cidades,dormitorios,valor_aluguel,valor_venda,data_inicio,data_fim,status,observacoes) VALUES ${n} ON CONFLICT (id) DO UPDATE SET temperatura_id=EXCLUDED.temperatura_id,status=EXCLUDED.status` },
  ordem_atendimento_releases: { cols: 7, sql: (n) => `INSERT INTO lead_atividades (id,lead_id,corretor_id,descricao,temperatura_id,data,tempo_retorno) VALUES ${n} ON CONFLICT (id) DO NOTHING` },
  atualizacoes: { cols: 5, sql: (n) => `INSERT INTO imovel_atualizacoes (id,imovel_id,corretor_id,corretor_trocou_id,data) VALUES ${n} ON CONFLICT (id) DO NOTHING` },
  imoveis_alt_temp: { cols: 9, sql: (n) => `INSERT INTO imovel_atualizacao_form (id,imovel_id,altera_cadastrador,atualizado,atualizado_em,atualizado_por_id,nao_atualizou_por_id,nao_atualizou_motivo,data) VALUES ${n} ON CONFLICT (id) DO UPDATE SET atualizado=EXCLUDED.atualizado,atualizado_em=EXCLUDED.atualizado_em,atualizado_por_id=EXCLUDED.atualizado_por_id` },
  // `corretor_id` e `imovel_id` entraram no DO UPDATE em 02/10/2026. Sem eles,
  // TROCAR o captador no Kurole não chegava aqui: a linha tem o mesmo id, o
  // ON CONFLICT caía no UPDATE e o corretor antigo ficava congelado para
  // sempre. Foi o caso do imóvel 64390, que no Kurole está com a
  // secretaria.comercial desde maio e no BI continuava com um corretor
  // inativo — e, como inativo não entra no rateio, o fechamento saiu sem
  // captador. É a mesma armadilha que já congelou o encoding dos imóveis e o
  // departamento dos corretores: coluna fora do DO UPDATE SET nunca é
  // reescrita.
  imoveis_cadastrador: { cols: 6, sql: (n) => `INSERT INTO imovel_captadores (id,imovel_id,corretor_id,percentual,locacao_venda,data) VALUES ${n} ON CONFLICT (id) DO UPDATE SET imovel_id=EXCLUDED.imovel_id,corretor_id=EXCLUDED.corretor_id,percentual=EXCLUDED.percentual,locacao_venda=EXCLUDED.locacao_venda,data=EXCLUDED.data` },
  ordem_atendimento_responsaveis: { cols: 5, sql: (n) => `INSERT INTO lead_responsaveis (id,lead_id,corretor_id,data,atribuido_por_id) VALUES ${n} ON CONFLICT (id) DO NOTHING` },
  ordem_atendimento_utm: { cols: 8, sql: (n) => `INSERT INTO lead_utms (id,lead_id,utm_source,utm_medium,utm_campaign,utm_term,utm_content,data) VALUES ${n} ON CONFLICT (id) DO NOTHING` },
  saidadeproposta: { cols: 9, sql: (n) => `INSERT INTO propostas (id,imovel_id,cliente_id,corretor_id,lead_id,locacao_venda,valor_pedido,valor_proposto,data) VALUES ${n} ON CONFLICT (id) DO NOTHING` },
  // DO UPDATE, e nao DO NOTHING: com DO NOTHING as linhas que ja existiam
  // nunca receberiam as colunas novas (contrato_numero/unidade_id) — a mesma
  // armadilha de coluna congelada que escondeu o departamento do corretor.
  // Valor, taxa e datas tambem mudam no Kurole e precisam acompanhar.
  conversao: { cols: 13, sql: (n) => `INSERT INTO conversoes (id,imovel_id,midia_id,locacao_venda,valor,taxa,data_inicio,data_assinatura,data_efetivacao,finalidade,contrato_numero,unidade_id,comissao_valor) VALUES ${n} ON CONFLICT (id) DO UPDATE SET imovel_id=EXCLUDED.imovel_id,locacao_venda=EXCLUDED.locacao_venda,valor=EXCLUDED.valor,taxa=EXCLUDED.taxa,data_inicio=EXCLUDED.data_inicio,data_assinatura=EXCLUDED.data_assinatura,data_efetivacao=EXCLUDED.data_efetivacao,contrato_numero=EXCLUDED.contrato_numero,unidade_id=EXCLUDED.unidade_id,comissao_valor=EXCLUDED.comissao_valor` },
  conversao_aten: { cols: 4, sql: (n) => `INSERT INTO conversao_corretores (id,conversao_id,corretor_id,percentual) VALUES ${n} ON CONFLICT (id) DO NOTHING` },
  midia: { cols: 3, sql: (n) => `INSERT INTO midias (id,nome,ativo) VALUES ${n} ON CONFLICT (id) DO UPDATE SET nome=EXCLUDED.nome` },
  temperatura: { cols: 4, sql: (n) => `INSERT INTO temperaturas (id,nome,cor,ordem) VALUES ${n} ON CONFLICT (id) DO UPDATE SET nome=EXCLUDED.nome,cor=EXCLUDED.cor` },
  pre_aten: { cols: 9, sql: (n) => `INSERT INTO pre_atendimentos (id,origem_id,finalidade_id,corretor_destino_id,cliente_id,lead_id,descricao,data,pendente) VALUES ${n} ON CONFLICT (id) DO NOTHING` },
  log_colab_prop: { cols: 12, sql: (n) => `INSERT INTO acessos_proprietario (id,imovel_id,proprietario_id,corretor_id,unidade_id,departamento_id,ordem_id,locacao_venda,data,ip,app,origem) VALUES ${n} ON CONFLICT (id) DO NOTHING` },
  /*
   * Em 23/12/2026 so `nome` era reescrito aqui, e so os codigos de situacao e
   * o endereco nos imoveis: o bairro, a cidade e o tipo do empreendimento
   * ficaram congelados com o texto da PRIMEIRA importacao — 2.299 condominios
   * ainda com "S\u00e3o Jos\u00e9" quebrado em latin1 depois do conserto de
   * encoding de 09/12, e o `tipo_imovel` dos imoveis em tres grafias ao mesmo
   * tempo. Pior: `edificio_id` tambem estava de fora, entao mudar o
   * condominio de um imovel no Kurole nunca chegava ao BI.
   */
  edificio: { cols: 10, sql: (n) => `INSERT INTO empreendimentos (id,nome,endereco,bairro,cidade,estado,tipo,lancamento,status_id,valor_condominio) VALUES ${n} ON CONFLICT (id) DO UPDATE SET nome=EXCLUDED.nome,endereco=EXCLUDED.endereco,bairro=EXCLUDED.bairro,cidade=EXCLUDED.cidade,estado=EXCLUDED.estado,tipo=EXCLUDED.tipo,lancamento=EXCLUDED.lancamento,status_id=EXCLUDED.status_id,valor_condominio=EXCLUDED.valor_condominio` },
};

async function flushBatch(table) {
  const rows = batches[table];
  if (!rows || rows.length === 0) return;

  const q = QUERIES[table];
  const params = [];
  const placeholders = [];

  for (let i = 0; i < rows.length; i++) {
    const row = rows[i];
    const offset = i * q.cols;
    const ph = [];
    for (let j = 0; j < q.cols; j++) {
      params.push(row[j]);
      ph.push(`$${offset + j + 1}`);
    }
    placeholders.push(`(${ph.join(",")})`);
  }

  try {
    await client.query(q.sql(placeholders.join(",")), params);
    stats[table] = (stats[table] || 0) + rows.length;
  } catch (e) {
    if (!loggedErrors[table + '_batch']) {
      loggedErrors[table + '_batch'] = true;
      console.error(`\n⚠️ Batch falhou para ${table}: ${e.message.substring(0,200)}`);
    }
    // Fallback: try one by one
    if (!loggedErrors) loggedErrors = {};
    for (const row of rows) {
      try {
        const ph = row.map((_, j) => `$${j + 1}`).join(",");
        await client.query(q.sql(`(${ph})`), row);
        stats[table] = (stats[table] || 0) + 1;
      } catch (e2) {
        errors++;
        if (!loggedErrors[table]) {
          loggedErrors[table] = true;
          console.error(`\n❌ Erro em ${table}: ${e2.message}`);
          console.error(`   Row sample: [${row.slice(0,5).join(', ')}...]`);
          console.error(`   Expected cols: ${q.cols}`);
          console.error(`   Got cols: ${row.length}`);
        }
      }
    }
  }

  batches[table] = [];
}

async function addToBatch(table, columns, rows) {
  if (!batches[table]) batches[table] = [];

  const completa = TABELAS_COMPLETAS[table];
  if (completa && !idsVistos[table]) idsVistos[table] = new Set();

  for (const v of rows) {
    const mapped = mapRow(table, columns, v);
    if (mapped) {
      // mapped[0] e sempre o id — e o que diz quem AINDA existe no Kurole.
      if (completa) idsVistos[table].add(Number(mapped[0]));
      batches[table].push(mapped);
      if (batches[table].length >= BATCH_SIZE) {
        await flushBatch(table);
      }
    }
  }
}

async function processFile(filePath) {
  console.log(`\n📦 Importando (modo rápido): ${filePath}`);
  console.log("⏳ Processando...\n");

  const { Transform } = require("stream");
  const startTime = Date.now();

  // Custom line-skipping transform: detects INSERT INTO non-target tables
  // and replaces their data with a short skip marker, preventing huge lines from entering memory
  let skipMode = false;
  let headerBuf = "";
  let headerChecked = false;

  const lineSkipper = new Transform({
    transform(chunk, encoding, callback) {
      if (skipMode) {
        // Scan chunk for newline to end skip
        const nl = chunk.indexOf(10); // \n
        if (nl !== -1) {
          skipMode = false;
          headerBuf = "";
          headerChecked = false;
          // Pass the rest after newline
          callback(null, chunk.slice(nl + 1));
        } else {
          callback(); // skip entire chunk
        }
        return;
      }

      // Check if chunk starts a new INSERT INTO non-target table
      // We need to detect this at chunk boundaries
      let start = 0;
      let result = [];

      for (let i = 0; i < chunk.length; i++) {
        if (chunk[i] === 10) { // newline
          headerBuf = "";
          headerChecked = false;
          continue;
        }

        if (!headerChecked && headerBuf.length < 60) {
          headerBuf += String.fromCharCode(chunk[i]);

          // Check once we have enough of the header
          const insertMatch = headerBuf.match(/^INSERT INTO `(\w+)`/);
          if (insertMatch) {
            headerChecked = true;
            if (!TABLES_TO_IMPORT.includes(insertMatch[1])) {
              // Skip this entire line - find next newline
              const nl = chunk.indexOf(10, i);
              if (nl !== -1) {
                // Replace skipped content with empty, continue after newline
                result.push(chunk.slice(start, i - headerBuf.length + 1));
                result.push(Buffer.from("-- SKIPPED\n"));
                start = nl + 1;
                i = nl;
                headerBuf = "";
                headerChecked = false;
              } else {
                // No newline in this chunk, enter skip mode
                result.push(chunk.slice(start, i - headerBuf.length + 1));
                result.push(Buffer.from("-- SKIPPED\n"));
                skipMode = true;
                callback(null, Buffer.concat(result));
                return;
              }
            }
          }
        }
      }

      result.push(chunk.slice(start));
      callback(null, Buffer.concat(result));
    }
  });

  const fileStream = fs.createReadStream(filePath);
  const gunzip = zlib.createGunzip();
  // O dump vem com `SET NAMES utf8mb4` — decodificar como utf8. Decodificar como
  // latin1 (como este script fazia até 09/12/2026) duplo-codifica os acentos
  // ("São" grava como "SÃ£o"). Confirmado comparando os bytes reais do dump.
  const decoded = fileStream.pipe(gunzip).pipe(lineSkipper);
  decoded.setEncoding("utf8");
  const rl = readline.createInterface({ input: decoded, crlfDelay: Infinity });

  let insertBuffer = "";
  let insertBufferTable = "";
  let lineCount = 0;

  for await (const line of rl) {
    lineCount++;
    if (lineCount % 5000 === 0) {
      const elapsed = ((Date.now() - startTime) / 1000).toFixed(0);
      const total = Object.values(stats).reduce((a, b) => a + b, 0);
      process.stdout.write(`\r📄 ${(lineCount / 1000).toFixed(0)}k linhas | ${total.toLocaleString()} importados | ${errors} erros | ${elapsed}s`);
    }

    if (line.startsWith("-- SKIPPED")) continue;

    const createMatch = line.match(/^CREATE TABLE `(\w+)`/);
    if (createMatch) {
      if (currentTable && currentColumns.length > 0) tableColumns[currentTable] = [...currentColumns];
      currentTable = createMatch[1]; currentColumns = []; continue;
    }
    if (currentTable && line.match(/^\s+`(\w+)`/) && !line.includes("PRIMARY KEY") && !line.includes("KEY `") && !line.includes("UNIQUE KEY")) {
      const m = line.match(/^\s+`(\w+)`/); if (m) currentColumns.push(m[1]);
    }
    if (currentTable && (line.includes("ENGINE=") || line.startsWith(") "))) {
      if (currentColumns.length > 0) tableColumns[currentTable] = [...currentColumns];
    }

    if (line.startsWith("INSERT INTO")) {
      const tableMatch = line.match(/INSERT INTO `(\w+)`/);
      if (!tableMatch) continue;

      if (!TABLES_TO_IMPORT.includes(tableMatch[1])) continue;

      insertBuffer = line;
      insertBufferTable = tableMatch[1];
      if (!line.endsWith(";")) continue;

      let colsForTable = [];
      const colsMatch = insertBuffer.match(/INSERT INTO `\w+` \(([^)]+)\)/);
      if (colsMatch) colsMatch[1].split(",").forEach(c => colsForTable.push(c.trim().replace(/`/g, "")));
      else colsForTable = tableColumns[insertBufferTable] || [];
      const rows = parseInsertLine(insertBuffer);
      if (rows.length > 0 && colsForTable.length > 0) await addToBatch(insertBufferTable, colsForTable, rows);
      insertBuffer = "";
      insertBufferTable = "";
      continue;
    }

    if (insertBuffer) {
      insertBuffer += line;
      if (line.endsWith(";")) {
        let colsForTable = [];
        const colsMatch = insertBuffer.match(/INSERT INTO `\w+` \(([^)]+)\)/);
        if (colsMatch) colsMatch[1].split(",").forEach(c => colsForTable.push(c.trim().replace(/`/g, "")));
        else colsForTable = tableColumns[insertBufferTable] || [];
        const rows = parseInsertLine(insertBuffer);
        if (rows.length > 0 && colsForTable.length > 0) await addToBatch(insertBufferTable, colsForTable, rows);
        insertBuffer = "";
        insertBufferTable = "";
      }
    }
  }

  // Flush remaining batches
  for (const table of TABLES_TO_IMPORT) {
    await flushBatch(table);
  }

  const elapsed = ((Date.now() - startTime) / 1000).toFixed(0);
  console.log(`\n\n✅ Importação concluída em ${elapsed}s!\n`);
  console.log("📊 Registros importados:");
  for (const [table, count] of Object.entries(stats)) {
    console.log(`   ${table}: ${count.toLocaleString()}`);
  }
  console.log(`   ⚠️ Erros ignorados: ${errors}`);

  await marcarRemovidos();
  await detectarSaidasDisponivel();
  await podarAcessos();

  try {
    await client.query(`INSERT INTO importacoes (tipo,arquivo,registros,status) VALUES ($1,$2,$3,$4)`,
      ['ksi', filePath, Object.values(stats).reduce((a, b) => a + b, 0), 'ok']);
  } catch (e) {}
}

/**
 * Apaga o log de acesso ao proprietario mais velho que a janela (120 dias).
 *
 * O corte na ENTRADA (CORTE_ACESSOS no mapRow) impede linha velha de entrar,
 * mas nao tira a que ja esta aqui: sem esta poda a tabela so cresceria, e o
 * projeto Neon esta em 82% do teto de 512 MB. Diferente de `removido_em`,
 * aqui e DELETE mesmo — nao e "sumiu do Kurole", e "saiu da janela".
 */
async function podarAcessos() {
  const r = await client.query(
    `DELETE FROM acessos_proprietario WHERE data < $1`, [CORTE_ACESSOS]);
  const { rows: [{ n }] } = await client.query(
    `SELECT count(*)::int n FROM acessos_proprietario`);
  console.log(`\n🔒 Acesso a proprietarios: ${n.toLocaleString()} linhas na janela de 120 dias (${r.rowCount} podada(s))`);
}

/**
 * Marca o que sumiu do Kurole e desmarca o que voltou.
 *
 * TRAVA DE SEGURANCA: se o dump trouxe menos de 90% das linhas que o BI tem,
 * alguma coisa deu errado (arquivo truncado, parse quebrado, tabela que mudou
 * de nome) — e marcar em massa apagaria a base da tela. Nesse caso o passo e
 * pulado com aviso, e a importacao dos dados continua valendo.
 */
async function marcarRemovidos() {
  console.log("\n🧹 Conferindo o que sumiu do Kurole:");
  for (const [tabelaDump, tabelaBI] of Object.entries(TABELAS_COMPLETAS)) {
    const ids = idsVistos[tabelaDump];
    if (!ids || ids.size === 0) {
      console.log(`   ${tabelaBI}: dump nao trouxe nada — pulado`);
      continue;
    }
    const { rows: [{ n: totalBI }] } = await client.query(`SELECT count(*)::int n FROM ${tabelaBI}`);
    if (ids.size < totalBI * 0.9) {
      console.log(`   ⚠️ ${tabelaBI}: dump trouxe ${ids.size} de ${totalBI} no BI (<90%) — NAO marquei, dump suspeito`);
      continue;
    }

    const lista = [...ids];
    const marcou = await client.query(
      `UPDATE ${tabelaBI} SET removido_em = NOW()
       WHERE removido_em IS NULL AND NOT (id = ANY($1::int[]))`, [lista]);
    // Voltou a aparecer: o Kurole pode restaurar um registro, e a marca sai.
    const voltou = await client.query(
      `UPDATE ${tabelaBI} SET removido_em = NULL
       WHERE removido_em IS NOT NULL AND id = ANY($1::int[])`, [lista]);
    const { rows: [{ n: removidos }] } = await client.query(
      `SELECT count(*)::int n FROM ${tabelaBI} WHERE removido_em IS NOT NULL`);
    console.log(`   ${tabelaBI}: +${marcou.rowCount} removido(s), -${voltou.rowCount} de volta, ${removidos} marcado(s) no total`);
  }
}

/**
 * Detecta imóveis que saíram do status Disponível desde o import anterior
 * (04/12/2026) — comparando contra `imovel_situacao_snapshot`, a FOTO do fim
 * do import anterior, nunca contra `imoveis` (já sobrescrito pelo import de
 * hoje). Sem essa tabela à parte não há como saber o valor "de ontem": o
 * dump é sempre o estado atual, não um histórico.
 *
 * Grava em `imovel_eventos` (tipo='saiu_disponivel') com `detectado_em =
 * NOW()` — é essa data (não uma data vinda do Kurole, que não existe) que o
 * filtro temporal da aba Imóveis e o e-mail diário usam.
 *
 * "Nova captação" NÃO entra aqui: não precisa de histórico próprio, sai
 * direto de `imovel_captadores.data` + `imoveis.data_cadastro` (mesma regra
 * já validada em scripts/produtividade-mes.js).
 */
async function detectarSaidasDisponivel() {
  const primeiraVez = (await client.query(`SELECT count(*)::int n FROM imovel_situacao_snapshot`)).rows[0].n === 0;

  const saiuVenda = await client.query(`
    INSERT INTO imovel_eventos (imovel_id, tipo, operacao)
    SELECT i.id, 'saiu_disponivel', 'V'
    FROM imoveis i
    JOIN imovel_situacao_snapshot s ON s.imovel_id = i.id
    WHERE i.removido_em IS NULL
      AND i.locacao_venda LIKE '%V%'
      AND s.situacao_codigo_venda = 1
      AND i.situacao_codigo_venda IS DISTINCT FROM 1
    RETURNING id`);

  const saiuLocacao = await client.query(`
    INSERT INTO imovel_eventos (imovel_id, tipo, operacao)
    SELECT i.id, 'saiu_disponivel', 'L'
    FROM imoveis i
    JOIN imovel_situacao_snapshot s ON s.imovel_id = i.id
    WHERE i.removido_em IS NULL
      AND i.locacao_venda LIKE '%L%'
      AND s.situacao_codigo_locacao = 1
      AND i.situacao_codigo_locacao IS DISTINCT FROM 1
    RETURNING id`);

  // Atualiza a foto para o estado de HOJE — é contra ela que o próximo
  // import vai comparar.
  await client.query(`
    INSERT INTO imovel_situacao_snapshot (imovel_id, locacao_venda, situacao_codigo_venda, situacao_codigo_locacao, atualizado_em)
    SELECT id, locacao_venda, situacao_codigo_venda, situacao_codigo_locacao, NOW() FROM imoveis
    ON CONFLICT (imovel_id) DO UPDATE SET
      locacao_venda = EXCLUDED.locacao_venda,
      situacao_codigo_venda = EXCLUDED.situacao_codigo_venda,
      situacao_codigo_locacao = EXCLUDED.situacao_codigo_locacao,
      atualizado_em = NOW()`);

  console.log(`\n📤 Saíram de Disponível: ${saiuVenda.rowCount} venda(s), ${saiuLocacao.rowCount} locação(ões)` +
    (primeiraVez ? " — primeira importação com a foto: sem base de comparação ainda, nada detectado hoje de propósito" : ""));
}

async function main() {
  const filePath = process.argv[2];
  if (!filePath) { console.error("❌ Uso: node scripts/import-ksi-fast.js caminho/para/backup.sql.gz"); process.exit(1); }
  if (!fs.existsSync(filePath)) { console.error(`❌ Arquivo não encontrado: ${filePath}`); process.exit(1); }

  client = new Client({ connectionString: process.env.DATABASE_URL, ssl: { rejectUnauthorized: false } });
  await client.connect();
  console.log("✅ Conectado ao banco!");

  await processFile(filePath);

  await client.end();
}

main().catch(err => { console.error("❌ Erro:", err.message); process.exit(1); });
