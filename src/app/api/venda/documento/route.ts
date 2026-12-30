import { NextRequest, NextResponse } from "next/server";
import { put, del } from "@vercel/blob";
import { getDb } from "@/lib/db";
import { corretoresParaRateio } from "@/lib/fechamento";
import {
  extrairDocumento, extrairMatricula, type CamposPessoa, type Uso,
} from "@/lib/extrair-documento";

/** Dias que um documento sem card sobrevive antes da faxina. */
const DIAS_DE_RASCUNHO = 3;

/**
 * A matrícula tem leitura própria (30/12/2026): não tem "titular", tem um
 * histórico de atos, e o que o corretor quer de lá é quem é o DONO — para
 * preencher o bloco do vendedor. O rótulo é o mesmo nas duas listas da
 * tela (bloco da pessoa e bloco do negócio); vale de onde vier.
 */
const ROTULO_MATRICULA = "Matrícula do imóvel";

/**
 * Documentos que o corretor manda junto da solicitação de contrato
 * (29/12/2026, pedido do Jonatan). Serve /venda e /locacao.
 *
 * ⚠️ ROTA PÚBLICA, como a irmã dela em `/api/venda` — corretor não tem login
 * no BI. Aceitar ARQUIVO sem sessão é a parte arriscada do formulário, então
 * aqui mora o cinto de segurança:
 *
 * - Só grava para corretor ATIVO e presente na lista curada do fechamento,
 *   o mesmo crivo do card. Na tela, a seção de documentos só aparece depois
 *   de o corretor escolher o próprio nome.
 * - Só imagem e PDF, no máximo 8 MB por arquivo (a tela ainda encolhe a foto
 *   antes de subir, para uns 300 KB).
 * - No máximo 30 arquivos por envio e 80 por corretor por hora. Sem isso,
 *   uma rota pública de upload é hospedagem de graça para quem achar a URL.
 * - O arquivo vai para um Blob PRIVADO. Nada aqui devolve URL pública: para
 *   ver, só por `/api/contratos/documento/[id]`, que exige sessão.
 *
 * O corretor manda os documentos ANTES de o card existir — ele precisa que
 * a leitura preencha os campos. Por isso cada formulário sorteia um
 * `envio_id` no celular, os arquivos nascem presos a ele, e o POST de
 * `/api/venda` adota as linhas daquele envio ao criar o card.
 *
 * A resposta traz, junto, os campos LIDOS do documento — a razão de o
 * Jonatan ter pedido isto. São sugestão: a tela só preenche o que está em
 * branco, e o corretor confere antes de enviar. Se a leitura falhar, o
 * arquivo fica guardado do mesmo jeito e ele digita à mão, como antes.
 */

const MAX_BYTES = 8 * 1024 * 1024;
const MAX_POR_ENVIO = 30;
const MAX_POR_CORRETOR_HORA = 80;

const TIPOS_OK = /^(image\/(jpeg|png|webp|heic|heif)|application\/pdf)$/i;

const LADOS = new Set(["vendedor", "comprador", "negocio"]);

/** Sorteado no celular: hex e hífen, nada mais — vira caminho no Blob. */
const ENVIO_OK = /^[a-f0-9-]{16,40}$/i;

const texto = (v: unknown, max = 120) => String(v ?? "").trim().slice(0, max);

/**
 * Nome de arquivo nunca entra cru num caminho: vem do aparelho do corretor e
 * pode trazer barra, acento ou ".." — o suficiente para escrever fora da
 * pasta do envio.
 */
function nomeSeguro(nome: string): string {
  const limpo = nome
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-zA-Z0-9._-]/g, "-")
    .replace(/-+/g, "-")
    .slice(-60);
  return limpo || "documento";
}

async function corretorValido(sql: ReturnType<typeof getDb>, id: number) {
  if (!id) return null;
  const [c] = (await sql`
    SELECT id, COALESCE(NULLIF(TRIM(nome_comercial), ''), NULLIF(TRIM(nome), '')) AS nome
    FROM corretores WHERE id = ${id} AND ativo = 1
  `) as { id: number; nome: string | null }[];
  if (!c) return null;
  const curados = await corretoresParaRateio(sql);
  return curados.some((x) => x.id === c.id) ? c : null;
}

