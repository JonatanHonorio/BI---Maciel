"use client";
import { useEffect, useRef, useState } from "react";
import { Plus, Trash2, X } from "lucide-react";
import { fmtMoney } from "@/lib/format";
import { PERMITE_NOME_LIVRE_NO_RATEIO } from "@/lib/flags";
import { camposFaltando, erroCamposFaltando } from "@/lib/negocio-obrigatorio";
import {
  REGRAS, resumoRateio, pctTexto, temBlocoLancamento, percentualGerencia,
  captacaoDiferenciada, ID_ZULIETTI, type Tipo,
} from "@/lib/comissao";

type Corretor = { id: number; nome: string };
// `texto` é o que está escrito no campo; `corretor_id` só é preenchido quando
// o texto casa com um corretor da lista. São separados porque enquanto a
// pessoa digita ("Dani...") ainda não existe corretor escolhido — com um
// campo só, o que ela digitou sumiria a cada tecla.
// `manual` marca a linha cujo percentual foi DIGITADO: a divisão automática
// não mexe mais nela, e o que sobra do bloco se divide entre as outras.
type LinhaRateio = { corretor_id: number | ""; percentual: string; texto: string; manual?: boolean };

const inputCls = "border-input bg-card w-full rounded-md border px-2.5 py-1.5 text-sm outline-none focus:ring-2 focus:ring-ring";
const labelCls = "mb-1 block text-xs font-medium text-muted-foreground";

/** "30" (o que está no campo) -> 0.30. Campo vazio não conta no rateio. */
const pctNum = (s: string): number | null => (s.trim() === "" ? null : Number(s) / 100);

const temDestinatario = (l: LinhaRateio) => Boolean(l.corretor_id) || l.texto.trim() !== "";

/** Sem acento, sem maiúscula, sem espaço sobrando — para comparar nomes. */
const chaveNome = (s: string) =>
  s.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase().replace(/\s+/g, " ").trim();

/** Distância de edição, cortada em `teto` para não varrer o que já é longe. */
function distancia(a: string, b: string, teto: number): number {
  if (Math.abs(a.length - b.length) > teto) return teto + 1;
  let linha = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const nova = [i];
    let menor = i;
    for (let j = 1; j <= b.length; j++) {
      const custo = a[i - 1] === b[j - 1] ? 0 : 1;
      nova[j] = Math.min(linha[j] + 1, nova[j - 1] + 1, linha[j - 1] + custo);
      if (nova[j] < menor) menor = nova[j];
    }
    if (menor > teto) return teto + 1;
    linha = nova;
  }
  return linha[b.length];
}

/**
 * O nome digitado é quase igual ao de alguém da lista? Devolve esse alguém.
 *
 * É a defesa que faltava para reabrir a digitação livre (03/12/2026). O que
 * derrubou a chave em setembro não foi o freelance — foi o erro de grafia:
 * "Fabiana Olivera" digitado vira uma SEGUNDA Fabiana no ranking e nas
 * comissões, e ninguém percebe até a conferência.
 *
 * Até duas letras de diferença, e só em nome com 6 letras ou mais: abaixo
 * disso quase tudo parece com tudo. Freelance de verdade não dispara nada,
 * porque não há nome parecido para sugerir.
 */
function nomeParecido(texto: string, corretores: Corretor[]): string | null {
  const alvo = chaveNome(texto);
  if (alvo.length < 6) return null;
  let melhor: { nome: string; d: number } | null = null;
  for (const c of corretores) {
    const d = distancia(alvo, chaveNome(c.nome), 2);
    if (d > 0 && d <= 2 && (!melhor || d < melhor.d)) melhor = { nome: c.nome, d };
  }
  return melhor?.nome ?? null;
}

/** Soma o que está escrito nas linhas do bloco, em pontos percentuais. */
const somaDigitada = (lista: LinhaRateio[]) =>
  lista.filter(temDestinatario).reduce((s, l) => s + (Number(l.percentual) || 0), 0);

/**
 * Divide o percentual do bloco entre as linhas que já têm destinatário, sem
 * tocar nas que foram digitadas à mão.
 *
 * O percentual é da FUNÇÃO: a Maciel paga 30% pelo fechamento, então dois
 * fechadores ficam com 15% cada. Precisa rodar também ao ADICIONAR ou REMOVER
 * uma linha — sem isso o primeiro corretor continuava com os 30% cheios e o
 * negócio distribuía 60%.
 *
 * O que SOBRA é o que se divide (04/10/2026): numa captação dividida, digitar
 * 7% num captador deixa 3% para o outro. A divisão em partes iguais continua
 * sendo o padrão — ela só deixa de valer para a linha que alguém escreveu.
 *
 * `totalDoBloco` nulo é o bloco de percentual MANUAL (Lançamento): aí nada é
 * redistribuído, porque o número que a adm digitou é o que vale.
 */
function redistribuir(lista: LinhaRateio[], totalDoBloco: number | null): LinhaRateio[] {
  if (totalDoBloco == null) return lista;
  const ativas = lista.filter(temDestinatario);
  if (ativas.length === 0) return lista;
  const fixado = somaDigitada(ativas.filter((l) => l.manual));
  const livres = ativas.filter((l) => !l.manual).length;
  // Digitaram mais do que o bloco paga: as livres ficam zeradas e o aviso de
  // soma aparece. Negativo aqui viraria percentual negativo no banco.
  const sobra = Math.max(0, totalDoBloco * 100 - fixado);
  const cada = livres > 0 ? String(Number((sobra / livres).toFixed(4))) : "";
  // Linha que ficou sem nome perde o percentual: ela é descartada ao salvar,
  // mas enquanto fica na tela com o número antigo o resumo soma a mais e
  // parece que o rateio estourou.
  return lista.map((l) =>
    !temDestinatario(l)
      ? { ...l, percentual: "", manual: false }
      : l.manual
        ? l
        : { ...l, percentual: cada }
  );
}

/** Tira as marcas de digitação e devolve o bloco à divisão da regra. */
const limparManual = (lista: LinhaRateio[]) => lista.map((l) => ({ ...l, manual: false }));

