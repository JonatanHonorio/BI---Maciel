/**
 * Lê um documento fotografado pelo corretor e devolve os campos do cadastro
 * (29/12/2026, pedido do Jonatan).
 *
 * O que entra: a foto do RG, da CNH, do comprovante de endereço ou da
 * certidão que o corretor acabou de anexar em /venda ou /locacao. O que sai:
 * os mesmos campos que ele digitaria à mão — e NADA MAIS. O resultado é
 * SUGESTÃO: quem confirma é o corretor, na tela, antes de enviar.
 *
 * Em 30/12/2026 entrou a MATRÍCULA do imóvel, que é outro tipo de leitura:
 * não tem "titular", tem um histórico de atos em ordem, e o que interessa é
 * quem é o dono no fim dele. Ver `extrairMatricula`.
 *
 * Duas escolhas que valem explicação:
 *
 * - **Modelo barato.** `claude-haiku-5-5` dá conta de documento impresso e
 *   custa centavos por foto, que no volume da Maciel (~115 negócios por mês)
 *   é o que mantém a conta irrelevante. Se a leitura começar a errar em RG
 *   antigo ou foto ruim, trocar para um modelo maior é mudar esta constante.
 * - **O CPF é conferido por conta, não por leitura.** O dígito verificador é
 *   matemática: se não fechar, o campo volta vazio em vez de entrar errado
 *   no contrato. É a única garantia aqui que não depende de ninguém ter lido
 *   certo.
 */

export const MODELO = "claude-haiku-5-5";
const URL_API = "https://api.anthropic.com/v1/messages";

/**
 * Tabela de preços do Haiku 5.5, em dólares por milhão de tokens, faixa de
 * prompt até 100 mil (a única em que uma foto de documento cai). Lida em
 * 29/12/2026 na página de preços da Anthropic.
 *
 * Fica aqui, no código, porque não existe jeito de perguntar: o relatório
 * de custo da Anthropic exige chave de ADMINISTRADOR, que conta individual
 * não pode criar, e endpoint de saldo não existe. Se o preço mudar, muda
 * aqui — e o que já foi gravado continua com o custo da época, que é o
 * certo.
 */
const PRECO_POR_MTOK = { entrada: 0.1, saida: 0.5, cacheLeitura: 0.01 };

export interface Uso {
  modelo: string;
  tokens_entrada: number;
  tokens_saida: number;
  tokens_cache_leitura: number;
  /** Centavos de dólar, com casas decimais: uma leitura custa menos de 1. */
  custo_centavos: number;
}

function calcularUso(u: Record<string, unknown> | undefined): Uso | undefined {
  if (!u) return undefined;
  const entrada = Number(u.input_tokens) || 0;
  const saida = Number(u.output_tokens) || 0;
  const cache = Number(u.cache_read_input_tokens) || 0;
  const dolares =
    (entrada * PRECO_POR_MTOK.entrada +
      saida * PRECO_POR_MTOK.saida +
      cache * PRECO_POR_MTOK.cacheLeitura) /
    1_000_000;
  return {
    modelo: MODELO,
    tokens_entrada: entrada,
    tokens_saida: saida,
    tokens_cache_leitura: cache,
    custo_centavos: dolares * 100,
  };
}

/** Os mesmos campos do formulário — nada fora desta lista é aproveitado. */
export interface CamposPessoa {
  nome?: string;
  cpf?: string;
  rg?: string;
  rg_emissor?: string;
  estado_civil?: string;
  nacionalidade?: string;
  profissao?: string;
  endereco?: string;
  bairro?: string;
  cidade?: string;
  estado?: string;
  cep?: string;
  celular?: string;
  email?: string;
}

const ESTADOS_CIVIS = [
  "Solteiro(a)", "Casado(a)", "Divorciado(a)", "Viúvo(a)", "União estável", "Separado(a)",
];

