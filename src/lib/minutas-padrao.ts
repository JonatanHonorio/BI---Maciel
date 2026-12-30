/**
 * As minutas padrão do setor de contratos, com o número que elas têm lá
 * (30/12/2026, lista passada pelo Jonatan).
 *
 * Antes o corretor digitava à mão num campo livre — "financiamento", "à
 * vista", "a de sempre" — e quem recebia tinha de adivinhar qual dos dez
 * modelos era. Com a lista, o que chega no card é o número da minuta, que
 * é como o setor a chama.
 *
 * Os nomes estão COPIADOS do sistema, com os acentos como estão lá
 * ("Á VISTA", "CLAUSULA", "ANUENCIA"). Não corrigir: é o texto que o setor
 * procura na pasta, e um nome "arrumado" aqui deixa de casar com o de lá.
 *
 * Este módulo não importa nada, de propósito: a tela precisa dele.
 */

export interface MinutaPadrao {
  /** O número no setor de contratos. */
  codigo: number;
  nome: string;
}

/** Na ordem em que aparecem no sistema do setor (alfabética). */
export const MINUTAS_VENDA: readonly MinutaPadrao[] = [
  { codigo: 38, nome: "INSTRUMENTO PARTICULAR DE COMPROMISSO DE PERMUTA DE IMÓVEIS COM TORNA" },
  { codigo: 33, nome: "LAUDO DE AVALIAÇÃO DE VIABILIDADE ECONÔMICA" },
  { codigo: 52, nome: "MINUTA CONTRATUAL Á VISTA COM ANUENCIA DA CONSTRUTORA" },
  { codigo: 53, nome: "MINUTA DE FINANCIAMENTO COM SINAL E CLAUSULA DE AVERBAÇÃO DE CONSTRUÇÃO" },
  { codigo: 27, nome: "MINUTA MODELO A VISTA COM QUITAÇÃO DE SALDO DEVEDOR" },
  { codigo: 25, nome: "MINUTA MODELO A VISTA COM SINAL" },
  { codigo: 24, nome: "MINUTA MODELO A VISTA SEM SINAL" },
  { codigo: 54, nome: "MINUTA MODELO CONSÓRCIO - PORTO SEGURO" },
  { codigo: 29, nome: "MINUTA MODELO DE FINANCIAMENTO E FGTS COM SINAL" },
  { codigo: 23, nome: "MINUTA MODELO DE FINANCIAMENTO SEM SINAL" },
];

/**
 * Vazia até o Jonatan mandar a lista da locação. Enquanto estiver assim, a
 * tela mostra o campo de texto livre que existia antes — é melhor do que um
 * seletor com nada dentro.
 */
export const MINUTAS_LOCACAO: readonly MinutaPadrao[] = [];

export function minutasDoTipo(tipo: "venda" | "locacao"): readonly MinutaPadrao[] {
  return tipo === "locacao" ? MINUTAS_LOCACAO : MINUTAS_VENDA;
}

/** O que vai gravado no card: o número na frente, que é como o setor chama. */
export function rotuloDaMinuta(m: MinutaPadrao): string {
  return `${m.codigo} — ${m.nome}`;
}

/** Rota pública: só entra o que está na lista do próprio tipo. */
export function ehMinutaValida(tipo: "venda" | "locacao", v: unknown): boolean {
  if (typeof v !== "string" || !v) return false;
  return minutasDoTipo(tipo).some((m) => rotuloDaMinuta(m) === v);
}