/**
 * Quanto cada bloco paga quando o Mauro, o Girotto ou o Dimas estão no
 * negócio — **em qualquer papel**.
 *
 * ⚠️ MUDOU EM 10/11/2026. Antes a regra só valia quando um deles CAPTAVA; se
 * entrasse como fechador, o negócio voltava para os 30/10 de tabela. A
 * Tatiane confirmou ao Jonatan que **eles são 20/20 sempre**: os blocos vão
 * para 20% e 20% com eles em qualquer ponta. Foi o que gerou a reclamação —
 * seis negócios dele tinham saído em 30/10 só porque quem captou foi outro.
 *
 * Dividindo a CAPTAÇÃO com alguém, vale a regra da Tatiane de 02/10/2026:
 * ele fica com 10%, cada um dos outros com 5%. Quando ele está só no
 * Fechamento, a captação é dos outros e os 20% se dividem normalmente.
 *
 * Em todos os casos o negócio continua fechando em 54,5% (venda) e 63%
 * (locação) — o que muda de lado, não de tamanho.
 */
function percentuaisDosBlocos(
  tipo: Tipo, captadores: LinhaRateio[], especialNoFechamento = false
) {
  const regra = REGRAS[tipo];
  const comNome = captadores.filter(temDestinatario);
  const especialNaCaptacao = captacaoDiferenciada(comNome.map((l) => l.corretor_id));
  if (!especialNaCaptacao && !especialNoFechamento) {
    return { levantamento: regra.levantamento, fechamento: regra.fechamento };
  }
  // Só reparte 10+5 quando é ELE que está captando em dupla; se ele só fecha,
  // os 20% da captação são dos outros e se dividem como qualquer bloco.
  const levantamento = especialNaCaptacao && comNome.length > 1
    ? 0.10 + 0.05 * (comNome.length - 1)
    : 0.20;
  return {
    levantamento,
    fechamento: regra.fechamento - (levantamento - regra.levantamento),
  };
}

/**
 * A fatia de cada captador: 10% pro de 20%, 5% pros outros, quando dividem.
 *
 * Linha digitada à mão fica como está, igual ao `redistribuir`: a regra do
 * Girotto é o padrão da casa, não uma trava.
 */
function distribuirCaptacao(
  lista: LinhaRateio[], tipo: Tipo, especialNoFechamento = false
): LinhaRateio[] {
  const { levantamento } = percentuaisDosBlocos(tipo, lista, especialNoFechamento);
  const comNome = lista.filter(temDestinatario);
  const especial = captacaoDiferenciada(comNome.map((l) => l.corretor_id));
  if (!especial || comNome.length <= 1) return redistribuir(lista, levantamento);
  return lista.map((l) =>
    !temDestinatario(l)
      ? { ...l, percentual: "", manual: false }
      : l.manual
        ? l
        : { ...l, percentual: captacaoDiferenciada([l.corretor_id]) ? "10" : "5" }
  );
}

// Gêmea de ORIGENS_FECHAMENTO em @/lib/fechamento (que não pode ser
// importado aqui: puxa `fs`). "Composição" = venda em parceria com outra
// imobiliária, pedida pelo Jonatan em 30/09/2026. "Tráfego Pago" entrou no
// lugar de "V4" em 03/11/2026 — ver o comentário de lá.
const ORIGENS = [
  "Cliente de Carteira", "Plantão de Vendas", "Canal Pro", "Indicação",
  "Composição", "Site",
  "Placa", "OLX", "ZAP", "VivaReal", "ImovelWeb", "Fachada da Imobiliária",
  "Tráfego Pago", "Facebook", "Instagram", "Panfletos", "Status/Story",
];
const PAGAMENTOS = ["Financiamento", "A Vista", "Fgts", "Consórcio", "Parcelado"];
const TAXA_COMISSAO_VENDA = 0.06;

/**
 * Fora do componente de propósito: declarado dentro, o React trata como um
 * tipo novo a cada render e remonta os campos a cada tecla — o cursor saía do
 * campo de corretor e o que tinha sido digitado se perdia.
 *
 * Campo com busca em vez de select porque a lista tem ~78 corretores de todas
 * as unidades; num select nativo só dá pra pular pela primeira letra.
 */
