import fs from "node:fs/promises";
import path from "node:path";
import JSZip from "jszip";

/**
 * Monta o rascunho do contrato a partir do card que o corretor acabou de
 * mandar em /venda (29/12/2026, pedido do Jonatan).
 *
 * O que isto é e o que NÃO é:
 *
 * - É um **rascunho**. Preenche o que o formulário sabe — a qualificação das
 *   partes, que é a digitação chata, mais valor, imóvel e data — e marca com
 *   «PREENCHER: …» tudo o que só o setor de contratos sabe (dados bancários,
 *   divisão entre sinal, recursos próprios e financiamento, banco do
 *   financiamento). Sai em .docx justamente para a Ana terminar por cima.
 * - NÃO é contrato pronto para assinar, e o documento gerado diz isso na
 *   primeira linha.
 *
 * O modelo (`minutas/modelo-venda.docx`) é a minuta da casa com os "XXXXX"
 * trocados por campos nomeados, mantendo a formatação original. Para mudar o
 * texto do contrato, edita-se aquele arquivo no Word — sem tocar em código —,
 * desde que as etiquetas `{{CAMPO}}` sigam inteiras.
 */

export interface PessoaMinuta {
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
  email?: string;
}

export interface DadosMinuta {
  tipo: "venda" | "locacao";
  ref: string;
  imovelEndereco: string | null;
  valor: string;
  /** Vendedores na venda, locadores na locação — a mesma coluna do card. */
  vendedores: PessoaMinuta[];
  /** Compradores na venda, locatários na locação. */
  compradores: PessoaMinuta[];
  /** Só locação. */
  garantia?: string | null;
  garantiaDetalhe?: string | null;
  prazo?: string;
  inicio?: string;
}

/** O que o formulário não tem como saber; a adm completa no Word. */
const FALTA = (oQue: string) => `«PREENCHER: ${oQue}»`;

const MESES = [
  "janeiro", "fevereiro", "março", "abril", "maio", "junho",
  "julho", "agosto", "setembro", "outubro", "novembro", "dezembro",
];

