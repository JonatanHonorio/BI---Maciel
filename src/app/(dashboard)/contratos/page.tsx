"use client";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Plus, X, ArrowRight, Undo2, MessageSquare, Loader2, Archive } from "lucide-react";
import ContratoForm, { CONTRATO_VAZIO, type ContratoEdicao, type Pessoa, type ContaBancaria } from "@/components/ContratoForm";
import {
  FASES, FASE_CONFERENCIA, FASE_PENDENCIA, FASE_FINAL, FASE_CANCELADO,
  nomeFase, rotulosDoTipo,
} from "@/lib/contratos";

type Contrato = {
  id: number; ref: string;
  /** Número do contrato no Kurole — pode não existir quando o card nasce. */
  contrato: string | null;
  imovel_id: number | null;
  tipo: "venda" | "locacao"; unidade: string;
  corretor_id: number | null; corretor_nome: string; fase: number;
  vendedor: Pessoa[]; comprador: Pessoa[];
  imovel_endereco: string | null; imovel_dados: Record<string, unknown>;
  banco: { contas?: ContaBancaria[] } | null; banco_oculto?: boolean;
  pagamento: string | null; observacao: string | null;
  garantia: string | null; garantia_detalhe: string | null;
  arquivado: boolean; criado_em: string; atualizado_em: string;
  /** Senha de chegada, dada quando a Ana cria o card. */
  senha: number | null;
  /** Posição na fila do recebimento, sobre a fila INTEIRA — nulo fora da fase 1. */
  fila_posicao: number | null;
  fila_total: number | null;
  /** Documentos mandados pelo corretor; só vêm para quem pode abri-los. */
  documentos?: DocumentoCard[];
  documentos_total?: number;
  documentos_ocultos?: boolean;
};

type DocumentoCard = {
  id: number;
  lado: "vendedor" | "comprador" | "negocio" | null;
  pessoa: number | null;
  rotulo: string | null;
  nome_arquivo: string;
  mime: string | null;
  tamanho: number | null;
  criado_em: string;
};

/** "2º comprador", "locador", "do negócio" — de quem é aquele papel. */
function rotuloDeQuem(d: DocumentoCard, tipo: "venda" | "locacao"): string {
  if (d.lado === "negocio" || !d.lado) return "do negócio";
  const papel =
    d.lado === "vendedor"
      ? tipo === "locacao" ? "locador" : "vendedor"
      : tipo === "locacao" ? "locatário" : "comprador";
  return d.pessoa && d.pessoa > 1 ? `${d.pessoa}º ${papel}` : papel;
}
type Evento = {
  id: number; de: number | null; para: number | null;
  comentario: string | null; criado_em: string; criado_por_nome: string;
};
type Permissoes = { editar: boolean; verBanco: boolean; unidades: string[] | null; tipos: string[] | null };

/**
 * Filtros da Ana (25/09/2026): período, fase, unidade, corretor e vertical.
 * Viajam para a API e viram WHERE — a tela nunca recebe o que foi filtrado.
 */
type Filtros = {
  desde: string; ate: string; fase: string;
  unidade: string; corretor: string; tipo: string;
  /**
   * "1" = ver os ARQUIVADOS em vez do quadro (25/11/2026).
   *
   * A API já aceitava `?arquivados=1` desde o início, mas a tela nunca usava:
   * card arquivado sumia e não havia caminho de volta pela interface. Foi o
   * que prendeu o CT 537 — a Carol perguntou "como faz para desarquivar?" e a
   * resposta era "não faz".
   *
   * Viaja junto dos filtros porque o `querystring()` já monta tudo, mas NÃO é
   * um filtro: é outra visão, e por isso fica de fora do `temFiltro` e
   * sobrevive ao botão Limpar.
   */
  arquivados: string;
};

const SEM_FILTRO: Filtros = { desde: "", ate: "", fase: "", unidade: "", corretor: "", tipo: "", arquivados: "" };

const querystring = (f: Filtros) => {
  const p = new URLSearchParams();
  for (const [k, v] of Object.entries(f)) if (v) p.set(k, v);
  return p.toString();
};

/** `arquivados` fica de fora: é a visão escolhida, não um filtro aplicado. */
const temFiltro = (f: Filtros) =>
  Object.entries(f).some(([k, v]) => k !== "arquivados" && Boolean(v));

