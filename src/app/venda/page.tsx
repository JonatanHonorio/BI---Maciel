"use client";

import { useEffect, useRef, useState } from "react";

/**
 * /venda — o corretor manda a venda para o setor de contratos (02/12/2026).
 *
 * Substitui o Google Forms. Três coisas que o antigo não fazia e que foram o
 * motivo de trocar:
 *
 * 1. **Mais de um comprador ou vendedor.** No Google eram três páginas fixas
 *    e sobrava ou faltava — reclamação de todo corretor. Aqui é um botão.
 * 2. **Rascunho.** Fica no navegador do aparelho (localStorage), então sai
 *    do formulário, volta depois e o que foi digitado está lá. Não é conta,
 *    é o mesmo aparelho — e some quando ele envia.
 * 3. Cai direto no quadro de contratos, sem ninguém redigitar.
 *
 * Página PÚBLICA: corretor não tem login no BI. Por isso ela só manda dados,
 * nunca mostra — ver o aviso em `/api/venda`.
 *
 * Pensada para o celular primeiro: é lá que o corretor preenche, saindo do
 * cliente.
 */

interface Pessoa {
  nome: string; cpf: string; rg: string; rg_emissor: string;
  estado_civil: string; nacionalidade: string; profissao: string;
  endereco: string; bairro: string; cidade: string; estado: string; cep: string;
  email: string; celular: string; telefone: string;
}

const PESSOA_VAZIA: Pessoa = {
  nome: "", cpf: "", rg: "", rg_emissor: "", estado_civil: "", nacionalidade: "Brasileira",
  profissao: "", endereco: "", bairro: "", cidade: "", estado: "", cep: "",
  email: "", celular: "", telefone: "",
};

const ESTADOS_CIVIS = [
  "Solteiro(a)", "Casado(a)", "Divorciado(a)", "Viúvo(a)", "União estável", "Separado(a)",
];

interface Form {
  ref: string;
  imovel_id: number | null;
  imovel_endereco: string;
  imovel_dados: Record<string, unknown>;
  corretor_id: string;
  item_minuta: string;
  valor_venda: string;
  pagamento: string;
  origem: string;
  comissao: string;
  observacao: string;
  vendedor: Pessoa[];
  comprador: Pessoa[];
}

const VAZIO: Form = {
  ref: "", imovel_id: null, imovel_endereco: "", imovel_dados: {},
  corretor_id: "", item_minuta: "", valor_venda: "", pagamento: "", origem: "",
  comissao: "", observacao: "",
  vendedor: [{ ...PESSOA_VAZIA }], comprador: [{ ...PESSOA_VAZIA }],
};

const CHAVE_RASCUNHO = "venda-rascunho-v1";