export async function POST(req: NextRequest) {
  let form: FormData;
  try {
    form = await req.formData();
  } catch {
    return NextResponse.json({ error: "envio inválido" }, { status: 400 });
  }

  const envioId = texto(form.get("envio_id"), 40);
  if (!ENVIO_OK.test(envioId)) {
    return NextResponse.json({ error: "envio inválido" }, { status: 400 });
  }

  const sql = getDb();
  const corretor = await corretorValido(sql, Number(form.get("corretor_id")) || 0);
  if (!corretor) {
    return NextResponse.json(
      { error: "Escolha seu nome na lista de corretores antes de mandar documentos." },
      { status: 400 }
    );
  }

  const arquivo = form.get("arquivo");
  if (!(arquivo instanceof File) || !arquivo.size) {
    return NextResponse.json({ error: "Nenhum arquivo chegou." }, { status: 400 });
  }
  if (arquivo.size > MAX_BYTES) {
    return NextResponse.json(
      { error: "Arquivo grande demais (máximo 8 MB). Tire a foto de novo com menos qualidade." },
      { status: 400 }
    );
  }
  if (!TIPOS_OK.test(arquivo.type)) {
    return NextResponse.json(
      { error: "Mande foto (JPG, PNG) ou PDF." },
      { status: 400 }
    );
  }

  const [{ n: noEnvio }] = (await sql`
    SELECT count(*)::int AS n FROM contrato_documentos WHERE envio_id = ${envioId}
  `) as { n: number }[];
  if (noEnvio >= MAX_POR_ENVIO) {
    return NextResponse.json(
      { error: "Chegou ao limite de documentos deste envio." },
      { status: 429 }
    );
  }

  const [{ n: naHora }] = (await sql`
    SELECT count(*)::int AS n FROM contrato_documentos
    WHERE corretor_id = ${corretor.id} AND criado_em > NOW() - INTERVAL '1 hour'
  `) as { n: number }[];
  if (naHora >= MAX_POR_CORRETOR_HORA) {
    return NextResponse.json(
      { error: "Muitos envios seguidos. Tente de novo daqui a pouco." },
      { status: 429 }
    );
  }

  const lado = texto(form.get("lado"), 12);
  const pessoaBruta = Number(form.get("pessoa"));
  const pessoa = Number.isInteger(pessoaBruta) && pessoaBruta > 0 && pessoaBruta < 100
    ? pessoaBruta
    : null;

  const nome = nomeSeguro(arquivo.name || "documento");
  const pathname = `solicitacoes/${envioId}/${Date.now()}-${nome}`;

  let enviado;
  try {
    enviado = await put(pathname, arquivo, {
      access: "private",
      addRandomSuffix: false,
      contentType: arquivo.type,
    });
  } catch (e) {
    console.error("documento: falha ao gravar no blob", e);
    return NextResponse.json(
      { error: "Não deu para guardar o arquivo agora. Tente de novo." },
      { status: 502 }
    );
  }

  /*
   * Lê o documento com o arquivo que JÁ está guardado. A ordem importa: se
   * a leitura cair, o papel não se perde.
   */
  const rotulo = texto(form.get("rotulo"), 40);
  let campos: CamposPessoa = {};
  let proprietarios: CamposPessoa[] = [];
  let onus: string[] = [];
  let ato: string | undefined;
  let avisoLeitura: string | undefined;
  let uso: Uso | undefined;
  if (rotulo === ROTULO_MATRICULA) {
    const leitura = await extrairMatricula(await arquivo.arrayBuffer(), arquivo.type);
    proprietarios = leitura.proprietarios;
    onus = leitura.onus;
    ato = leitura.ato;
    avisoLeitura = leitura.erro;
    uso = leitura.uso;
  } else if (lerVale(rotulo)) {
    const leitura = await extrairDocumento(await arquivo.arrayBuffer(), arquivo.type, rotulo);
    campos = leitura.campos;
    avisoLeitura = leitura.erro;
    uso = leitura.uso;
  }

  faxinaDeRascunhos(sql).catch((e) => console.error("documento: faxina falhou", e));

  const [linha] = (await sql`
    INSERT INTO contrato_documentos (
      envio_id, lado, pessoa, rotulo, nome_arquivo, pathname, mime, tamanho, corretor_id
    ) VALUES (
      ${envioId}, ${LADOS.has(lado) ? lado : "negocio"}, ${pessoa},
      ${rotulo || null}, ${arquivo.name.slice(-120) || nome},
      ${enviado.pathname}, ${arquivo.type.slice(0, 80)}, ${arquivo.size}, ${corretor.id}
    ) RETURNING id, nome_arquivo, rotulo
  `) as { id: number; nome_arquivo: string; rotulo: string | null }[];

  /*
   * O que a leitura gastou vai para `uso_ia`, que é de onde sai o aviso
   * diário do crédito. Nunca derruba o envio: o documento já está salvo e
   * o corretor não tem nada a ver com a contabilidade.
   */
  if (uso) {
    sql`
      INSERT INTO uso_ia (
        origem, modelo, tokens_entrada, tokens_saida, tokens_cache_leitura,
        custo_centavos, referencia
      ) VALUES (
        'documento-contrato', ${uso.modelo}, ${uso.tokens_entrada}, ${uso.tokens_saida},
        ${uso.tokens_cache_leitura}, ${uso.custo_centavos}, ${linha.id}
      )
    `.catch((e) => console.error("documento: falha ao registrar uso da IA", e));
  }

  return NextResponse.json({
    ok: true, ...linha, campos, proprietarios, onus, ato, aviso: avisoLeitura,
  });
}

