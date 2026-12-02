"use client";
import { Fragment, useEffect, useState, useCallback, useRef } from "react";
import { ChevronDown, ChevronRight, Trash2 } from "lucide-react";
import { fmtMoney } from "@/lib/format";

import { ROTULO_PAPEL, pctTexto, type Papel } from "@/lib/comissao";
type StatusPagamento = "pendente" | "parcial" | "pago";

type Pagamento = { id: number; valor: number; data_pagamento: string; observacao: string | null };
type Rateio = {
  // corretor_id nulo = linha gravada com nome digitado; o pagamento é
  // amarrado ao `id` da linha de rateio, não ao corretor, então funciona igual.
  id: number; corretor_id: number | null; nome: string; papel: Papel; percentual: number | null;
  pagamentos: Pagamento[]; valorDevido: number | null; valorPago: number;
};
type Recebimento = { id: number; valor: number; data_recebimento: string; observacao: string | null };
type Negocio = {
  id: number; ref: string | null; contrato: string | null; endereco: string | null;
  valor: number | null; comissao: number | null;
  unidade: string; tipo: "venda" | "locacao"; competencia: string; rateio: Rateio[];
  recebimentos: Recebimento[];
  valor_devido_total: number; valor_pago_total: number; valor_pendente: number;
  ficou_pra_imobiliaria: number;
  status_pagamento: StatusPagamento;
};

/** Uma pessoa (ou rubrica) e o que ela tem a receber no mês inteiro. */
type Destinatario = {
  corretor_id: number | null; nome: string; papeis: string[];
  negocios: number; devido: number; pago: number; pendente: number;
};

const nomesPapel = (rateio: Rateio[], papel: Papel) =>
  rateio.filter((r) => r.papel === papel).map((r) => r.nome).join(", ") || "—";

// Rótulos vêm de @/lib/comissao pra não haver duas listas de papéis.
const labelPapel = ROTULO_PAPEL;

const badgeStatus: Record<StatusPagamento, { label: string; cls: string }> = {
  pendente: { label: "Pendente", cls: "bg-amber-50 text-amber-700" },
  parcial: { label: "Parcial", cls: "bg-blue-50 text-blue-700" },
  pago: { label: "Pago", cls: "bg-emerald-50 text-emerald-700" },
};

// DATE vem como "YYYY-MM-DD..." — new Date() trataria como UTC e mostraria 1 dia antes no fuso do Brasil.
const fmtDataISO = (s: string) => {
  const [y, m, d] = s.slice(0, 10).split("-");
  return `${d}/${m}/${y}`;
};

function competenciaAtualISO() {
  const hoje = new Date();
  return `${hoje.getFullYear()}-${String(hoje.getMonth() + 1).padStart(2, "0")}-01`;
}

/**
 * Uma parcela de comissão recebida do cliente, com o negócio de onde veio.
 * Alimenta o modo "Recebimento", que é por DATA e não por competência.
 */
type RecebimentoPeriodo = {
  id: number; valor: number; data_recebimento: string; observacao: string | null;
  negocio_id: number; ref: string | null; contrato: string | null; endereco: string | null;
  comissao: number | null; unidade: string; tipo: "venda" | "locacao"; competencia: string;
};
type Agrupado = { chave: string; parcelas: number; valor: number };

const mesCorrente = () => {
  const h = new Date();
  return { ano: h.getFullYear(), mes: h.getMonth() };
};
function primeiroDiaDoMesISO() {
  const { ano, mes } = mesCorrente();
  return `${ano}-${String(mes + 1).padStart(2, "0")}-01`;
}
function ultimoDiaDoMesISO() {
  const { ano, mes } = mesCorrente();
  const dia = new Date(ano, mes + 1, 0).getDate();
  return `${ano}-${String(mes + 1).padStart(2, "0")}-${String(dia).padStart(2, "0")}`;
}

/** "2026-08-01" (ou "2026-08-01T...") → "08/2026". */
const fmtCompetencia = (s: string) => s.slice(0, 7).split("-").reverse().join("/");

