"use client";
import { useCallback, useEffect, useMemo, useState } from "react";
import {
  Plus, X, Loader2, CalendarClock, Wrench, CheckCircle2, Archive, Search,
} from "lucide-react";
import {
  STATUS, STATUS_FORA, STATUS_LABEL, CATEGORIAS, PAGADORES, PAGADOR_LABEL,
  PRIORIDADES, margem, type StatusId,
} from "@/lib/manutencao";
import { fmtMoney } from "@/lib/format";

/**
 * Setor de manutenção — consertos e melhorias nos imóveis alugados.
 *
 * Duas telas no mesmo lugar, decididas pelo papel de quem entrou:
 *  - administrativo/diretoria: quadro por fase, agenda e o resumo do canal;
 *  - funcionário executor: só as OS dele, em lista, pensada para o celular.
 */

type OS = {
  id: number; imovel_ref: string; contrato: string | null; endereco: string | null; unidade: string | null;
  inquilino_nome: string | null; inquilino_telefone: string | null;
  categoria: string | null; descricao: string; status: StatusId; prioridade: string;
  funcionario_id: number | null; funcionario_nome: string | null;
  orcamento_em: string | null; orcamento_valor: string | null;
  orcamento_prazo_dias: number | null; orcamento_observacao: string | null;
  aprovado_em: string | null; execucao_em: string | null; executado_em: string | null;
  resultado: string | null; pagador: string | null; valor_cobrado: string | null;
  custo_material: string | null; custo_mao_obra: string | null; pago_em: string | null;
  motivo: string | null; arquivada: boolean;
  criado_em: string; criado_por_nome: string | null;
};
type Evento = {
  id: number; de_status: string | null; para_status: string | null;
  texto: string | null; criado_em: string; usuario_nome: string | null;
};
type Resumo = {
  total: number; pagas: number; executadas: number;
  receita: number; custo: number; margem: number; a_receber: number;
};
type Dados = {
  ordens: OS[]; resumo: Resumo; unidades: string[];
  funcionarios: { id: number; nome: string }[];
  permissoes: { opera: boolean; executor: boolean };
};

const CORES: Record<string, string> = {
  solicitada: "bg-slate-100 text-slate-700 border-slate-200",
  orcamento_agendado: "bg-blue-100 text-blue-700 border-blue-200",
  aguardando_aprovacao: "bg-amber-100 text-amber-800 border-amber-200",
  execucao_agendada: "bg-violet-100 text-violet-700 border-violet-200",
  executada: "bg-teal-100 text-teal-800 border-teal-200",
  paga: "bg-emerald-100 text-emerald-800 border-emerald-200",
  reprovada: "bg-rose-100 text-rose-700 border-rose-200",
  cancelada: "bg-zinc-200 text-zinc-600 border-zinc-300",
};