export default function PaginaVenda() {
  const [f, setF] = useState<Form>(VAZIO);
  const [corretores, setCorretores] = useState<{ id: number; nome: string }[]>([]);
  const [buscandoRef, setBuscandoRef] = useState(false);
  const [avisoRef, setAvisoRef] = useState("");
  const [erro, setErro] = useState("");
  const [enviando, setEnviando] = useState(false);
  const [pronto, setPronto] = useState<{ id: number; senha: number | null } | null>(null);
  const [rascunhoEm, setRascunhoEm] = useState("");
  const isca = useRef<HTMLInputElement>(null);

  const set = <K extends keyof Form>(k: K, v: Form[K]) => setF((x) => ({ ...x, [k]: v }));

  /*
   * O rascunho é lido uma vez, na montagem. Fica dentro de try/catch porque
   * em aba anônima ou com dados do site bloqueados o acesso ESTOURA — e um
   * formulário que não abre é muito pior do que um sem rascunho.
   */
  useEffect(() => {
    let vivo = true;
    (async () => {
      // O `await` não é enfeite: setState direto no corpo do efeito dispara
      // render em cascata (regra react-hooks/set-state-in-effect) e aqui
      // aconteceria antes de a hidratação terminar.
      await Promise.resolve();
      if (!vivo) return;
      try {
        const salvo = localStorage.getItem(CHAVE_RASCUNHO);
        if (!salvo) return;
        const j = JSON.parse(salvo) as { em: string; dados: Form };
        if (j?.dados?.vendedor?.length) {
          setF(j.dados);
          setRascunhoEm(j.em);
        }
      } catch { /* sem rascunho, segue a vida */ }
    })();
    return () => { vivo = false; };
  }, []);

  // Salva a cada mudança, com uma pausa para não escrever a cada tecla.
  useEffect(() => {
    if (pronto) return;
    const t = setTimeout(() => {
      try {
        const vazio = JSON.stringify(f) === JSON.stringify(VAZIO);
        if (vazio) return;
        localStorage.setItem(CHAVE_RASCUNHO, JSON.stringify({ em: new Date().toISOString(), dados: f }));
      } catch { /* ignora */ }
    }, 600);
    return () => clearTimeout(t);
  }, [f, pronto]);

  useEffect(() => {
    fetch("/api/venda?corretores=1")
      .then((r) => (r.ok ? r.json() : []))
      .then(setCorretores)
      .catch(() => setCorretores([]));
  }, []);

  async function buscarRef(valor: string) {
    const num = valor.replace(/\D/g, "");
    if (!num) { setAvisoRef(""); return; }
    setBuscandoRef(true);
    setAvisoRef("");
    try {
      const r = await fetch(`/api/venda?ref=${num}`);
      if (!r.ok) {
        setF((x) => ({ ...x, imovel_id: null, imovel_endereco: "", imovel_dados: {} }));
        setAvisoRef("Não encontramos esta referência. Confira o número — você pode seguir assim mesmo.");
        return;
      }
      const j = await r.json();
      setF((x) => ({
        ...x,
        imovel_id: j.imovel_id,
        imovel_endereco: j.endereco || "",
        imovel_dados: j.imovel_dados || {},
      }));
    } catch {
      setAvisoRef("Não deu para consultar agora. Você pode seguir e preencher o endereço na observação.");
    } finally {
      setBuscandoRef(false);
    }
  }

  const mudarPessoa = (lista: "vendedor" | "comprador", i: number, campo: keyof Pessoa, v: string) =>
    setF((x) => {
      const copia = x[lista].map((p, j) => (j === i ? { ...p, [campo]: v } : p));
      return { ...x, [lista]: copia };
    });

  const adicionar = (lista: "vendedor" | "comprador") =>
    setF((x) => ({ ...x, [lista]: [...x[lista], { ...PESSOA_VAZIA }] }));

  const remover = (lista: "vendedor" | "comprador", i: number) =>
    setF((x) => ({ ...x, [lista]: x[lista].filter((_, j) => j !== i) }));

  async function enviar() {
    setErro("");
    if (!f.ref.replace(/\D/g, "")) return setErro("Informe a referência do imóvel.");
    if (!f.corretor_id) return setErro("Escolha seu nome na lista de corretores.");
    if (!f.vendedor.some((p) => p.nome.trim())) return setErro("Informe ao menos um vendedor.");
    if (!f.comprador.some((p) => p.nome.trim())) return setErro("Informe ao menos um comprador.");

    setEnviando(true);
    try {
      const r = await fetch("/api/venda", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          ...f,
          corretor_id: Number(f.corretor_id),
          vendedor: f.vendedor.filter((p) => p.nome.trim()),
          comprador: f.comprador.filter((p) => p.nome.trim()),
          site: isca.current?.value ?? "",
        }),
      });
      const j = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(j.error || "Não foi possível enviar. Tente de novo.");
      try { localStorage.removeItem(CHAVE_RASCUNHO); } catch { /* ignora */ }
      setPronto({ id: j.id, senha: j.senha ?? null });
      window.scrollTo({ top: 0, behavior: "smooth" });
    } catch (e) {
      setErro(e instanceof Error ? e.message : "Não foi possível enviar.");
    } finally {
      setEnviando(false);
    }
  }

  function limpar() {
    if (!confirm("Apagar tudo o que foi digitado e começar de novo?")) return;
    try { localStorage.removeItem(CHAVE_RASCUNHO); } catch { /* ignora */ }
    setF(VAZIO);
    setRascunhoEm("");
  }

  if (pronto) {
    return (
      <Moldura>
        <div className="rounded-2xl border border-emerald-200 bg-emerald-50 p-6 text-center">
          <p className="text-2xl font-bold text-emerald-800">Venda enviada!</p>
          <p className="mt-2 text-sm text-emerald-900">
            O setor de contratos já recebeu. Você e seu gerente receberam um e-mail com o resumo.
          </p>
          {pronto.senha != null && (
            <p className="mt-4 text-sm text-emerald-900">
              Senha do card: <b className="text-lg">{String(pronto.senha).padStart(3, "0")}</b>
            </p>
          )}
          <button
            onClick={() => { setPronto(null); setF(VAZIO); }}
            className="mt-6 rounded-lg bg-emerald-700 px-5 py-2.5 text-sm font-medium text-white hover:bg-emerald-800"
          >
            Enviar outra venda
          </button>
        </div>
      </Moldura>
    );
  }

  return (
    <Moldura>
      {rascunhoEm && (
        <div className="mb-4 flex flex-wrap items-center justify-between gap-2 rounded-xl border border-amber-200 bg-amber-50 px-4 py-2.5 text-sm text-amber-900">
          <span>
            Recuperamos o que você tinha começado em{" "}
            {new Date(rascunhoEm).toLocaleString("pt-BR", { dateStyle: "short", timeStyle: "short" })}.
          </span>
          <button onClick={limpar} className="font-medium underline hover:no-underline">
            Começar do zero
          </button>
        </div>
      )}

      <Secao titulo="O imóvel">
        <Campo rotulo="Referência do imóvel" obrigatorio>
          <input
            value={f.ref}
            onChange={(e) => set("ref", e.target.value)}
            onBlur={(e) => buscarRef(e.target.value)}
            inputMode="numeric"
            placeholder="ex.: 61237"
            className={ENTRADA}
          />
          {buscandoRef && <Dica>buscando…</Dica>}
          {avisoRef && <p className="mt-1 text-xs text-amber-700">{avisoRef}</p>}
          {f.imovel_endereco && (
            <p className="mt-1 text-xs text-emerald-700">{f.imovel_endereco}</p>
          )}
        </Campo>
      </Secao>

      <Secao titulo="Quem vendeu">
        <Campo rotulo="Corretor responsável" obrigatorio>
          <select
            value={f.corretor_id}
            onChange={(e) => set("corretor_id", e.target.value)}
            className={ENTRADA}
          >
            <option value="">escolha seu nome…</option>
            {corretores.map((c) => (
              <option key={c.id} value={c.id}>{c.nome}</option>
            ))}
          </select>
          {!corretores.length && (
            <Dica>carregando a lista… se não aparecer, recarregue a página.</Dica>
          )}
        </Campo>
      </Secao>

      <Pessoas
        titulo="Vendedor(es)"
        ajuda="Quem está vendendo o imóvel. Use “adicionar” se o imóvel tiver mais de um proprietário."
        lista={f.vendedor}
        onMudar={(i, c, v) => mudarPessoa("vendedor", i, c, v)}
        onAdicionar={() => adicionar("vendedor")}
        onRemover={(i) => remover("vendedor", i)}
      />

      <Pessoas
        titulo="Comprador(es)"
        ajuda="Quem está comprando. Casal, sócios ou financiamento com dois titulares entram como pessoas separadas."
        lista={f.comprador}
        onMudar={(i, c, v) => mudarPessoa("comprador", i, c, v)}
        onAdicionar={() => adicionar("comprador")}
        onRemover={(i) => remover("comprador", i)}
      />

      <Secao titulo="A negociação">
        <Campo rotulo="Valor da venda">
          <input value={f.valor_venda} onChange={(e) => set("valor_venda", e.target.value)}
            inputMode="decimal" placeholder="R$ 350.000,00" className={ENTRADA} />
        </Campo>
        <Campo rotulo="Forma de pagamento">
          <textarea value={f.pagamento} onChange={(e) => set("pagamento", e.target.value)} rows={3}
            placeholder="Ex.: Sinal de R$ 20.000,00 na assinatura e o restante por financiamento Caixa."
            className={ENTRADA} />
        </Campo>
        <Campo rotulo="Item da minuta padrão">
          <input value={f.item_minuta} onChange={(e) => set("item_minuta", e.target.value)}
            placeholder="o setor de contratos sabe do que se trata" className={ENTRADA} />
        </Campo>
        <Campo rotulo="Origem do cliente">
          <input value={f.origem} onChange={(e) => set("origem", e.target.value)}
            placeholder="Site, Indicação, Placa, Carteira…" className={ENTRADA} />
        </Campo>
        <Campo rotulo="Comissão / rateio">
          <textarea value={f.comissao} onChange={(e) => set("comissao", e.target.value)} rows={2}
            placeholder="Quem participa e com qual percentual, se houver divisão." className={ENTRADA} />
        </Campo>
        <Campo rotulo="Observações">
          <textarea value={f.observacao} onChange={(e) => set("observacao", e.target.value)} rows={3}
            placeholder="Qualquer coisa que o setor de contratos precise saber." className={ENTRADA} />
        </Campo>
      </Secao>

      {/* Campo-isca: invisível para quem enxerga, irresistível para robô. */}
      <input ref={isca} name="site" tabIndex={-1} autoComplete="off" aria-hidden="true"
        className="absolute left-[-9999px] h-0 w-0 opacity-0" />

      {erro && (
        <p className="mb-3 rounded-xl border border-red-200 bg-red-50 px-4 py-2.5 text-sm text-red-700">
          {erro}
        </p>
      )}

      <div className="sticky bottom-0 -mx-4 border-t border-gray-200 bg-white/95 px-4 py-3 backdrop-blur sm:mx-0 sm:rounded-b-2xl">
        <button
          onClick={enviar}
          disabled={enviando}
          className="w-full rounded-xl bg-blue-600 px-5 py-3 text-base font-semibold text-white hover:bg-blue-700 disabled:opacity-60"
        >
          {enviando ? "Enviando…" : "Enviar para o setor de contratos"}
        </button>
        <p className="mt-2 text-center text-xs text-gray-500">
          O que você digita fica guardado neste aparelho até enviar.
        </p>
      </div>
    </Moldura>
  );
}

