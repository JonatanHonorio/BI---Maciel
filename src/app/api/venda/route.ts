import { NextRequest, NextResponse } from "next/server";
import { getDb } from "@/lib/db";
import { ehOrigemValida } from "@/lib/origens";
import { ehMinutaValida, minutasDoTipo } from "@/lib/minutas-padrao";
import { montarEndereco, parte, type ImovelEndereco } from "@/lib/imovel-endereco";
import { unidadeDoCorretor, nomeCorrigido } from "@/lib/unidade";
import { corretoresParaRateio } from "@/lib/fechamento";
import { enviarEmailVendaRecebida } from "@/lib/mailer";
import { GARANTIAS_LOCACAO } from "@/lib/contratos";
import { montarMinuta, nomeDaMinuta } from "@/lib/minuta";

/**
 * Formulário de solicitação de contrato que o corretor abre no celular depois
 * de fechar: VENDA em /venda (02/12/2026, combinado com a Ana Mendes) e
 * LOCAÇÃO em /locacao (29/12/2026, pedido do Jonatan). Substitui o Google
 * Forms que o time usava.
 *
 * Uma rota só para as duas, com `tipo` no corpo — o card de contrato já
 * nasceu sabendo ser venda ou locação, e duas rotas públicas seriam duas
 * superfícies para manter e revisar em vez de uma.
 *
 * ⚠️ ESTA ROTA É PÚBLICA. Corretor não tem login no BI — só gerente, adm e
 * diretoria têm. Então aqui não existe sessão, e isso dita o desenho inteiro:
 *
 * - Ela só ESCREVE. Não devolve dado de cliente, CPF, RG nem conta bancária.
 *   O `/api/contratos/imovel`, que devolve tudo isso, continua exigindo o
 *   papel do setor de contratos — não reaproveitei de propósito.
 * - A consulta por ref devolve só ENDEREÇO e a ficha do imóvel (bairro,
 *   dormitórios, área). É o mesmo que qualquer um lê no site da imobiliária.
 * - O card nasce na fase 1, "Recebimento dos docs", que é exatamente onde a
 *   Ana confere tudo antes de seguir. Nada entra no fluxo sem passar por ela.
 *
 * O que protege de envio automatizado: um campo-isca invisível, a exigência
 * de um corretor ATIVO de verdade e a recusa de reenvio igual em 3 minutos
 * (que é o duplo-clique, não um ataque).
 */

/** Campos de uma pessoa, na mesma forma que o card de contrato já grava. */
interface Pessoa {
  nome?: string; cpf?: string; rg?: string; rg_emissor?: string;
  estado_civil?: string; nacionalidade?: string; profissao?: string;
  endereco?: string; bairro?: string; cidade?: string; estado?: string; cep?: string;
  email?: string; celular?: string; telefone?: string;
}

const CAMPOS_PESSOA: (keyof Pessoa)[] = [
  "nome", "cpf", "rg", "rg_emissor", "estado_civil", "nacionalidade", "profissao",
  "endereco", "bairro", "cidade", "estado", "cep", "email", "celular", "telefone",
];

const texto = (v: unknown, max = 300) => String(v ?? "").trim().slice(0, max);

/** Mantém só os campos conhecidos — o corpo vem de fora, não dá para confiar. */
function limparPessoa(p: unknown): Pessoa | null {
  if (!p || typeof p !== "object") return null;
  const bruto = p as Record<string, unknown>;
  const out: Pessoa = {};
  for (const c of CAMPOS_PESSOA) {
    const v = texto(bruto[c]);
    if (v) out[c] = v;
  }
  return out.nome ? out : null;
}