function BlocoRateio({
  titulo, ajuda, lista, set, corretores, totalDoBloco, distribuir,
}: {
  titulo: string;
  ajuda?: string;
  lista: LinhaRateio[];
  set: (l: LinhaRateio[]) => void;
  corretores: Corretor[];
  /**
   * Percentual da comissão que este bloco paga no total, a dividir entre as
   * linhas — ou `null` quando o percentual é digitado caso a caso.
   */
  totalDoBloco: number | null;
  /** Divisão própria do bloco; sem ela, divide o total em partes iguais. */
  distribuir?: (lista: LinhaRateio[]) => LinhaRateio[];
}) {
  const repartir = (l: LinhaRateio[]) => (distribuir ? distribuir(l) : redistribuir(l, totalDoBloco));
  // Quanto o bloco está pagando de fato, contra o que a regra manda. Só
  // diverge quando alguém digitou — e é exatamente aí que precisa aparecer.
  const soma = somaDigitada(lista);
  const esperado = totalDoBloco == null ? null : Number((totalDoBloco * 100).toFixed(4));
  // Bloco ainda vazio não está "fora da regra" — está em branco.
  const foraDaRegra =
    esperado != null && lista.some(temDestinatario) && Math.abs(soma - esperado) > 0.001;
  const temDigitado = lista.some((l) => l.manual && temDestinatario(l));

  return (
    <div>
      <label className={labelCls}>
        {titulo}
        {ajuda && <span className="ml-1.5 font-normal text-muted-foreground/70">{ajuda}</span>}
      </label>
      <div className="space-y-1.5">
        {lista.map((linha, i) => {
        // Só vale a pena sugerir quando o nome NÃO casou com ninguém: se
        // casou, a pessoa já está escolhida da lista.
        const parecido =
          PERMITE_NOME_LIVRE_NO_RATEIO && linha.texto.trim() && !linha.corretor_id
            ? nomeParecido(linha.texto, corretores)
            : null;
        return (
        <div key={i}>
          <div className="flex gap-1.5">
            <input
              list="corretores-rateio"
              placeholder="Corretor..."
              value={linha.texto}
              onChange={(e) => {
                const texto = e.target.value;
                const achado = corretores.find((c) => c.nome === texto);
                const copia = [...lista];
                copia[i] = { ...copia[i], texto, corretor_id: achado ? achado.id : "" };
                // Divide o percentual do bloco entre quem já tem nome. Entrar
                // ou sair alguém muda a fatia de todos, não só a da linha nova.
                set(repartir(copia));
              }}
              className={inputCls + (linha.texto && !linha.corretor_id ? " border-amber-400" : "")}
              title={
                linha.texto && !linha.corretor_id
                  ? PERMITE_NOME_LIVRE_NO_RATEIO
                    ? "Não está no Kurole — será gravado como nome digitado. Se a pessoa existe lá, confira a grafia."
                    : "Escolha um nome da lista"
                  : undefined
              }
            />
            {/* A borda âmbar continua aparecendo mesmo com o nome digitado
                valendo: ela deixou de significar "erro" e passou a significar
                "este não veio do Kurole". É o aviso que faz alguém perceber
                que digitou "Fabiana Olivera" quando a Fabiana existe. */}
            {/*
              Nenhum bloco é mais só-de-leitura (03/12/2026).
              Fechamento e Gerência eram travados desde 02/10 porque digitar
              à mão tinha sido a origem da bagunça que a auditoria achou
              (15/15 num fechamento, gerência de locação em 10%). A trava não
              se sustentou: a Maciel montou um time de LANÇAMENTO em
              novembro/2026 para vender os produtos do Sr. Maciel, e ali a
              captação é dele com 0% e quem fecha leva 40%. Com o campo
              travado em 30% não havia como lançar.

              O padrão continua sendo preenchido sozinho — o que mudou é que
              agora dá para sair dele. Quem sai fica marcado: a borda azul na
              linha e, no rodapé do bloco, "soma X% (a regra é Y%)". Campanha
              é exceção conhecida, não erro; o que não pode é passar
              despercebida.
            */}
            <input
              type="number" placeholder="%" min={0} max={100} step="0.01"
              value={linha.percentual}
              onChange={(e) => {
                // Digitou: esta linha passa a mandar e o resto do bloco se
                // acerta em volta dela — 7% num captador deixa 3% no outro.
                const copia = [...lista];
                copia[i] = { ...copia[i], percentual: e.target.value, manual: true };
                set(repartir(copia));
              }}
              className={
                inputCls + " w-20" +
                (linha.manual && temDestinatario(linha) ? " border-blue-400" : "")
              }
            />
            {lista.length > 1 && (
              <button
                type="button"
                onClick={() => set(repartir(lista.filter((_, x) => x !== i)))}
                className="text-muted-foreground hover:text-destructive px-1"
              >
                <Trash2 size={14} />
              </button>
            )}
          </div>
          {parecido && (
            <button
              type="button"
              onClick={() => {
                const achado = corretores.find((c) => c.nome === parecido);
                const copia = [...lista];
                copia[i] = { ...copia[i], texto: parecido, corretor_id: achado ? achado.id : "" };
                set(repartir(copia));
              }}
              className="mt-0.5 text-left text-xs text-amber-700 underline-offset-2 hover:underline"
            >
              parece <strong>{parecido}</strong>, que está no Kurole — usar este
            </button>
          )}
        </div>
        );
        })}
      </div>
      <div className="mt-1.5 flex flex-wrap items-center gap-x-3 gap-y-1">
        <button
          type="button"
          onClick={() => set([...lista, { corretor_id: "", percentual: "", texto: "" }])}
          className="flex items-center gap-1 text-xs text-blue-600 hover:text-blue-700"
        >
          <Plus size={12} /> adicionar
        </button>
        {temDigitado && (
          <button
            type="button"
            onClick={() => set(repartir(limparManual(lista)))}
            className="text-xs text-muted-foreground underline-offset-2 hover:underline"
          >
            voltar ao padrão
          </button>
        )}
        {/* A soma só aparece quando foge da regra: no caso normal ela repete o
            que já está escrito no cabeçalho do bloco. */}
        {foraDaRegra && (
          <span className="text-xs text-amber-700">
            soma <strong className="tabular-nums">{pctTexto(soma / 100)}</strong>
            {" "}(a regra é {pctTexto(esperado! / 100)})
          </span>
        )}
      </div>
    </div>
  );
}

/**
 * Formulário de "novo negócio" do fechamento — mesmos campos da planilha de
 * hoje, só que com seletores em vez de digitação livre. Todos os blocos
 * aceitam mais de uma pessoa (é assim na vida real: já teve negócio com 2
 * pessoas levantando e 2 fechando).
 *
 * Levantamento, Fechamento e Gerência dividem um percentual de tabela entre
 * as linhas. Lançamento não: o diretor de lançamento muda conforme o perfil
 * do produto e o percentual muda com ele, então ali se digita.
 *
 * Exceção enquanto `PERMITE_NOME_LIVRE_NO_RATEIO` estiver ligada: o rateio
 * aceita nome digitado, para os fechamentos antigos cujos corretores já não
 * existem no Kurole. A busca pela referência não muda — ela continua trazendo
 * o captador do cadastro; digitar é só a saída pra quem o Kurole não conhece.
 */