const dataHora = (v: string | null) =>
  v ? new Date(v).toLocaleString("pt-BR", { day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" }) : "";
const dia = (v: string | null) => (v ? new Date(v).toLocaleDateString("pt-BR") : "");
/** ISO -> "AAAA-MM-DDTHH:MM", que é o que <input datetime-local> aceita. */
const paraInput = (v: string | null) => {
  if (!v) return "";
  const d = new Date(v);
  const p = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}`;
};
const hojeISO = () => new Date().toISOString().slice(0, 10);

/**
 * Campo de dinheiro em TEXTO, não <input type="number"> (21/12/2026).
 *
 * O number do Chrome recusa o segundo separador: quem digita "1.200,00" fica
 * com "1.20000" no campo, e R$ 1.200 é gravado como R$ 1,20 — foi o que
 * aconteceu com o Emilton em três OS. Aqui o texto chega inteiro ao servidor,
 * que o lê com `lerDinheiro` e entende tanto "1.200,00" quanto "1200.00".
 *
 * `inputMode="decimal"` mantém o teclado numérico no celular, que é onde o
 * executor trabalha.
 */
function Moeda({ valor, onChange, placeholder }: {
  valor: string; onChange: (v: string) => void; placeholder: string;
}) {
  return (
    <input
      type="text" inputMode="decimal" placeholder={placeholder}
      value={valor} onChange={(e) => onChange(e.target.value)} className="input"
    />
  );
}

/** Valor do banco ("1200.00") como se digita: "1.200,00". */
const paraMoeda = (v: string | number | null) => {
  if (v == null || v === "") return "";
  const n = Number(v);
  return Number.isFinite(n) ? n.toLocaleString("pt-BR", { minimumFractionDigits: 2, maximumFractionDigits: 2 }) : String(v);
};

/**
 * Como a OS se chama na tela (01/12/2026, pedido da Erika): pelo NÚMERO DO
 * CONTRATO, que é por onde o administrativo conversa com o inquilino. A
 * referência do imóvel continua existindo — é ela que preenche o endereço
 * sozinha — mas só aparece quando ainda não há contrato lançado.
 */
const rotulo = (os: { contrato: string | null; imovel_ref: string }) =>
  os.contrato?.trim() ? `CT ${os.contrato.trim()}` : `Ref. ${os.imovel_ref}`;

export default function ManutencaoPage() {
  const [dados, setDados] = useState<Dados | null>(null);
  const [carregando, setCarregando] = useState(true);
  const [erro, setErro] = useState("");
  const [aba, setAba] = useState<"quadro" | "agenda" | "encerradas">("quadro");
  const [busca, setBusca] = useState("");
  const [abertaId, setAbertaId] = useState<number | null>(null);
  const [novaAberta, setNovaAberta] = useState(false);

  const [recarga, setRecarga] = useState(0);
  /** Pedir a lista de novo depois de uma ação. */
  const carregar = useCallback(() => { setCarregando(true); setRecarga((n) => n + 1); }, []);

  /*
   * Carga da lista. Dois cuidados que valem o tamanho do efeito:
   *
   *  - nenhum setState é chamado de forma SÍNCRONA aqui dentro (o primeiro só
   *    acontece depois do `await`), que é o que a regra do React pede;
   *  - a busca é esperada 300 ms e o pedido anterior é abortado, senão cada
   *    tecla digitada vira uma requisição e a resposta mais lenta pode chegar
   *    por último e sobrescrever a certa.
   */
  useEffect(() => {
    let vivo = true;
    const ac = new AbortController();
    const atraso = setTimeout(async () => {
      const p = new URLSearchParams();
      if (busca.trim()) p.set("busca", busca.trim());
      if (aba === "encerradas") p.set("arquivadas", "1");
      try {
        const r = await fetch("/api/manutencao?" + p.toString(), { signal: ac.signal });
        if (!vivo) return;
        if (!r.ok) { setErro("Não consegui carregar as ordens de serviço."); return; }
        setDados(await r.json());
        setErro("");
      } catch (e) {
        if (vivo && (e as Error).name !== "AbortError") setErro("Não consegui carregar as ordens de serviço.");
      } finally {
        if (vivo) setCarregando(false);
      }
    }, busca ? 300 : 0);
    return () => { vivo = false; ac.abort(); clearTimeout(atraso); };
  }, [busca, aba, recarga]);

  const opera = dados?.permissoes.opera ?? false;
  const executor = dados?.permissoes.executor ?? false;
  const aberta = useMemo(
    () => dados?.ordens.find((o) => o.id === abertaId) ?? null,
    [dados, abertaId]
  );

  if (carregando && !dados) {
    return <div className="p-8 flex items-center gap-2 text-zinc-500"><Loader2 className="w-4 h-4 animate-spin" /> Carregando…</div>;
  }
  if (erro) return <div className="p-8 text-rose-600">{erro}</div>;
  if (!dados) return null;

  return (
    <div className="p-6 space-y-6">
      <header className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-2xl font-semibold text-zinc-900 flex items-center gap-2">
            <Wrench className="w-6 h-6 text-zinc-400" /> Manutenção
          </h1>
          <p className="text-sm text-zinc-500">
            Consertos e melhorias nos imóveis alugados.
          </p>
        </div>
        {opera && (
          <button
            onClick={() => setNovaAberta(true)}
            className="inline-flex items-center gap-2 rounded-lg bg-zinc-900 px-4 py-2 text-sm font-medium text-white hover:bg-zinc-800"
          >
            <Plus className="w-4 h-4" /> Nova ordem de serviço
          </button>
        )}
      </header>

      {opera && <Resumos r={dados.resumo} />}

      <div className="flex flex-wrap items-center gap-3">
        {!executor && (
          <nav className="inline-flex rounded-lg border border-zinc-200 bg-white p-1 text-sm">
            {([["quadro", "Quadro"], ["agenda", "Agenda"], ["encerradas", "Arquivadas"]] as const).map(([id, label]) => (
              <button
                key={id}
                onClick={() => { setCarregando(true); setAba(id); setAbertaId(null); }}
                className={`rounded-md px-3 py-1.5 ${aba === id ? "bg-zinc-900 text-white" : "text-zinc-600 hover:bg-zinc-100"}`}
              >
                {label}
              </button>
            ))}
          </nav>
        )}
        <div className="relative">
          <Search className="w-4 h-4 absolute left-3 top-1/2 -translate-y-1/2 text-zinc-400" />
          <input
            value={busca}
            onChange={(e) => { setCarregando(true); setBusca(e.target.value); }}
            placeholder="Ref, endereço, inquilino ou serviço"
            className="w-72 rounded-lg border border-zinc-200 py-2 pl-9 pr-3 text-sm"
          />
        </div>
        {carregando && <Loader2 className="w-4 h-4 animate-spin text-zinc-400" />}
      </div>

      {executor ? (
        <ListaExecutor ordens={dados.ordens} onAbrir={setAbertaId} />
      ) : aba === "agenda" ? (
        <Agenda ordens={dados.ordens} onAbrir={setAbertaId} />
      ) : (
        <Quadro ordens={dados.ordens} onAbrir={setAbertaId} />
      )}

      {aberta && (
        <Painel
          os={aberta} opera={opera} funcionarios={dados.funcionarios}
          onFechar={() => setAbertaId(null)}
          onMudou={() => { carregar(); }}
        />
      )}
      {novaAberta && (
        <NovaOS
          funcionarios={dados.funcionarios}
          onFechar={() => setNovaAberta(false)}
          onCriou={() => { setNovaAberta(false); carregar(); }}
        />
      )}
    </div>
  );
}

// ------------------------------------------------------------------ resumo

function Resumos({ r }: { r: Resumo }) {
  const pct = r.receita > 0 ? (r.margem / r.receita) * 100 : null;
  const itens = [
    { rotulo: "Receita", valor: fmtMoney(r.receita), nota: `${r.executadas + r.pagas} serviços feitos` },
    { rotulo: "Custo", valor: fmtMoney(r.custo), nota: "material + mão de obra" },
    { rotulo: "Margem", valor: fmtMoney(r.margem), nota: pct == null ? "sem receita ainda" : `${pct.toFixed(0)}% da receita`, destaque: true },
    { rotulo: "A receber", valor: fmtMoney(r.a_receber), nota: `${r.executadas} feitos, não pagos` },
  ];
  return (
    <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
      {itens.map((i) => (
        <div
          key={i.rotulo}
          className={`rounded-xl border p-4 ${i.destaque ? "border-zinc-900 bg-zinc-900 text-white" : "border-zinc-200 bg-white"}`}
        >
          <div className={`text-xs font-medium uppercase tracking-wide ${i.destaque ? "text-zinc-400" : "text-zinc-500"}`}>{i.rotulo}</div>
          <div className="mt-1 text-2xl font-semibold">{i.valor}</div>
          <div className={`mt-0.5 text-xs ${i.destaque ? "text-zinc-400" : "text-zinc-500"}`}>{i.nota}</div>
        </div>
      ))}
    </div>
  );
}

// ------------------------------------------------------------------ quadro

function Cartao({ os, onAbrir }: { os: OS; onAbrir: (id: number) => void }) {
  const compromisso = os.execucao_em || os.orcamento_em;
  return (
    <button
      onClick={() => onAbrir(os.id)}
      className="w-full rounded-lg border border-zinc-200 bg-white p-3 text-left hover:border-zinc-400"
    >
      <div className="flex items-start justify-between gap-2">
        <span className="font-medium text-sm text-zinc-900">{rotulo(os)}</span>
        {os.prioridade === "urgente" && (
          <span className="rounded bg-rose-100 px-1.5 py-0.5 text-[10px] font-semibold text-rose-700">URGENTE</span>
        )}
      </div>
      {os.endereco && <div className="mt-0.5 truncate text-xs text-zinc-500">{os.endereco}</div>}
      <div className="mt-2 line-clamp-2 text-sm text-zinc-700">{os.descricao}</div>
      <div className="mt-2 flex flex-wrap items-center gap-2 text-[11px] text-zinc-500">
        {os.categoria && <span className="rounded bg-zinc-100 px-1.5 py-0.5">{os.categoria}</span>}
        {compromisso && (
          <span className="inline-flex items-center gap-1"><CalendarClock className="w-3 h-3" />{dataHora(compromisso)}</span>
        )}
        {os.orcamento_valor && <span>{fmtMoney(os.orcamento_valor)}</span>}
      </div>
    </button>
  );
}

function Quadro({ ordens, onAbrir }: { ordens: OS[]; onAbrir: (id: number) => void }) {
  const fora = ordens.filter((o) => STATUS_FORA.some((s) => s.id === o.status));
  return (
    <div className="space-y-6">
      <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-6">
        {STATUS.map((col) => {
          const doStatus = ordens.filter((o) => o.status === col.id);
          return (
            <section key={col.id} className="space-y-2">
              <div className={`rounded-lg border px-3 py-2 ${CORES[col.id]}`}>
                <div className="text-xs font-semibold uppercase tracking-wide">{col.label}</div>
                <div className="text-[11px] opacity-80">{doStatus.length}</div>
              </div>
              {doStatus.map((o) => <Cartao key={o.id} os={o} onAbrir={onAbrir} />)}
              {doStatus.length === 0 && (
                <p className="px-1 text-xs text-zinc-400">{col.ajuda}</p>
              )}
            </section>
          );
        })}
      </div>
      {fora.length > 0 && (
        <section>
          <h2 className="mb-2 text-xs font-semibold uppercase tracking-wide text-zinc-500">
            Reprovadas e canceladas
          </h2>
          <div className="grid gap-3 md:grid-cols-3 xl:grid-cols-4">
            {fora.map((o) => <Cartao key={o.id} os={o} onAbrir={onAbrir} />)}
          </div>
        </section>
      )}
    </div>
  );
}

// ------------------------------------------------------------------ agenda

/**
 * Agenda: os compromissos marcados, do mais próximo para o mais distante.
 * Uma OS pode aparecer duas vezes — a visita do orçamento e a execução são
 * dois compromissos diferentes, e é assim que a Erika precisa enxergar.
 */
function Agenda({ ordens, onAbrir }: { ordens: OS[]; onAbrir: (id: number) => void }) {
  const compromissos = ordens
    .flatMap((o) => [
      o.orcamento_em && o.status === "orcamento_agendado"
        ? { os: o, quando: o.orcamento_em, tipo: "Orçamento" as const } : null,
      o.execucao_em && o.status === "execucao_agendada"
        ? { os: o, quando: o.execucao_em, tipo: "Execução" as const } : null,
    ])
    .filter((c): c is { os: OS; quando: string; tipo: "Orçamento" | "Execução" } => c !== null)
    .sort((a, b) => a.quando.localeCompare(b.quando));

  if (compromissos.length === 0) {
    return <p className="rounded-lg border border-dashed border-zinc-300 p-8 text-center text-sm text-zinc-500">
      Nenhuma visita marcada.
    </p>;
  }

  const porDia = new Map<string, typeof compromissos>();
  for (const c of compromissos) {
    const k = c.quando.slice(0, 10);
    porDia.set(k, [...(porDia.get(k) ?? []), c]);
  }
  const hoje = hojeISO();

  return (
    <div className="space-y-5">
      {[...porDia.entries()].map(([d, lista]) => (
        <section key={d}>
          <h3 className="mb-2 text-sm font-semibold text-zinc-800">
            {new Date(d + "T12:00:00").toLocaleDateString("pt-BR", { weekday: "long", day: "2-digit", month: "long" })}
            {d === hoje && <span className="ml-2 rounded bg-zinc-900 px-1.5 py-0.5 text-[10px] text-white">HOJE</span>}
            {d < hoje && <span className="ml-2 rounded bg-rose-100 px-1.5 py-0.5 text-[10px] text-rose-700">ATRASADO</span>}
          </h3>
          <div className="space-y-2">
            {lista.map((c) => (
              <button
                key={c.os.id + c.tipo}
                onClick={() => onAbrir(c.os.id)}
                className="flex w-full items-center gap-4 rounded-lg border border-zinc-200 bg-white p-3 text-left hover:border-zinc-400"
              >
                <span className="w-14 shrink-0 text-sm font-semibold text-zinc-900">
                  {new Date(c.quando).toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit" })}
                </span>
                <span className={`shrink-0 rounded px-2 py-0.5 text-[11px] font-medium ${c.tipo === "Orçamento" ? "bg-blue-100 text-blue-700" : "bg-violet-100 text-violet-700"}`}>
                  {c.tipo}
                </span>
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-sm text-zinc-900">{rotulo(c.os)} · {c.os.descricao}</span>
                  <span className="block truncate text-xs text-zinc-500">{c.os.endereco}</span>
                </span>
                <span className="hidden shrink-0 text-xs text-zinc-500 sm:block">{c.os.funcionario_nome ?? "sem responsável"}</span>
              </button>
            ))}
          </div>
        </section>
      ))}
    </div>
  );
}

// ------------------------------------------------- lista do funcionário

function ListaExecutor({ ordens, onAbrir }: { ordens: OS[]; onAbrir: (id: number) => void }) {
  const ativas = ordens.filter((o) => !["paga", "cancelada", "reprovada"].includes(o.status));
  if (ativas.length === 0) {
    return <p className="rounded-lg border border-dashed border-zinc-300 p-8 text-center text-sm text-zinc-500">
      Nada na sua lista agora.
    </p>;
  }
  return (
    <div className="space-y-3">
      {ativas.map((o) => (
        <button
          key={o.id}
          onClick={() => onAbrir(o.id)}
          className="block w-full rounded-xl border border-zinc-200 bg-white p-4 text-left hover:border-zinc-400"
        >
          <div className="flex items-start justify-between gap-2">
            <span className={`rounded border px-2 py-0.5 text-[11px] font-medium ${CORES[o.status]}`}>
              {STATUS_LABEL[o.status]}
            </span>
            {o.prioridade === "urgente" && (
              <span className="rounded bg-rose-100 px-1.5 py-0.5 text-[10px] font-semibold text-rose-700">URGENTE</span>
            )}
          </div>
          <div className="mt-2 font-medium text-zinc-900">{rotulo(o)}</div>
          <div className="text-sm text-zinc-600">{o.endereco}</div>
          <p className="mt-2 text-sm text-zinc-800">{o.descricao}</p>
          {(o.execucao_em || o.orcamento_em) && (
            <div className="mt-2 inline-flex items-center gap-1 text-xs text-zinc-600">
              <CalendarClock className="w-3.5 h-3.5" />
              {o.status === "execucao_agendada" ? "Executar em " : "Orçar em "}
              {dataHora(o.execucao_em || o.orcamento_em)}
            </div>
          )}
          {o.inquilino_nome && (
            <div className="mt-1 text-xs text-zinc-500">{o.inquilino_nome} · {o.inquilino_telefone}</div>
          )}
        </button>
      ))}
    </div>
  );
}

// ------------------------------------------------------------------ painel

function Painel({
  os, opera, funcionarios, onFechar, onMudou,
}: {
  os: OS; opera: boolean; funcionarios: { id: number; nome: string }[];
  onFechar: () => void; onMudou: () => void;
}) {
  const [eventos, setEventos] = useState<Evento[]>([]);
  const [salvando, setSalvando] = useState(false);
  const [erro, setErro] = useState("");
  const [form, setForm] = useState<Record<string, string>>({});

  /**
   * Histórico. Recarrega a cada ação (`recarga`) — antes ficava preso no que
   * tinha sido lido ao abrir o painel, então quem agendava pelo celular via
   * "Sem movimentação" logo depois de agendar e achava que não tinha salvo.
   *
   * E agora trata falha: sem o `r.ok`, uma resposta 500 caía no `r.json()` de
   * corpo vazio e estourava uma promise não capturada, deixando a lista vazia
   * como se não houvesse histórico. Falhou, diz que falhou.
   */
  const [recarga, setRecarga] = useState(0);
  const [historicoFalhou, setHistoricoFalhou] = useState(false);
  const [corrigindo, setCorrigindo] = useState(false);

  useEffect(() => {
    let vivo = true;
    (async () => {
      try {
        const r = await fetch(`/api/manutencao/${os.id}`);
        if (!vivo) return;
        if (!r.ok) { setHistoricoFalhou(true); return; }
        const d = await r.json();
        if (!vivo) return;
        setEventos(d.eventos ?? []);
        setHistoricoFalhou(false);
      } catch {
        if (vivo) setHistoricoFalhou(true);
      }
    })();
    return () => { vivo = false; };
  }, [os.id, recarga]);

  /** Já há algum dinheiro lançado nesta OS? Só então faz sentido corrigir. */
  const temValor = [os.orcamento_valor, os.valor_cobrado, os.custo_material, os.custo_mao_obra]
    .some((v) => v != null && v !== "");

  const campo = (k: string, padrao = "") => form[k] ?? padrao;
  const set = (k: string, v: string) => setForm((f) => ({ ...f, [k]: v }));

  async function agir(acao: string, corpo: Record<string, unknown> = {}) {
    setSalvando(true); setErro("");
    const r = await fetch(`/api/manutencao/${os.id}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ acao, ...corpo }),
    });
    setSalvando(false);
    if (!r.ok) { setErro((await r.json().catch(() => ({}))).error ?? "Não consegui salvar."); return; }
    setForm({});
    setRecarga((n) => n + 1);
    onMudou();
  }

  const lucro = margem(os);

  return (
    <div className="fixed inset-0 z-50 flex justify-end bg-black/30" onClick={onFechar}>
      <div
        className="h-full w-full max-w-xl overflow-y-auto bg-white p-6 shadow-xl"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="mb-4 flex items-start justify-between gap-4">
          <div>
            <span className={`rounded border px-2 py-0.5 text-[11px] font-medium ${CORES[os.status]}`}>
              {STATUS_LABEL[os.status]}
            </span>
            <h2 className="mt-2 text-lg font-semibold text-zinc-900">OS {os.id} · {rotulo(os)}</h2>
            <p className="text-sm text-zinc-500">{os.endereco}</p>
          </div>
          <button onClick={onFechar} className="rounded p-1 text-zinc-400 hover:bg-zinc-100"><X className="w-5 h-5" /></button>
        </div>

        <dl className="mb-5 grid grid-cols-2 gap-3 text-sm">
          <Info rotulo="Serviço" valor={os.descricao} span />
          <Info rotulo="Categoria" valor={os.categoria} />
          <Info rotulo="Unidade" valor={os.unidade} />
          {/* A ref não some: ela é o que liga a OS ao cadastro do imóvel. */}
          <Info rotulo="Ref. do imóvel" valor={os.imovel_ref} />
          <Info rotulo="Inquilino" valor={os.inquilino_nome} />
          <Info rotulo="Telefone" valor={os.inquilino_telefone} />
          <Info rotulo="Responsável" valor={os.funcionario_nome} />
          <Info rotulo="Aberta em" valor={dia(os.criado_em)} />
          {os.orcamento_valor && <Info rotulo="Orçamento" valor={fmtMoney(os.orcamento_valor)} />}
          {os.resultado && <Info rotulo="O que foi feito" valor={os.resultado} span />}
          {os.motivo && <Info rotulo="Motivo" valor={os.motivo} span />}
        </dl>

        {opera && (os.valor_cobrado || os.custo_material || os.custo_mao_obra) && (
          <div className="mb-5 rounded-lg bg-zinc-50 p-3 text-sm">
            <div className="flex justify-between"><span className="text-zinc-500">Cobrado</span><span>{fmtMoney(os.valor_cobrado ?? 0)}</span></div>
            <div className="flex justify-between"><span className="text-zinc-500">Material</span><span>{fmtMoney(os.custo_material ?? 0)}</span></div>
            <div className="flex justify-between"><span className="text-zinc-500">Mão de obra</span><span>{fmtMoney(os.custo_mao_obra ?? 0)}</span></div>
            <div className="mt-1 flex justify-between border-t border-zinc-200 pt-1 font-medium">
              <span>Margem</span>
              <span className={lucro < 0 ? "text-rose-600" : "text-emerald-700"}>{fmtMoney(lucro)}</span>
            </div>
            {os.pagador && <div className="mt-1 text-xs text-zinc-500">Pago por: {PAGADOR_LABEL[os.pagador]} {os.pago_em && `· ${dia(os.pago_em)}`}</div>}
          </div>
        )}

        {erro && <p className="mb-3 rounded bg-rose-50 p-2 text-sm text-rose-700">{erro}</p>}

        <div className="space-y-3 border-t border-zinc-200 pt-4">
          <h3 className="text-xs font-semibold uppercase tracking-wide text-zinc-500">Próximo passo</h3>

          {/*
            O executor também agenda (01/12/2026): em parte dos serviços é ele
            quem combina a visita com o inquilino. Sem isso a OS recém-aberta
            não lhe oferecia ação nenhuma e ele ficava preso na primeira fase.
            O seletor de "quem vai" continua só para o administrativo — ele
            marca a própria visita, não repassa a OS.
          */}
          {os.status === "solicitada" && (
            <Acao titulo="Marcar a visita do orçamento">
              <input type="datetime-local" value={campo("orcamento_em")} onChange={(e) => set("orcamento_em", e.target.value)} className="input" />
              {opera && (
                <select value={campo("funcionario_id", String(os.funcionario_id ?? ""))} onChange={(e) => set("funcionario_id", e.target.value)} className="input">
                  <option value="">Quem vai —</option>
                  {funcionarios.map((f) => <option key={f.id} value={f.id}>{f.nome}</option>)}
                </select>
              )}
              <Botao onClick={() => agir("agendar_orcamento", {
                orcamento_em: campo("orcamento_em"),
                ...(opera ? { funcionario_id: campo("funcionario_id") } : {}),
              })} salvando={salvando}>
                Agendar
              </Botao>
            </Acao>
          )}

          {os.status === "orcamento_agendado" && (
            <Acao titulo="Lançar o orçamento">
              <Moeda placeholder="Valor do orçamento (ex.: 1.200,00)" valor={campo("orcamento_valor")} onChange={(v) => set("orcamento_valor", v)} />
              <input type="number" min="0" placeholder="Prazo em dias" value={campo("orcamento_prazo_dias")} onChange={(e) => set("orcamento_prazo_dias", e.target.value)} className="input" />
              <textarea placeholder="O que precisa ser feito, material…" value={campo("orcamento_observacao")} onChange={(e) => set("orcamento_observacao", e.target.value)} className="input" rows={2} />
              <Botao onClick={() => agir("lancar_orcamento", { orcamento_valor: campo("orcamento_valor"), orcamento_prazo_dias: campo("orcamento_prazo_dias"), orcamento_observacao: campo("orcamento_observacao") })} salvando={salvando}>
                Enviar para aprovação
              </Botao>
            </Acao>
          )}

          {/*
            Aprovar e reprovar são dos dois lados (01/12/2026): há serviços
            que o executor combina direto com o inquilino, sem passar pelo
            proprietário — e quem recebe o "sim" na hora também recebe o
            "não". Deixar só o aprovar com ele obrigaria o administrativo a
            fechar a OS que o inquilino já recusou na frente dele.
          */}
          {os.status === "aguardando_aprovacao" && (
            <>
              <Acao titulo="Orçamento aprovado — marcar a execução">
                <input type="datetime-local" value={campo("execucao_em")} onChange={(e) => set("execucao_em", e.target.value)} className="input" />
                <Botao onClick={() => agir("aprovar", { execucao_em: campo("execucao_em") })} salvando={salvando}>Aprovar</Botao>
              </Acao>
              <Acao titulo="Orçamento reprovado" tom="rose">
                <input placeholder="Motivo" value={campo("motivo")} onChange={(e) => set("motivo", e.target.value)} className="input" />
                <Botao tom="rose" onClick={() => agir("reprovar", { motivo: campo("motivo") })} salvando={salvando}>Reprovar</Botao>
              </Acao>
            </>
          )}

          {os.status === "execucao_agendada" && (
            <>
              {/* Idem: aprovado o orçamento, o executor também pode marcar o dia. */}
              {!os.execucao_em && (
                <Acao titulo="Marcar a execução">
                  <input type="datetime-local" value={campo("execucao_em")} onChange={(e) => set("execucao_em", e.target.value)} className="input" />
                  <Botao onClick={() => agir("agendar_execucao", { execucao_em: campo("execucao_em") })} salvando={salvando}>Agendar</Botao>
                </Acao>
              )}
              <Acao titulo="Registrar o serviço feito">
                <textarea placeholder="O que foi feito" value={campo("resultado")} onChange={(e) => set("resultado", e.target.value)} className="input" rows={3} />
                <input type="datetime-local" value={campo("executado_em", paraInput(new Date().toISOString()))} onChange={(e) => set("executado_em", e.target.value)} className="input" />
                <Moeda placeholder="Custo de material (R$)" valor={campo("custo_material")} onChange={(v) => set("custo_material", v)} />
                {opera && (
                  <Moeda placeholder="Custo de mão de obra (R$)" valor={campo("custo_mao_obra")} onChange={(v) => set("custo_mao_obra", v)} />
                )}
                <Botao onClick={() => agir("executar", {
                  resultado: campo("resultado"), executado_em: campo("executado_em", paraInput(new Date().toISOString())),
                  custo_material: campo("custo_material"), custo_mao_obra: campo("custo_mao_obra"),
                })} salvando={salvando}>
                  <CheckCircle2 className="w-4 h-4" /> Marcar como feito
                </Botao>
              </Acao>
            </>
          )}

          {os.status === "executada" && opera && (
            <Acao titulo="Registrar o pagamento">
              <Moeda placeholder="Quanto foi pago (R$)" valor={campo("valor_cobrado", paraMoeda(os.valor_cobrado ?? os.orcamento_valor))} onChange={(v) => set("valor_cobrado", v)} />
              <select value={campo("pagador", os.pagador ?? "inquilino")} onChange={(e) => set("pagador", e.target.value)} className="input">
                {PAGADORES.map((p) => <option key={p.id} value={p.id}>{p.label}</option>)}
              </select>
              <input type="date" value={campo("pago_em", hojeISO())} onChange={(e) => set("pago_em", e.target.value)} className="input" />
              <Moeda placeholder="Custo de mão de obra (R$)" valor={campo("custo_mao_obra", paraMoeda(os.custo_mao_obra))} onChange={(v) => set("custo_mao_obra", v)} />
              <Botao onClick={() => agir("receber", {
                valor_cobrado: campo("valor_cobrado", paraMoeda(os.valor_cobrado ?? os.orcamento_valor)),
                pagador: campo("pagador", os.pagador ?? "inquilino"),
                pago_em: campo("pago_em", hojeISO()),
                custo_mao_obra: campo("custo_mao_obra", paraMoeda(os.custo_mao_obra)),
              })} salvando={salvando}>
                Dar baixa
              </Botao>
            </Acao>
          )}

          {/*
            Corrigir um valor já lançado (21/12/2026). Cada valor é digitado
            no formulário da sua fase, e esse formulário some quando a OS
            avança — um erro de digitação ficava preso na OS para sempre. O
            executor corrige o que é dele; o resto é do administrativo.
          */}
          {temValor && os.status !== "cancelada" && (
            corrigindo ? (
              <Acao titulo="Corrigir valores">
                <label className="text-xs text-zinc-500">Valor do orçamento</label>
                <Moeda placeholder="1.200,00" valor={campo("c_orcamento_valor", paraMoeda(os.orcamento_valor))} onChange={(v) => set("c_orcamento_valor", v)} />
                <label className="text-xs text-zinc-500">Custo de material</label>
                <Moeda placeholder="0,00" valor={campo("c_custo_material", paraMoeda(os.custo_material))} onChange={(v) => set("c_custo_material", v)} />
                {opera && (
                  <>
                    <label className="text-xs text-zinc-500">Custo de mão de obra</label>
                    <Moeda placeholder="0,00" valor={campo("c_custo_mao_obra", paraMoeda(os.custo_mao_obra))} onChange={(v) => set("c_custo_mao_obra", v)} />
                    <label className="text-xs text-zinc-500">Valor pago</label>
                    <Moeda placeholder="0,00" valor={campo("c_valor_cobrado", paraMoeda(os.valor_cobrado))} onChange={(v) => set("c_valor_cobrado", v)} />
                  </>
                )}
                <p className="text-xs text-zinc-500">A correção fica no histórico, com o valor de antes.</p>
                <div className="flex gap-2">
                  <Botao onClick={async () => {
                    await agir("corrigir_valores", {
                      orcamento_valor: campo("c_orcamento_valor", paraMoeda(os.orcamento_valor)),
                      custo_material: campo("c_custo_material", paraMoeda(os.custo_material)),
                      ...(opera ? {
                        custo_mao_obra: campo("c_custo_mao_obra", paraMoeda(os.custo_mao_obra)),
                        valor_cobrado: campo("c_valor_cobrado", paraMoeda(os.valor_cobrado)),
                      } : {}),
                    });
                    setCorrigindo(false);
                  }} salvando={salvando}>
                    Salvar correção
                  </Botao>
                  <button onClick={() => setCorrigindo(false)} className="rounded-lg border border-zinc-200 px-3 py-1.5 text-xs text-zinc-600 hover:bg-zinc-50">
                    Deixar como está
                  </button>
                </div>
              </Acao>
            ) : (
              <button
                onClick={() => setCorrigindo(true)}
                className="rounded-lg border border-zinc-200 px-3 py-1.5 text-xs text-zinc-600 hover:bg-zinc-50"
              >
                Corrigir valores
              </button>
            )
          )}

          {opera && (
            <div className="flex flex-wrap gap-2 pt-2">
              {!["cancelada", "reprovada", "paga"].includes(os.status) && (
                <button
                  onClick={() => agir("cancelar", { motivo: campo("motivo") })}
                  className="rounded-lg border border-zinc-200 px-3 py-1.5 text-xs text-zinc-600 hover:bg-zinc-50"
                >
                  Cancelar OS
                </button>
              )}
              <button
                onClick={() => agir("arquivar", { arquivada: !os.arquivada })}
                className="inline-flex items-center gap-1 rounded-lg border border-zinc-200 px-3 py-1.5 text-xs text-zinc-600 hover:bg-zinc-50"
              >
                <Archive className="w-3.5 h-3.5" /> {os.arquivada ? "Desarquivar" : "Arquivar"}
              </button>
            </div>
          )}
        </div>

        <div className="mt-6 border-t border-zinc-200 pt-4">
          <h3 className="mb-2 text-xs font-semibold uppercase tracking-wide text-zinc-500">Histórico</h3>
          <ol className="space-y-2 text-sm">
            {eventos.map((e) => (
              <li key={e.id} className="flex gap-3">
                <span className="w-24 shrink-0 text-xs text-zinc-400">{dataHora(e.criado_em)}</span>
                <span className="text-zinc-700">
                  {e.texto}
                  {e.usuario_nome && <span className="text-zinc-400"> — {e.usuario_nome}</span>}
                </span>
              </li>
            ))}
            {eventos.length === 0 && (
              <li className={historicoFalhou ? "text-rose-600" : "text-zinc-400"}>
                {historicoFalhou ? "Não consegui carregar o histórico." : "Sem movimentação."}
              </li>
            )}
          </ol>
        </div>
      </div>
    </div>
  );
}

