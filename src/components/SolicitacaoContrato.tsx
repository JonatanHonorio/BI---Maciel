"use client";

import { useEffect, useRef, useState } from "react";
import { GARANTIAS_LOCACAO, rotulosDoTipo } from "@/lib/contratos";
import { ORIGENS_FECHAMENTO } from "@/lib/origens";
import { minutasDoTipo, rotuloDaMinuta } from "@/lib/minutas-padrao";

/**
 * Formulário público de solicitação de contrato — VENDA (`/venda`, 02/12/2026)
 * e LOCAÇÃO (`/locacao`, 29/12/2026).
 *
 * Nasceu como a página `/venda` e virou componente quando o Jonatan pediu a
 * versão de locação: era o mesmo formulário com outros rótulos e mais a
 * garantia. Duplicar daria duas páginas para consertar cada vez.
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
 * nunca mostra — ver o aviso em `/api/venda`, que atende as duas.
 *
 * Pensada para o celular primeiro: é lá que o corretor preenche, saindo do
 * cliente.
 */

type Tipo = "venda" | "locacao";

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

/** Documento já guardado no BI — o arquivo em si nunca volta para a tela. */
interface Doc {
  id: number;
  nome_arquivo: string;
  rotulo: string | null;
  lado: "vendedor" | "comprador" | "negocio";
  pessoa: number | null;
}

const ROTULO_MATRICULA = "Matrícula do imóvel";

const DOCS_PESSOA = [
  "RG ou CNH", "CPF", "Comprovante de endereço", "Certidão de estado civil",
  "Comprovante de renda", "Outro",
];

/**
 * O vendedor (o locador, na locação) pode mandar a matrícula no bloco dele:
 * é de lá que sai a qualificação do dono, e foi o pedido do Jonatan em
 * 30/12/2026. Fica no FIM da lista para o rótulo padrão continuar sendo o
 * RG, que é o que ele manda em quase toda vez.
 */
const DOCS_VENDEDOR = [...DOCS_PESSOA, ROTULO_MATRICULA];

const DOCS_NEGOCIO = [
  ROTULO_MATRICULA, "IPTU", "Proposta assinada", "Outro",
];

/** Como cada campo é chamado na tela — entra no aviso do que foi preenchido. */
const NOME_DO_CAMPO: Partial<Record<keyof Pessoa, string>> = {
  nome: "nome", cpf: "CPF", rg: "RG", rg_emissor: "órgão emissor",
  estado_civil: "estado civil", nacionalidade: "nacionalidade",
  profissao: "profissão", endereco: "endereço", bairro: "bairro",
  cidade: "cidade", estado: "estado", cep: "CEP", celular: "celular",
  email: "e-mail",
};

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
  /* Só locação. */
  garantia: string;
  garantia_detalhe: string;
  prazo: string;
  inicio: string;
  /* As listas guardam o nome das COLUNAS do card (vendedor/comprador); na
     locação a tela chama de locador e locatário, que é o mesmo papel. */
  vendedor: Pessoa[];
  comprador: Pessoa[];
}

const VAZIO: Form = {
  ref: "", imovel_id: null, imovel_endereco: "", imovel_dados: {},
  corretor_id: "", item_minuta: "", valor_venda: "", pagamento: "", origem: "",
  comissao: "", observacao: "", garantia: "", garantia_detalhe: "", prazo: "", inicio: "",
  vendedor: [{ ...PESSOA_VAZIA }], comprador: [{ ...PESSOA_VAZIA }],
};