/** As propriedades de uma pessoa, repetidas na ferramenta da matrícula. */
const CAMPOS_PESSOA_SCHEMA = {
  nome: { type: "string", description: "Nome completo do titular, como está escrito." },
  cpf: { type: "string", description: "Só os 11 dígitos." },
  rg: { type: "string", description: "Número do RG, com os dígitos como aparecem." },
  rg_emissor: { type: "string", description: "Órgão emissor e UF, ex.: SSP/SP." },
  estado_civil: { type: "string", enum: ESTADOS_CIVIS },
  nacionalidade: { type: "string" },
  profissao: { type: "string" },
  endereco: { type: "string", description: "Rua, número e complemento, sem bairro/cidade." },
  bairro: { type: "string" },
  cidade: { type: "string" },
  estado: { type: "string", description: "Sigla de duas letras." },
  cep: { type: "string", description: "Só os 8 dígitos." },
} as const;

const FERRAMENTA = {
  name: "preencher_cadastro",
  description:
    "Devolve os dados pessoais encontrados no documento. Deixe de fora " +
    "qualquer campo que não esteja escrito no documento — não invente nem " +
    "deduza.",
  input_schema: {
    type: "object" as const,
    properties: {
      ...CAMPOS_PESSOA_SCHEMA,
      celular: { type: "string", description: "Só dígitos, com DDD." },
      email: { type: "string" },
    },
  },
};

const INSTRUCAO =
  "Você lê documentos brasileiros (RG, CNH, CPF, comprovante de endereço, " +
  "certidão de nascimento ou casamento) para preencher o cadastro de um " +
  "contrato imobiliário.\n\n" +
  "Regras:\n" +
  "- Transcreva apenas o que está LEGÍVEL no documento. Campo ilegível, " +
  "cortado ou ausente fica de fora.\n" +
  "- Nunca deduza: não complete nome abreviado, não adivinhe o estado pela " +
  "cidade, não invente dígito que não dá para ler.\n" +
  "- Em comprovante de endereço, o nome é o do titular da conta.\n" +
  "- Em certidão de casamento, o estado civil é Casado(a).\n" +
  "- Se o documento não for nenhum desses, devolva o objeto vazio.";

/** CPF só entra se o dígito verificador fechar — senão volta vazio. */
export function cpfValido(bruto: string): boolean {
  const d = bruto.replace(/\D/g, "");
  if (d.length !== 11 || /^(\d)\1{10}$/.test(d)) return false;
  for (const corte of [9, 10]) {
    let soma = 0;
    for (let i = 0; i < corte; i++) soma += Number(d[i]) * (corte + 1 - i);
    const resto = (soma * 10) % 11 % 10;
    if (resto !== Number(d[corte])) return false;
  }
  return true;
}

const so = (v: unknown, max: number) => String(v ?? "").trim().slice(0, max);

/** Tira o que não serve antes de a sugestão chegar na tela do corretor. */
function limpar(bruto: Record<string, unknown>): CamposPessoa {
  const out: CamposPessoa = {};
  const texto = (k: keyof CamposPessoa, max = 120) => {
    const v = so(bruto[k], max);
    if (v) out[k] = v;
  };
  texto("nome");
  texto("rg", 30);
  texto("rg_emissor", 20);
  texto("nacionalidade", 40);
  texto("profissao", 60);
  texto("endereco", 200);
  texto("bairro", 80);
  texto("cidade", 80);
  texto("email", 120);

  const cpf = so(bruto.cpf, 20).replace(/\D/g, "");
  if (cpfValido(cpf)) out.cpf = cpf;

  const cep = so(bruto.cep, 20).replace(/\D/g, "");
  if (cep.length === 8) out.cep = cep;

  const uf = so(bruto.estado, 10).toUpperCase().replace(/[^A-Z]/g, "");
  if (uf.length === 2) out.estado = uf;

  const cel = so(bruto.celular, 30).replace(/\D/g, "");
  if (cel.length >= 10 && cel.length <= 13) out.celular = cel;

  const ec = so(bruto.estado_civil, 20);
  if (ESTADOS_CIVIS.includes(ec)) out.estado_civil = ec;
  return out;
}

export interface Leitura {
  campos: CamposPessoa;
  /** Falhou por motivo que não é culpa do corretor — a tela não grita. */
  erro?: string;
  /** O que esta chamada gastou. Ausente quando nem chegou a chamar. */
  uso?: Uso;
}

interface Resposta {
  input?: Record<string, unknown>;
  erro?: string;
  uso?: Uso;
}