const CORES_FASE = [
  "bg-slate-100 text-slate-700", "bg-blue-100 text-blue-700", "bg-amber-100 text-amber-800",
  "bg-indigo-100 text-indigo-700", "bg-purple-100 text-purple-700",
  // As duas da assinatura ficam em tons vizinhos de propósito: são a mesma
  // etapa partida em "falta eu mandar" e "falta o cliente assinar".
  "bg-cyan-100 text-cyan-700", "bg-teal-100 text-teal-700",
  // "Assinado com pendência" em laranja, vizinho do âmbar da "Pendência dos
  // docs": as duas são a mesma ideia — falta documento — em momentos
  // diferentes da esteira. E destoa do verde ao lado, que é o fim de verdade.
  "bg-orange-100 text-orange-700",
  "bg-emerald-100 text-emerald-700",
  // Cancelado em vermelho, ao lado do verde de finalizado: são os dois fins de
  // linha, e a cor é o que separa um do outro de relance.
  "bg-rose-100 text-rose-700",
];

const diaHora = (iso: string) => {
  const d = new Date(iso);
  return `${String(d.getDate()).padStart(2, "0")}/${String(d.getMonth() + 1).padStart(2, "0")} ${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
};

/** Dias parados na fase atual — é o que faz um contrato esquecido saltar aos olhos. */
const diasParado = (iso: string) => Math.floor((Date.now() - new Date(iso).getTime()) / 86400000);

/** Senha com três dígitos — "007" lê como fila, "7" lê como contagem solta. */
const fmtSenha = (n: number | null) => (n == null ? "—" : String(n).padStart(3, "0"));

function CartaoContrato({ c, onAbrir }: { c: Contrato; onAbrir: (c: Contrato) => void }) {
  const dias = diasParado(c.atualizado_em);
  /*
   * Finalizado e cancelado não ficam "parados", ficam PRONTOS (21/10/2026).
   *
   * A contagem existe para o contrato esquecido saltar aos olhos; nos dois
   * fins de linha ela só pintava de vermelho uma coluna que ninguém precisa
   * destravar — e quanto mais antigo o contrato assinado, mais alarmante
   * ficava o card, exatamente ao contrário do que o aviso quer dizer.
   */
  const fimDaLinha = c.fase === FASE_FINAL || c.fase === FASE_CANCELADO;
  return (
    <button
      onClick={() => onAbrir(c)}
      className="w-full text-left bg-white border border-gray-200 rounded-lg p-3 hover:border-blue-400 hover:shadow-sm transition"
    >
      <div className="flex items-start justify-between gap-2">
        <span className="flex items-center gap-2 font-semibold text-sm text-gray-800">
          {/* Chip, não texto solto na frente da referência: os dois são números
              e, encostados, liam como um número só ("00270002"). */}
          <span className="rounded bg-gray-100 px-1.5 py-0.5 font-mono text-[11px] font-semibold text-gray-500">
            {fmtSenha(c.senha)}
          </span>
          {c.ref}
          {/* Pedido da Ana (05/10/2026): a referência identifica o imóvel, o
              número do contrato identifica o negócio — ela procura pelos dois.
              Mesmo peso visual, separados por um traço fino para não lerem
              como um número só. */}
          {c.contrato && (
            <>
              <span className="text-gray-300">·</span>
              <span className="font-semibold">{c.contrato}</span>
            </>
          )}
        </span>
        <span className={`text-[10px] px-1.5 py-0.5 rounded ${c.tipo === "venda" ? "bg-emerald-50 text-emerald-700" : "bg-sky-50 text-sky-700"}`}>
          {c.tipo === "venda" ? "Venda" : "Locação"}
        </span>
      </div>
      {c.fila_posicao != null && (
        <p className={`mt-1 text-[11px] font-medium ${c.fila_posicao === 1 ? "text-emerald-700" : "text-gray-500"}`}>
          {c.fila_posicao === 1 ? "é o próximo da fila" : `${c.fila_posicao}º de ${c.fila_total} na fila`}
        </p>
      )}
      {c.imovel_endereco && (
        <p className="text-xs text-gray-600 mt-1 line-clamp-2">{c.imovel_endereco}</p>
      )}
      <div className="flex items-center justify-between mt-2 text-[11px] text-gray-500">
        <span className="truncate">{c.corretor_nome || "—"}</span>
        <span className="shrink-0">{c.unidade}</span>
      </div>
      {!fimDaLinha && dias >= 3 && (
        <p className={`text-[11px] mt-1.5 ${dias >= 7 ? "text-red-600" : "text-amber-600"}`}>
          parado há {dias} dias
        </p>
      )}
    </button>
  );
}

/**
 * Cartão cego: um contrato que existe na fila mas não é de quem está olhando.
 *
 * Mostra só o número de balcão, e é `div` e não `button` de propósito — não há
 * o que abrir, e um cartão clicável que não faz nada ensina a pessoa a
 * desconfiar da tela.
 */
function CartaoFantasma({ senha }: { senha: number | null }) {
  return (
    <div
      className="w-full rounded-lg border border-dashed border-gray-300 bg-gray-50/60 px-3 py-2 text-center"
      title="Contrato de outra unidade — você vê a posição na fila, não os dados"
    >
      <span className="font-mono text-[11px] font-semibold text-gray-400">{fmtSenha(senha)}</span>
    </div>
  );
}

export default function ContratosPage() {
  const [contratos, setContratos] = useState<Contrato[]>([]);
  const [permissoes, setPermissoes] = useState<Permissoes | null>(null);
  const [todasUnidades, setTodasUnidades] = useState<string[]>([]);
  const [carregando, setCarregando] = useState(true);
  const [aberto, setAberto] = useState<Contrato | null>(null);
  const [eventos, setEventos] = useState<Evento[]>([]);
  const [editando, setEditando] = useState<ContratoEdicao | null>(null);
  const [salvando, setSalvando] = useState(false);
  const [comentario, setComentario] = useState("");
  const [erro, setErro] = useState<string | null>(null);

  /** Contratos fora do escopo, reduzidos a senha + fase. Vazio para a Ana e o admin. */
  const [fantasmas, setFantasmas] = useState<{ senha: number | null; fase: number }[]>([]);
  const [corretoresNoQuadro, setCorretoresNoQuadro] = useState<string[]>([]);
  const [filtros, setFiltros] = useState<Filtros>(SEM_FILTRO);
  /*
   * Arquivar passou a exigir confirmação em 25/11/2026. Até então era um
   * clique só, na mesma linha do seletor de fase e do "Editar dados": o card
   * sumia do quadro na hora, sem pergunta e sem desfazer.
   *
   * Aconteceu com o CT 537 (card 135, ref 65748) — arquivado às 12:00 estando
   * em "Aguardando assinatura", meia hora depois de a Carol mover ele para lá.
   * Ela achou que o contrato tinha se perdido. Dos 8 arquivados até aquele
   * dia, 4 estavam no meio do fluxo (fases 4, 5, 5 e 7), então não foi acaso.
   *
   * Guarda o ID, e não um booleano, para a confirmação não "vazar" de um card
   * para outro se a pessoa trocar de card com ela aberta.
   */
  const [confirmarArquivo, setConfirmarArquivo] = useState<number | null>(null);
  const vendoArquivados = filtros.arquivados === "1";

  // Mesma trava de corrida das telas de fechamento: resposta antiga chegando
  // depois da nova pintava o mês errado (22/09/2026).
  const buscaAtual = useRef(0);

  const carregar = useCallback(async (f: Filtros = SEM_FILTRO) => {
    const minhaBusca = ++buscaAtual.current;
    setCarregando(true);
    try {
      const rc = await fetch(`/api/contratos?${querystring(f)}`);
      if (minhaBusca !== buscaAtual.current) return [];
      if (rc.ok) {
        const d = await rc.json();
        setContratos(d.contratos ?? []);
        setPermissoes(d.permissoes ?? null);
        setTodasUnidades(d.todasUnidades ?? []);
        setCorretoresNoQuadro(d.corretoresNoQuadro ?? []);
        setFantasmas(d.fantasmas ?? []);
        return (d.contratos ?? []) as Contrato[];
      }
      return [];
    } finally {
      if (minhaBusca === buscaAtual.current) setCarregando(false);
    }
  }, []);

  /** Aplica um filtro e recarrega — a lista sempre vem do servidor. */
  const mudarFiltro = useCallback(
    (parcial: Partial<Filtros>) => {
      const novo = { ...filtros, ...parcial };
      setFiltros(novo);
      carregar(novo);
    },
    [filtros, carregar]
  );

  const abrirCard = useCallback(async (c: Contrato) => {
    setAberto(c);
    setEditando(null);
    setComentario("");
    setErro(null);
    const r = await fetch(`/api/contratos/${c.id}`);
    if (r.ok) {
      const d = await r.json();
      setAberto(d.contrato);
      setEventos(d.eventos ?? []);
    }
  }, []);

  // Fechar o card (ou trocar de card) desarma a confirmação de arquivamento:
  // reabrir um contrato e encontrar "Sim, arquivar" já na tela seria um
  // convite ao clique errado, que é justamente o que isto evita.
  useEffect(() => { setConfirmarArquivo(null); }, [aberto?.id]);

  useEffect(() => {
    // O e-mail de aviso traz ?card=<id>: abrir direto nele poupa o gerente de
    // procurar o contrato no quadro. Fica junto da carga inicial, e não num
    // efeito próprio, pra não reabrir o painel a cada recarga da lista.
    carregar().then((lista) => {
      const id = Number(new URLSearchParams(window.location.search).get("card"));
      const achado = id ? lista.find((c) => c.id === id) : undefined;
      if (achado) abrirCard(achado);
    });
  }, [carregar, abrirCard]);


  const porFase = useMemo(() => {
    const mapa = new Map<number, Contrato[]>(FASES.map((f) => [f.id, []]));
    for (const c of contratos) mapa.get(c.fase)?.push(c);
    return mapa;
  }, [contratos]);

  const fantasmasPorFase = useMemo(() => {
    const mapa = new Map<number, { senha: number | null }[]>(FASES.map((f) => [f.id, []]));
    // Ordenados pela senha para o fantasma ficar entre os cards certos: é a
    // ordem de chegada que faz a fila ter sentido.
    for (const f of [...fantasmas].sort((a, b) => (a.senha ?? 0) - (b.senha ?? 0))) {
      mapa.get(f.fase)?.push({ senha: f.senha });
    }
    return mapa;
  }, [fantasmas]);

  async function salvarCard() {
    if (!editando) return;
    setSalvando(true);
    setErro(null);
    try {
      const novo = !editando.id;
      const r = await fetch(novo ? "/api/contratos" : `/api/contratos/${editando.id}`, {
        method: novo ? "POST" : "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(editando),
      });
      if (!r.ok) {
        setErro((await r.json().catch(() => ({}))).error ?? "não deu para salvar");
        return;
      }
      setEditando(null);
      setAberto(null);
      await carregar(filtros);
    } finally {
      setSalvando(false);
    }
  }

  async function mover(c: Contrato, fase: number, texto?: string) {
    setSalvando(true);
    setErro(null);
    try {
      const r = await fetch(`/api/contratos/${c.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ fase, comentario: texto || undefined }),
      });
      if (!r.ok) {
        setErro((await r.json().catch(() => ({}))).error ?? "não deu para mover");
        return;
      }
      setComentario("");
      await carregar(filtros);
      const atualizado = (await r.json()).contrato as Contrato;
      abrirCard(atualizado);
    } finally {
      setSalvando(false);
    }
  }

  async function comentar(c: Contrato) {
    if (!comentario.trim()) return;
    setSalvando(true);
    try {
      await fetch(`/api/contratos/${c.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ comentario }),
      });
      setComentario("");
      abrirCard(c);
    } finally {
      setSalvando(false);
    }
  }

  /**
   * Espelho da regra do servidor (`motivoBloqueioMover`), só pra tela não
   * oferecer botão que a API vai recusar. Quem decide continua sendo o
   * servidor — aqui não dá para reaproveitar a função porque ela pede a
   * sessão inteira, e o componente é client.
   */
  const podeMover = (c: Contrato, para: number) => {
    if (permissoes?.editar) return true;
    return c.fase === FASE_CONFERENCIA && (para === FASE_CONFERENCIA + 1 || para === FASE_PENDENCIA);
  };

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between">
        <div>
          <h1 className="text-xl font-semibold text-gray-800">
            {vendoArquivados ? "Contratos arquivados" : "Contratos"}
          </h1>
          <p className="text-xs text-gray-500 mt-0.5">
            {contratos.length}{" "}
            {vendoArquivados ? "arquivado(s)" : temFiltro(filtros) ? "no filtro" : "em andamento"}
            {permissoes?.unidades && ` · ${permissoes.unidades.join(", ")}`}
          </p>
        </div>
        <div className="flex items-center gap-2">
          <button
            onClick={() => mudarFiltro({ arquivados: vendoArquivados ? "" : "1" })}
            className="flex items-center gap-2 border border-gray-300 text-gray-700 text-sm px-3 py-2 rounded-lg hover:bg-gray-50"
          >
            {vendoArquivados ? <><Undo2 size={15} /> Voltar ao quadro</> : <><Archive size={15} /> Ver arquivados</>}
          </button>
          {permissoes?.editar && !vendoArquivados && (
            <button
              onClick={() => {
                setAberto(null);
                setEditando({ ...CONTRATO_VAZIO, vendedor: [], comprador: [], banco: { contas: [] } });
              }}
              className="flex items-center gap-2 bg-blue-600 text-white text-sm px-4 py-2 rounded-lg hover:bg-blue-700"
            >
              <Plus size={16} /> Novo contrato
            </button>
          )}
        </div>
      </div>

      <div className="bg-white border border-gray-200 rounded-xl p-3 flex flex-wrap items-end gap-3">
        <div>
          <label className="block text-[11px] uppercase tracking-wide text-gray-500 mb-1">Criado de</label>
          <input type="date" value={filtros.desde} onChange={(e) => mudarFiltro({ desde: e.target.value })}
            className="border border-gray-300 rounded-lg px-2 py-1.5 text-sm" />
        </div>
        <div>
          <label className="block text-[11px] uppercase tracking-wide text-gray-500 mb-1">até</label>
          <input type="date" value={filtros.ate} onChange={(e) => mudarFiltro({ ate: e.target.value })}
            className="border border-gray-300 rounded-lg px-2 py-1.5 text-sm" />
        </div>
        <div>
          <label className="block text-[11px] uppercase tracking-wide text-gray-500 mb-1">Fase</label>
          <select value={filtros.fase} onChange={(e) => mudarFiltro({ fase: e.target.value })}
            className="border border-gray-300 rounded-lg px-2 py-1.5 text-sm">
            <option value="">todas</option>
            {FASES.map((f) => <option key={f.id} value={f.id}>{f.nome}</option>)}
          </select>
        </div>
        <div>
          <label className="block text-[11px] uppercase tracking-wide text-gray-500 mb-1">Unidade</label>
          <select value={filtros.unidade} onChange={(e) => mudarFiltro({ unidade: e.target.value })}
            className="border border-gray-300 rounded-lg px-2 py-1.5 text-sm">
            <option value="">todas</option>
            {(permissoes?.unidades ?? todasUnidades).map((u) => <option key={u} value={u}>{u}</option>)}
          </select>
        </div>
        <div>
          <label className="block text-[11px] uppercase tracking-wide text-gray-500 mb-1">Setor</label>
          <select value={filtros.tipo} onChange={(e) => mudarFiltro({ tipo: e.target.value })}
            className="border border-gray-300 rounded-lg px-2 py-1.5 text-sm">
            <option value="">venda e locação</option>
            <option value="venda">Venda</option>
            <option value="locacao">Locação</option>
          </select>
        </div>
        <div className="min-w-[180px]">
          <label className="block text-[11px] uppercase tracking-wide text-gray-500 mb-1">Corretor</label>
          {/* input + datalist, e não select: a Ana digita parte do nome e a
              API casa por ILIKE, então serve tanto pra escolher da lista
              quanto pra procurar alguém que não está mais no quadro. */}
          <input list="corretores-no-quadro" value={filtros.corretor}
            onChange={(e) => mudarFiltro({ corretor: e.target.value })}
            placeholder="todos"
            className="w-full border border-gray-300 rounded-lg px-2 py-1.5 text-sm" />
          <datalist id="corretores-no-quadro">
            {corretoresNoQuadro.map((n) => <option key={n} value={n} />)}
          </datalist>
        </div>
        {/* Limpar zera os filtros e MANTÉM a visão: quem está nos arquivados e
            limpa um filtro quer ver todos os arquivados, não sair deles. */}
        {temFiltro(filtros) && (
          <button onClick={() => { const novo = { ...SEM_FILTRO, arquivados: filtros.arquivados }; setFiltros(novo); carregar(novo); }}
            className="flex items-center gap-1.5 text-sm text-gray-600 hover:text-gray-800 border border-gray-300 rounded-lg px-3 py-1.5">
            <X size={14} /> Limpar
          </button>
        )}
      </div>

      {carregando && <p className="text-sm text-gray-500">Carregando…</p>}

      <div className="flex gap-3 overflow-x-auto pb-4">
        {FASES.map((f, i) => {
          const lista = porFase.get(f.id) ?? [];
          const cegos = fantasmasPorFase.get(f.id) ?? [];
          return (
            <div key={f.id} className="w-64 shrink-0">
              <div className={`rounded-t-lg px-3 py-2 text-xs font-semibold ${CORES_FASE[i]}`}>
                {f.curto}
                {/* O contador soma os dois: a coluna tem o tamanho que tem,
                    independentemente de quantos cards a pessoa pode abrir. */}
                <span className="float-right opacity-70">
                  {lista.length + cegos.length}
                </span>
              </div>
              {f.id === 1 && lista.length > 0 && lista[0].fila_total != null && lista[0].fila_total > lista.length && (
                // A gerente vê só a própria unidade; sem esta linha ela contaria
                // os cards da tela e acharia que a fila é menor do que é.
                <p className="bg-gray-50 px-3 pt-2 text-[10px] text-gray-500">
                  {lista[0].fila_total} na fila, contando as outras unidades
                </p>
              )}
              <div className="bg-gray-50 rounded-b-lg p-2 space-y-2 min-h-[120px]">
                {lista.map((c) => (
                  <CartaoContrato key={c.id} c={c} onAbrir={abrirCard} />
                ))}
                {cegos.map((g, k) => (
                  <CartaoFantasma key={`f${k}`} senha={g.senha} />
                ))}
                {lista.length + cegos.length === 0 && (
                  <p className="text-[11px] text-gray-400 text-center py-4">vazio</p>
                )}
              </div>
            </div>
          );
        })}
      </div>

      {/* Painel do card / formulário */}
      {(aberto || editando) && (
        <div className="fixed inset-0 z-40 flex justify-end bg-black/30" onClick={() => { setAberto(null); setEditando(null); }}>
          <div
            className="w-full max-w-2xl h-full bg-white overflow-y-auto p-6 space-y-5"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-start justify-between">
              <div>
                <h2 className="text-lg font-semibold text-gray-800">
                  {editando
                    ? editando.id ? `Editar ${editando.ref}` : "Novo contrato"
                    : `Senha ${fmtSenha(aberto!.senha)} · Contrato ${aberto!.ref}`}
                </h2>
                {aberto && !editando && (
                  <p className="text-xs text-gray-500 mt-0.5">
                    {nomeFase(aberto.fase)} · {aberto.unidade} · {aberto.tipo === "venda" ? "Venda" : "Locação"}
                    {aberto.fila_posicao != null && ` · ${aberto.fila_posicao}º de ${aberto.fila_total} na fila`}
                  </p>
                )}
              </div>
              <button onClick={() => { setAberto(null); setEditando(null); }} className="text-gray-400 hover:text-gray-600">
                <X size={20} />
              </button>
            </div>

            {erro && <p className="text-sm text-red-600 bg-red-50 border border-red-200 rounded-lg px-3 py-2">{erro}</p>}

            {editando ? (
              <ContratoForm
                valor={editando}
                unidades={todasUnidades}
                verBanco={permissoes?.verBanco ?? false}
                salvando={salvando}
                onChange={setEditando}
                onSalvar={salvarCard}
                onCancelar={() => setEditando(null)}
              />
            ) : aberto ? (
              <>
                <div className="flex flex-wrap gap-2">
                  {podeMover(aberto, aberto.fase + 1) && aberto.fase < 7 && (
                    <button
                      onClick={() => mover(aberto, aberto.fase + 1, comentario)}
                      disabled={salvando}
                      className="flex items-center gap-1.5 bg-blue-600 text-white text-sm px-3 py-1.5 rounded-lg hover:bg-blue-700 disabled:opacity-50"
                    >
                      {salvando ? <Loader2 size={14} className="animate-spin" /> : <ArrowRight size={14} />}
                      {aberto.fase === FASE_CONFERENCIA ? "Conferido" : "Avançar"}
                    </button>
                  )}
                  {aberto.fase === FASE_CONFERENCIA && podeMover(aberto, FASE_PENDENCIA) && (
                    <button
                      onClick={() => mover(aberto, FASE_PENDENCIA, comentario)}
                      disabled={salvando}
                      className="flex items-center gap-1.5 border border-amber-300 text-amber-800 text-sm px-3 py-1.5 rounded-lg hover:bg-amber-50 disabled:opacity-50"
                    >
                      <Undo2 size={14} /> Devolver para pendência
                    </button>
                  )}
                  {permissoes?.editar && (
                    <>
                      <select
                        value={aberto.fase}
                        onChange={(e) => mover(aberto, Number(e.target.value), comentario)}
                        className="border border-gray-300 rounded-lg px-2 py-1.5 text-sm"
                      >
                        {FASES.map((f) => (
                          <option key={f.id} value={f.id}>{f.nome}</option>
                        ))}
                      </select>
                      <button
                        onClick={() =>
                          setEditando({
                            id: aberto.id, ref: aberto.ref, contrato: aberto.contrato ?? "",
                            imovel_id: aberto.imovel_id,
                            tipo: aberto.tipo, unidade: aberto.unidade,
                            corretor_id: aberto.corretor_id, corretor_nome: aberto.corretor_nome,
                            vendedor: aberto.vendedor ?? [], comprador: aberto.comprador ?? [],
                            imovel_endereco: aberto.imovel_endereco, imovel_dados: aberto.imovel_dados ?? {},
                            banco: aberto.banco ?? { contas: [] },
                            pagamento: aberto.pagamento, observacao: aberto.observacao,
                            garantia: aberto.garantia, garantia_detalhe: aberto.garantia_detalhe,
                          })
                        }
                        className="border border-gray-300 text-sm px-3 py-1.5 rounded-lg hover:bg-gray-50"
                      >
                        Editar dados
                      </button>
                      {aberto.arquivado ? (
                        /* Desarquivar não pede confirmação: devolve o card ao
                           quadro, não tira nada de ninguém. */
                        <button
                          onClick={async () => {
                            await fetch(`/api/contratos/${aberto.id}`, {
                              method: "PATCH",
                              headers: { "Content-Type": "application/json" },
                              body: JSON.stringify({ arquivado: false }),
                            });
                            setAberto(null);
                            carregar(filtros);
                          }}
                          className="flex items-center gap-1.5 rounded-lg bg-emerald-600 px-3 py-1.5 text-sm font-medium text-white hover:bg-emerald-700"
                        >
                          <Undo2 size={14} /> Desarquivar
                        </button>
                      ) : confirmarArquivo === aberto.id ? (
                        <span className="flex flex-wrap items-center gap-2 rounded-lg border border-red-200 bg-red-50 px-3 py-1.5">
                          <span className="text-xs text-red-800">
                            Arquivar {aberto.contrato ? `o CT ${aberto.contrato}` : `este card`}, que está em
                            {" "}<strong>{nomeFase(aberto.fase)}</strong>? Ele sai do quadro.
                          </span>
                          <button
                            onClick={async () => {
                              await fetch(`/api/contratos/${aberto.id}`, {
                                method: "PATCH",
                                headers: { "Content-Type": "application/json" },
                                body: JSON.stringify({ arquivado: true }),
                              });
                              setConfirmarArquivo(null);
                              setAberto(null);
                              carregar(filtros);
                            }}
                            className="rounded-md bg-red-600 px-2.5 py-1 text-xs font-medium text-white hover:bg-red-700"
                          >
                            Sim, arquivar
                          </button>
                          <button
                            onClick={() => setConfirmarArquivo(null)}
                            className="px-1.5 py-1 text-xs text-gray-600 hover:underline"
                          >
                            Cancelar
                          </button>
                        </span>
                      ) : (
                        <button
                          onClick={() => setConfirmarArquivo(aberto.id)}
                          className="flex items-center gap-1.5 text-sm text-gray-500 px-3 py-1.5 rounded-lg hover:bg-gray-50"
                        >
                          <Archive size={14} /> Arquivar
                        </button>
                      )}
                    </>
                  )}
                </div>

                <BlocoLeitura titulo="Imóvel">
                  <p className="text-sm text-gray-700">{aberto.imovel_endereco || "—"}</p>
                  <p className="text-xs text-gray-500 mt-1">Corretor: {aberto.corretor_nome || "—"}</p>
                </BlocoLeitura>

                <BlocoPessoasLeitura
                  titulo={aberto.tipo === "locacao" ? "Locador(a)" : "Vendedor"}
                  pessoas={aberto.vendedor ?? []}
                />
                <BlocoPessoasLeitura
                  titulo={aberto.tipo === "locacao" ? "Locatário(a)" : "Comprador"}
                  pessoas={aberto.comprador ?? []}
                />

                {(aberto.documentos?.length ?? 0) > 0 && (
                  <BlocoLeitura titulo={`Documentos (${aberto.documentos!.length})`}>
                    <ul className="space-y-1">
                      {aberto.documentos!.map((d) => (
                        <li key={d.id} className="text-sm">
                          <a
                            href={`/api/contratos/documento/${d.id}`}
                            target="_blank"
                            rel="noreferrer"
                            className="text-blue-700 hover:underline"
                          >
                            {d.rotulo || "Documento"}
                          </a>
                          <span className="text-xs text-gray-500">
                            {" "}· {rotuloDeQuem(d, aberto.tipo)}
                            {d.tamanho ? ` · ${Math.round(d.tamanho / 1024)} KB` : ""}
                          </span>
                        </li>
                      ))}
                    </ul>
                    <p className="mt-2 text-xs text-gray-400">
                      Mandados pelo corretor junto da solicitação. Abrem em outra aba e
                      não ficam salvos na máquina.
                    </p>
                  </BlocoLeitura>
                )}

                {aberto.documentos_ocultos && (
                  <BlocoLeitura titulo="Documentos">
                    <p className="text-xs text-gray-400">
                      {aberto.documentos_total} documento(s) do cliente — visíveis apenas para o
                      setor de contratos e a diretoria.
                    </p>
                  </BlocoLeitura>
                )}

                {aberto.banco_oculto ? (
                  <BlocoLeitura titulo="Conta bancária">
                    <p className="text-xs text-gray-400">Visível apenas para o setor de contratos e a diretoria.</p>
                  </BlocoLeitura>
                ) : (
                  (aberto.banco?.contas ?? []).length > 0 && (
                    <BlocoLeitura titulo={rotulosDoTipo(aberto.tipo).banco}>
                      {(aberto.banco?.contas ?? []).map((c, i) => (
                        <p key={i} className="text-sm text-gray-700">
                          {c.titular} — {c.banco} · ag. {c.agencia} · cc {c.conta}
                          {c.pix ? ` · Pix ${c.pix}` : ""}
                        </p>
                      ))}
                    </BlocoLeitura>
                  )
                )}

                {aberto.tipo === "locacao" && (aberto.garantia || aberto.garantia_detalhe) && (
                  <BlocoLeitura titulo="Garantia">
                    <p className="text-sm text-gray-700">
                      {aberto.garantia || "—"}
                      {aberto.garantia_detalhe && (
                        <span className="text-gray-500"> · {aberto.garantia_detalhe}</span>
                      )}
                    </p>
                  </BlocoLeitura>
                )}

                {aberto.pagamento && (
                  <BlocoLeitura titulo={rotulosDoTipo(aberto.tipo).pagamento}>
                    <p className="text-sm text-gray-700 whitespace-pre-wrap">{aberto.pagamento}</p>
                  </BlocoLeitura>
                )}

                {aberto.observacao && (
                  <BlocoLeitura titulo="Observação">
                    <p className="text-sm text-gray-700 whitespace-pre-wrap">{aberto.observacao}</p>
                  </BlocoLeitura>
                )}

                <section>
                  <h3 className="text-sm font-semibold text-gray-700 mb-2">Histórico</h3>
                  <div className="space-y-2">
                    {eventos.map((e) => (
                      <div key={e.id} className="text-xs text-gray-600 border-l-2 border-gray-200 pl-3 py-0.5">
                        <span className="text-gray-400">{diaHora(e.criado_em)}</span>{" "}
                        <strong className="text-gray-700">{e.criado_por_nome}</strong>{" "}
                        {e.para != null && (e.de != null
                          ? `moveu de "${nomeFase(e.de)}" para "${nomeFase(e.para)}"`
                          : `criou em "${nomeFase(e.para)}"`)}
                        {e.comentario && <span className="block text-gray-700 mt-0.5">{e.comentario}</span>}
                      </div>
                    ))}
                  </div>

                  <div className="mt-3 flex gap-2">
                    <input
                      value={comentario}
                      onChange={(e) => setComentario(e.target.value)}
                      placeholder="Escrever um comentário (vai junto se você mover o card)"
                      className="flex-1 border border-gray-300 rounded-lg px-3 py-2 text-sm"
                    />
                    <button
                      onClick={() => comentar(aberto)}
                      disabled={salvando || !comentario.trim()}
                      className="flex items-center gap-1.5 border border-gray-300 text-sm px-3 py-2 rounded-lg hover:bg-gray-50 disabled:opacity-40"
                    >
                      <MessageSquare size={14} /> Comentar
                    </button>
                  </div>
                </section>
              </>
            ) : null}
          </div>
        </div>
      )}
    </div>
  );
}

function BlocoLeitura({ titulo, children }: { titulo: string; children: React.ReactNode }) {
  return (
    <section className="border border-gray-200 rounded-xl p-4">
      <h3 className="text-xs uppercase tracking-wide text-gray-500 mb-2">{titulo}</h3>
      {children}
    </section>
  );
}

const CAMPOS_LEITURA: { chave: keyof Pessoa; rotulo: string }[] = [
  { chave: "cpf", rotulo: "CPF" }, { chave: "rg", rotulo: "RG" },
  { chave: "estado_civil", rotulo: "Estado civil" }, { chave: "profissao", rotulo: "Profissão" },
  { chave: "nacionalidade", rotulo: "Nacionalidade" }, { chave: "celular", rotulo: "Celular" },
  { chave: "email", rotulo: "E-mail" }, { chave: "endereco", rotulo: "Endereço" },
  { chave: "cidade", rotulo: "Cidade" },
];

function BlocoPessoasLeitura({ titulo, pessoas }: { titulo: string; pessoas: Pessoa[] }) {
  if (!pessoas.length) return null;
  return (
    <BlocoLeitura titulo={titulo}>
      <div className="space-y-3">
        {pessoas.map((p, i) => (
          <div key={i}>
            <p className="text-sm font-medium text-gray-800">
              {p.nome}
              {p.percentual != null && <span className="text-xs text-gray-400 ml-2">{p.percentual}%</span>}
            </p>
            <div className="flex flex-wrap gap-x-4 gap-y-0.5 mt-0.5">
              {CAMPOS_LEITURA.filter((c) => p[c.chave]).map((c) => (
                <span key={String(c.chave)} className="text-xs text-gray-600">
                  <span className="text-gray-400">{c.rotulo}:</span> {String(p[c.chave])}
                </span>
              ))}
            </div>
          </div>
        ))}
      </div>
    </BlocoLeitura>
  );
}
