/**
 * De onde veio o cliente — a lista única da casa.
 *
 * Este módulo existe para NÃO importar nada. Até 30/12/2026 a lista morava
 * em `@/lib/fechamento`, que puxa `fs` por causa de `@/lib/unidade` e por
 * isso não pode ser importado por componente de tela. A saída da época foi
 * manter uma cópia à mão dentro do FechamentoForm, com um comentário
 * pedindo "mexeu numa, mexa na outra" — e na hora em que o formulário
 * público de contrato também precisou da lista, viraria a terceira cópia.
 *
 * Agora a lista mora aqui e todo mundo importa daqui: o fechamento, o
 * formulário do fechamento e o /venda + /locacao.
 *
 * 🔒 Esta lista é a mídia válida da Maciel. Não ampliar sem o Jonatan pedir:
 * origem escrita à mão no papel não vale, e cada nome novo aqui vira uma
 * fatia a mais em todo relatório que separa por origem.
 *
 * "Composição" (30/09/2026) é a venda feita em parceria com outra
 * imobiliária: o negócio é da casa, mas a comissão é repartida com quem
 * trouxe a outra ponta.
 *
 * "Tráfego Pago" (03/11/2026) entrou no lugar de "V4", a agência que a
 * Maciel não usa mais. É o nome do CANAL, não do fornecedor — foi a troca
 * de agência que deixou as vendas de anúncio sem onde ser lançadas, e com
 * o canal no rótulo a lista sobrevive à próxima troca.
 */
export const ORIGENS_FECHAMENTO = [
  "Cliente de Carteira", "Plantão de Vendas", "Canal Pro", "Indicação",
  "Composição", "Site",
  "Placa", "OLX", "ZAP", "VivaReal", "ImovelWeb", "Fachada da Imobiliária",
  "Tráfego Pago", "Facebook", "Instagram", "Panfletos", "Status/Story",
] as const;

export type OrigemFechamento = (typeof ORIGENS_FECHAMENTO)[number];

/** Serve para validar o que chega de fora, incluindo o formulário público. */
export function ehOrigemValida(v: unknown): v is OrigemFechamento {
  return typeof v === "string" && (ORIGENS_FECHAMENTO as readonly string[]).includes(v);
}