/**
 * A chamada em si, comum às duas leituras. Nunca estoura: leitura é um
 * extra, e um erro aqui não pode impedir o documento de ser guardado nem o
 * corretor de digitar à mão.
 */
async function chamar(
  bytes: ArrayBuffer,
  mime: string,
  ferramenta: { name: string; description: string; input_schema: object },
  instrucao: string,
  pedido: string,
  maxTokens: number
): Promise<Resposta> {
  const chave = process.env.ANTHROPIC_API_KEY;
  if (!chave) return { erro: "leitura desligada" };

  const base64 = Buffer.from(bytes).toString("base64");
  const bloco =
    mime === "application/pdf"
      ? { type: "document", source: { type: "base64", media_type: "application/pdf", data: base64 } }
      : { type: "image", source: { type: "base64", media_type: mime, data: base64 } };

  try {
    const r = await fetch(URL_API, {
      method: "POST",
      headers: {
        "x-api-key": chave,
        "anthropic-version": "2023-06-01",
        "content-type": "application/json",
      },
      body: JSON.stringify({
        model: MODELO,
        max_tokens: maxTokens,
        system: instrucao,
        tools: [ferramenta],
        tool_choice: { type: "tool", name: ferramenta.name },
        messages: [{ role: "user", content: [bloco, { type: "text", text: pedido }] }],
      }),
      signal: AbortSignal.timeout(60_000),
    });

    if (!r.ok) {
      const corpo = await r.text().catch(() => "");
      console.error("extrair-documento: API devolveu", r.status, corpo.slice(0, 300));
      return { erro: "leitura indisponível" };
    }

    const j = (await r.json()) as {
      content?: { type: string; name?: string; input?: Record<string, unknown> }[];
      usage?: Record<string, unknown>;
    };
    // Chamada que não devolveu campo nenhum também foi cobrada: o uso vai
    // junto de qualquer jeito, senão a conta fica menor do que a real.
    const uso = calcularUso(j.usage);
    const bloco2 = j.content?.find((c) => c.type === "tool_use" && c.name === ferramenta.name);
    return { input: bloco2?.input, uso };
  } catch (e) {
    console.error("extrair-documento: falhou", e);
    return { erro: "leitura indisponível" };
  }
}

/** Lê um documento de pessoa (RG, CNH, comprovante, certidão). */
export async function extrairDocumento(
  bytes: ArrayBuffer,
  mime: string,
  rotulo?: string | null
): Promise<Leitura> {
  const r = await chamar(
    bytes,
    mime,
    FERRAMENTA,
    INSTRUCAO,
    rotulo
      ? `O corretor marcou este documento como "${rotulo}". Leia os dados do titular.`
      : "Leia os dados do titular deste documento.",
    1024
  );
  if (!r.input) return { campos: {}, erro: r.erro, uso: r.uso };
  return { campos: limpar(r.input), uso: r.uso };
}

/* ------------------------------------------------------------------ *
 * MATRÍCULA DO IMÓVEL                                                 *
 * ------------------------------------------------------------------ */

const FERRAMENTA_MATRICULA = {
  name: "preencher_proprietarios",
  description:
    "Devolve quem é o proprietário ATUAL do imóvel segundo a matrícula, e " +
    "os ônus que pesam sobre ele. Deixe de fora qualquer campo que não " +
    "esteja escrito no documento.",
  input_schema: {
    type: "object" as const,
    properties: {
      proprietarios: {
        type: "array",
        description:
          "Quem adquiriu no último ato de transmissão. Vazio se não der para saber.",
        items: { type: "object", properties: CAMPOS_PESSOA_SCHEMA },
      },
      ato: {
        type: "string",
        description: "O ato que transferiu, ex.: 'R.03 - Doação - 14/03/2019'.",
      },
      onus: {
        type: "array",
        items: { type: "string" },
        description:
          "Gravames ativos, um por item, com o credor e o valor quando houver.",
      },
      matricula: { type: "string", description: "Número da matrícula." },
    },
    required: ["proprietarios"],
  },
};