/** Visão do financeiro: todos os negócios do mês, histórico de pagamento por destinatário do rateio. */
export default function ComissoesPage() {
  // Faixa de competências: a diretoria precisa olhar o ano inteiro ("o que
  // falta pagar") e recortes ("quanto o corretor recebeu no semestre"). Abre
  // no mês corrente, que é o uso do dia a dia da adm.
  const [de, setDe] = useState(competenciaAtualISO());
  const [ate, setAte] = useState(competenciaAtualISO());
  const [negocios, setNegocios] = useState<Negocio[]>([]);
  /*
   * Dois modos, porque são duas perguntas diferentes (pedido da Tatiane em
   * 13/10/2026):
   *
   *   Competência  o que o mês GEROU de comissão — o fechamento
   *   Recebimento  o que ENTROU no caixa no período, venha de que mês vier
   *
   * Em agosto/2026 a primeira dá R$ 176 mil e a segunda R$ 310 mil, e quase
   * não se sobrepõem: 92% do que entrou em agosto era de negócio de maio a
   * julho. Por isso o modo troca a consulta inteira, e não só o intervalo.
   */
  const [modo, setModo] = useState<"competencia" | "recebimento">("competencia");
  const [dataDe, setDataDe] = useState(primeiroDiaDoMesISO());
  const [dataAte, setDataAte] = useState(ultimoDiaDoMesISO());
  const [recebidos, setRecebidos] = useState<RecebimentoPeriodo[]>([]);
  const [porCompetencia, setPorCompetencia] = useState<Agrupado[]>([]);
  const [porUnidadeRecebido, setPorUnidadeRecebido] = useState<Agrupado[]>([]);
  // Unidade é filtrada no SERVIDOR, e não aqui como status e destinatário:
  // o resumo "Por destinatário" e o Excel vêm prontos da API, e filtrar só na
  // tela deixaria os dois mostrando a empresa inteira enquanto a tabela mostra
  // uma unidade. É justamente o total por pessoa que a adm usa pra pagar.
  const [filtroUnidade, setFiltroUnidade] = useState("");
  // A vertical também vai pro servidor, pelo mesmo motivo da unidade: o resumo
  // "Por destinatário" e o Excel vêm prontos de lá.
  const [filtroTipo, setFiltroTipo] = useState<"" | "venda" | "locacao">("");
  const [unidades, setUnidades] = useState<string[]>([]);
  const [filtroStatus, setFiltroStatus] = useState<"todos" | StatusPagamento>("todos");
  const [filtroDestinatario, setFiltroDestinatario] = useState("todos");
  const [destinatarios, setDestinatarios] = useState<Destinatario[]>([]);
  const [verResumo, setVerResumo] = useState(false);
  const [carregando, setCarregando] = useState(true);
  const [semAcesso, setSemAcesso] = useState(false);
  const [erro, setErro] = useState("");
  const [expandido, setExpandido] = useState<number | null>(null);
  const [novoPagamento, setNovoPagamento] = useState<Record<number, { valor: string; data: string }>>({});
  // Recebimento é por NEGÓCIO: a imobiliária recebe uma parcela da comissão e
  // o sistema reparte entre os destinatários. Pedido da Tatiane em 22/09 —
  // antes ela multiplicava cada parcela por 3%, 1%, 30%... e lançava seis
  // baixas à mão, por parcela e por negócio.
  const [novoRecebimento, setNovoRecebimento] = useState<Record<number, { valor: string; data: string }>>({});
  const [detalhado, setDetalhado] = useState<Record<number, boolean>>({});

  // Trocar de mês rápido dispara buscas simultâneas, e elas não voltam
  // necessariamente na ordem em que saíram — sem isso uma resposta antiga
  // chegando depois mostra o mês errado na tela. Só a última busca manda.
  const buscaAtual = useRef(0);

  // 401/403 é falta de permissão mesmo; qualquer outro erro (banco fora do ar,
  // timeout do Neon) é falha temporária — não pode virar "acesso restrito",
  // que manda a gerente administrativa procurar permissão que ela já tem.
  const carregar = useCallback(async () => {
    const minhaBusca = ++buscaAtual.current;
    setCarregando(true);
    setErro("");
    try {
      const filtros =
        (filtroUnidade ? `&unidade=${encodeURIComponent(filtroUnidade)}` : "") +
        (filtroTipo ? `&tipo=${filtroTipo}` : "");
      const r = await fetch(
        modo === "recebimento"
          ? `/api/fechamento/comissoes/recebimentos?de=${dataDe}&ate=${dataAte}${filtros}`
          : `/api/fechamento/comissoes?de=${de}&ate=${ate}${filtros}`
      );
      if (minhaBusca !== buscaAtual.current) return;
      if (r.status === 401 || r.status === 403) {
        setSemAcesso(true);
        return;
      }
      if (!r.ok) throw new Error("Não foi possível carregar as comissões. Tente de novo.");
      const j = await r.json();
      if (minhaBusca !== buscaAtual.current) return;
      setSemAcesso(false);
      setUnidades(j.unidades_disponiveis ?? []);
      if (modo === "recebimento") {
        setRecebidos(j.recebimentos ?? []);
        setPorCompetencia(j.por_competencia ?? []);
        setPorUnidadeRecebido(j.por_unidade ?? []);
      } else {
        setNegocios(j.negocios ?? []);
        setDestinatarios(j.destinatarios ?? []);
      }
    } catch {
      if (minhaBusca !== buscaAtual.current) return;
      setErro("Não foi possível carregar as comissões. Tente de novo.");
    } finally {
      if (minhaBusca === buscaAtual.current) setCarregando(false);
    }
  }, [modo, de, ate, dataDe, dataAte, filtroUnidade, filtroTipo]);

  useEffect(() => { carregar(); }, [carregar]);

  if (semAcesso) {
    return <div className="rounded-xl border border-gray-200 bg-white p-8 text-center text-sm text-gray-500">Acesso restrito ao administrativo.</div>;
  }

  // Sem o aviso de erro aqui o lançamento falha calado: a gerente clica,
  // nada acontece na tela e ela não sabe se gravou ou não.
  async function registrarPagamento(negocioCorretorId: number) {
    const form = novoPagamento[negocioCorretorId];
    if (!form?.valor || !form?.data) {
      setErro("Informe valor e data do pagamento.");
      return;
    }
    setErro("");
    try {
      const r = await fetch("/api/fechamento/pagamentos", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ negocio_corretor_id: negocioCorretorId, valor: Number(form.valor), data_pagamento: form.data, observacao: null }),
      });
      if (!r.ok) throw new Error();
      setNovoPagamento((s) => ({ ...s, [negocioCorretorId]: { valor: "", data: "" } }));
      carregar();
    } catch {
      setErro("Não foi possível registrar o pagamento. Tente de novo.");
    }
  }

  async function registrarRecebimento(negocioId: number) {
    const form = novoRecebimento[negocioId];
    if (!form?.valor || !form?.data) {
      setErro("Informe o valor recebido e a data.");
      return;
    }
    setErro("");
    try {
      const r = await fetch("/api/fechamento/recebimentos", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ negocio_id: negocioId, valor: Number(form.valor), data_recebimento: form.data }),
      });
      const body = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(body.error);
      setNovoRecebimento((s) => ({ ...s, [negocioId]: { valor: "", data: "" } }));
      carregar();
    } catch (e) {
      setErro(e instanceof Error && e.message ? e.message : "Não foi possível registrar o recebimento.");
    }
  }

  async function excluirRecebimento(id: number) {
    setErro("");
    try {
      const r = await fetch(`/api/fechamento/recebimentos/${id}`, { method: "DELETE" });
      if (!r.ok) throw new Error();
      carregar();
    } catch {
      setErro("Não foi possível desfazer o recebimento. Tente de novo.");
    }
  }

  async function excluirPagamento(pagamentoId: number) {
    setErro("");
    try {
      const r = await fetch(`/api/fechamento/pagamentos/${pagamentoId}`, { method: "DELETE" });
      if (!r.ok) throw new Error();
      carregar();
    } catch {
      setErro("Não foi possível excluir o pagamento. Tente de novo.");
    }
  }

  // O filtro por destinatário casa pelo NOME, que é o que a API já resolve
  // tanto pro corretor do Kurole quanto pras rubricas (Diretoria),
  // que não têm id de corretor.
  const filtrados = negocios
    .filter((n) => (filtroStatus === "todos" ? true : n.status_pagamento === filtroStatus))
    .filter((n) => filtroDestinatario === "todos" || n.rateio.some((r) => r.nome === filtroDestinatario));
  const totalDevido = filtrados.reduce((s, n) => s + n.valor_devido_total, 0);
  const totalPago = filtrados.reduce((s, n) => s + n.valor_pago_total, 0);
  // Somando o pendente de cada negócio, e não devido - pago: negócio quitado
  // vem com zero, e o resto de arredondamento não vira "R$ 0,02 pendente" num
  // mês em que tudo foi pago.
  const totalPendente = filtrados.reduce((s, n) => s + n.valor_pendente, 0);
  const totalFicou = filtrados.reduce((s, n) => s + n.ficou_pra_imobiliaria, 0);
  /*
   * O lado do CAIXA, que é o que a Tatiane olha (02/10/2026): quanto de
   * comissão o período gerou, quanto disso já entrou e quanto falta entrar.
   *
   * Não confundir com Pago/Pendente, que são o lado dos CORRETORES. Dá pra ter
   * comissão recebida do cliente e ainda não repassada, e o contrário também.
   */
  const totalGerado = totalDevido + totalFicou;
  const totalRecebido = filtrados.reduce(
    (s, n) => s + n.recebimentos.reduce((t, r) => t + Number(r.valor), 0), 0
  );
  const totalAReceber = Math.max(0, totalGerado - totalRecebido);

  // Modo Recebimento: somado aqui mesmo porque a lista já vem pronta e filtrada
  // do servidor — não há filtro de tela por cima dela.
  const recebidoNoPeriodo = recebidos.reduce((s, r) => s + Number(r.valor), 0);
  const negociosRecebidos = new Set(recebidos.map((r) => r.negocio_id)).size;

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-xl font-bold text-gray-900">Controle de comissões</h2>
        <div className="flex flex-wrap items-center justify-end gap-2">
          {/* O seletor vem antes das datas de propósito: ele muda o que "De/até"
              significa — mês de competência de um lado, dia de entrada no caixa
              do outro. */}
          <div className="flex rounded-md border border-gray-200 p-0.5 text-sm">
            {([
              ["competencia", "Competência"],
              ["recebimento", "Recebimento"],
            ] as const).map(([valor, rotulo]) => (
              <button
                key={valor}
                onClick={() => setModo(valor)}
                aria-pressed={modo === valor}
                title={
                  valor === "competencia"
                    ? "O que o mês gerou de comissão"
                    : "O que entrou no caixa no período, de qualquer competência"
                }
                className={
                  "rounded px-2.5 py-1 " +
                  (modo === valor ? "bg-blue-600 font-medium text-white" : "text-gray-600 hover:bg-gray-50")
                }
              >
                {rotulo}
              </button>
            ))}
          </div>
          {modo === "competencia" ? (
            <>
              <label className="flex items-center gap-1.5 text-sm text-gray-500">
                De
                <input
                  type="month"
                  value={de.slice(0, 7)}
                  onChange={(e) => {
                    const novo = `${e.target.value}-01`;
                    setDe(novo);
                    // Início depois do fim devolve lista vazia sem explicar por quê.
                    if (novo > ate) setAte(novo);
                  }}
                  className="rounded-md border border-gray-200 px-2.5 py-1.5 text-sm text-gray-900"
                />
              </label>
              <label className="flex items-center gap-1.5 text-sm text-gray-500">
                até
                <input
                  type="month"
                  value={ate.slice(0, 7)}
                  onChange={(e) => {
                    const novo = `${e.target.value}-01`;
                    setAte(novo);
                    if (novo < de) setDe(novo);
                  }}
                  className="rounded-md border border-gray-200 px-2.5 py-1.5 text-sm text-gray-900"
                />
              </label>
            </>
          ) : (
            <>
              <label className="flex items-center gap-1.5 text-sm text-gray-500">
                De
                <input
                  type="date"
                  value={dataDe}
                  min="2000-01-01"
                  max="2100-12-31"
                  onChange={(e) => {
                    const novo = e.target.value;
                    if (!novo) return;
                    setDataDe(novo);
                    if (novo > dataAte) setDataAte(novo);
                  }}
                  className="rounded-md border border-gray-200 px-2.5 py-1.5 text-sm text-gray-900"
                />
              </label>
              <label className="flex items-center gap-1.5 text-sm text-gray-500">
                até
                <input
                  type="date"
                  value={dataAte}
                  min="2000-01-01"
                  max="2100-12-31"
                  onChange={(e) => {
                    const novo = e.target.value;
                    if (!novo) return;
                    setDataAte(novo);
                    if (novo < dataDe) setDataDe(novo);
                  }}
                  className="rounded-md border border-gray-200 px-2.5 py-1.5 text-sm text-gray-900"
                />
              </label>
            </>
          )}
          {/* Escondido pra quem só tem uma unidade: um seletor com uma opção
              só não filtra nada e ainda sugere que existe outra coisa pra ver. */}
          {unidades.length > 1 && (
            <select
              value={filtroUnidade}
              onChange={(e) => {
                setFiltroUnidade(e.target.value);
                // Sem isto, um destinatário escolhido antes que não atue na
                // unidade nova deixa a tela vazia sem dizer por quê.
                setFiltroDestinatario("todos");
              }}
              className="rounded-md border border-gray-200 px-2.5 py-1.5 text-sm"
            >
              <option value="">Todas as unidades</option>
              {unidades.map((u) => <option key={u} value={u}>{u}</option>)}
            </select>
          )}
          <select
            value={filtroTipo}
            onChange={(e) => {
              setFiltroTipo(e.target.value as typeof filtroTipo);
              setFiltroDestinatario("todos");
            }}
            className="rounded-md border border-gray-200 px-2.5 py-1.5 text-sm"
          >
            <option value="">Vendas e locação</option>
            <option value="venda">Vendas</option>
            <option value="locacao">Locação</option>
          </select>
          {/* Status, destinatário e o resumo por pessoa são do repasse, que é
              por competência. No modo Recebimento a lista é de parcelas que
              entraram no caixa e não tem status de pagamento nenhum. */}
          {modo === "competencia" && (
            <>
              <select value={filtroStatus} onChange={(e) => setFiltroStatus(e.target.value as typeof filtroStatus)} className="rounded-md border border-gray-200 px-2.5 py-1.5 text-sm">
                <option value="todos">Todos os status</option>
                <option value="pendente">Pendente</option>
                <option value="parcial">Parcial</option>
                <option value="pago">Pago</option>
              </select>
              <select
                value={filtroDestinatario}
                onChange={(e) => setFiltroDestinatario(e.target.value)}
                className="max-w-52 rounded-md border border-gray-200 px-2.5 py-1.5 text-sm"
              >
                <option value="todos">Todos os destinatários</option>
                {destinatarios.map((d) => (
                  <option key={d.nome} value={d.nome}>{d.nome}</option>
                ))}
              </select>
              <button
                onClick={() => setVerResumo((v) => !v)}
                aria-pressed={verResumo}
                className={
                  "rounded-md border px-2.5 py-1.5 text-sm " +
                  (verResumo ? "border-blue-600 bg-blue-600 text-white" : "border-gray-200 text-gray-600 hover:bg-gray-50")
                }
              >
                Por destinatário
              </button>
            </>
          )}
          <a
            /*
             * Status e destinatário TÊM de ir no link (02/12/2026). Eles são
             * aplicados no navegador, e não no servidor como unidade e
             * vertical — então, sem mandá-los aqui, o Excel ignorava o que
             * estava escolhido na tela. A Juliana filtrava "Pendente", via 25
             * negócios e baixava a planilha com os 12 meses inteiros.
             *
             * No modo Recebimento os dois nem aparecem: a lista é de parcelas
             * que entraram no caixa e não tem status de pagamento.
             */
            href={
              (modo === "recebimento"
                ? `/api/fechamento/comissoes/recebimentos/exportar?de=${dataDe}&ate=${dataAte}`
                : `/api/fechamento/comissoes/exportar?de=${de}&ate=${ate}` +
                  (filtroStatus !== "todos" ? `&status=${filtroStatus}` : "") +
                  (filtroDestinatario !== "todos"
                    ? `&destinatario=${encodeURIComponent(filtroDestinatario)}`
                    : "")) +
              (filtroUnidade ? `&unidade=${encodeURIComponent(filtroUnidade)}` : "") +
              (filtroTipo ? `&tipo=${filtroTipo}` : "")
            }
            className="rounded-md border border-gray-200 px-2.5 py-1.5 text-sm text-gray-600 hover:bg-gray-50"
          >
            Excel
          </a>
        </div>
      </div>

      {erro && (
        <div className="flex items-center justify-between gap-3 rounded-xl border border-red-200 bg-red-50 px-4 py-2.5 text-sm text-red-700">
          {erro}
          <button onClick={carregar} className="font-medium underline hover:no-underline">Tentar de novo</button>
        </div>
      )}

      {modo === "recebimento" ? (
        <>
          {/* O caixa do período, e logo abaixo de qual competência ele veio —
              que é a resposta que não existia: em agosto/2026, 92% do que
              entrou era de negócio de maio, junho e julho. */}
          <div className="rounded-xl border border-gray-200 bg-white text-sm">
            <div className="flex flex-wrap gap-6 p-4">
              <span>
                <span className="text-gray-500">Recebido no período: </span>
                <span className="font-semibold text-emerald-700">{fmtMoney(recebidoNoPeriodo)}</span>
              </span>
              <span><span className="text-gray-500">Parcelas: </span><span className="font-semibold">{recebidos.length}</span></span>
              <span><span className="text-gray-500">Negócios: </span><span className="font-semibold">{negociosRecebidos}</span></span>
            </div>
            {porUnidadeRecebido.length > 1 && (
              <div className="flex flex-wrap items-baseline gap-x-6 gap-y-1 border-t border-gray-100 p-4">
                <span className="text-gray-400">Por unidade</span>
                {porUnidadeRecebido.map((u) => (
                  <span key={u.chave}>
                    <span className="text-gray-500">{u.chave}: </span>
                    <span className="font-medium tabular-nums">{fmtMoney(u.valor)}</span>
                  </span>
                ))}
              </div>
            )}
            {porCompetencia.length > 0 && (
              <div className="flex flex-wrap items-baseline gap-x-6 gap-y-1 border-t border-gray-100 p-4">
                <span className="text-gray-400">De qual competência veio</span>
                {porCompetencia.map((c) => (
                  <span key={c.chave}>
                    <span className="text-gray-500">{fmtCompetencia(c.chave)}: </span>
                    <span className="font-medium tabular-nums">{fmtMoney(c.valor)}</span>
                  </span>
                ))}
              </div>
            )}
          </div>

          <div className="overflow-x-auto rounded-xl border border-gray-200 bg-white">
            <table className="w-full text-sm">
              <thead className="bg-gray-50">
                <tr className="text-left text-[11px] font-semibold tracking-wide text-gray-500 uppercase">
                  <th className="px-3 py-2.5">Data</th>
                  <th className="px-3 py-2.5 text-right">Valor</th>
                  <th className="px-3 py-2.5">Unidade</th>
                  <th className="px-3 py-2.5">Tipo</th>
                  <th className="px-3 py-2.5">Ref</th>
                  <th className="px-3 py-2.5">Endereço</th>
                  <th className="px-3 py-2.5">Competência</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-gray-100">
                {carregando && recebidos.length === 0 && (
                  <tr><td colSpan={7} className="px-3 py-6 text-center text-gray-500">Carregando…</td></tr>
                )}
                {!carregando && recebidos.length === 0 && (
                  <tr><td colSpan={7} className="px-3 py-6 text-center text-gray-500">Nenhum recebimento neste período.</td></tr>
                )}
                {recebidos.map((r) => (
                  <tr key={r.id} className="hover:bg-gray-50">
                    <td className="px-3 py-2 tabular-nums">{fmtDataISO(r.data_recebimento)}</td>
                    <td className="px-3 py-2 text-right font-semibold tabular-nums text-emerald-700">{fmtMoney(Number(r.valor))}</td>
                    <td className="px-3 py-2">{r.unidade}</td>
                    <td className="px-3 py-2 text-gray-500">{r.tipo === "venda" ? "Venda" : "Locação"}</td>
                    <td className="px-3 py-2 text-gray-500">{r.ref ?? "—"}</td>
                    <td className="px-3 py-2 text-gray-600">{r.endereco ?? "—"}</td>
                    <td className="px-3 py-2 tabular-nums text-gray-500">{fmtCompetencia(r.competencia)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      ) : (
      <>
      {/*
        Dois blocos em vez de sete números numa linha só: em cima o caixa da
        imobiliária (o que a comissão gerou, o que entrou, o que falta
        entrar), embaixo o repasse aos corretores. Juntos, "Pago" e "Recebido"
        liam como a mesma coisa e não são.
      */}
      <div className="rounded-xl border border-gray-200 bg-white text-sm">
        <div className="flex flex-wrap gap-6 p-4">
          <span><span className="text-gray-500">Negócios: </span><span className="font-semibold">{filtrados.length}</span></span>
          <span><span className="text-gray-500">Comissão gerada: </span><span className="font-semibold">{fmtMoney(totalGerado)}</span></span>
          <span><span className="text-gray-500">Recebido: </span><span className="font-semibold text-emerald-700">{fmtMoney(totalRecebido)}</span></span>
          <span><span className="text-gray-500">A receber: </span><span className="font-semibold text-amber-600">{fmtMoney(totalAReceber)}</span></span>
        </div>
        <div className="flex flex-wrap gap-6 border-t border-gray-100 p-4">
          <span className="text-gray-400">Repasse</span>
          <span><span className="text-gray-500">Distribuído: </span><span className="font-semibold">{fmtMoney(totalDevido)}</span></span>
          <span><span className="text-gray-500">Pago: </span><span className="font-semibold text-emerald-700">{fmtMoney(totalPago)}</span></span>
          <span><span className="text-gray-500">Pendente: </span><span className="font-semibold text-amber-600">{fmtMoney(totalPendente)}</span></span>
          {/*
            "Ficará", e não "Ficou": o valor é a fatia da comissão que não tem
            dono no rateio, definida no lançamento — mas a imobiliária só a tem
            na mão quando o cliente termina de pagar.
          */}
          <span><span className="text-gray-500">Ficará para a Imobiliária: </span><span className="font-semibold">{fmtMoney(totalFicou)}</span></span>
        </div>
      </div>

      {/* Resumo por pessoa. É o que a adm usa pra pagar: a tabela de baixo é
          por NEGÓCIO, e quem paga precisa do total de cada um no mês. Vem
          pronto da API — somar de novo aqui abriria espaço pra tela e Excel
          mostrarem números diferentes. */}
      {verResumo && (
        <div className="overflow-hidden rounded-xl border border-gray-200 bg-white">
          <table className="w-full text-sm">
            <thead className="bg-gray-50 text-xs text-gray-500 uppercase">
              <tr>
                <th className="px-3 py-2 text-left font-medium">Destinatário</th>
                <th className="px-3 py-2 text-left font-medium">Papéis</th>
                <th className="px-3 py-2 text-right font-medium">Negócios</th>
                <th className="px-3 py-2 text-right font-medium">Devido</th>
                <th className="px-3 py-2 text-right font-medium">Pago</th>
                <th className="px-3 py-2 text-right font-medium">Pendente</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-gray-100">
              {destinatarios.length === 0 && (
                <tr><td colSpan={6} className="px-3 py-4 text-center text-gray-500">Nenhum rateio no período.</td></tr>
              )}
              {destinatarios.map((d) => (
                <tr
                  key={d.nome}
                  onClick={() => setFiltroDestinatario(d.nome === filtroDestinatario ? "todos" : d.nome)}
                  className={
                    "cursor-pointer hover:bg-gray-50 " +
                    (filtroDestinatario === d.nome ? "bg-blue-50" : "")
                  }
                >
                  <td className="px-3 py-2 font-medium text-gray-800">{d.nome}</td>
                  <td className="px-3 py-2 text-xs text-gray-500">
                    {d.papeis.map((p) => ROTULO_PAPEL[p as Papel] ?? p).join(", ")}
                  </td>
                  <td className="px-3 py-2 text-right tabular-nums">{d.negocios}</td>
                  <td className="px-3 py-2 text-right tabular-nums">{fmtMoney(d.devido)}</td>
                  <td className="px-3 py-2 text-right tabular-nums text-emerald-700">{fmtMoney(d.pago)}</td>
                  <td className="px-3 py-2 text-right font-semibold tabular-nums text-amber-600">{fmtMoney(d.pendente)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      <div className="overflow-x-auto rounded-xl border border-gray-200 bg-white">
        <table className="w-full text-sm">
          <thead className="bg-gray-50">
            <tr className="text-left text-[11px] font-semibold tracking-wide text-gray-500 uppercase">
              <th className="px-3 py-2.5"></th>
              <th className="px-3 py-2.5">Competência</th>
              <th className="px-3 py-2.5">Unidade</th>
              <th className="px-3 py-2.5">Tipo</th>
              <th className="px-3 py-2.5">Ref</th>
              <th className="px-3 py-2.5">Contrato</th>
              <th className="px-3 py-2.5">Endereço</th>
              <th className="px-3 py-2.5">Levantamento</th>
              <th className="px-3 py-2.5">Fechamento</th>
              <th className="px-3 py-2.5 text-right">Status</th>
              <th className="px-3 py-2.5 text-right">Ficará p/ Imobiliária</th>
            </tr>
          </thead>
          <tbody>
            {carregando ? (
              <tr><td colSpan={11} className="px-3 py-8 text-center text-xs text-gray-400">Carregando...</td></tr>
            ) : filtrados.length === 0 ? (
              <tr><td colSpan={11} className="px-3 py-8 text-center text-xs text-gray-400">Nenhum negócio no período.</td></tr>
            ) : (
              filtrados.map((n, i) => {
                const aberto = expandido === n.id;
                const badge = badgeStatus[n.status_pagamento];
                return (
                  <Fragment key={n.id}>
                    <tr
                      onClick={() => setExpandido(aberto ? null : n.id)}
                      className={`cursor-pointer ${i % 2 === 1 ? "bg-gray-50/50" : ""} hover:bg-blue-50/40`}
                    >
                      <td className="px-3 py-2 text-gray-400">{aberto ? <ChevronDown size={14} /> : <ChevronRight size={14} />}</td>
                      <td className="px-3 py-2 tabular-nums text-gray-500">{n.competencia.slice(0, 7).split("-").reverse().join("/")}</td>
                      <td className="px-3 py-2">{n.unidade}</td>
                      <td className="px-3 py-2">{n.tipo === "venda" ? "Vendas" : "Locação"}</td>
                      <td className="px-3 py-2">{n.ref || "—"}</td>
                      <td className="px-3 py-2 tabular-nums">{n.contrato || "—"}</td>
                      <td className="px-3 py-2">{n.endereco || "—"}</td>
                      <td className="px-3 py-2">{nomesPapel(n.rateio, "levantamento")}</td>
                      <td className="px-3 py-2">{nomesPapel(n.rateio, "fechamento")}</td>
                      <td className="px-3 py-2 text-right">
                        <span className={`rounded-full px-2 py-0.5 text-xs font-medium ${badge.cls}`}>{badge.label}</span>
                        <div className="mt-0.5 text-[11px] text-gray-400">{fmtMoney(n.valor_pago_total)} / {fmtMoney(n.valor_devido_total)}</div>
                      </td>
                      <td className="px-3 py-2 text-right font-medium tabular-nums">{fmtMoney(n.ficou_pra_imobiliaria)}</td>
                    </tr>
                    {aberto && (
                      <tr className="bg-gray-50/70">
                        <td></td>
                        <td colSpan={10} className="space-y-3 px-3 py-3">
                          {/* Recebimento da parcela: um valor e uma data, e o
                              sistema reparte pelo percentual de cada um. É o
                              caminho normal — a baixa pessoa a pessoa embaixo
                              fica pra corrigir centavo ou adiantar a um só. */}
                          {(() => {
                            const pool = Number((n.tipo === "venda" ? n.comissao : n.valor) ?? 0);
                            const recebido = n.recebimentos.reduce((s, r) => s + Number(r.valor), 0);
                            const falta = pool - recebido;
                            const form = novoRecebimento[n.id] ?? { valor: "", data: "" };
                            // Quanto desta parcela vai pra fora e quanto fica.
                            const pctRateio = n.rateio.reduce((s, r) => s + (r.percentual ?? 0), 0);
                            const previsto = Number(form.valor) > 0 ? Number(form.valor) : 0;
                            return (
                              <div className="rounded-lg border border-blue-200 bg-blue-50/50 p-3">
                                <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                                  <span className="font-medium text-gray-800">Recebimento da comissão</span>
                                  <span className="text-gray-600">
                                    Comissão <strong>{fmtMoney(pool)}</strong>
                                    {" · "}recebido <strong className="text-emerald-700">{fmtMoney(recebido)}</strong>
                                    {" · "}falta <strong className={falta > 0.009 ? "text-amber-700" : "text-emerald-700"}>{fmtMoney(Math.max(falta, 0))}</strong>
                                  </span>
                                </div>

                                {n.recebimentos.length > 0 && (
                                  <ul className="mt-2 space-y-1">
                                    {n.recebimentos.map((r) => (
                                      <li key={r.id} className="flex items-center justify-between text-xs text-gray-600">
                                        <span>{fmtDataISO(r.data_recebimento)} — {fmtMoney(Number(r.valor))}</span>
                                        <button onClick={() => excluirRecebimento(r.id)} className="text-gray-300 hover:text-red-600" title="Desfazer esta parcela e as baixas que ela gerou">
                                          <Trash2 size={12} />
                                        </button>
                                      </li>
                                    ))}
                                  </ul>
                                )}

                                {falta > 0.009 && (
                                  <>
                                    <div className="mt-2 flex flex-wrap items-center gap-1.5">
                                      <input
                                        type="number" step="0.01" placeholder="Valor recebido"
                                        value={form.valor}
                                        onChange={(e) => setNovoRecebimento((s) => ({ ...s, [n.id]: { ...form, valor: e.target.value } }))}
                                        className="w-36 rounded-md border border-gray-200 px-2 py-1 text-xs"
                                      />
                                      <input
                                        type="date"
                                        value={form.data}
                                        onChange={(e) => setNovoRecebimento((s) => ({ ...s, [n.id]: { ...form, data: e.target.value } }))}
                                        className="rounded-md border border-gray-200 px-2 py-1 text-xs"
                                      />
                                      <button
                                        onClick={() => registrarRecebimento(n.id)}
                                        className="rounded-md bg-blue-600 px-2.5 py-1 text-xs font-medium text-white hover:bg-blue-700"
                                      >
                                        Registrar recebimento
                                      </button>
                                      <button
                                        type="button"
                                        onClick={() => setNovoRecebimento((s) => ({ ...s, [n.id]: { ...form, valor: String(Number(falta.toFixed(2))) } }))}
                                        className="text-xs text-blue-600 hover:underline"
                                      >
                                        recebi tudo
                                      </button>
                                    </div>
                                    {previsto > 0 && (
                                      <p className="mt-1.5 text-[11px] text-gray-600">
                                        Distribui <strong>{fmtMoney(previsto * pctRateio)}</strong> entre{" "}
                                        {n.rateio.length} destinatário{n.rateio.length > 1 ? "s" : ""} ·{" "}
                                        <strong>{fmtMoney(previsto * (1 - pctRateio))}</strong> fica com a imobiliária
                                      </p>
                                    )}
                                  </>
                                )}
                              </div>
                            );
                          })()}

                          <button
                            type="button"
                            onClick={() => setDetalhado((d) => ({ ...d, [n.id]: !d[n.id] }))}
                            className="text-xs text-gray-500 hover:text-gray-700 hover:underline"
                          >
                            {detalhado[n.id] ? "ocultar" : "ver"} baixa por destinatário
                          </button>

                          {!detalhado[n.id] ? null : n.rateio.length === 0 ? (
                            <p className="text-xs text-gray-400">Nenhum destinatário de rateio neste negócio.</p>
                          ) : (
                            n.rateio.map((r) => {
                              const form = novoPagamento[r.id] ?? { valor: "", data: "" };
                              return (
                                <div key={r.id} className="rounded-lg border border-gray-200 bg-white p-3">
                                  <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                                    <span className="font-medium text-gray-800">
                                      {r.nome} <span className="text-gray-400">— {labelPapel[r.papel]}{r.percentual != null ? ` (${pctTexto(r.percentual)})` : ""}</span>
                                    </span>
                                    <span className="text-gray-500">
                                      Devido: <span className="font-medium text-gray-700">{r.valorDevido != null ? fmtMoney(r.valorDevido) : "—"}</span>
                                      {" · "}Pago: <span className="font-medium text-emerald-700">{fmtMoney(r.valorPago)}</span>
                                    </span>
                                  </div>

                                  {r.pagamentos.length > 0 && (
                                    <ul className="mt-2 space-y-1">
                                      {r.pagamentos.map((p) => (
                                        <li key={p.id} className="flex items-center justify-between text-xs text-gray-600">
                                          <span>{fmtDataISO(p.data_pagamento)} — {fmtMoney(p.valor)}{p.observacao ? ` (${p.observacao})` : ""}</span>
                                          <button onClick={() => excluirPagamento(p.id)} className="text-gray-300 hover:text-red-600">
                                            <Trash2 size={12} />
                                          </button>
                                        </li>
                                      ))}
                                    </ul>
                                  )}

                                  <div className="mt-2 flex items-center gap-1.5">
                                    <input
                                      type="number" step="0.01" placeholder="Valor"
                                      value={form.valor}
                                      onChange={(e) => setNovoPagamento((s) => ({ ...s, [r.id]: { ...form, valor: e.target.value } }))}
                                      className="w-28 rounded-md border border-gray-200 px-2 py-1 text-xs"
                                    />
                                    <input
                                      type="date"
                                      value={form.data}
                                      onChange={(e) => setNovoPagamento((s) => ({ ...s, [r.id]: { ...form, data: e.target.value } }))}
                                      className="rounded-md border border-gray-200 px-2 py-1 text-xs"
                                    />
                                    <button
                                      onClick={() => registrarPagamento(r.id)}
                                      className="rounded-md bg-blue-600 px-2.5 py-1 text-xs font-medium text-white hover:bg-blue-700"
                                    >
                                      Registrar pagamento
                                    </button>
                                  </div>
                                </div>
                              );
                            })
                          )}
                        </td>
                      </tr>
                    )}
                  </Fragment>
                );
              })
            )}
          </tbody>
        </table>
      </div>
      </>
      )}
    </div>
  );
}