export default function FechamentoForm({
  periodoId,
  tipo,
  unidade,
  corretores,
  gerente,
  onSalvo,
  onCancelar,
}: {
  periodoId: number;
  tipo: Tipo;
  /** Unidade do período — a gerência de locação da Vista Verde é 10%. */
  unidade: string;
  corretores: Corretor[];
  /** Gerente da unidade/vertical — entra sozinho no bloco Gerência. */
  gerente?: Corretor | null;
  onSalvo: () => void;
  onCancelar: () => void;
}) {
  const [dataContrato, setDataContrato] = useState("");
  // Início da vigência — só locação. Não é obrigatório: 30 das locações já
  // lançadas não têm nem número de contrato, que é de onde ele viria.
  const [dataInicio, setDataInicio] = useState("");
  const [ref, setRef] = useState("");
  const [contrato, setContrato] = useState("");
  const [endereco, setEndereco] = useState("");
  const [origem, setOrigem] = useState("");
  const [pagamento, setPagamento] = useState("");
  const [comissao, setComissao] = useState(""); // venda
  const [valorLocacao, setValorLocacao] = useState(""); // locação
  const [observacao, setObservacao] = useState("");
  const [levantamento, setLevantamento] = useState<LinhaRateio[]>([{ corretor_id: "", percentual: "", texto: "" }]);
  const [fechamento, setFechamento] = useState<LinhaRateio[]>([{ corretor_id: "", percentual: "", texto: "" }]);
  const [gerencia, setGerencia] = useState<LinhaRateio[]>([{ corretor_id: "", percentual: "", texto: "" }]);
  // Lançamento: começa VAZIO porque a maioria das vendas não tem lançamento
  // envolvido, e quando tem o diretor muda de produto pra produto — não há um
  // nome nem um percentual que sirvam de padrão.
  const [lancamento, setLancamento] = useState<LinhaRateio[]>([{ corretor_id: "", percentual: "", texto: "" }]);
  const [salvando, setSalvando] = useState(false);
  const [erro, setErro] = useState("");
  const [aviso, setAviso] = useState("");

  const valorCalculado = tipo === "venda" && comissao ? Number(comissao) / TAXA_COMISSAO_VENDA : null;
  const regra = REGRAS[tipo];

  /** Comissão da venda, ou a prestação de serviço da locação — é sobre isso
   *  que todos os percentuais incidem. */
  const pool = tipo === "venda" ? Number(comissao || 0) : Number(valorLocacao || 0);

  /*
   * Com o Zulietti no Lançamento, a Gerência cai de 10% para 5% — os outros
   * 5% são dele. Ver `percentualGerencia` em @/lib/comissao.
   */
  const temZulietti = lancamento.some((l) => Number(l.corretor_id) === ID_ZULIETTI);
  const pctGerencia = percentualGerencia(tipo, temZulietti, unidade);

  /*
   * Mauro, Girotto e Dimas trabalham em 20/20 — captando OU fechando. Por
   * isso as duas pontas entram na conta. Ver `percentuaisCaptacao` em
   * @/lib/comissao.
   */
  const especialNoFechamento = captacaoDiferenciada(fechamento.map((l) => l.corretor_id));
  const temCaptador20 =
    captacaoDiferenciada(levantamento.map((l) => l.corretor_id)) || especialNoFechamento;
  const pctBloco = percentuaisDosBlocos(tipo, levantamento, especialNoFechamento);

  // O gerente da unidade entra sozinho com o percentual da casa. Só enquanto a
  // adm não mexeu: se ela trocou o nome ou o percentual, o que ela fez manda.
  useEffect(() => {
    if (!gerente) return;
    setGerencia((atual) =>
      atual.length === 1 && !atual[0].corretor_id && !atual[0].texto
        ? [{ corretor_id: gerente.id, texto: gerente.nome, percentual: String(pctGerencia * 100) }]
        : atual
    );
  }, [gerente, pctGerencia]);

  /*
   * Entrou (ou saiu) o Zulietti depois que a Gerência já estava preenchida:
   * troca 10 por 5, e 5 por 10 se ele for removido. Só mexe no valor que a
   * regra tinha posto — percentual digitado à mão pela adm fica como está, que
   * é a mesma convenção do efeito acima.
   *
   * O percentual dele também é preenchido aqui: o bloco Lançamento é de
   * digitação livre, e sem isto a adm escolheria o nome e deixaria o campo
   * vazio, que é recusado na hora de salvar.
   */
  /*
   * Mesma ideia do Zulietti, para o captador de 20%: entrou ou saiu depois dos
   * blocos preenchidos, troca 10/30 por 20/20 e vice-versa. Só mexe no valor
   * que a regra tinha posto.
   */
  /*
   * O Fechamento acompanha a captação: entrou o captador de 20%, ele desce;
   * entrou um segundo captador, ele sobe de volta para 25%. Só mexe no valor
   * que a REGRA tinha posto — por isso o ref guarda o último valor aplicado,
   * e um número digitado à mão pela adm não é sobrescrito.
   */
  const fechDaRegra = useRef<string | null>(null);
  useEffect(() => {
    setLevantamento((atual) => distribuirCaptacao(atual, tipo, especialNoFechamento));
    /*
     * O ref é atualizado FORA do setState de propósito: em desenvolvimento o
     * React chama o atualizador duas vezes, e na segunda ele já veria o valor
     * novo no ref — a troca não acontecia e o Fechamento ficava preso em 30%.
     */
    const quantos = fechamento.filter(temDestinatario).length || 1;
    const agora = String(Number(((pctBloco.fechamento / quantos) * 100).toFixed(4)));
    const daRegra =
      fechDaRegra.current ?? String(Number(((REGRAS[tipo].fechamento / quantos) * 100).toFixed(4)));
    fechDaRegra.current = agora;
    setFechamento((atual) =>
      atual.map((l) =>
        temDestinatario(l) && (l.percentual === daRegra || l.percentual === "")
          ? { ...l, percentual: agora }
          : l
      )
    );
    // `fechamento` entra só pela leitura do tamanho; incluí-lo nas deps faria
    // o efeito rodar a cada tecla no bloco.
  }, [tipo, pctBloco.fechamento, especialNoFechamento]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    const agora = String(percentualGerencia(tipo, temZulietti, unidade) * 100);
    const antes = String(percentualGerencia(tipo, !temZulietti, unidade) * 100);
    setGerencia((atual) => atual.map((l) => (l.percentual === antes ? { ...l, percentual: agora } : l)));
    if (temZulietti) {
      setLancamento((atual) =>
        atual.map((l) =>
          Number(l.corretor_id) === ID_ZULIETTI && l.percentual.trim() === ""
            ? { ...l, percentual: agora }
            : l
        )
      );
    }
  }, [temZulietti, tipo, unidade]);

  const mostraLancamento = temBlocoLancamento(tipo);

  const linhasParaResumo = [
    ...levantamento.map((l) => ({ papel: "levantamento", percentual: pctNum(l.percentual) })),
    ...fechamento.map((l) => ({ papel: "fechamento", percentual: pctNum(l.percentual) })),
    ...gerencia.map((l) => ({ papel: "gerencia", percentual: pctNum(l.percentual) })),
    ...lancamento.map((l) => ({ papel: "lancamento", percentual: pctNum(l.percentual) })),
    ...regra.rubricas.map((r) => ({ papel: r.papel, percentual: r.percentual })),
  ];
  const resumo = resumoRateio(pool, linhasParaResumo);

  /**
   * O que a BUSCA escreveu da última vez, campo a campo (05/10/2026).
   *
   * Existe por causa de um negócio real: a adm digitou "44" no campo do
   * contrato, saiu do campo, e a busca preencheu tudo com o contrato 44 — um
   * aluguel de 2022, outro imóvel, outro valor. Ela voltou e completou para
   * "4442"; a busca rodou de novo, achou o contrato certo e **não corrigiu
   * nada**, porque a regra era "só preenche o que está vazio" e os campos já
   * tinham o lixo da busca anterior. O negócio foi gravado com o número de um
   * contrato e os dados de outro.
   *
   * Com este registro a regra fica mais precisa: uma busca nova sobrescreve o
   * que uma busca ANTERIOR pôs, e continua sem encostar no que a adm digitou.
   */
  const daBusca = useRef<Record<string, string>>({});

  /** Grava o valor da busca se o campo está vazio ou tem o valor da busca anterior. */
  function porBusca(chave: string, atual: string, novo: string, set: (v: string) => void): boolean {
    if (!novo) return false;
    if (atual.trim() !== "" && atual !== daBusca.current[chave]) return false;
    const corrigiu = atual.trim() !== "" && atual !== novo;
    daBusca.current[chave] = novo;
    set(novo);
    return corrigiu;
  }

  /**
   * Mesma ideia para os blocos de rateio, comparando só QUEM está no bloco.
   *
   * O percentual fica de fora de propósito: ele é das regras da casa, que o
   * reescrevem sozinhas depois da busca — entrou um captador de 20%, o
   * Fechamento cai para 20%. Guardando o percentual na marca, essa reescrita
   * fazia o bloco parecer "mexido pela adm" e a busca seguinte desistia de
   * corrigi-lo. Foi o que aconteceu no teste: o Fechamento ficou com o
   * comissionado do contrato errado.
   */
  const marcaDoBloco = (lista: LinhaRateio[]) =>
    JSON.stringify(lista.map((l) => [l.corretor_id, l.texto.trim()]));

  function porBuscaRateio(
    chave: string, atual: LinhaRateio[], novo: LinhaRateio[], set: (l: LinhaRateio[]) => void
  ): boolean {
    const vazio = atual.every((l) => !l.corretor_id && !l.texto.trim());
    // A adm mexeu no bloco: o que ela fez manda.
    if (!vazio && marcaDoBloco(atual) !== daBusca.current[chave]) return false;
    daBusca.current[chave] = marcaDoBloco(novo);
    // Mesmas pessoas da busca anterior: reescrever só apagaria uma divisão de
    // percentual feita à mão, sem corrigir nada.
    if (!vazio && marcaDoBloco(atual) === marcaDoBloco(novo)) return false;
    set(novo);
    return !vazio;
  }

  /**
   * A referência é a chave do imóvel no Kurole, então dá pra puxar endereço e
   * captador em vez de digitar de novo — menos trabalho e menos erro de
   * digitação. Não encosta no que a pessoa escreveu — só no que está vazio ou
   * no que uma busca anterior preencheu (ver `daBusca`).
   */
  async function buscarImovel() {
    if (!ref.trim()) return;
    setAviso("");
    try {
      const r = await fetch(`/api/fechamento/imovel?ref=${encodeURIComponent(ref)}&tipo=${tipo}`);
      if (r.status === 404) {
        setAviso(`Nenhum imóvel com a referência ${ref} — confira o número ou preencha na mão.`);
        return;
      }
      if (!r.ok) return;
      const dados = await r.json();
      aplicarDadosDoImovel(dados);
    } catch {
      // Busca é conveniência: falhou, a pessoa preenche na mão.
    }
  }

  /**
   * Preenche endereço e Levantamento com o que veio do Kurole. Serve às DUAS
   * buscas — pela referência e pelo número do contrato — porque o que se faz
   * com o resultado é idêntico; só a chave de entrada muda.
   */
  function aplicarDadosDoImovel(dados: {
    endereco?: string | null;
    captadores?: { corretor_id: number; nome: string; percentual: number | null }[];
    captadores_fora?: number;
  }): boolean {
      let corrigiu = false;
      if (dados.endereco) {
        corrigiu = porBusca("endereco", endereco, dados.endereco, setEndereco) || corrigiu;
      }

      // Nome DIGITADO também conta como preenchido: olhando só corretor_id,
      // ele parecia campo vazio e a busca sobrescrevia o que a pessoa acabou
      // de escrever — o contrário da regra "o que ela escreveu manda".
      if (dados.captadores?.length) {
        // A Maciel paga 10% da comissão pela captação INTEIRA. O percentual
        // que vem do Kurole é a divisão entre os captadores (0,5 e 0,5 quando
        // são dois), não a fatia da comissão — então ele multiplica os 10%,
        // dando 5% pra cada. Antes o número do Kurole entrava cru e virava
        // "50% da comissão" pra cada captador.
        const n = dados.captadores.length;
        const novo = dados.captadores.map(
          (c: { corretor_id: number; nome: string; percentual: number | null }) => {
            // O Kurole grava o rateio do captador em 0–100 ("50" para meio a
            // meio, "100" para captador único), não em fração. Tratando como
            // fração, um captador sozinho virava 1000% da comissão.
            const fatia = c.percentual != null && c.percentual > 0 ? c.percentual / 100 : 1 / n;
            return {
              corretor_id: c.corretor_id,
              texto: c.nome,
              percentual: String(Number((regra.levantamento * fatia * 100).toFixed(4))),
              // Divisão desigual vinda do cadastro (70/30, 75/25) entra como
              // digitada, senão a primeira mexida no bloco a devolveria para
              // meio a meio e a captação cadastrada se perderia calada.
              manual: Math.abs(fatia - 1 / n) > 0.0001,
            };
          }
        );
        corrigiu = porBuscaRateio("levantamento", levantamento, novo, setLevantamento) || corrigiu;
      }
      if ((dados.captadores_fora ?? 0) > 0 && !dados.captadores?.length) {
        setAviso("O captador deste imóvel não está na lista de rateio — escolha na mão.");
      }
      return corrigiu;
  }

  /**
   * Busca pelo NÚMERO DO CONTRATO (pedido da Suzana em 28/09/2026): ela digita
   * o CT e vêm a referência, o endereço e o captador.
   *
   * O número sozinho é ambíguo — venda e locação têm sequências separadas e o
   * mesmo número existe nas duas. Aqui não há dúvida porque o fechamento é
   * sempre de uma vertical, e o `tipo` do período entra na busca.
   */
  async function buscarPorContrato() {
    if (!contrato.trim()) return;
    setAviso("");
    try {
      const r = await fetch(
        `/api/fechamento/contrato?numero=${encodeURIComponent(contrato)}&tipo=${tipo}`
      );
      if (r.status === 404) {
        setAviso(`Contrato ${contrato} não encontrado em ${tipo === "venda" ? "vendas" : "locação"} — confira o número.`);
        return;
      }
      if (!r.ok) return;
      const dados = await r.json();
      // `corrigiu` acumula se a busca trocou algo que uma busca ANTERIOR tinha
      // posto — é o que vira aviso no fim, pra correção não acontecer calada.
      let corrigiu = false;
      // A referência vem junto: é a chave do imóvel, e a adm digitaria de novo.
      if (dados.ref) corrigiu = porBusca("ref", ref, dados.ref, setRef) || corrigiu;
      corrigiu = aplicarDadosDoImovel(dados) || corrigiu;

      /*
       * As duas datas do contrato. A ASSINATURA é a que define a competência
       * — "a locação vale pro mês que o contrato foi assinado, ou seja toda
       * documentação foi recolhida e a negociação foi concluída" (05/10/2026).
       *
       * O INÍCIO entra ao lado, só em locação, porque ali as duas divergem com
       * frequência: 62% dos contratos de locação do Kurole começam em dia
       * diferente do da assinatura, e às vezes no mês seguinte. Não muda o mês
       * do fechamento; serve pra adm saber de que contrato se trata.
       */
      if (dados.data_assinatura) {
        const d = String(dados.data_assinatura).slice(0, 10);
        corrigiu = porBusca("data_contrato", dataContrato, d, setDataContrato) || corrigiu;
      }
      if (tipo === "locacao" && dados.data_inicio) {
        const d = String(dados.data_inicio).slice(0, 10);
        corrigiu = porBusca("data_inicio", dataInicio, d, setDataInicio) || corrigiu;
      }

      /*
       * O que a imobiliária recebe — e o campo MUDA com a vertical:
       *
       * - venda: a Comissão é `taxa_valor` (valor × taxa). O contrato 239 traz
       *   26.100,00, exatamente o que a adm digitou na ref 2949.
       * - locação: a Prestação de Serviço é a TAXA DE LOCAÇÃO, que é o próprio
       *   `valor` da conversão. NÃO é `taxa_valor`, que ali é a taxa
       *   ADMINISTRATIVA, cobrada todo mês.
       *
       * A Suzana pegou isso no CT 4324 (28/09): o BI trouxe R$ 400 (10% de
       * administração) quando o certo era R$ 4.000 de taxa de locação. Conferido
       * contra três lançamentos manuais — refs 61956, 60444 e 56880 — e nos três
       * o que a adm digitou é o `valor`, nunca a taxa.
       *
       * É a mesma regra que o resto do fechamento já usa para saber o que a
       * imobiliária recebe: venda olha a comissão, locação olha o valor.
       */
      if (tipo === "venda" && dados.comissao_valor > 0) {
        corrigiu = porBusca("comissao", comissao, String(dados.comissao_valor), setComissao) || corrigiu;
      }
      if (tipo === "locacao" && dados.valor > 0) {
        corrigiu = porBusca("valor", valorLocacao, String(dados.valor), setValorLocacao) || corrigiu;
      }

      /*
       * Quem fechou. O Kurole diz a PESSOA certa — conferido contra o que as
       * adms já tinham digitado à mão — mas o percentual de lá é a divisão
       * entre eles (100% para um só), não a fatia da comissão. Então o nome
       * vem de lá e o percentual sai da regra da casa, igual ao Levantamento.
       */
      if (dados.comissionados?.length) {
        const n = dados.comissionados.length;
        const novo = dados.comissionados.map(
          (c: { corretor_id: number; nome: string; percentual: number | null }) => {
            const fatia = c.percentual != null && c.percentual > 0 ? c.percentual / 100 : 1 / n;
            return {
              corretor_id: c.corretor_id,
              texto: c.nome,
              percentual: String(Number((regra.fechamento * fatia * 100).toFixed(4))),
            };
          }
        );
        corrigiu = porBuscaRateio("fechamento", fechamento, novo, setFechamento) || corrigiu;
      }

      /*
       * Correção silenciosa é pior do que erro visível: se a busca trocou o
       * que outra busca tinha posto, a adm precisa saber — foi digitando "44"
       * e depois "4442" que um negócio saiu com o número de um contrato e os
       * dados de outro.
       */
      if (corrigiu) {
        setAviso(`Os campos foram atualizados com os dados do contrato ${contrato.trim()}.`);
      }
    } catch {
      // Busca é conveniência: falhou, a pessoa preenche na mão.
    }
  }

  async function salvar() {
    setErro("");
    // Linha vale se aponta pra um corretor da lista ou — enquanto a carga
    // retroativa estiver acontecendo — se tem um nome digitado. Antes, nome
    // fora da lista era DESCARTADO em silêncio aqui: o negócio salvava sem
    // aquele destinatário e ninguém era avisado.
    const usavel = (l: LinhaRateio) =>
      Boolean(l.corretor_id) || (PERMITE_NOME_LIVRE_NO_RATEIO && l.texto.trim() !== "");
    const doLancamento = mostraLancamento ? lancamento.filter(usavel) : [];
    const rateio = [
      ...levantamento.filter(usavel).map((l) => ({ ...l, papel: "levantamento" as const })),
      ...fechamento.filter(usavel).map((l) => ({ ...l, papel: "fechamento" as const })),
      ...gerencia.filter(usavel).map((l) => ({ ...l, papel: "gerencia" as const })),
      ...doLancamento.map((l) => ({ ...l, papel: "lancamento" as const })),
    ];
    /*
     * Nome escrito que não casou com ninguém da lista (30/09/2026, junto com
     * o desligamento da digitação livre). Sem este aviso a linha era
     * DESCARTADA em silêncio e o erro que aparecia era "falta o Fechamento" —
     * com o nome da pessoa ali na tela, o que faz a adm reescrever o mesmo
     * nome achando que esqueceu de preencher.
     */
    if (!PERMITE_NOME_LIVRE_NO_RATEIO) {
      const soltos = [...levantamento, ...fechamento, ...gerencia, ...lancamento]
        .filter((l) => !l.corretor_id && l.texto.trim() !== "")
        .map((l) => l.texto.trim());
      if (soltos.length > 0) {
        setErro(
          `${soltos.join(", ")} — escolha o nome da lista. Se a pessoa não aparece, é porque está inativa no Kurole.`
        );
        return;
      }
    }

    // Em Lançamento o percentual é digitado, e digitado é esquecido: sem esta
    // trava o nome seria gravado com percentual nulo, apareceria como "—" nas
    // comissões e a pessoa simplesmente não receberia — sem erro nenhum.
    if (doLancamento.some((l) => l.percentual.trim() === "")) {
      setErro("Informe o percentual de cada pessoa em Lançamento — ele não tem valor padrão.");
      return;
    }
    if (rateio.length === 0) {
      setErro(
        PERMITE_NOME_LIVRE_NO_RATEIO
          ? "Informe pelo menos um corretor (Levantamento ou Fechamento) — da lista ou digitando o nome."
          : "Informe pelo menos um corretor (Levantamento ou Fechamento)."
      );
      return;
    }

    const valor = tipo === "venda" ? valorCalculado : (valorLocacao ? Number(valorLocacao) : null);

    // Campo em branco não dava erro em lugar nenhum: sumia do relatório e da
    // conferência com a planilha da diretoria. A mesma checagem roda na API,
    // que é quem de fato tranca.
    const faltam = camposFaltando(
      {
        data_contrato: dataContrato,
        data_inicio: tipo === "locacao" ? dataInicio : null,
        ref, endereco, origem, valor,
        comissao: comissao ? Number(comissao) : null,
        pagamento, rateio,
      },
      tipo
    );
    if (faltam.length > 0) {
      setErro(erroCamposFaltando(faltam));
      return;
    }

    setSalvando(true);
    try {
      const r = await fetch("/api/fechamento/negocios", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          periodo_id: periodoId,
          data_contrato: dataContrato || null,
          data_inicio: tipo === "locacao" ? (dataInicio || null) : null,
          ref: ref || null,
          contrato: contrato || null,
          endereco: endereco || null,
          origem: origem || null,
          valor,
          comissao: tipo === "venda" && comissao ? Number(comissao) : null,
          pagamento: tipo === "venda" ? (pagamento || null) : null,
          observacao: observacao || null,
          rateio: [
            ...rateio.map((l) => ({
              corretor_id: l.corretor_id || null,
              // Só vai nome digitado quando não houve casamento com a lista —
              // corretor do Kurole é sempre preferível, porque liga a comissão
              // a um cadastro de verdade.
              nome_livre: l.corretor_id ? null : l.texto.trim(),
              papel: l.papel,
              percentual: l.percentual ? Number(l.percentual) / 100 : null,
            })),
            // Rubricas não têm pessoa: o destinatário é o próprio rótulo, e
            // entram em todo negócio.
            ...regra.rubricas.map((r) => ({
              corretor_id: null,
              nome_livre: r.rotulo,
              papel: r.papel,
              percentual: r.percentual,
            })),
          ],
        }),
      });
      if (!r.ok) {
        const body = await r.json().catch(() => ({}));
        throw new Error(body.error || "Erro ao salvar");
      }
      onSalvo();
    } catch (e) {
      setErro(e instanceof Error ? e.message : "Erro ao salvar");
    } finally {
      setSalvando(false);
    }
  }

  return (
    <div className="rounded-xl border border-gray-200 bg-white p-4">
      <datalist id="corretores-rateio">
        {corretores.map((c) => <option key={c.id} value={c.nome} />)}
      </datalist>
      <div className="mb-3 flex items-center justify-between">
        <h4 className="text-sm font-semibold text-gray-700">Novo negócio</h4>
        <button onClick={onCancelar} className="text-muted-foreground hover:text-foreground">
          <X size={16} />
        </button>
      </div>

      <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
        <div>
          {/* Em locação vale a pena nomear: é a assinatura que manda no mês,
              e o campo ao lado é outra data do mesmo contrato. */}
          <label className={labelCls}>{tipo === "locacao" ? "Assinatura" : "Data Contrato"}</label>
          <input type="date" value={dataContrato} onChange={(e) => setDataContrato(e.target.value)} className={inputCls} />
        </div>
        {tipo === "locacao" && (
          <div>
            <label className={labelCls}>
              Início da locação
              <span className="ml-1.5 font-normal text-muted-foreground/70">não muda o mês</span>
            </label>
            <input type="date" value={dataInicio} onChange={(e) => setDataInicio(e.target.value)} className={inputCls} />
          </div>
        )}
        <div>
          <label className={labelCls}>Ref</label>
          <input
            value={ref}
            onChange={(e) => setRef(e.target.value)}
            onBlur={buscarImovel}
            placeholder="ex: 58298"
            className={inputCls}
          />
        </div>
        <div>
          <label className={labelCls}>Contrato</label>
          <input
            value={contrato}
            onChange={(e) => setContrato(e.target.value)}
            onBlur={buscarPorContrato}
            placeholder="nº do CT"
            className={inputCls}
          />
        </div>
        <div>
          <label className={labelCls}>Origem</label>
          <select value={origem} onChange={(e) => setOrigem(e.target.value)} className={inputCls}>
            <option value="">Selecione...</option>
            {ORIGENS.map((o) => <option key={o} value={o}>{o}</option>)}
            {/* Origem que saiu da lista mas ficou gravada em negócio antigo
                (o caso do "V4", aposentado em 03/11/2026). Sem esta opção o
                select abre VAZIO ao editar esse negócio, e quem fosse
                corrigir outro campo apagaria a origem sem perceber. */}
            {origem && !ORIGENS.includes(origem) && (
              <option value={origem}>{origem} (origem antiga)</option>
            )}
          </select>
        </div>
        <div className="col-span-2 md:col-span-2">
          <label className={labelCls}>Endereço</label>
          <input value={endereco} onChange={(e) => setEndereco(e.target.value)} className={inputCls} />
        </div>

        {tipo === "venda" ? (
          <>
            <div>
              <label className={labelCls}>Comissão (R$)</label>
              <input type="number" step="0.01" value={comissao} onChange={(e) => setComissao(e.target.value)} className={inputCls} />
              {valorCalculado !== null && (
                <p className="mt-1 text-[11px] text-muted-foreground">Valor da venda: {fmtMoney(valorCalculado)} (÷6%)</p>
              )}
            </div>
            <div>
              <label className={labelCls}>Pagamento</label>
              <select value={pagamento} onChange={(e) => setPagamento(e.target.value)} className={inputCls}>
                <option value="">Selecione...</option>
                {PAGAMENTOS.map((p) => <option key={p} value={p}>{p}</option>)}
              </select>
            </div>
          </>
        ) : (
          <div>
            <label className={labelCls}>Valor da Prestação de Serviço (R$)</label>
            <input type="number" step="0.01" value={valorLocacao} onChange={(e) => setValorLocacao(e.target.value)} className={inputCls} />
          </div>
        )}
      </div>

      <div className={
        "mt-4 grid grid-cols-1 gap-4 md:grid-cols-2 " +
        (mostraLancamento ? "xl:grid-cols-4" : "xl:grid-cols-3")
      }>
        {/* Todos os blocos de percentual de tabela aceitam digitação desde
            03/12/2026 — ver o comentário no campo de %. A divisão da captação
            sempre aceitou, porque ela se reparte em proporções que a regra
            não prevê: há quem prefira dividir a captação em vez da venda.
            Ver `redistribuir`. */}
        <BlocoRateio
          titulo="Levantamento"
          ajuda={temCaptador20
            ? `${pctTexto(pctBloco.levantamento)} no total — captação de 20%, tirada do Fechamento`
            : `${pctTexto(pctBloco.levantamento)} no total, dá pra dividir`}
          lista={levantamento} set={setLevantamento} corretores={corretores}
          totalDoBloco={pctBloco.levantamento}
          distribuir={(l) => distribuirCaptacao(l, tipo, especialNoFechamento)}
        />
        <BlocoRateio
          titulo="Fechamento" ajuda={pctTexto(pctBloco.fechamento)}
          lista={fechamento} set={setFechamento} corretores={corretores}
          totalDoBloco={pctBloco.fechamento}
        />
        <BlocoRateio
          titulo="Gerência"
          ajuda={temZulietti ? `${pctTexto(pctGerencia)} — 5% vão pro Zulietti` : pctTexto(pctGerencia)}
          lista={gerencia} set={setGerencia} corretores={corretores}
          totalDoBloco={pctGerencia}
        />
        {/* Lançamento é o único bloco de percentual MANUAL: o diretor de
            lançamento muda conforme o perfil do produto, e o percentual muda
            com ele. Por isso não há sugestão nem divisão automática. */}
        {mostraLancamento && (
          <BlocoRateio
            titulo="Lançamento" ajuda="% manual"
            lista={lancamento} set={setLancamento} corretores={corretores}
            totalDoBloco={null}
          />
        )}
      </div>

      {/* Rubricas: destinação sem pessoa, presente em todo negócio — aqui só
          como informação, porque não há nada a escolher. */}
      <div className="mt-4 rounded-lg border border-gray-200 bg-gray-50 p-3">
        <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
          <span className={labelCls + " mb-0"}>Destinações fixas</span>
          {regra.rubricas.map((r) => (
            <span key={r.papel} className="text-xs text-gray-600">
              {r.rotulo} <strong className="tabular-nums">{pctTexto(r.percentual)}</strong>
            </span>
          ))}
        </div>
      </div>

      {/*
        O resultado enquanto se digita. Passou a aparecer SEM depender da
        comissão estar preenchida (03/12/2026): com os percentuais liberados,
        a conferência da soma virou a principal rede de proteção, e quem lança
        costuma montar o rateio antes de digitar o valor.
        Sem comissão, mostra só os percentuais — não há dinheiro a calcular.

        Os três estados são diferentes de propósito:
        - acima de 100%: VERMELHO. É erro — não há comissão que chegue.
        - exatamente 100%: a imobiliária não fica com nada. Raro, e sempre
          vale um segundo olhar, então aparece em âmbar.
        - abaixo de 100%: NORMAL, e por isso em cinza. Com as regras cheias,
          venda distribui 54,5% e locação 63%; o Lançamento de novembro saiu
          com 40%. O resto é o que fica com a casa, e isso já está escrito ao
          lado — transformar em alerta faria todo negócio parecer defeituoso.
      */}
      {(pool > 0 || resumo.percentualDistribuido > 0) && (
        <div className={
          "mt-3 flex flex-wrap items-center justify-between gap-2 rounded-lg border px-3 py-2 text-xs " +
          (resumo.estourou
            ? "border-red-300 bg-red-50 text-red-800"
            : resumo.percentualDistribuido >= 0.9999999
              ? "border-amber-300 bg-amber-50 text-amber-900"
              : "border-gray-200 bg-white text-gray-600")
        }>
          <span>
            Distribuído <strong className="tabular-nums">{pctTexto(resumo.percentualDistribuido)}</strong>
            {pool > 0 && <>{" — "}{fmtMoney(resumo.valorDistribuido)}</>}
          </span>
          <span>
            Fica com a imobiliária{" "}
            <strong className="tabular-nums">{pctTexto(resumo.percentualImobiliaria)}</strong>
            {pool > 0 && <>{" — "}{fmtMoney(resumo.valorImobiliaria)}</>}
          </span>
          {resumo.estourou && (
            <span className="font-medium">
              O rateio passou de 100% da comissão — confira os percentuais.
            </span>
          )}
          {!resumo.estourou && resumo.percentualDistribuido >= 0.9999999 && (
            <span className="font-medium">
              O rateio leva 100% da comissão: não sobra nada para a imobiliária.
            </span>
          )}
        </div>
      )}

      <div className="mt-3">
        <label className={labelCls}>Observação</label>
        <input value={observacao} onChange={(e) => setObservacao(e.target.value)} className={inputCls} />
      </div>

      {aviso && <p className="mt-3 text-xs text-amber-700">{aviso}</p>}
      {erro && <p className="mt-3 text-xs text-red-600">{erro}</p>}

      <div className="mt-4 flex justify-end gap-2">
        <button onClick={onCancelar} className="rounded-md border border-gray-200 px-3 py-1.5 text-sm text-gray-600 hover:bg-gray-50">
          Cancelar
        </button>
        <button
          onClick={salvar}
          disabled={salvando}
          className="rounded-md bg-blue-600 px-3 py-1.5 text-sm font-medium text-white hover:bg-blue-700 disabled:opacity-60"
        >
          {salvando ? "Salvando..." : "Salvar negócio"}
        </button>
      </div>
    </div>
  );
}