/**
 * Documento que subiu e nunca virou card é formulário abandonado — o
 * corretor fechou a página e não voltou. Depois de alguns dias some, arquivo
 * e linha, porque guardar RG de gente que nem fechou negócio é risco sem
 * contrapartida.
 *
 * Roda de carona no envio seguinte, sem tarefa agendada: o volume é pequeno
 * e assim não há mais uma engrenagem para alguém lembrar de manter.
 */
async function faxinaDeRascunhos(sql: ReturnType<typeof getDb>) {
  const velhos = (await sql`
    DELETE FROM contrato_documentos
    WHERE contrato_id IS NULL
      AND criado_em < NOW() - (${DIAS_DE_RASCUNHO} || ' days')::interval
    RETURNING pathname
  `) as { pathname: string }[];
  if (!velhos.length) return;
  await del(velhos.map((v) => v.pathname));
  console.log(`documento: faxina apagou ${velhos.length} rascunho(s)`);
}

/**
 * IPTU e proposta não têm dados de pessoa — ler custaria uma chamada por
 * nada. Documento de pessoa, sim. A matrícula tem, mas não passa por aqui:
 * vai pelo `extrairMatricula`, que procura outra coisa.
 */
function lerVale(rotulo: string): boolean {
  return rotulo !== "IPTU" && rotulo !== "Proposta assinada";
}

/**
 * Tirar um arquivo mandado por engano, antes de enviar o formulário. Só vale
 * para documento ainda solto (sem card) e exige o `envio_id`, que é sorteado
 * e só existe no aparelho de quem está preenchendo.
 */
export async function DELETE(req: NextRequest) {
  const q = req.nextUrl.searchParams;
  const id = Number(q.get("id")) || 0;
  const envioId = texto(q.get("envio_id"), 40);
  if (!id || !ENVIO_OK.test(envioId)) {
    return NextResponse.json({ error: "pedido inválido" }, { status: 400 });
  }

  const sql = getDb();
  const [doc] = (await sql`
    DELETE FROM contrato_documentos
    WHERE id = ${id} AND envio_id = ${envioId} AND contrato_id IS NULL
    RETURNING pathname
  `) as { pathname: string }[];
  if (!doc) return NextResponse.json({ error: "não encontrado" }, { status: 404 });

  // O arquivo já saiu da listagem do corretor; se o Blob falhar, a faxina
  // pega depois — não vale derrubar o formulário por isso.
  del(doc.pathname).catch((e) => console.error("documento: falha ao apagar no blob", e));

  return NextResponse.json({ ok: true });
}