function Info({ rotulo, valor, span }: { rotulo: string; valor: string | null; span?: boolean }) {
  if (!valor) return null;
  return (
    <div className={span ? "col-span-2" : ""}>
      <dt className="text-xs text-zinc-500">{rotulo}</dt>
      <dd className="text-zinc-900">{valor}</dd>
    </div>
  );
}

function Acao({ titulo, children, tom }: { titulo: string; children: React.ReactNode; tom?: "rose" }) {
  return (
    <div className={`rounded-lg border p-3 ${tom === "rose" ? "border-rose-200 bg-rose-50/40" : "border-zinc-200 bg-zinc-50/60"}`}>
      <p className="mb-2 text-sm font-medium text-zinc-800">{titulo}</p>
      <div className="space-y-2 [&_.input]:w-full [&_.input]:rounded-lg [&_.input]:border [&_.input]:border-zinc-200 [&_.input]:px-3 [&_.input]:py-2 [&_.input]:text-sm">
        {children}
      </div>
    </div>
  );
}

function Botao({ children, onClick, salvando, tom }: {
  children: React.ReactNode; onClick: () => void; salvando?: boolean; tom?: "rose";
}) {
  return (
    <button
      onClick={onClick}
      disabled={salvando}
      className={`inline-flex items-center gap-2 rounded-lg px-4 py-2 text-sm font-medium text-white disabled:opacity-50 ${tom === "rose" ? "bg-rose-600 hover:bg-rose-700" : "bg-zinc-900 hover:bg-zinc-800"}`}
    >
      {salvando && <Loader2 className="w-4 h-4 animate-spin" />}
      {children}
    </button>
  );
}

