import type { Session } from "./auth";

/**
 * Setor de MANUTENÇÃO — consertos e melhorias nos imóveis alugados
 * (27/11/2026). É um canal de faturamento: a OS guarda o que o pagador pagou
 * e o que o serviço custou, para dar margem.
 *
 * Só `import type` de Session aqui: este arquivo é lido pelo componente
 * client da página e pelas rotas de API. Nada de fs/path, nada de puxar
 * @/lib/unidade — a mesma regra que vale para @/lib/permissoes.
 */

/** O caminho normal da OS, na ordem em que acontece. */
export const STATUS = [
  { id: "solicitada", label: "Solicitado", ajuda: "A Erika abriu a OS. Falta marcar a visita do orçamento." },
  { id: "orcamento_agendado", label: "Orçamento agendado", ajuda: "Visita marcada para o funcionário orçar." },
  { id: "aguardando_aprovacao", label: "Aguardando aprovação", ajuda: "Orçamento lançado, esperando o sim de quem paga." },
  { id: "execucao_agendada", label: "Execução agendada", ajuda: "Aprovado. Dia e hora marcados para fazer." },
  { id: "executada", label: "Executado", ajuda: "Serviço feito. Falta receber." },
  { id: "paga", label: "Pago", ajuda: "Recebido. OS encerrada." },
] as const;

export type StatusId = (typeof STATUS)[number]["id"] | "reprovada" | "cancelada";

/** Saíram do fluxo: não aparecem no quadro, só na lista de encerradas. */
export const STATUS_FORA: { id: StatusId; label: string }[] = [
  { id: "reprovada", label: "Orçamento reprovado" },
  { id: "cancelada", label: "Cancelada" },
];

export const STATUS_LABEL: Record<string, string> = Object.fromEntries(
  [...STATUS, ...STATUS_FORA].map((s) => [s.id, s.label])
);

/** Índice no fluxo; -1 para quem saiu dele. */
export const ordemStatus = (s: string) => STATUS.findIndex((x) => x.id === s);

export const CATEGORIAS = [
  "Pintura", "Hidráulica", "Elétrica", "Alvenaria", "Marcenaria",
  "Serralheria", "Telhado", "Limpeza", "Jardinagem", "Outros",
];

export const PAGADORES = [
  { id: "inquilino", label: "Inquilino" },
  { id: "proprietario", label: "Proprietário" },
  { id: "imobiliaria", label: "Imobiliária" },
];
export const PAGADOR_LABEL: Record<string, string> = Object.fromEntries(
  PAGADORES.map((p) => [p.id, p.label])
);

export const PRIORIDADES = [
  { id: "baixa", label: "Baixa" },
  { id: "normal", label: "Normal" },
  { id: "urgente", label: "Urgente" },
];

// ------------------------------------------------------------------ quem pode

/**
 * O PRESTADOR que executa o serviço. Papel próprio, no mesmo molde do
 * `contratos` da Ana: ele vive só dentro de /manutencao.
 *
 * ⚠️ Não confundir com `manutencao_adm`, a auxiliar que ABRE a OS: ela vê a
 * aba inteira, ele vê só as OS atribuídas a ele.
 */
export function ehExecutor(s: Session | null): boolean {
  return s?.role === "manutencao";
}

/**
 * Quem abre OS, agenda, lança orçamento e recebe: a Erika e a Lucélia (pela
 * permissão avulsa `manutencao`) e a diretoria (admin).
 *
 * A permissão é avulsa de propósito — as duas são `gerente_adm`, e há outras
 * cinco gerentes administrativas no BI que não devem ver o setor.
 */
export function podeOperarManutencao(s: Session | null): boolean {
  return !!s && (s.role === "admin" || s.role === "manutencao_adm" || s.manutencao === true);
}

/** Enxergar a aba: quem opera, mais o próprio executor. */
export function podeVerManutencao(s: Session | null): boolean {
  return podeOperarManutencao(s) || ehExecutor(s);
}

// ------------------------------------------------------------------ dinheiro

export interface ValoresOS {
  valor_cobrado?: number | string | null;
  custo_material?: number | string | null;
  custo_mao_obra?: number | string | null;
}

const num = (v: number | string | null | undefined) => (v == null ? 0 : Number(v) || 0);

export function receita(o: ValoresOS) { return num(o.valor_cobrado); }
export function custo(o: ValoresOS) { return num(o.custo_material) + num(o.custo_mao_obra); }
export function margem(o: ValoresOS) { return receita(o) - custo(o); }

/** Margem em %, ou null quando não houve receita (dividir por zero não diz nada). */
export function margemPercentual(o: ValoresOS): number | null {
  const r = receita(o);
  return r > 0 ? (margem(o) / r) * 100 : null;
}