/**
 * A armadilha que esta instrução existe para evitar: numa matrícula com
 * financiamento, o nome que mais salta aos olhos é o do BANCO — ele aparece
 * em maiúsculas, em negrito, com CNPJ. Mas na alienação fiduciária e na
 * penhora o banco é credor, não dono. Pedido do Jonatan em 30/12/2026:
 * "quando existe saldo devedor, não considere o banco".
 *
 * A outra é o primeiro quadro: quem está lá é o dono de quando a matrícula
 * foi aberta, às vezes décadas atrás. O dono de hoje está no FIM.
 */
const INSTRUCAO_MATRICULA = `Você lê MATRÍCULAS de Registro de Imóveis brasileiras para descobrir quem é o dono do imóvel hoje.

A matrícula é cronológica: o primeiro quadro descreve o imóvel e o proprietário da época, e depois vêm os atos (R.01, Av.01, R.02...), do mais antigo ao mais novo. O proprietário ATUAL é quem ADQUIRIU no ÚLTIMO ato de TRANSMISSÃO.

São atos de transmissão: compra e venda, doação, permuta, dação em pagamento, adjudicação, arrematação, formal de partilha, inventário, carta de sentença, integralização de capital, incorporação.

NÃO são proprietários, nunca:
- Banco, financeira, credor ou exequente que apareça em HIPOTECA, ALIENAÇÃO FIDUCIÁRIA, PENHORA, ARRESTO, CÉDULA DE CRÉDITO ou indisponibilidade. Quando há saldo devedor, o dono é o DEVEDOR FIDUCIANTE, não o banco, mesmo que o nome do banco esteja em destaque.
- Quem TRANSMITIU no último ato (o vendedor, o doador, o espólio).
- Confrontantes e vizinhos citados na descrição do imóvel.
- Oficial, escrevente, substituto, tabelião e testemunhas do cartório.

Se o último ato de transmissão tiver mais de um adquirente (um casal, herdeiros), liste TODOS, na ordem em que aparecem.
Se houver usufruto, o proprietário é o NU-PROPRIETÁRIO; o usufruto entra em "onus".
Transcreva só o que está legível. Não deduza, não complete nome abreviado, não invente dígito.
Se o documento não for uma matrícula, devolva "proprietarios" vazio.`;

export interface LeituraMatricula {
  /** O dono de hoje. Mais de um quando o último ato teve vários adquirentes. */
  proprietarios: CamposPessoa[];
  /** O ato que transferiu, para a tela dizer de onde tirou o nome. */
  ato?: string;
  /** Penhora, hipoteca, alienação fiduciária, usufruto — vira aviso na tela. */
  onus: string[];
  matricula?: string;
  erro?: string;
  uso?: Uso;
}

/**
 * Lê a matrícula e devolve quem é o dono — o que o corretor copiaria à mão
 * para o bloco do vendedor.
 *
 * O limite de 2048 tokens de saída é o dobro do outro: a matrícula pode ter
 * um casal de proprietários mais uma lista de ônus, e cortar no meio
 * devolveria JSON quebrado, ou seja, leitura perdida e paga.
 */
export async function extrairMatricula(
  bytes: ArrayBuffer,
  mime: string
): Promise<LeituraMatricula> {
  const r = await chamar(
    bytes,
    mime,
    FERRAMENTA_MATRICULA,
    INSTRUCAO_MATRICULA,
    "Esta é a matrícula do imóvel. Quem é o proprietário atual?",
    2048
  );
  if (!r.input) return { proprietarios: [], onus: [], erro: r.erro, uso: r.uso };

  const brutos = Array.isArray(r.input.proprietarios) ? r.input.proprietarios : [];
  const proprietarios = brutos
    .slice(0, 6)
    .filter((p): p is Record<string, unknown> => !!p && typeof p === "object")
    .map((p) => limpar(p))
    // Pessoa sem nome não serve para preencher ficha nenhuma.
    .filter((p) => !!p.nome);

  const onus = (Array.isArray(r.input.onus) ? r.input.onus : [])
    .slice(0, 8)
    .map((o) => so(o, 300))
    .filter(Boolean);

  return {
    proprietarios,
    ato: so(r.input.ato, 120) || undefined,
    onus,
    matricula: so(r.input.matricula, 40) || undefined,
    uso: r.uso,
  };
}
