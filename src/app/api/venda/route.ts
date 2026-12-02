import { NextRequest, NextResponse } from "next/server";
import { getDb } from "@/lib/db";
import { montarEndereco, parte, type ImovelEndereco } from "@/lib/imovel-endereco";
import { unidadeDoCorretor, nomeCorrigido } from "@/lib/unidade";
import { corretoresParaRateio } from "@/lib/fechamento";
import { enviarEmailVendaRecebida } from "@/lib/mailer";

/**
 * Formulário de solicitação de contrato de VENDA, em /venda — o link que o
 * corretor abre no celular depois de vender (02/12/2026, combinado com a Ana
 * Mendes). Substitui o Google Forms que o time usava.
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

  const vendedores = Array.isArray(b.vendedor)
    ? b.vendedor.map(limparPessoa).filter((p): p is Pessoa => p !== null) : [];
  const compradores = Array.isArray(b.comprador)
    ? b.comprador.map(limparPessoa).filter((p): p is Pessoa => p !== null) : [];
  if (!vendedores.length) return NextResponse.json({ error: "Informe ao menos um vendedor." }, { status: 400 });
  if (!compradores.length) return NextResponse.json({ error: "Informe ao menos um comprador." }, { status: 400 });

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
    WHERE ref = ${ref} AND corretor_id = ${corretor.id} AND tipo = 'venda'
      AND criado_em > NOW() - INTERVAL '3 minutes'
    ORDER BY id DESC LIMIT 1
  `) as { id: number; senha: number | null }[];
  if (repetido) return NextResponse.json({ ok: true, id: repetido.id, repetido: true });

  const imovelId = Number(b.imovel_id) || null;
  const [novo] = (await sql`
    INSERT INTO contratos (
      ref, imovel_id, tipo, unidade, corretor_id, corretor_nome, fase,
      vendedor, comprador, imovel_endereco, imovel_dados, banco,
      pagamento, observacao
    ) VALUES (
      ${ref}, ${imovelId}, 'venda', ${unidade}, ${corretor.id}, ${corretorNome}, 1,
      ${JSON.stringify(vendedores)}::jsonb, ${JSON.stringify(compradores)}::jsonb,
      ${texto(b.imovel_endereco, 500) || null},
      ${JSON.stringify(b.imovel_dados ?? {})}::jsonb, '{}'::jsonb,
      ${texto(b.pagamento, 2000) || null},
      ${montarObservacao(b) || null}
    ) RETURNING id, senha
  `) as { id: number; senha: number | null }[];

  await sql`
    INSERT INTO contrato_eventos (contrato_id, de, para, comentario, criado_por_nome)
    VALUES (${novo.id}, NULL, 1, 'Card aberto pelo corretor em /venda', ${corretorNome})
  `;

  // O e-mail não pode derrubar o envio: o card já está gravado, e o corretor
  // não tem como saber se o SMTP falhou. Erro vai para o log.
  avisar(novo, { ref, unidade, corretorNome, corretorEmail: corretor.email, vendedores, compradores, b })
    .catch((e) => console.error("venda: falha ao avisar", e));

  return NextResponse.json({ ok: true, id: novo.id, senha: novo.senha });
}

/** Junta num texto só o que o card não tem campo próprio para guardar. */
function montarObservacao(b: Record<string, unknown>): string {
  const linhas: string[] = [];
  const por = (rotulo: string, chave: string, max = 500) => {
    const v = texto(b[chave], max);
    if (v) linhas.push(`${rotulo}: ${v}`);
  };
  por("Item da minuta", "item_minuta", 200);
  por("Valor da venda", "valor_venda", 60);
  por("Origem do cliente", "origem", 120);
  por("Comissão / rateio", "comissao", 500);
  por("Observações do corretor", "observacao", 2000);
  return linhas.join("\n");
}

interface DadosAviso {
  ref: string; unidade: string; corretorNome: string; corretorEmail: string | null;
  vendedores: Pessoa[]; compradores: Pessoa[]; b: Record<string, unknown>;
}

/**
 * Avisa o corretor, o gerente de vendas da unidade dele e a direção de
 * vendas. Mesmo trio que o Jonatan pediu no formulário do Google.
 *
 * O gerente sai de `usuarios_bi` pela unidade+vertical, igual ao aviso de
 * mudança de fase; sem gerente próprio (Diretoria, Lançamento) cai em quem
 * dirige vendas, que hoje é a Daniela — ela tem `unidade` nula de propósito.
 */
async function avisar(novo: { id: number; senha: number | null }, d: DadosAviso) {
  const sql = getDb();
  const gerentes = (await sql`
    SELECT email, nome FROM usuarios_bi
    WHERE ativo = true AND role = 'gerente' AND tipo = 'venda'
      AND (unidade = ${d.unidade} OR unidade IS NULL)
  `) as { email: string; nome: string }[];

  const destinos = new Map<string, string>();
  for (const g of gerentes) destinos.set(g.email.toLowerCase(), g.nome);
  if (d.corretorEmail?.includes("@")) {
    destinos.set(d.corretorEmail.toLowerCase(), d.corretorNome);
  }
  if (!destinos.size) {
    console.warn(`venda ${novo.id}: ninguém para avisar em ${d.unidade}`);
    return;
  }

  for (const [email, nome] of destinos) {
    await enviarEmailVendaRecebida(email, nome, {
      id: novo.id,
      senha: novo.senha,
      ref: d.ref,
      unidade: d.unidade,
      corretor: d.corretorNome,
      endereco: texto(d.b.imovel_endereco, 500),
      valor: texto(d.b.valor_venda, 60),
      pagamento: texto(d.b.pagamento, 2000),
      vendedores: d.vendedores.map((p) => p.nome ?? "").filter(Boolean),
      compradores: d.compradores.map((p) => p.nome ?? "").filter(Boolean),
    });
  }
}
