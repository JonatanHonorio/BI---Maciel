export function fmtMoney(v: number | string): string {
  const n = typeof v === "string" ? parseFloat(v) : v;
  if (isNaN(n)) return "R$ 0,00";
  return n.toLocaleString("pt-BR", { style: "currency", currency: "BRL" });
}

export function fmtNum(v: number | string): string {
  const n = typeof v === "string" ? parseFloat(v) : v;
  if (isNaN(n)) return "0";
  return n.toLocaleString("pt-BR");
}

export function fmtPct(v: number | string, decimals = 1): string {
  const n = typeof v === "string" ? parseFloat(v) : v;
  if (isNaN(n)) return "0%";
  return `${n.toFixed(decimals)}%`;
}

export function fmtDate(v: string): string {
  if (!v) return "-";
  const d = new Date(v);
  return d.toLocaleDateString("pt-BR");
}

export function getStatus(
  value: number,
  meta: number,
  invert = false
): "ok" | "atencao" | "critico" | null {
  if (!meta || meta === 0) return null;
  const pct = value / meta;
  if (invert) {
    if (pct <= 1) return "ok";
    if (pct <= 1.3) return "atencao";
    return "critico";
  }
  if (pct >= 0.8) return "ok";
  if (pct >= 0.5) return "atencao";
  return "critico";
}

/**
 * Lê um número de dinheiro digitado à mão, do jeito que se digita no Brasil.
 *
 * Existe por um caso real (01/12/2026): a adm da Dutra tentou corrigir o valor
 * de uma venda, digitou "150.000,00" e o campo ficou VAZIO. O campo mandava
 * `Number("150.000,00")`, que é NaN, e `JSON.stringify` transforma NaN em
 * `null` — a rota leu null como "apagar" e gravou nulo, respondendo ok. Para
 * quem digitou, o valor simplesmente não mudou (ou sumiu) e nada explicava.
 *
 * Aceita "150000", "150000,50", "150.000,00", "150,000.00", "R$ 150.000,00".
 * Devolve `null` quando não dá para ler — o chamador decide o que fazer, mas
 * NUNCA deve tratar isso como "o usuário quis apagar".
 */
export function lerDinheiro(bruto: unknown): number | null {
  if (typeof bruto === "number") return Number.isFinite(bruto) ? bruto : null;
  let s = String(bruto ?? "").trim().replace(/^R\$\s*/i, "").replace(/\s/g, "");
  if (!s) return null;
  const temVirgula = s.includes(",");
  const temPonto = s.includes(".");
  if (temVirgula && temPonto) {
    // O separador decimal é o que vier por último: "150.000,00" (BR) e
    // "150,000.00" (EN) são os dois formatos que aparecem em planilha colada.
    const decimal = s.lastIndexOf(",") > s.lastIndexOf(".") ? "," : ".";
    const milhar = decimal === "," ? "." : ",";
    s = s.split(milhar).join("").replace(decimal, ".");
  } else if (temVirgula) {
    s = s.replace(",", ".");
  } else if (temPonto) {
    /*
     * Só ponto é ambíguo: "150.000" é cento e cinquenta mil para quem digita
     * em português e 150 para o Number(). Decide pelo formato: ponto seguido
     * de exatamente 3 dígitos, e mais de um ponto ou nenhuma casa decimal
     * possível, é separador de milhar.
     */
    if (/^\d{1,3}(\.\d{3})+$/.test(s)) s = s.split(".").join("");
  }
  const n = Number(s);
  return Number.isFinite(n) ? n : null;
}
