/**
 * Lê um documento fotografado pelo corretor e devolve os campos do cadastro
 * (29/12/2026, pedido do Jonatan).
 *
 * O que entra: a foto do RG, da CNH, do comprovante de endereço ou da
 * certidão que o corretor acabou de anexar em /venda ou /locacao. O que sai:
 * os mesmos campos que ele digitaria à mão — e NADA MAIS. O resultado é
 * SUGESTÃO: quem confirma é o corretor, na tela, antes de enviar.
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

const FERRAMENTA = {
  name: "preencher_cadastro",
  description:
    "Devolve os dados pessoais encontrados no documento. Deixe de fora " +
    "qualquer campo que não esteja escrito no documento — não invente nem " +
    "deduza.",
  input_schema: {
    type: "object" as const,
    properties: {
      nome: { type: "string", description: "Nome completo do titular, como está escrito." },
      cpf: { type: "string", description: "Só os 11 dígitos." },
      rg: { type: "string", description: "Número do RG, com os dígitos como aparecem." },
      rg_emissor: { type: "string", description: "Órgão emissor e UF, ex.: SSP/SP." },
      estado_civil: {
        type: "string",
        enum: ["Solteiro(a)", "Casado(a)", "Divorciado(a)", "Viúvo(a)", "União estável", "Separado(a)"],
      },
      nacionalidade: { type: "string" },
      profissao: { type: "string" },
      endereco: { type: "string", description: "Rua, número e complemento, sem bairro/cidade." },
      bairro: { type: "string" },
      cidade: { type: "string" },
      estado: { type: "string", description: "Sigla de duas letras." },
      cep: { type: "string", description: "Só os 8 dígitos." },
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
  if (["Solteiro(a)", "Casado(a)", "Divorciado(a)", "Viúvo(a)", "União estável", "Separado(a)"].includes(ec)) {
    out.estado_civil = ec;
  }
  return out;
}

export interface Leitura {
  campos: CamposPessoa;
  /** Falhou por motivo que não é culpa do corretor — a tela não grita. */
  erro?: string;
  /** O que esta chamada gastou. Ausente quando nem chegou a chamar. */
  uso?: Uso;
}

/**
 * Lê um arquivo e devolve os campos. Nunca estoura: leitura é um extra, e
 * um erro aqui não pode impedir o documento de ser guardado nem o corretor
 * de digitar à mão.
 */
export async function extrairDocumento(
  bytes: ArrayBuffer,
  mime: string,
  rotulo?: string | null
): Promise<Leitura> {
  const chave = process.env.ANTHROPIC_API_KEY;
  if (!chave) return { campos: {}, erro: "leitura desligada" };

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
        max_tokens: 1024,
        system: INSTRUCAO,
        tools: [FERRAMENTA],
        tool_choice: { type: "tool", name: FERRAMENTA.name },
        messages: [
          {
            role: "user",
            content: [
              bloco,
              {
                type: "text",
                text: rotulo
                  ? `O corretor marcou este documento como "${rotulo}". Leia os dados do titular.`
                  : "Leia os dados do titular deste documento.",
              },
            ],
          },
        ],
      }),
      signal: AbortSignal.timeout(45_000),
    });

    if (!r.ok) {
      const corpo = await r.text().catch(() => "");
      console.error("extrair-documento: API devolveu", r.status, corpo.slice(0, 300));
      return { campos: {}, erro: "leitura indisponível" };
    }

    const j = (await r.json()) as {
      content?: { type: string; name?: string; input?: Record<string, unknown> }[];
      usage?: Record<string, unknown>;
    };
    const uso = calcularUso(j.usage);
    const usoFerramenta = j.content?.find((c) => c.type === "tool_use" && c.name === FERRAMENTA.name);
    // Chamada que não devolveu campo nenhum também foi cobrada: o uso vai
    // junto de qualquer jeito, senão a conta fica menor do que a real.
    if (!usoFerramenta?.input) return { campos: {}, uso };
    return { campos: limpar(usoFerramenta.input), uso };
  } catch (e) {
    console.error("extrair-documento: falhou", e);
    return { campos: {}, erro: "leitura indisponível" };
  }
}