/** Lista de corretores e consulta de imóvel por referência. */
export async function GET(req: NextRequest) {
  const sql = getDb();
  const q = req.nextUrl.searchParams;

  if (q.get("corretores") === "1") {
    /*
     * A MESMA lista curada do rateio do fechamento
     * (`scripts/corretores_fechamento.json`), cruzada com quem está ativo.
     *
     * Não dá para usar "todos os corretores ativos" do Kurole: lá dentro há
     * 200 cadastros, e boa parte não é gente que vende — "Sistema",
     * "Cliente Proprietário", empresas de vistoria, contabilidade, usuários
     * de suporte, cadastros de teste e duplicados. Num seletor de celular
     * isso é um campo minado.
     *
     * Usar a lista do fechamento tem uma vantagem de manutenção: é UMA lista
     * só. Quem é acrescentado para receber comissão passa a poder mandar
     * venda, e vice-versa. O preço é que corretor recém-admitido só aparece
     * depois de entrar nela — o mesmo atraso que já existe no rateio.
     *
     * Só id e nome saem daqui. Nome de equipe comercial não é dado
     * reservado — está no site e nos anúncios. E-mail não sai.
     */
    /*
     * Fora os cadastros "externos" (id ≥ 900000), criados só no BI para quem
     * recebe rateio sem estar na folha. Eles existem para o FECHAMENTO, não
     * para vender, e alguns duplicam uma pessoa que já tem cadastro no
     * Kurole — a lista do rateio chega a trazer o aviso "(cadastro duplicado
     * — use o 824)" no nome, que faz sentido para a adm e nenhum para o
     * corretor escolhendo o próprio nome no celular.
     */
    const curados = (await corretoresParaRateio(sql)).filter((c) => c.id < 900000);
    const ativos = (await sql`
      SELECT id FROM corretores WHERE ativo = 1 AND id = ANY(${curados.map((c) => c.id)}::int[])
    `) as { id: number }[];
    const podem = new Set(ativos.map((a) => a.id));
    return NextResponse.json(curados.filter((c) => podem.has(c.id)));
  }

  const ref = q.get("ref") || "";
  const id = Number(ref.replace(/\D/g, ""));
  if (!id) return NextResponse.json({ error: "ref inválida" }, { status: 400 });

  const [imovel] = await sql`
    SELECT id, endereco, numero, complemento, compl_blocos, unidade_imovel,
           quadra, lote, bairro, cidade, estado, cep, tipo_imovel,
           dormitorios, suites, banheiros, area_util, area_total, valor, edificio_id
    FROM imoveis WHERE id = ${id}
  `;
  if (!imovel) return NextResponse.json({ error: "imóvel não encontrado" }, { status: 404 });

  const [edificio] = imovel.edificio_id
    ? await sql`SELECT nome FROM empreendimentos WHERE id = ${imovel.edificio_id}`
    : [undefined];

  // Nada de proprietário aqui — ver o aviso no topo do arquivo.
  return NextResponse.json({
    imovel_id: imovel.id,
    endereco: montarEndereco(imovel as unknown as ImovelEndereco),
    imovel_dados: {
      tipo: parte(imovel.tipo_imovel as string),
      empreendimento: edificio?.nome ?? null,
      bairro: parte(imovel.bairro as string),
      cidade: parte(imovel.cidade as string),
      estado: parte(imovel.estado as string),
      cep: parte(imovel.cep as string),
      dormitorios: Number(imovel.dormitorios) || null,
      suites: Number(imovel.suites) || null,
      banheiros: Number(imovel.banheiros) || null,
      area_util: Number(imovel.area_util) || null,
      area_total: Number(imovel.area_total) || null,
      valor: Number(imovel.valor) || null,
    },
  });
}