/** Texto que vai dentro de um XML do Word nunca entra cru. */
function escaparXml(s: string): string {
  return s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

const temTexto = (v?: string) => !!(v && v.trim());

/** 12246870 → 12246-870; deixa como está o que não tiver 8 dígitos. */
function cep(v?: string): string {
  const d = (v ?? "").replace(/\D/g, "");
  return d.length === 8 ? `${d.slice(0, 5)}-${d.slice(5)}` : (v ?? "").trim();
}

/** 52998224725 → 529.982.247-25. */
function cpf(v?: string): string {
  const d = (v ?? "").replace(/\D/g, "");
  if (d.length !== 11) return (v ?? "").trim();
  return `${d.slice(0, 3)}.${d.slice(3, 6)}.${d.slice(6, 9)}-${d.slice(9)}`;
}

/**
 * A qualificação de uma pessoa como o contrato pede: nome, nacionalidade,
 * estado civil, profissão, RG, CPF, e-mail e endereço. O que falta vira
 * marca visível — campo em branco no meio de uma qualificação passa
 * despercebido, «PREENCHER» não.
 */
function qualificar(p: PessoaMinuta): string {
  const partes: string[] = [];
  partes.push(temTexto(p.nome) ? p.nome!.trim() : FALTA("nome"));
  partes.push(temTexto(p.nacionalidade) ? p.nacionalidade!.trim().toLowerCase() : "brasileiro(a)");
  if (temTexto(p.estado_civil)) partes.push(p.estado_civil!.trim().toLowerCase());
  else partes.push(FALTA("estado civil"));
  if (temTexto(p.profissao)) partes.push(p.profissao!.trim().toLowerCase());
  else partes.push(FALTA("profissão"));

  const doc = temTexto(p.rg)
    ? `portador(a) do DI nº ${p.rg!.trim()}${temTexto(p.rg_emissor) ? ` ${p.rg_emissor!.trim()}` : ""}`
    : `portador(a) do DI nº ${FALTA("RG")}`;
  partes.push(doc);
  partes.push(`inscrito(a) no CPF/MF sob o nº ${temTexto(p.cpf) ? cpf(p.cpf) : FALTA("CPF")}`);
  if (temTexto(p.email)) partes.push(`e-mail: ${p.email!.trim()}`);

  const endereco = [
    p.endereco?.trim(),
    p.bairro?.trim(),
    [p.cidade?.trim(), p.estado?.trim()].filter(Boolean).join(" - "),
    temTexto(p.cep) ? `CEP ${cep(p.cep)}` : "",
  ]
    .filter((x) => x)
    .join(", ");
  partes.push(
    endereco ? `residente e domiciliado(a) à ${endereco}` : `residente e domiciliado(a) ${FALTA("endereço")}`
  );

  return partes.join(", ");
}

function juntar(pessoas: PessoaMinuta[]): string {
  const qs = pessoas.map(qualificar);
  if (qs.length === 1) return qs[0];
  return qs.slice(0, -1).join("; ") + "; e " + qs[qs.length - 1];
}

/**
 * O valor digitado pelo corretor é texto livre ("100000", "R$ 350.000,00",
 * "350 mil"). Aqui só se limpa o que dá para limpar: número vira formato
 * brasileiro, o resto passa como veio, porque inventar valor em contrato é
 * pior do que deixar o que a pessoa escreveu.
 */
function valorLegivel(bruto: string): string {
  const t = (bruto ?? "").trim();
  if (!t) return FALTA("valor da venda");
  const limpo = t.replace(/[R$\s.]/g, "").replace(",", ".");
  const n = Number(limpo);
  if (!Number.isFinite(n) || n <= 0) return t;
  return n.toLocaleString("pt-BR", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

/** Caminho do modelo, que vai junto no pacote do deploy (ver next.config). */
function caminhoDoModelo(tipo: "venda" | "locacao"): string {
  const arquivo = tipo === "locacao" ? "modelo-locacao.docx" : "modelo-venda.docx";
  return path.join(process.cwd(), "minutas", arquivo);
}

const AVISO_VENDA =
  "RASCUNHO GERADO PELO BI — NÃO ASSINAR SEM REVISÃO. " +
  "Conferir todos os trechos marcados «PREENCHER», os dados bancários e a " +
  "CLÁUSULA IX, que no modelo traz processos de uma negociação anterior.";

const AVISO_LOCACAO =
  "RASCUNHO GERADO PELO BI — NÃO ASSINAR SEM REVISÃO. " +
  "Conferir os trechos marcados «PREENCHER», em especial o prazo, as datas de " +
  "início e término, o dia do vencimento e a garantia.";

/**
 * Prazo e datas da locação. O corretor escreve "30 meses" num campo livre;
 * daqui sai o término, que é a data que a adm mais erra ao digitar à mão.
 */
function mesesDoPrazo(prazo?: string): number | null {
  const m = /(\d{1,3})/.exec(prazo ?? "");
  const n = m ? Number(m[1]) : NaN;
  return Number.isFinite(n) && n > 0 && n <= 240 ? n : null;
}

/** Aceita 01/02/2027 e 2027-02-01; devolve nulo se não entender. */
function lerData(bruto?: string): Date | null {
  const t = (bruto ?? "").trim();
  let m = /^(\d{1,2})[/-](\d{1,2})[/-](\d{4})$/.exec(t);
  if (m) return new Date(Number(m[3]), Number(m[2]) - 1, Number(m[1]));
  m = /^(\d{4})-(\d{1,2})-(\d{1,2})$/.exec(t);
  if (m) return new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  return null;
}

const dataBr = (d: Date) =>
  `${String(d.getDate()).padStart(2, "0")}/${String(d.getMonth() + 1).padStart(2, "0")}/${d.getFullYear()}`;

/**
 * Devolve o .docx preenchido. Devolve `null` em qualquer falha: o e-mail do
 * card tem de sair de qualquer jeito, com ou sem anexo — era assim antes de
 * existir minuta e precisa continuar sendo.
 */
export async function montarMinuta(d: DadosMinuta): Promise<Buffer | null> {
  try {
    const bytes = await fs.readFile(caminhoDoModelo(d.tipo));
    const zip = await JSZip.loadAsync(bytes);
    const alvo = zip.file("word/document.xml");
    if (!alvo) throw new Error("modelo sem word/document.xml");

    let xml = await alvo.async("string");
    const hoje = new Date();

    const valores: Record<string, string> =
      d.tipo === "locacao" ? camposDeLocacao(d, hoje) : camposDeVenda(d, hoje);

    for (const [chave, valor] of Object.entries(valores)) {
      xml = xml.split(`{{${chave}}}`).join(escaparXml(valor));
    }

    const aviso =
      "<w:p><w:pPr><w:jc w:val=\"center\"/></w:pPr><w:r>" +
      "<w:rPr><w:b/><w:color w:val=\"C00000\"/><w:sz w:val=\"20\"/></w:rPr>" +
      `<w:t xml:space="preserve">${escaparXml(d.tipo === "locacao" ? AVISO_LOCACAO : AVISO_VENDA)}</w:t>` +
      "</w:r></w:p>";
    xml = xml.replace(/(<w:body[^>]*>)/, `$1${aviso}`);

    zip.file("word/document.xml", xml);
    return await zip.generateAsync({ type: "nodebuffer", compression: "DEFLATE" });
  } catch (e) {
    console.error("minuta: não deu para montar o rascunho", e);
    return null;
  }
}

/** Campos da minuta de VENDA. */
function camposDeVenda(d: DadosMinuta, hoje: Date): Record<string, string> {
  return {
      VALOR: valorLegivel(d.valor),
      VALOR_EXTENSO: FALTA("valor por extenso"),
      QUALIFICACAO_VENDEDORES:
        "Pelo presente Instrumento Particular de Compromisso de Venda e Compra de Imóvel, " +
        "de um lado, simplesmente denominada como compromitente VENDEDORA: " +
        juntar(d.vendedores) +
        ", a seguir simplesmente denominada VENDEDORA.",
      QUALIFICACAO_COMPRADORES:
        "E, de outro lado, simplesmente denominados como compromissários COMPRADORES: " +
        juntar(d.compradores) +
        ", a seguir simplesmente denominados COMPRADORES.",
      IMOVEL_DESCRICAO: d.imovelEndereco?.trim()
        ? `${d.imovelEndereco.trim()} (ref. ${d.ref}).`
        : FALTA("descrição do imóvel"),
      ITEM_A_VALOR: FALTA("valor do sinal"),
      ITEM_A_EXTENSO: FALTA("por extenso"),
      SINAL_FAVORECIDO: FALTA("favorecido"),
      SINAL_CPF_CNPJ: FALTA("CPF/CNPJ"),
      SINAL_BANCO: FALTA("banco"),
      SINAL_AGENCIA: FALTA("agência"),
      SINAL_CONTA: FALTA("conta"),
      SINAL_PIX: FALTA("chave Pix"),
      ITEM_B_VALOR: FALTA("valor"),
      ITEM_B_EXTENSO: FALTA("por extenso"),
      ITEM_B_FAVORECIDO: FALTA("favorecido"),
      ITEM_B_CNPJ: FALTA("CNPJ"),
      ITEM_B_BANCO: FALTA("banco"),
      ITEM_B_AGENCIA: FALTA("agência"),
      ITEM_B_CONTA: FALTA("conta"),
      ITEM_B_PIX: FALTA("chave Pix"),
      ITEM_C_VALOR: FALTA("valor financiado"),
      ITEM_C_EXTENSO: FALTA("por extenso"),
      BANCO_FINANCIAMENTO: FALTA("banco do financiamento"),
      COMARCA: FALTA("comarca do registro"),
      DIA: String(hoje.getDate()).padStart(2, "0"),
      MES: MESES[hoje.getMonth()],
      ANO_FIM: String(hoje.getFullYear() % 10),
  };
}

/**
 * Campos da minuta de LOCAÇÃO. A diferença que vale: daqui sai o TÉRMINO do
 * contrato, calculado do início mais o prazo. É a data que a adm mais erra
 * ao digitar, e é a única que o computador faz melhor que gente.
 */
function camposDeLocacao(d: DadosMinuta, hoje: Date): Record<string, string> {
  const meses = mesesDoPrazo(d.prazo);
  const inicio = lerData(d.inicio);
  let termino: string;
  if (inicio && meses) {
    const fim = new Date(inicio);
    fim.setMonth(fim.getMonth() + meses);
    fim.setDate(fim.getDate() - 1);
    termino = dataBr(fim);
  } else {
    termino = FALTA("término do contrato");
  }

  const garantia = (d.garantia ?? "").trim();
  const detalhe = (d.garantiaDetalhe ?? "").trim();
  const preambulo = garantia
    ? `${garantia.toUpperCase()}: ${detalhe || FALTA("detalhe da garantia")}`
    : `GARANTIA: ${FALTA("tipo e detalhe da garantia")}`;

  /*
   * A cláusula 10.1 do modelo fala de caução em dinheiro. Quando a garantia
   * escolhida é outra (fiador, seguro-fiança), o valor não se aplica e a
   * marca avisa a adm de que aquela cláusula precisa ser trocada.
   */
  const ehCaucao = garantia.toLowerCase().startsWith("cau");

  return {
    LOCADOR: juntar(d.vendedores),
    LOCATARIO: juntar(d.compradores),
    IMOVEL: d.imovelEndereco?.trim()
      ? `${d.imovelEndereco.trim()} (ref. ${d.ref})`
      : FALTA("endereço do imóvel"),
    VALOR: valorLegivel(d.valor),
    PRAZO: meses ? `${meses} meses` : FALTA("prazo"),
    INICIO: inicio ? dataBr(inicio) : FALTA("início do contrato"),
    TERMINO: termino,
    VENCIMENTO: FALTA("dia do vencimento"),
    GARANTIA_PREAMBULO: preambulo,
    CAUCAO_VALOR: ehCaucao && detalhe ? detalhe : FALTA("valor da caução"),
    CAUCAO_EXTENSO: FALTA("por extenso"),
    DIA: String(hoje.getDate()).padStart(2, "0"),
    MES: MESES[hoje.getMonth()],
    ANO: String(hoje.getFullYear()),
  };
}

/** Nome do arquivo que chega no e-mail da adm. */
export function nomeDaMinuta(tipo: "venda" | "locacao", ref: string, senha: number | null): string {
  const s = senha == null ? "" : `-senha-${String(senha).padStart(3, "0")}`;
  return `rascunho-contrato-${tipo}-ref-${ref}${s}.docx`;
}