/* ------------------------------------------------------------------ peças */

const ENTRADA =
  "w-full rounded-lg border border-gray-300 px-3 py-2.5 text-base outline-none " +
  "focus:border-blue-500 focus:ring-2 focus:ring-blue-100";

function Moldura({ children }: { children: React.ReactNode }) {
  return (
    <main className="mx-auto max-w-2xl px-4 py-6 sm:py-10">
      <header className="mb-6">
        <p className="text-xs font-semibold uppercase tracking-widest text-blue-700">
          Maciel Negócios Imobiliários
        </p>
        <h1 className="mt-1 text-2xl font-bold text-gray-900">Solicitação de contrato de venda</h1>
        <p className="mt-1 text-sm text-gray-600">
          Preencha depois de fechar a venda. O setor de contratos recebe na hora.
        </p>
      </header>
      {children}
    </main>
  );
}

function Secao({ titulo, children }: { titulo: string; children: React.ReactNode }) {
  return (
    <section className="mb-5 rounded-2xl border border-gray-200 bg-white p-4 sm:p-5">
      <h2 className="mb-3 text-sm font-bold uppercase tracking-wide text-gray-500">{titulo}</h2>
      <div className="space-y-3">{children}</div>
    </section>
  );
}

function Campo({ rotulo, obrigatorio, children }: {
  rotulo: string; obrigatorio?: boolean; children: React.ReactNode;
}) {
  return (
    <label className="block">
      <span className="mb-1 block text-sm font-medium text-gray-700">
        {rotulo}
        {obrigatorio && <span className="ml-0.5 text-red-500">*</span>}
      </span>
      {children}
    </label>
  );
}