export async function POST(req: NextRequest) {
  const b = (await req.json().catch(() => null)) as Record<string, unknown> | null;
  if (!b) return NextResponse.json({ error: "corpo inválido" }, { status: 400 });

  // Campo-isca: fica escondido na tela, pessoa nenhuma preenche. Robô preenche.
  if (texto(b.site)) return NextResponse.json({ ok: true });

  const ref = texto(b.ref, 30).replace(/\D/g, "");
  if (!ref) return NextResponse.json({ error: "Informe a referência do imóvel." }, { status: 400 });

  /* Qualquer coisa que não seja locação é venda: o corpo vem de fora. */
  const tipo = texto(b.tipo) === "locacao" ? "locacao" : "venda";
  const loc = tipo === "locacao";

  /*
   * Os documentos subiram ANTES do card, presos ao `envio_id` que a tela
   * sorteou. Guardo aqui para adotá-los assim que o card tiver id.
   */
  const envioId = texto(b.envio_id, 40);
  const envioOk = /^[a-f0-9-]{16,40}$/i.test(envioId);

  const vendedores = Array.isArray(b.vendedor)
    ? b.vendedor.map(limparPessoa).filter((p): p is Pessoa => p !== null) : [];
  const compradores = Array.isArray(b.comprador)
    ? b.comprador.map(limparPessoa).filter((p): p is Pessoa => p !== null) : [];
  if (!vendedores.length) {
    return NextResponse.json(
      { error: loc ? "Informe ao menos um locador." : "Informe ao menos um vendedor." },
      { status: 400 }
    );
  }
  if (!compradores.length) {
    return NextResponse.json(
      { error: loc ? "Informe ao menos um locatário." : "Informe ao menos um comprador." },
      { status: 400 }
    );
  }

  const sql = getDb();

  // O corretor tem de existir e estar ativo: é ele que define a unidade do
  // card e quem recebe o aviso. Sem isso o card ficaria órfão.
  const corretorId = Number(b.corretor_id) || 0;
  const [corretor] = (await sql`
    SELECT id, COALESCE(NULLIF(TRIM(nome_comercial), ''), NULLIF(TRIM(nome), '')) AS nome,
           email, departamento_id
    FROM corretores WHERE id = ${corretorId} AND ativo = 1
  `) as { id: number; nome: string | null; email: string | null; departamento_id: number | null }[];
  if (!corretor) {
    return NextResponse.json({ error: "Escolha seu nome na lista de corretores." }, { status: 400 });
  }
  // O id tem de estar na lista curada, não só existir: o corpo vem de fora e
  // qualquer número poderia ser mandado à mão.
  const curados = await corretoresParaRateio(sql);
  if (!curados.some((c) => c.id === corretor.id)) {
    return NextResponse.json({ error: "Escolha seu nome na lista de corretores." }, { status: 400 });
  }

  const corretorNome = nomeCorrigido(corretor.id, corretor.nome || "");
  const unidade = unidadeDoCorretor(corretor.id, corretor.departamento_id);
  if (!unidade || unidade === "—") {
    return NextResponse.json(
      { error: "Seu cadastro está sem unidade. Avise o setor de contratos." },
      { status: 400 }
    );
  }

  /*
   * Reenvio igual em 3 minutos é duplo-clique ou rede ruim, não uma segunda
   * venda do mesmo imóvel pelo mesmo corretor. Devolve o card que já existe
   * em vez de criar um irmão para a Ana apagar depois.
   */
  const [repetido] = (await sql`
    SELECT id, senha FROM contratos
    WHERE ref = ${ref} AND corretor_id = ${corretor.id} AND tipo = ${tipo}
      AND criado_em > NOW() - INTERVAL '3 minutes'
    ORDER BY id DESC LIMIT 1
  `) as { id: number; senha: number | null }[];
  if (repetido) {
    // Duplo-clique: adota os documentos no card que já existe, senão eles
    // ficariam órfãos e a Ana receberia um card sem os papéis.
    if (envioOk) await adotarDocumentos(sql, repetido.id, envioId);
    return NextResponse.json({ ok: true, id: repetido.id, repetido: true });
  }

  const imovelId = Number(b.imovel_id) || null;
  /* Garantia só existe em locação, e só vale a da lista do card da adm. */
  const garantiaBruta = texto(b.garantia, 40);
  const garantia =
    loc && (GARANTIAS_LOCACAO as readonly string[]).includes(garantiaBruta) ? garantiaBruta : null;
  const garantiaDetalhe = loc ? texto(b.garantia_detalhe, 2000) || null : null;

  const [novo] = (await sql`
    INSERT INTO contratos (
      ref, imovel_id, tipo, unidade, corretor_id, corretor_nome, fase,
      vendedor, comprador, imovel_endereco, imovel_dados, banco,
      pagamento, observacao, garantia, garantia_detalhe
    ) VALUES (
      ${ref}, ${imovelId}, ${tipo}, ${unidade}, ${corretor.id}, ${corretorNome}, 1,
      ${JSON.stringify(vendedores)}::jsonb, ${JSON.stringify(compradores)}::jsonb,
      ${texto(b.imovel_endereco, 500) || null},
      ${JSON.stringify(b.imovel_dados ?? {})}::jsonb, '{}'::jsonb,
      ${texto(b.pagamento, 2000) || null},
      ${montarObservacao(b, loc) || null}, ${garantia}, ${garantiaDetalhe}
    ) RETURNING id, senha
  `) as { id: number; senha: number | null }[];

  if (envioOk) await adotarDocumentos(sql, novo.id, envioId);

  await sql`
    INSERT INTO contrato_eventos (contrato_id, de, para, comentario, criado_por_nome)
    VALUES (${novo.id}, NULL, 1, ${`Card aberto pelo corretor em /${loc ? "locacao" : "venda"}`}, ${corretorNome})
  `;

  // O e-mail não pode derrubar o envio: o card já está gravado, e o corretor
  // não tem como saber se o SMTP falhou. Erro vai para o log.
  avisar(novo, {
    tipo, ref, unidade, corretorNome, corretorEmail: corretor.email,
    vendedores, compradores, b,
  }).catch((e) => console.error(`${tipo}: falha ao avisar`, e));

  return NextResponse.json({ ok: true, id: novo.id, senha: novo.senha });
}