// ------------------------------------------------------------------ nova OS

function NovaOS({ funcionarios, onFechar, onCriou }: {
  funcionarios: { id: number; nome: string }[]; onFechar: () => void; onCriou: () => void;
}) {
  // Com um único prestador ativo, o responsável já vem escolhido (o servidor
  // faz o mesmo ao gravar). Calculado no estado inicial, e não num efeito,
  // para não disparar renderização em cascata.
  const [f, setF] = useState<Record<string, string>>(() => ({
    prioridade: "normal",
    funcionario_id: funcionarios.length === 1 ? String(funcionarios[0].id) : "",
  }));
  const [aviso, setAviso] = useState("");
  const [erro, setErro] = useState("");
  const [salvando, setSalvando] = useState(false);
  const set = (k: string, v: string) => setF((x) => ({ ...x, [k]: v }));

  // Busca o imóvel quando a ref perde o foco: preenche endereço e unidade,
  // que é o que a Erika redigitaria à mão em toda OS.
  async function buscarImovel() {
    const ref = (f.imovel_ref ?? "").trim();
    if (!ref) return;
    const r = await fetch("/api/manutencao/imovel?ref=" + encodeURIComponent(ref));
    if (!r.ok) { setAviso("Imóvel não encontrado com essa referência."); return; }
    const d = await r.json();
    setF((x) => ({
      ...x,
      endereco: d.endereco ?? "",
      unidade: d.unidade ?? "",
      // só preenche o contrato se o imóvel tiver um no Kanban; não apaga o
      // que a Erika já tiver digitado à mão.
      contrato: d.contrato ?? x.contrato ?? "",
    }));

    /*
     * Avisos, do mais grave para o menos (30/11/2026). O primeiro é o que
     * faltava: imóvel sem nenhum cadastro de locação não disparava aviso
     * nenhum, só deixava a unidade vazia — e quem digitou ficava sem saber
     * por quê. Nenhum deles bloqueia: são aviso, a Erika decide.
     */
    const avisos: string[] = [];
    if (!d.tem_locacao) {
      avisos.push("Este imóvel está cadastrado só para VENDA — confira a referência. O setor atende imóveis alugados.");
    } else if (d.disponivel_para_alugar) {
      avisos.push("Atenção: este imóvel está DISPONÍVEL para locação — não consta alugado.");
    }
    if (d.unidade && d.unidade_origem === "venda") {
      avisos.push("A unidade veio do captador de venda, porque não há captador de locação. Confira.");
    }
    setAviso(avisos.join(" "));
  }

  async function salvar() {
    setSalvando(true); setErro("");
    const r = await fetch("/api/manutencao", {
      method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(f),
    });
    setSalvando(false);
    if (!r.ok) { setErro((await r.json().catch(() => ({}))).error ?? "Não consegui salvar."); return; }
    onCriou();
  }

  return (
    <div className="fixed inset-0 z-50 flex justify-end bg-black/30" onClick={onFechar}>
      <div className="h-full w-full max-w-lg overflow-y-auto bg-white p-6 shadow-xl" onClick={(e) => e.stopPropagation()}>
        <div className="mb-4 flex items-center justify-between">
          <h2 className="text-lg font-semibold text-zinc-900">Nova ordem de serviço</h2>
          <button onClick={onFechar} className="rounded p-1 text-zinc-400 hover:bg-zinc-100"><X className="w-5 h-5" /></button>
        </div>

        <div className="space-y-3 [&_input]:w-full [&_select]:w-full [&_textarea]:w-full [&_input]:rounded-lg [&_select]:rounded-lg [&_textarea]:rounded-lg [&_input]:border [&_select]:border [&_textarea]:border [&_input]:border-zinc-200 [&_select]:border-zinc-200 [&_textarea]:border-zinc-200 [&_input]:px-3 [&_select]:px-3 [&_textarea]:px-3 [&_input]:py-2 [&_select]:py-2 [&_textarea]:py-2 [&_input]:text-sm [&_select]:text-sm [&_textarea]:text-sm">
          <Campo rotulo="Referência do imóvel *">
            <input value={f.imovel_ref ?? ""} onChange={(e) => set("imovel_ref", e.target.value)} onBlur={buscarImovel} placeholder="Ex.: 62800" />
          </Campo>
          {aviso && <p className="rounded bg-amber-50 p-2 text-xs text-amber-800">{aviso}</p>}
          <Campo rotulo="Endereço"><input value={f.endereco ?? ""} onChange={(e) => set("endereco", e.target.value)} /></Campo>
          <Campo rotulo="Unidade"><input value={f.unidade ?? ""} onChange={(e) => set("unidade", e.target.value)} /></Campo>
          <Campo rotulo="Nº do contrato de locação">
            <input value={f.contrato ?? ""} onChange={(e) => set("contrato", e.target.value)} placeholder="Ex.: 4546 — vem sozinho quando o imóvel tem contrato no BI" />
          </Campo>
          <div className="grid grid-cols-2 gap-3">
            <Campo rotulo="Inquilino"><input value={f.inquilino_nome ?? ""} onChange={(e) => set("inquilino_nome", e.target.value)} /></Campo>
            <Campo rotulo="Telefone"><input value={f.inquilino_telefone ?? ""} onChange={(e) => set("inquilino_telefone", e.target.value)} /></Campo>
          </div>
          <Campo rotulo="Serviço *">
            <textarea rows={3} value={f.descricao ?? ""} onChange={(e) => set("descricao", e.target.value)} placeholder="O que o inquilino pediu" />
          </Campo>
          <div className="grid grid-cols-2 gap-3">
            <Campo rotulo="Categoria">
              <select value={f.categoria ?? ""} onChange={(e) => set("categoria", e.target.value)}>
                <option value="">—</option>
                {CATEGORIAS.map((c) => <option key={c} value={c}>{c}</option>)}
              </select>
            </Campo>
            <Campo rotulo="Prioridade">
              <select value={f.prioridade ?? "normal"} onChange={(e) => set("prioridade", e.target.value)}>
                {PRIORIDADES.map((p) => <option key={p.id} value={p.id}>{p.label}</option>)}
              </select>
            </Campo>
          </div>
          <Campo rotulo="Responsável">
            <select value={f.funcionario_id ?? ""} onChange={(e) => set("funcionario_id", e.target.value)}>
              <option value="">—</option>
              {funcionarios.map((x) => <option key={x.id} value={x.id}>{x.nome}</option>)}
            </select>
          </Campo>
          {erro && <p className="rounded bg-rose-50 p-2 text-sm text-rose-700">{erro}</p>}
          <Botao onClick={salvar} salvando={salvando}>Abrir OS</Botao>
        </div>
      </div>
    </div>
  );
}

function Campo({ rotulo, children }: { rotulo: string; children: React.ReactNode }) {
  return (
    <label className="block">
      <span className="mb-1 block text-xs font-medium text-zinc-600">{rotulo}</span>
      {children}
    </label>
  );
}