const Dica = ({ children }: { children: React.ReactNode }) => (
  <p className="mt-1 text-xs text-gray-500">{children}</p>
);

/** Lista de pessoas que cresce — o motivo de existir esta página. */
function Pessoas({ titulo, ajuda, lista, onMudar, onAdicionar, onRemover }: {
  titulo: string;
  ajuda: string;
  lista: Pessoa[];
  onMudar: (i: number, campo: keyof Pessoa, v: string) => void;
  onAdicionar: () => void;
  onRemover: (i: number) => void;
}) {
  return (
    <section className="mb-5 rounded-2xl border border-gray-200 bg-white p-4 sm:p-5">
      <h2 className="text-sm font-bold uppercase tracking-wide text-gray-500">{titulo}</h2>
      <p className="mb-3 mt-0.5 text-xs text-gray-500">{ajuda}</p>

      {lista.map((p, i) => (
        <div key={i} className="mb-3 rounded-xl border border-gray-200 bg-gray-50/60 p-3">
          <div className="mb-2 flex items-center justify-between">
            <span className="text-xs font-semibold text-gray-600">{i + 1}ª pessoa</span>
            {lista.length > 1 && (
              <button onClick={() => onRemover(i)} className="text-xs text-red-600 hover:underline">
                remover
              </button>
            )}
          </div>

          <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
            <div className="sm:col-span-2">
              <Mini rotulo="Nome completo" valor={p.nome} onMudar={(v) => onMudar(i, "nome", v)} />
            </div>
            <Mini rotulo="CPF" valor={p.cpf} onMudar={(v) => onMudar(i, "cpf", v)} modo="numeric" />
            <Mini rotulo="RG" valor={p.rg} onMudar={(v) => onMudar(i, "rg", v)} />
            <Mini rotulo="Órgão emissor" valor={p.rg_emissor} onMudar={(v) => onMudar(i, "rg_emissor", v)} />
            <label className="block">
              <span className="mb-1 block text-xs font-medium text-gray-600">Estado civil</span>
              <select value={p.estado_civil} onChange={(e) => onMudar(i, "estado_civil", e.target.value)}
                className={ENTRADA}>
                <option value="">—</option>
                {ESTADOS_CIVIS.map((e) => <option key={e} value={e}>{e}</option>)}
              </select>
            </label>
            <Mini rotulo="Profissão" valor={p.profissao} onMudar={(v) => onMudar(i, "profissao", v)} />
            <Mini rotulo="Nacionalidade" valor={p.nacionalidade} onMudar={(v) => onMudar(i, "nacionalidade", v)} />
            <div className="sm:col-span-2">
              <Mini rotulo="Endereço (rua, número, complemento)" valor={p.endereco} onMudar={(v) => onMudar(i, "endereco", v)} />
            </div>
            <Mini rotulo="Bairro" valor={p.bairro} onMudar={(v) => onMudar(i, "bairro", v)} />
            <Mini rotulo="CEP" valor={p.cep} onMudar={(v) => onMudar(i, "cep", v)} modo="numeric" />
            <Mini rotulo="Cidade" valor={p.cidade} onMudar={(v) => onMudar(i, "cidade", v)} />
            <Mini rotulo="Estado" valor={p.estado} onMudar={(v) => onMudar(i, "estado", v)} />
            <Mini rotulo="Celular" valor={p.celular} onMudar={(v) => onMudar(i, "celular", v)} modo="tel" />
            <Mini rotulo="E-mail" valor={p.email} onMudar={(v) => onMudar(i, "email", v)} modo="email" />
          </div>
        </div>
      ))}

      <button
        onClick={onAdicionar}
        className="w-full rounded-lg border border-dashed border-blue-300 bg-blue-50/50 px-4 py-2.5 text-sm font-medium text-blue-700 hover:bg-blue-50"
      >
        + adicionar {titulo.toLowerCase().replace("(es)", "")}
      </button>
    </section>
  );
}

function Mini({ rotulo, valor, onMudar, modo }: {
  rotulo: string; valor: string; onMudar: (v: string) => void;
  modo?: "numeric" | "tel" | "email";
}) {
  return (
    <label className="block">
      <span className="mb-1 block text-xs font-medium text-gray-600">{rotulo}</span>
      <input
        value={valor}
        onChange={(e) => onMudar(e.target.value)}
        inputMode={modo === "email" ? "email" : modo}
        type={modo === "email" ? "email" : "text"}
        className={ENTRADA}
      />
    </label>
  );
}