/**
 * Liga ao card os documentos que o corretor subiu antes de enviar. Só pega
 * os que ainda estão soltos: documento já adotado por outro card não muda
 * de dono.
 */
async function adotarDocumentos(sql: ReturnType<typeof getDb>, contratoId: number, envioId: string) {
  try {
    await sql`
      UPDATE contrato_documentos
      SET contrato_id = ${contratoId}
      WHERE envio_id = ${envioId} AND contrato_id IS NULL
    `;
  } catch (e) {
    // O card já está gravado; perder o vínculo é ruim, derrubar o envio do
    // corretor é pior. Fica no log para a faxina reencontrar pelo envio_id.
    console.error(`documentos: falha ao adotar envio ${envioId} no card ${contratoId}`, e);
  }
}

/** Junta num texto só o que o card não tem campo próprio para guardar. */
function montarObservacao(b: Record<string, unknown>, loc: boolean): string {
  const linhas: string[] = [];
  const por = (rotulo: string, chave: string, max = 500) => {
    const v = texto(b[chave], max);
    if (v) linhas.push(`${rotulo}: ${v}`);
  };
  // Item da minuta: onde existe lista (venda), só entra o que está nela —
  // rota pública. Onde ainda não existe (locação), vale o texto digitado.
  const minuta = texto(b.item_minuta, 200);
  const tipoDaMinuta = loc ? "locacao" : "venda";
  if (minutasDoTipo(tipoDaMinuta).length === 0) {
    if (minuta) linhas.push(`Item da minuta: ${minuta}`);
  } else if (ehMinutaValida(tipoDaMinuta, minuta)) {
    linhas.push(`Item da minuta: ${minuta}`);
  }
  por(loc ? "Valor do aluguel" : "Valor da venda", "valor_venda", 60);
  if (loc) {
    por("Prazo do contrato", "prazo", 60);
    por("Início previsto", "inicio", 60);
  }
  // A tela manda a origem de uma lista fechada; rota pública, então o que
  // não está na lista é descartado em vez de virar mídia inventada no card.
  const origem = texto(b.origem, 120);
  if (ehOrigemValida(origem)) linhas.push(`Origem do cliente: ${origem}`);
  por("Comissão / Barrinha ou Parceria", "comissao", 500);
  por("Observações do corretor", "observacao", 2000);
  return linhas.join("\n");
}

interface DadosAviso {
  tipo: "venda" | "locacao";
  ref: string; unidade: string; corretorNome: string; corretorEmail: string | null;
  vendedores: Pessoa[]; compradores: Pessoa[]; b: Record<string, unknown>;
}