export default function SolicitacaoContrato({ tipo }: { tipo: Tipo }) {
  const locacao = tipo === "locacao";
  const r = rotulosDoTipo(tipo);
  const minutas = minutasDoTipo(tipo);

  /* Um rascunho por tipo: o corretor que manda uma venda e uma locação no
     mesmo dia não pode ver uma vazar na outra. */
  const CHAVE_RASCUNHO = `${tipo}-rascunho-v1`;

  const [f, setF] = useState<Form>(VAZIO);
  const [corretores, setCorretores] = useState<{ id: number; nome: string }[]>([]);
  const [buscandoRef, setBuscandoRef] = useState(false);
  const [avisoRef, setAvisoRef] = useState("");
  const [erro, setErro] = useState("");
  const [enviando, setEnviando] = useState(false);
  const [pronto, setPronto] = useState<{ id: number; senha: number | null } | null>(null);
  const [rascunhoEm, setRascunhoEm] = useState("");
  const isca = useRef<HTMLInputElement>(null);
  /*
   * Espelho de `f` para ler o estado na hora. O preenchimento pela leitura
   * precisa saber, AGORA, quais campos estão vazios e devolver quais encheu
   * — e o que vai dentro de `setF` só roda no próximo render.
   */
  const fAgora = useRef(f);
  fAgora.current = f;

  /*
   * Os documentos sobem ANTES de o card existir — o corretor fotografa e o
   * BI precisa guardar na hora. Cada formulário sorteia um `envio_id`; os
   * arquivos nascem presos a ele e o card os adota no envio. Fica fora de
   * `f` de propósito: `f` é comparado com VAZIO para saber se há rascunho, e
   * um id sempre preenchido faria todo formulário em branco virar rascunho.
   */
  const [envioId, setEnvioId] = useState("");
  const [docs, setDocs] = useState<Doc[]>([]);
  const CHAVE_ENVIO = `${tipo}-envio-v1`;
  const CHAVE_DOCS = `${tipo}-docs-v1`;

  useEffect(() => {
    let vivo = true;
    (async () => {
      await Promise.resolve();
      if (!vivo) return;
      try {
        const salvo = localStorage.getItem(CHAVE_ENVIO);
        const id = salvo || crypto.randomUUID();
        if (!salvo) localStorage.setItem(CHAVE_ENVIO, id);
        setEnvioId(id);
        const d = localStorage.getItem(CHAVE_DOCS);
        if (d) setDocs(JSON.parse(d) as Doc[]);
      } catch {
        /* Sem localStorage (aba anônima) o formulário continua de pé: o
           envio vale só enquanto a página estiver aberta. */
        setEnvioId(crypto.randomUUID());
      }
    })();
    return () => { vivo = false; };
  }, [CHAVE_ENVIO, CHAVE_DOCS]);

  const guardarDocs = (lista: Doc[]) => {
    setDocs(lista);
    try { localStorage.setItem(CHAVE_DOCS, JSON.stringify(lista)); } catch { /* ignora */ }
  };

  /*
   * Põe na ficha o que foi lido do documento, SÓ onde está vazio. O que o
   * corretor digitou vence a leitura sempre — ele viu o cliente, o modelo
   * viu uma foto. Devolve os campos que encheu, para a tela dizer quais
   * foram e ele conferir.
   */
  function preencherDaLeitura(
    lista: "vendedor" | "comprador",
    i: number,
    campos: Record<string, string>
  ): string[] {
    const atual = fAgora.current[lista][i];
    if (!atual) return [];

    const aPreencher: Partial<Pessoa> = {};
    const nomes: string[] = [];
    for (const [chave, valor] of Object.entries(campos)) {
      const k = chave as keyof Pessoa;
      if (!(k in atual) || !valor) continue;
      if (String(atual[k] ?? "").trim()) continue; // o que ele digitou vence
      aPreencher[k] = valor;
      nomes.push(NOME_DO_CAMPO[k] ?? chave);
    }
    if (!nomes.length) return [];

    setF((x) => ({
      ...x,
      [lista]: x[lista].map((p, j) => (j === i ? { ...p, ...aPreencher } : p)),
    }));
    return nomes;
  }

  /*
   * CEP -> rua, bairro, cidade e estado. Para quem não manda a foto do
   * comprovante de endereço (pedido do Jonatan em 31/12/2026): digitar o
   * endereço inteiro no celular é onde o corretor desiste.
   *
   * Vale a MESMA regra do documento — só entra em campo vazio, o que ele
   * digitou vence. Por isso reaproveita `preencherDaLeitura` em vez de ter
   * uma regra própria que um dia divergiria daquela.
   *
   * Devolve a frase que a tela mostra, ou "" quando não há o que dizer.
   */
  async function buscarCep(
    lista: "vendedor" | "comprador",
    i: number,
    cep: string
  ): Promise<string> {
    const so = cep.replace(/\D/g, "");
    if (so.length !== 8) return "";
    try {
      const r = await fetch(`/api/venda/cep?cep=${so}`);
      const j = await r.json().catch(() => ({}));
      if (!r.ok) return (j.error as string) || "Não deu para consultar o CEP.";

      const achado = {
        endereco: (j.endereco as string) || "",
        bairro: (j.bairro as string) || "",
        cidade: (j.cidade as string) || "",
        estado: (j.estado as string) || "",
      };
      const encheu = preencherDaLeitura(lista, i, achado);
      const onde = [achado.endereco, achado.bairro, achado.cidade && `${achado.cidade}/${achado.estado}`]
        .filter(Boolean)
        .join(" · ");

      // Nada preenchido = ele já tinha digitado tudo. Mostrar o que o CEP diz
      // mesmo assim serve de conferência: CEP trocado aparece aqui.
      if (!encheu.length) return onde ? `${onde} — já estava preenchido.` : "";
      // O ViaCEP não tem o número da casa, e esquecer disso é o erro clássico.
      const falta = encheu.includes("endereço") ? " Falta o número." : "";
      return `Pelo CEP: ${encheu.join(", ")}.${falta}`;
    } catch {
      return "Não deu para consultar o CEP agora. Digite o endereço à mão.";
    }
  }

  /*
   * A matrícula preenche o VENDEDOR, venha ela do bloco dele ou do bloco do
   * negócio — é o documento que diz quem é o dono, e o corretor costuma
   * anexá-la no negócio, que é onde ela sempre esteve.
   *
   * Um imóvel de casal tem dois proprietários no mesmo ato: o segundo abre
   * uma pessoa nova, em vez de se perder. Vale a mesma regra de sempre — só
   * entra em campo vazio.
   */
  function preencherDaMatricula(donos: Record<string, string>[], ato?: string): string {
    if (!donos.length) return "";
    const lista = fAgora.current.vendedor.map((x) => ({ ...x }));
    const nomes: string[] = [];

    donos.forEach((dono, i) => {
      while (lista.length <= i) lista.push({ ...PESSOA_VAZIA });
      const alvo = lista[i];
      for (const [chave, valor] of Object.entries(dono)) {
        const k = chave as keyof Pessoa;
        if (!(k in alvo) || !valor) continue;
        if (String(alvo[k] ?? "").trim()) continue; // o que ele digitou vence
        alvo[k] = valor;
        const nome = NOME_DO_CAMPO[k] ?? chave;
        if (!nomes.includes(nome)) nomes.push(nome);
      }
    });
    if (!nomes.length) return "";

    setF((x) => ({ ...x, vendedor: lista }));
    const quem = locacao
      ? (donos.length > 1 ? "os locadores" : "o locador")
      : (donos.length > 1 ? "os vendedores" : "o vendedor");
    return `Pela matrícula${ato ? ` (${ato})` : ""} preenchemos ${quem}: ` +
      `${nomes.join(", ")}. Confira antes de enviar.`;
  }

  /*
   * Tirar da tela só depois de o servidor confirmar. A primeira versão
   * apagava da lista de qualquer jeito: numa piscada do banco o corretor
   * via o documento sumir e ele continuava preso ao envio — ia parar no
   * card mesmo assim. 404 também vale como apagado: já não está lá.
   */
  async function removerDoc(d: Doc): Promise<string> {
    try {
      const r = await fetch(
        `/api/venda/documento?id=${d.id}&envio_id=${encodeURIComponent(envioId)}`,
        { method: "DELETE" }
      );
      if (!r.ok && r.status !== 404) return "Não deu para tirar este documento. Tente de novo.";
    } catch {
      return "Sem conexão para tirar o documento. Tente de novo.";
    }
    guardarDocs(docs.filter((x) => x.id !== d.id));
    return "";
  }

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
          setF({ ...VAZIO, ...j.dados });
          setRascunhoEm(j.em);
        }
      } catch { /* sem rascunho, segue a vida */ }
    })();
    return () => { vivo = false; };
  }, [CHAVE_RASCUNHO]);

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
  }, [f, pronto, CHAVE_RASCUNHO]);

  useEffect(() => {
    fetch("/api/venda?corretores=1")
      .then((x) => (x.ok ? x.json() : []))
      .then(setCorretores)
      .catch(() => setCorretores([]));
  }, []);

  async function buscarRef(valor: string) {
    const num = valor.replace(/\D/g, "");
    if (!num) { setAvisoRef(""); return; }
    setBuscandoRef(true);
    setAvisoRef("");
    try {
      const resp = await fetch(`/api/venda?ref=${num}`);
      if (!resp.ok) {
        setF((x) => ({ ...x, imovel_id: null, imovel_endereco: "", imovel_dados: {} }));
        setAvisoRef("Não encontramos esta referência. Confira o número — você pode seguir assim mesmo.");
        return;
      }
      const j = await resp.json();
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
    if (!f.corretor_id) return setErro("Escreva e escolha seu nome no campo de corretor.");
    if (!f.vendedor.some((p) => p.nome.trim())) {
      return setErro(locacao ? "Informe ao menos um locador." : "Informe ao menos um vendedor.");
    }
    if (!f.comprador.some((p) => p.nome.trim())) {
      return setErro(locacao ? "Informe ao menos um locatário." : "Informe ao menos um comprador.");
    }

    setEnviando(true);
    try {
      const resp = await fetch("/api/venda", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          ...f,
          tipo,
          envio_id: envioId,
          corretor_id: Number(f.corretor_id),
          vendedor: f.vendedor.filter((p) => p.nome.trim()),
          comprador: f.comprador.filter((p) => p.nome.trim()),
          site: isca.current?.value ?? "",
        }),
      });
      const j = await resp.json().catch(() => ({}));
      if (!resp.ok) throw new Error(j.error || "Não foi possível enviar. Tente de novo.");
      try {
        localStorage.removeItem(CHAVE_RASCUNHO);
        localStorage.removeItem(CHAVE_DOCS);
        localStorage.removeItem(CHAVE_ENVIO);
      } catch { /* ignora */ }
      setDocs([]);
      setEnvioId(crypto.randomUUID());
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
    // Os documentos já enviados continuam presos a este envio e seguem com
    // o próximo formulário — apagar arquivo do corretor sem ele pedir seria
    // pior do que deixar sobrando.
  }

  if (pronto) {
    return (
      <Moldura tipo={tipo}>
        <div className="rounded-2xl border border-emerald-200 bg-emerald-50 p-6 text-center">
          <p className="text-2xl font-bold text-emerald-800">
            {locacao ? "Locação enviada!" : "Venda enviada!"}
          </p>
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
            {locacao ? "Enviar outra locação" : "Enviar outra venda"}
          </button>
        </div>
      </Moldura>
    );
  }

  return (
    <Moldura tipo={tipo}>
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

      <Secao titulo={locacao ? "Quem alugou" : "Quem vendeu"}>
        <Campo rotulo="Corretor responsável" obrigatorio>
          <EscolhaCorretor
            corretores={corretores}
            valor={f.corretor_id}
            onEscolher={(id) => set("corretor_id", id)}
          />
        </Campo>
      </Secao>

      <Pessoas
        lado="vendedor"
        envioId={envioId}
        corretorId={f.corretor_id}
        docs={docs}
        onSubiu={(d) => guardarDocs([...docs, d])}
        onRemover1={removerDoc}
        onCampos={(i, c) => preencherDaLeitura("vendedor", i, c)}
        onCep={(i, cep) => buscarCep("vendedor", i, cep)}
        onMatricula={preencherDaMatricula}
        titulo={locacao ? "Locador(es)" : "Vendedor(es)"}
        ajuda={
          locacao
            ? "O proprietário que está alugando. Use “adicionar” se o imóvel tiver mais de um dono."
            : "Quem está vendendo o imóvel. Use “adicionar” se o imóvel tiver mais de um proprietário."
        }
        lista={f.vendedor}
        onMudar={(i, c, v) => mudarPessoa("vendedor", i, c, v)}
        onAdicionar={() => adicionar("vendedor")}
        onRemover={(i) => remover("vendedor", i)}
      />

      <Pessoas
        lado="comprador"
        envioId={envioId}
        corretorId={f.corretor_id}
        docs={docs}
        onSubiu={(d) => guardarDocs([...docs, d])}
        onRemover1={removerDoc}
        onCampos={(i, c) => preencherDaLeitura("comprador", i, c)}
        onCep={(i, cep) => buscarCep("comprador", i, cep)}
        onMatricula={preencherDaMatricula}
        titulo={locacao ? "Locatário(s)" : "Comprador(es)"}
        ajuda={
          locacao
            ? "Quem vai morar ou ocupar o imóvel. Casal ou dois titulares entram como pessoas separadas."
            : "Quem está comprando. Casal, sócios ou financiamento com dois titulares entram como pessoas separadas."
        }
        lista={f.comprador}
        onMudar={(i, c, v) => mudarPessoa("comprador", i, c, v)}
        onAdicionar={() => adicionar("comprador")}
        onRemover={(i) => remover("comprador", i)}
      />

      {locacao && (
        <Secao titulo="A garantia">
          <Campo rotulo="Tipo de garantia">
            <select
              value={f.garantia}
              onChange={(e) => set("garantia", e.target.value)}
              className={ENTRADA}
            >
              <option value="">selecione…</option>
              {GARANTIAS_LOCACAO.map((g) => <option key={g} value={g}>{g}</option>)}
            </select>
          </Campo>
          <Campo rotulo={detalheDaGarantia(f.garantia)}>
            <textarea
              value={f.garantia_detalhe}
              onChange={(e) => set("garantia_detalhe", e.target.value)}
              rows={3}
              placeholder={dicaDaGarantia(f.garantia)}
              className={ENTRADA}
            />
            {f.garantia === "Fiador" && (
              <Dica>
                O fiador precisa da qualificação completa na minuta: nome, CPF, RG, estado civil,
                profissão e endereço. Escreva aqui e mande os documentos dele junto.
              </Dica>
            )}
          </Campo>
        </Secao>
      )}

      <Secao titulo="A negociação">
        <Campo rotulo={locacao ? "Valor do aluguel" : "Valor da venda"}>
          <input value={f.valor_venda} onChange={(e) => set("valor_venda", e.target.value)}
            inputMode="decimal" placeholder={locacao ? "R$ 2.500,00" : "R$ 350.000,00"}
            className={ENTRADA} />
        </Campo>
        {locacao && (
          <>
            <Campo rotulo="Prazo do contrato">
              <input value={f.prazo} onChange={(e) => set("prazo", e.target.value)}
                placeholder="ex.: 30 meses" className={ENTRADA} />
            </Campo>
            <Campo rotulo="Início previsto">
              <input value={f.inicio} onChange={(e) => set("inicio", e.target.value)}
                placeholder="ex.: 01/02/2027" className={ENTRADA} />
            </Campo>
          </>
        )}
        <Campo rotulo={locacao ? "Condomínio, IPTU e encargos" : "Forma de pagamento"}>
          <textarea value={f.pagamento} onChange={(e) => set("pagamento", e.target.value)} rows={3}
            placeholder={r.pagamentoDica}
            className={ENTRADA} />
        </Campo>
        <Campo rotulo="Item da minuta padrão">
          {/* A lista é a do setor de contratos, com o número de lá. Enquanto
              um tipo não tiver lista (a locação, até o Jonatan mandar), fica
              o campo livre de antes — seletor vazio seria pior. */}
          {minutas.length > 0 ? (
            <select value={f.item_minuta} onChange={(e) => set("item_minuta", e.target.value)}
              className={ENTRADA}>
              <option value="">Selecione…</option>
              {minutas.map((m) => (
                <option key={m.codigo} value={rotuloDaMinuta(m)}>
                  {m.codigo} — {m.nome}
                </option>
              ))}
            </select>
          ) : (
            <input value={f.item_minuta} onChange={(e) => set("item_minuta", e.target.value)}
              placeholder="o setor de contratos sabe do que se trata" className={ENTRADA} />
          )}
        </Campo>
        <Campo rotulo="Origem do cliente">
          {/* Mesma lista do fechamento (@/lib/origens): origem digitada à mão
              não casa com nenhum relatório e some na hora de somar por mídia. */}
          <select value={f.origem} onChange={(e) => set("origem", e.target.value)} className={ENTRADA}>
            <option value="">Selecione…</option>
            {ORIGENS_FECHAMENTO.map((o) => <option key={o} value={o}>{o}</option>)}
          </select>
        </Campo>
        <Campo rotulo="Comissão / Barrinha ou Parceria">
          <textarea value={f.comissao} onChange={(e) => set("comissao", e.target.value)} rows={2}
            placeholder="Quem divide e com qual percentual — barrinha entre corretores da casa, parceria com outra imobiliária."
            className={ENTRADA} />
        </Campo>
        <Campo rotulo="Observações">
          <textarea value={f.observacao} onChange={(e) => set("observacao", e.target.value)} rows={3}
            placeholder="Qualquer coisa que o setor de contratos precise saber." className={ENTRADA} />
        </Campo>
      </Secao>

      <Secao titulo="Documentos do negócio">
        <p className="-mt-1 text-xs text-gray-500">
          Matrícula, IPTU, proposta assinada. Os documentos de cada pessoa vão no
          bloco dela, acima.
        </p>
        <Documentos
          lado="negocio"
          pessoa={null}
          rotulos={DOCS_NEGOCIO}
          envioId={envioId}
          corretorId={f.corretor_id}
          docs={docs.filter((d) => d.lado === "negocio")}
          onSubiu={(d) => guardarDocs([...docs, d])}
          onRemover={removerDoc}
          onMatricula={preencherDaMatricula}
        />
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

/** O que preencher muda com a garantia — mesma lógica do card da adm. */
function detalheDaGarantia(g: string): string {
  if (g === "Caução") return "Valor da caução";
  if (g === "Seguro fiança") return "Seguradora e apólice";
  if (g === "Fiador") return "Dados do fiador";
  if (g === "Título de capitalização") return "Título e valor";
  return "Detalhe da garantia";
}

function dicaDaGarantia(g: string): string {
  if (g === "Caução") return "Ex.: R$ 7.500,00, equivalente a 3 aluguéis.";
  if (g === "Seguro fiança") return "Ex.: Porto Seguro, apólice 123456.";
  if (g === "Fiador") return "Nome completo, CPF, RG, estado civil, profissão e endereço.";
  return "";
}

/* ------------------------------------------------------------------ peças */

const ENTRADA =
  "w-full rounded-lg border border-gray-300 px-3 py-2.5 text-base outline-none " +
  "focus:border-blue-500 focus:ring-2 focus:ring-blue-100";

function Moldura({ tipo, children }: { tipo: Tipo; children: React.ReactNode }) {
  const locacao = tipo === "locacao";
  return (
    <main className="mx-auto max-w-2xl px-4 py-6 sm:py-10">
      <header className="mb-6">
        <p className="text-xs font-semibold uppercase tracking-widest text-blue-700">
          Maciel Negócios Imobiliários
        </p>
        <h1 className="mt-1 text-2xl font-bold text-gray-900">
          Solicitação de contrato de {locacao ? "locação" : "venda"}
        </h1>
        <p className="mt-1 text-sm text-gray-600">
          Preencha depois de {locacao ? "fechar a locação" : "fechar a venda"}.
          O setor de contratos recebe na hora.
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
function Pessoas({
  titulo, ajuda, lista, onMudar, onAdicionar, onRemover,
  lado, envioId, corretorId, docs, onSubiu, onRemover1, onCampos, onCep, onMatricula,
}: {
  titulo: string;
  ajuda: string;
  lista: Pessoa[];
  onMudar: (i: number, campo: keyof Pessoa, v: string) => void;
  onAdicionar: () => void;
  onRemover: (i: number) => void;
  lado: "vendedor" | "comprador";
  envioId: string;
  corretorId: string;
  docs: Doc[];
  onSubiu: (d: Doc) => void;
  onRemover1: (d: Doc) => Promise<string>;
  onCampos: (i: number, campos: Record<string, string>) => string[];
  /** Devolve a frase do que o CEP preencheu, ou "" se não houver o que dizer. */
  onCep: (i: number, cep: string) => Promise<string>;
  onMatricula: (donos: Record<string, string>[], ato?: string) => string;
}) {
  // Mensagem e "buscando…" são por pessoa: o bloco do 2º vendedor não pode
  // herdar o aviso do 1º.
  const [msgCep, setMsgCep] = useState<Record<number, string>>({});
  const [buscandoCep, setBuscandoCep] = useState<number | null>(null);
  // Guarda o último CEP consultado de cada pessoa para não repetir a chamada
  // quando o corretor volta ao campo ou digita um traço depois do 8º dígito.
  const jaBuscado = useRef<Record<number, string>>({});

  async function rodarCep(i: number, valor: string) {
    const so = valor.replace(/\D/g, "");
    if (so.length !== 8 || jaBuscado.current[i] === so) return;
    jaBuscado.current[i] = so;
    setBuscandoCep(i);
    try {
      const frase = await onCep(i, so);
      setMsgCep((m) => ({ ...m, [i]: frase }));
    } finally {
      setBuscandoCep((n) => (n === i ? null : n));
    }
  }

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

          {/*
            Documento PRIMEIRO, campos depois — pedido do Jonatan em
            31/12/2026. Com o anexo embaixo, o corretor digitava a ficha
            inteira e só então via que dava para fotografar: a leitura
            automática chegava tarde demais para poupar trabalho dele.
          */}
          <div className="mb-3 border-b border-gray-200 pb-3">
            <p className="mb-1.5 text-xs text-gray-500">
              Mande primeiro a foto do documento — os campos abaixo se preenchem
              sozinhos e você só confere. Sem o comprovante de endereço, digite
              o CEP lá embaixo que a rua, o bairro e a cidade vêm junto.
            </p>
            <Documentos
              lado={lado}
              pessoa={i + 1}
              rotulos={lado === "vendedor" ? DOCS_VENDEDOR : DOCS_PESSOA}
              envioId={envioId}
              corretorId={corretorId}
              docs={docs.filter((d) => d.lado === lado && d.pessoa === i + 1)}
              onSubiu={onSubiu}
              onRemover={onRemover1}
              onCampos={(c) => onCampos(i, c)}
              onMatricula={lado === "vendedor" ? onMatricula : undefined}
            />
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
            <div>
              <Mini
                rotulo="CEP"
                valor={p.cep}
                onMudar={(v) => { onMudar(i, "cep", v); void rodarCep(i, v); }}
                modo="numeric"
              />
              {buscandoCep === i && <p className="mt-1 text-xs text-gray-500">buscando o CEP…</p>}
              {buscandoCep !== i && msgCep[i] && (
                <p className="mt-1 text-xs text-emerald-700">{msgCep[i]}</p>
              )}
            </div>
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
        + adicionar {titulo.toLowerCase().replace("(es)", "").replace("(s)", "")}
      </button>
    </section>
  );
}

/**
 * Corretor por BUSCA, não por lista rolante — pedido do Jonatan em 31/12/2026:
 * são mais de 200 nomes e, no celular, o seletor nativo obriga a passar um por
 * um até achar o seu.
 *
 * Não usa <datalist>: ali o navegador devolve o TEXTO digitado, e o que o
 * formulário precisa é o ID do corretor (é ele que autoriza o envio de
 * documento). Fora que o suporte a datalist no celular é irregular.
 *
 * A busca ignora acento nos dois lados: metade da lista tem nome acentuado e
 * ninguém digita "José" no teclado do celular quando está na rua.
 */
function EscolhaCorretor({ corretores, valor, onEscolher }: {
  corretores: { id: number; nome: string }[];
  valor: string;
  onEscolher: (id: string) => void;
}) {
  const [busca, setBusca] = useState("");
  const escolhido = corretores.find((c) => String(c.id) === valor);

  // Já escolheu: o nome fica à vista, e trocar é um clique. Deixar o campo de
  // busca aberto com o nome dentro faria parecer que ainda falta confirmar.
  if (escolhido) {
    return (
      <div className="flex items-center justify-between gap-2 rounded-lg border border-emerald-300 bg-emerald-50 px-3 py-2">
        <span className="truncate text-sm font-medium text-emerald-900">{escolhido.nome}</span>
        <button
          type="button"
          onClick={() => { onEscolher(""); setBusca(""); }}
          className="shrink-0 text-xs font-medium text-blue-700 hover:underline"
        >
          trocar
        </button>
      </div>
    );
  }

  const termo = semAcento(busca.trim());
  const achados = termo
    ? corretores.filter((c) => semAcento(c.nome).includes(termo)).slice(0, 12)
    : [];

  return (
    <div>
      <input
        value={busca}
        onChange={(e) => setBusca(e.target.value)}
        onKeyDown={(e) => {
          // Um resultado só: Enter escolhe. Evita o pulo teclado -> dedo na
          // tela, que no celular é onde se perde tempo.
          if (e.key === "Enter" && achados.length === 1) {
            e.preventDefault();
            onEscolher(String(achados[0].id));
          }
        }}
        placeholder="digite seu nome…"
        autoComplete="off"
        className={ENTRADA}
      />

      {!corretores.length && (
        <Dica>carregando a lista… se não aparecer, recarregue a página.</Dica>
      )}

      {!!corretores.length && !termo && (
        <Dica>escreva as primeiras letras do seu nome ou do sobrenome.</Dica>
      )}

      {!!termo && achados.length === 0 && (
        <p className="mt-1 text-xs text-amber-700">
          Nenhum corretor com esse nome. Tente o sobrenome; se continuar sem
          aparecer, fale com o setor de contratos.
        </p>
      )}

      {achados.length > 0 && (
        <ul className="mt-1 max-h-56 overflow-y-auto rounded-lg border border-gray-200">
          {achados.map((c) => (
            <li key={c.id}>
              <button
                type="button"
                onClick={() => onEscolher(String(c.id))}
                className="block w-full px-3 py-2 text-left text-sm text-gray-800 hover:bg-blue-50"
              >
                {c.nome}
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

function semAcento(s: string): string {
  return s.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();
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

/**
 * Envio de documento — o pedaço que fez o formulário valer a pena.
 *
 * O corretor escolhe o que está mandando, fotografa e pronto; o arquivo sobe
 * na hora, antes de o card existir. Duas decisões moram aqui:
 *
 * 1. **A foto encolhe no próprio celular.** Foto de documento sai com 3 a 6
 *    MB e isso é rede de rua, paciência de corretor e conta de armazenamento
 *    que cresce todo mês. A 1600 px o RG continua legível para a adm e para
 *    a leitura automática, e o arquivo fica em torno de 300 KB.
 * 2. **Só aparece depois de escolher o corretor.** A rota recusa envio sem
 *    corretor válido — é o que impede a URL de virar hospedagem de graça —,
 *    então pedir o nome antes evita o erro em vez de explicá-lo.
 */
function Documentos({
  lado, pessoa, rotulos, envioId, corretorId, docs, onSubiu, onRemover, onCampos,
  onMatricula,
}: {
  lado: "vendedor" | "comprador" | "negocio";
  pessoa: number | null;
  rotulos: string[];
  envioId: string;
  corretorId: string;
  docs: Doc[];
  onSubiu: (d: Doc) => void;
  onRemover: (d: Doc) => Promise<string>;
  /** Só existe no bloco de uma pessoa: documento do negócio não preenche ficha. */
  onCampos?: (campos: Record<string, string>) => string[];
  /** Devolve a frase pronta do que a matrícula preencheu, ou "" se nada. */
  onMatricula?: (donos: Record<string, string>[], ato?: string) => string;
}) {
  const [rotulo, setRotulo] = useState(rotulos[0]);
  const [subindo, setSubindo] = useState(0);
  const [erro, setErro] = useState("");
  const [lido, setLido] = useState("");
  const [onus, setOnus] = useState<string[]>([]);
  const entrada = useRef<HTMLInputElement>(null);

  async function escolheu(e: React.ChangeEvent<HTMLInputElement>) {
    const arquivos = Array.from(e.target.files ?? []);
    e.target.value = "";
    if (!arquivos.length) return;
    setErro("");
    setSubindo((n) => n + arquivos.length);

    for (const bruto of arquivos) {
      try {
        const arquivo = await encolher(bruto);
        const fd = new FormData();
        fd.append("envio_id", envioId);
        fd.append("corretor_id", corretorId);
        fd.append("lado", lado);
        if (pessoa) fd.append("pessoa", String(pessoa));
        fd.append("rotulo", rotulo);
        fd.append("arquivo", arquivo);
        const r = await fetch("/api/venda/documento", { method: "POST", body: fd });
        const j = await r.json().catch(() => ({}));
        if (!r.ok) throw new Error(j.error || "Não deu para mandar este arquivo.");
        onSubiu({ id: j.id, nome_arquivo: j.nome_arquivo, rotulo: j.rotulo, lado, pessoa });

        if (rotulo === ROTULO_MATRICULA) {
          const donos = (j.proprietarios ?? []) as Record<string, string>[];
          setOnus((j.onus ?? []) as string[]);
          const frase = onMatricula ? onMatricula(donos, j.ato as string | undefined) : "";
          if (frase) setLido(frase);
          else if (!donos.length) {
            // A matrícula fica guardada do mesmo jeito — isto é só o aviso
            // de que ela não poupou digitação.
            setErro("Não deu para identificar o proprietário nesta matrícula. Preencha à mão.");
          }
        } else if (onCampos && j.campos && Object.keys(j.campos).length) {
          const encheu = onCampos(j.campos as Record<string, string>);
          if (encheu.length) {
            setLido(`Preenchemos pelo documento: ${encheu.join(", ")}. Confira antes de enviar.`);
          }
        }
      } catch (err) {
        setErro(err instanceof Error ? err.message : "Não deu para mandar este arquivo.");
      } finally {
        setSubindo((n) => n - 1);
      }
    }
  }

  if (!corretorId) {
    return (
      <p className="text-xs text-gray-500">
        Escreva seu nome no campo de corretor, lá em cima, para poder mandar documentos.
      </p>
    );
  }

  return (
    <div>
      <div className="flex flex-wrap items-center gap-2">
        <select
          value={rotulo}
          onChange={(e) => setRotulo(e.target.value)}
          className="rounded-lg border border-gray-300 px-2 py-1.5 text-sm"
        >
          {rotulos.map((r) => <option key={r} value={r}>{r}</option>)}
        </select>
        <button
          type="button"
          onClick={() => entrada.current?.click()}
          disabled={!envioId || subindo > 0}
          className="rounded-lg border border-blue-300 bg-blue-50 px-3 py-1.5 text-sm font-medium text-blue-700 hover:bg-blue-100 disabled:opacity-60"
        >
          {subindo > 0 ? `enviando… (${subindo})` : "+ anexar foto ou PDF"}
        </button>
        <input
          ref={entrada}
          type="file"
          multiple
          accept="image/*,application/pdf"
          onChange={escolheu}
          className="hidden"
        />
      </div>

      {erro && <p className="mt-1 text-xs text-red-600">{erro}</p>}

      {lido && (
        <p className="mt-1.5 rounded-lg bg-emerald-50 px-2 py-1.5 text-xs text-emerald-800">
          {lido}
        </p>
      )}

      {/* Ônus da matrícula: penhora, hipoteca, alienação fiduciária, usufruto.
          Não preenche campo nenhum — é para o corretor ver antes de prometer
          escritura limpa, e para ele avisar o setor de contratos. */}
      {onus.length > 0 && (
        <div className="mt-1.5 rounded-lg bg-amber-50 px-2 py-1.5 text-xs text-amber-900">
          <b>Esta matrícula tem ônus.</b> Confirme com o setor de contratos:
          <ul className="mt-1 list-disc space-y-0.5 pl-4">
            {onus.map((o, i) => <li key={i}>{o}</li>)}
          </ul>
        </div>
      )}

      {docs.length > 0 && (
        <ul className="mt-2 space-y-1">
          {docs.map((d) => (
            <li key={d.id} className="flex items-center justify-between gap-2 text-xs">
              <span className="truncate text-gray-700">
                {d.rotulo ? <b className="text-gray-900">{d.rotulo}</b> : null}
                {d.rotulo ? " — " : ""}
                {d.nome_arquivo}
              </span>
              <button
                type="button"
                onClick={async () => {
                  setErro("");
                  const falha = await onRemover(d);
                  if (falha) setErro(falha);
                  // Tirou a matrícula, some o aviso de ônus: ele fala de um
                  // documento que não está mais aqui. O que ela preencheu
                  // fica — é da pessoa, não do arquivo.
                  else if (d.rotulo === ROTULO_MATRICULA) setOnus([]);
                }}
                className="shrink-0 text-red-600 hover:underline"
              >
                tirar
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

/**
 * Reduz a foto no próprio aparelho antes de subir. PDF passa direto, e
 * qualquer falha (HEIC que o navegador não desenha, imagem gigante que não
 * cabe na memória) devolve o arquivo original — encolher é economia, não
 * requisito.
 */
const LADO_MAXIMO = 1600;

async function encolher(arquivo: File): Promise<File> {
  if (!arquivo.type.startsWith("image/")) return arquivo;
  if (arquivo.size < 400 * 1024) return arquivo;
  try {
    const bitmap = await createImageBitmap(arquivo);
    const escala = Math.min(1, LADO_MAXIMO / Math.max(bitmap.width, bitmap.height));
    const w = Math.round(bitmap.width * escala);
    const h = Math.round(bitmap.height * escala);
    const tela = document.createElement("canvas");
    tela.width = w;
    tela.height = h;
    const ctx = tela.getContext("2d");
    if (!ctx) return arquivo;
    ctx.drawImage(bitmap, 0, 0, w, h);
    bitmap.close?.();
    const blob = await new Promise<Blob | null>((ok) =>
      tela.toBlob(ok, "image/jpeg", 0.72)
    );
    if (!blob || blob.size >= arquivo.size) return arquivo;
    const nome = arquivo.name.replace(/\.[^.]+$/, "") + ".jpg";
    return new File([blob], nome, { type: "image/jpeg" });
  } catch {
    return arquivo;
  }
}