/**
 * Avisa o corretor, o gerente da unidade dele NA VERTICAL do negócio e a
 * direção daquela vertical. Mesmo trio que o Jonatan pediu no formulário do
 * Google.
 *
 * O gerente sai de `usuarios_bi` pela unidade+vertical, igual ao aviso de
 * mudança de fase; sem gerente próprio (Diretoria, Lançamento) cai em quem
 * dirige a vertical, que em vendas é a Daniela — ela tem `unidade` nula de
 * propósito, e é por isso que recebe TODA venda assim que o corretor manda.
 *
 * O filtro por `tipo` é o que sustenta o pedido do Jonatan de 29/12/2026: a
 * direção de vendas não recebe locação. Hoje não existe gerente de locação
 * com unidade nula; no dia em que a direção de locação quiser receber tudo,
 * basta cadastrar um assim.
 */
async function avisar(novo: { id: number; senha: number | null }, d: DadosAviso) {
  const sql = getDb();
  const gerentes = (await sql`
    SELECT email, nome FROM usuarios_bi
    WHERE ativo = true AND role = 'gerente' AND tipo = ${d.tipo}
      AND (unidade = ${d.unidade} OR unidade IS NULL)
  `) as { email: string; nome: string }[];

  /*
   * O setor de contratos passou a receber o aviso em 29/12/2026, junto com o
   * rascunho do contrato: é quem vai redigi-lo. Antes só via o card aparecer
   * no quadro.
   */
  const contratos = (await sql`
    SELECT email, nome FROM usuarios_bi WHERE ativo = true AND role = 'contratos'
  `) as { email: string; nome: string }[];

  const destinos = new Map<string, string>();
  for (const g of gerentes) destinos.set(g.email.toLowerCase(), g.nome);
  for (const c of contratos) destinos.set(c.email.toLowerCase(), c.nome);

  /*
   * O corretor recebe o aviso como comprovante de que entregou, mas NÃO o
   * rascunho: ele não redige contrato, e o arquivo carrega CPF e RG das duas
   * partes. Por isso o e-mail dele sai antes, sem anexo.
   */
  const soAviso = new Set<string>();
  if (d.corretorEmail?.includes("@")) {
    destinos.set(d.corretorEmail.toLowerCase(), d.corretorNome);
    soAviso.add(d.corretorEmail.toLowerCase());
  }
  if (!destinos.size) {
    console.warn(`${d.tipo} ${novo.id}: ninguém para avisar em ${d.unidade}`);
    return;
  }

  /* O rascunho é montado UMA vez e o mesmo arquivo vai para todos. */
  const minuta = await montarMinuta({
    tipo: d.tipo,
    ref: d.ref,
    imovelEndereco: texto(d.b.imovel_endereco, 500) || null,
    valor: texto(d.b.valor_venda, 60),
    vendedores: d.vendedores,
    compradores: d.compradores,
    garantia: texto(d.b.garantia, 40) || null,
    garantiaDetalhe: texto(d.b.garantia_detalhe, 2000) || null,
    prazo: texto(d.b.prazo, 60),
    inicio: texto(d.b.inicio, 60),
  });

  for (const [email, nome] of destinos) {
    await enviarEmailVendaRecebida(email, nome, {
      tipo: d.tipo,
      anexo:
        minuta && !soAviso.has(email)
          ? { nome: nomeDaMinuta(d.tipo, d.ref, novo.senha), conteudo: minuta }
          : undefined,
      id: novo.id,
      senha: novo.senha,
      ref: d.ref,
      unidade: d.unidade,
      corretor: d.corretorNome,
      endereco: texto(d.b.imovel_endereco, 500),
      valor: texto(d.b.valor_venda, 60),
      pagamento: texto(d.b.pagamento, 2000),
      garantia: d.tipo === "locacao" ? texto(d.b.garantia, 40) : "",
      vendedores: d.vendedores.map((p) => p.nome ?? "").filter(Boolean),
      compradores: d.compradores.map((p) => p.nome ?? "").filter(Boolean),
    });
  }
}
