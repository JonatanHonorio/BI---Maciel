import { NextRequest, NextResponse } from "next/server";
import { getDb } from "@/lib/db";
import { getSession, type Session } from "@/lib/auth";
import {
  podeOperarManutencao, ehExecutor, CATEGORIAS, PRIORIDADES, PAGADORES,
} from "@/lib/manutencao";
import { lerDinheiro } from "@/lib/format";

/**
 * Uma ordem de serviço: detalhe, histórico e as transições do fluxo.
 *
 * Toda mudança passa por uma AÇÃO nomeada em vez de um PATCH solto de
 * campos. É o que permite dizer, em um lugar só, quem pode fazer o quê — o
 * funcionário lança orçamento e resultado, mas não dá o serviço por pago.
 */

type Acao =
  | "editar" | "agendar_orcamento" | "lancar_orcamento" | "aprovar" | "reprovar"
  | "agendar_execucao" | "executar" | "receber" | "cancelar" | "arquivar"
  | "corrigir_valores";

/**
 * Quem pode disparar cada ação. O executor mexe só no que é de campo.
 *
 * As duas de agenda entraram em 01/12/2026: o Emilton ficou preso na primeira
 * fase durante o treinamento, porque uma OS recém-aberta só oferecia "marcar
 * a visita do orçamento" e isso era exclusivo do administrativo. Em parte dos
 * serviços é ele quem combina a visita direto com o inquilino.
 *
 * `aprovar` e `reprovar` vieram junto, no mesmo dia: nesses serviços a resposta
 * do inquilino chega na frente dele, e quem ouve o "sim" ouve também o "não".
 *
 * O que continua fora: `receber` (dinheiro é do administrativo), `cancelar`,
 * `arquivar` e `editar`. Ele também NÃO reatribui — a tela não manda
 * `funcionario_id` quando quem age é o executor, então ele não consegue jogar
 * a OS para outra pessoa.
 */
const DO_EXECUTOR: Acao[] = [
  "agendar_orcamento", "lancar_orcamento", "aprovar", "reprovar",
  "agendar_execucao", "executar",
  // Corrigir entrou em 21/12/2026: um valor errado ficava preso para sempre,
  // porque o formulário que o lançou some assim que a OS muda de fase. Ele
  // corrige só o orçamento e o material — o que ele mesmo lança.
  "corrigir_valores",
];

const texto = (v: unknown) => {
  const t = String(v ?? "").trim();
  return t === "" ? null : t;
};
/**
 * Dinheiro vem da tela como TEXTO e quem interpreta é aqui — `lerDinheiro`
 * entende "1.200,00", "1200.00" e "R$ 1.200".
 *
 * Era `Number(v)`, com a tela mandando <input type="number"> (21/12/2026).
 * O Emilton digitava "1.200,00" e o Chrome, que recusa o segundo separador,
 * guardava "1.20000" no campo: o milhar virava decimal e R$ 1.200 entrava
 * como R$ 1,20. Três OS foram lançadas assim antes de alguém reparar.
 */
const dinheiro = (v: unknown) => {
  if (v === "" || v == null) return null;
  const n = lerDinheiro(v);
  return n != null && Number.isFinite(n) && n >= 0 ? n : null;
};

/** Os campos de dinheiro que qualquer ação pode trazer no corpo. */
const CAMPOS_DINHEIRO: Record<string, string> = {
  orcamento_valor: "valor do orçamento",
  valor_cobrado: "valor pago",
  custo_material: "custo de material",
  custo_mao_obra: "custo de mão de obra",
};
/** Aceita "2026-12-01T09:30" do <input type="datetime-local"> ou ISO. */
const quando = (v: unknown) => {
  const t = String(v ?? "").trim();
  if (!t) return null;
  const d = new Date(t);
  return Number.isNaN(d.getTime()) ? null : d.toISOString();
};

async function carregar(sql: ReturnType<typeof getDb>, id: number) {
  const [os] = (await sql`SELECT * FROM manutencao_os WHERE id = ${id}`) as Record<string, unknown>[];
  return os ?? null;
}

export async function GET(req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  const session = getSession(req);
  if (!session) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  const id = Number((await ctx.params).id);
  if (!id) return NextResponse.json({ error: "id inválido" }, { status: 400 });

  const sql = getDb();
  const os = await carregar(sql, id);
  if (!os) return NextResponse.json({ error: "não encontrada" }, { status: 404 });
  if (!podeAlcancar(session, os)) return NextResponse.json({ error: "sem acesso" }, { status: 403 });

  const eventos = await sql`
    SELECT e.*, u.nome AS usuario_nome
    FROM manutencao_eventos e
    LEFT JOIN usuarios_bi u ON u.id = e.usuario_id
    WHERE e.os_id = ${id} ORDER BY e.criado_em ASC, e.id ASC
  `;
  return NextResponse.json({ os, eventos });
}

/** Executor só alcança OS atribuída a ele; quem opera alcança todas. */
function podeAlcancar(s: Session, os: Record<string, unknown>): boolean {
  if (podeOperarManutencao(s)) return true;
  return ehExecutor(s) && Number(os.funcionario_id) === s.id;
}

export async function PATCH(req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  const session = getSession(req);
  if (!session) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  const id = Number((await ctx.params).id);
  if (!id) return NextResponse.json({ error: "id inválido" }, { status: 400 });

  const b = await req.json().catch(() => null);
  if (!b) return NextResponse.json({ error: "corpo inválido" }, { status: 400 });
  const acao = String(b.acao ?? "") as Acao;

  const sql = getDb();
  const os = await carregar(sql, id);
  if (!os) return NextResponse.json({ error: "não encontrada" }, { status: 404 });
  if (!podeAlcancar(session, os)) return NextResponse.json({ error: "sem acesso" }, { status: 403 });

  const opera = podeOperarManutencao(session);
  if (!opera && !DO_EXECUTOR.includes(acao)) {
    return NextResponse.json(
      { error: "Você cuida da agenda, do orçamento e do serviço feito. Receber, cancelar e alterar a OS é com o administrativo." },
      { status: 403 }
    );
  }

  /*
   * Valor que não dá para ler vira 400, nunca um campo em branco nem um
   * número torto. Antes um texto impossível caía em `null` e a OS era
   * gravada sem o valor, sem avisar ninguém.
   */
  for (const [campo, rotulo] of Object.entries(CAMPOS_DINHEIRO)) {
    const bruto = (b as Record<string, unknown>)[campo];
    if (bruto === "" || bruto == null) continue;
    const n = lerDinheiro(bruto);
    if (n == null || !Number.isFinite(n) || n < 0) {
      return NextResponse.json(
        { error: `Não entendi o ${rotulo}: "${String(bruto)}". Escreva como 1.200,00.` },
        { status: 400 }
      );
    }
  }

  const de = String(os.status);
  let para = de;
  let nota = "";

  switch (acao) {
    case "editar": {
      const descricao = texto(b.descricao);
      if (!descricao) return NextResponse.json({ error: "Descreva o serviço." }, { status: 400 });
      await sql`
        UPDATE manutencao_os SET
          imovel_ref = ${texto(b.imovel_ref) ?? os.imovel_ref},
          contrato = ${texto(b.contrato)},
          endereco = ${texto(b.endereco)},
          unidade = ${texto(b.unidade)},
          inquilino_nome = ${texto(b.inquilino_nome)},
          inquilino_telefone = ${texto(b.inquilino_telefone)},
          categoria = ${CATEGORIAS.includes(String(b.categoria)) ? String(b.categoria) : null},
          prioridade = ${PRIORIDADES.some((p) => p.id === b.prioridade) ? String(b.prioridade) : "normal"},
          descricao = ${descricao},
          funcionario_id = ${Number(b.funcionario_id) || null},
          atualizado_em = NOW(), atualizado_por = ${session.id}
        WHERE id = ${id}
      `;
      nota = "Dados da OS alterados.";
      break;
    }

    case "agendar_orcamento": {
      const data = quando(b.orcamento_em);
      if (!data) return NextResponse.json({ error: "Informe a data e a hora da visita." }, { status: 400 });
      await sql`
        UPDATE manutencao_os SET orcamento_em = ${data}, status = 'orcamento_agendado',
          funcionario_id = COALESCE(${Number(b.funcionario_id) || null}, funcionario_id),
          atualizado_em = NOW(), atualizado_por = ${session.id}
        WHERE id = ${id}
      `;
      para = "orcamento_agendado";
      nota = "Visita de orçamento marcada para " + new Date(data).toLocaleString("pt-BR") + ".";
      break;
    }

    case "lancar_orcamento": {
      const valor = dinheiro(b.orcamento_valor);
      if (valor == null) return NextResponse.json({ error: "Informe o valor do orçamento." }, { status: 400 });
      await sql`
        UPDATE manutencao_os SET orcamento_valor = ${valor},
          orcamento_prazo_dias = ${Number(b.orcamento_prazo_dias) || null},
          orcamento_observacao = ${texto(b.orcamento_observacao)},
          status = 'aguardando_aprovacao',
          atualizado_em = NOW(), atualizado_por = ${session.id}
        WHERE id = ${id}
      `;
      para = "aguardando_aprovacao";
      nota = "Orçamento de R$ " + valor.toLocaleString("pt-BR", { minimumFractionDigits: 2 }) + " lançado.";
      break;
    }

    case "aprovar": {
      // Aprovar já aceita a data da execução, que é o passo seguinte imediato
      // — sem ela a OS fica aprovada e sem agenda, que é o estado em que as
      // coisas se perdem. Sem data, volta para "aprovada aguardando agenda",
      // representada pelo mesmo status de execução agendada sem `execucao_em`.
      const data = quando(b.execucao_em);
      await sql`
        UPDATE manutencao_os SET aprovado_em = NOW(), execucao_em = ${data},
          status = 'execucao_agendada',
          atualizado_em = NOW(), atualizado_por = ${session.id}
        WHERE id = ${id}
      `;
      para = "execucao_agendada";
      nota = data
        ? "Orçamento aprovado. Execução marcada para " + new Date(data).toLocaleString("pt-BR") + "."
        : "Orçamento aprovado. Falta marcar a execução.";
      break;
    }

    case "agendar_execucao": {
      const data = quando(b.execucao_em);
      if (!data) return NextResponse.json({ error: "Informe a data e a hora da execução." }, { status: 400 });
      await sql`
        UPDATE manutencao_os SET execucao_em = ${data}, status = 'execucao_agendada',
          funcionario_id = COALESCE(${Number(b.funcionario_id) || null}, funcionario_id),
          atualizado_em = NOW(), atualizado_por = ${session.id}
        WHERE id = ${id}
      `;
      para = "execucao_agendada";
      nota = "Execução marcada para " + new Date(data).toLocaleString("pt-BR") + ".";
      break;
    }

    case "reprovar": {
      await sql`
        UPDATE manutencao_os SET status = 'reprovada', motivo = ${texto(b.motivo)},
          atualizado_em = NOW(), atualizado_por = ${session.id}
        WHERE id = ${id}
      `;
      para = "reprovada";
      nota = "Orçamento reprovado." + (texto(b.motivo) ? " " + texto(b.motivo) : "");
      break;
    }

    case "executar": {
      const resultado = texto(b.resultado);
      if (!resultado) return NextResponse.json({ error: "Escreva o que foi feito." }, { status: 400 });
      const feito = quando(b.executado_em) ?? new Date().toISOString();
      await sql`
        UPDATE manutencao_os SET status = 'executada', resultado = ${resultado},
          executado_em = ${feito},
          custo_material = ${dinheiro(b.custo_material)},
          custo_mao_obra = ${dinheiro(b.custo_mao_obra)},
          -- o que será cobrado parte do orçamento aprovado; o administrativo
          -- ajusta na hora de receber, se o combinado mudou.
          valor_cobrado = COALESCE(valor_cobrado, orcamento_valor),
          atualizado_em = NOW(), atualizado_por = ${session.id}
        WHERE id = ${id}
      `;
      para = "executada";
      nota = "Serviço executado. " + resultado;
      break;
    }

    case "receber": {
      const valor = dinheiro(b.valor_cobrado);
      if (valor == null) return NextResponse.json({ error: "Informe quanto foi pago." }, { status: 400 });
      const pagador = PAGADORES.some((p) => p.id === b.pagador) ? String(b.pagador) : null;
      if (!pagador) return NextResponse.json({ error: "Informe quem pagou." }, { status: 400 });
      const dia = String(b.pago_em ?? "").match(/^\d{4}-\d{2}-\d{2}$/) ? String(b.pago_em) : null;
      await sql`
        UPDATE manutencao_os SET status = 'paga', valor_cobrado = ${valor},
          pagador = ${pagador}, pago_em = COALESCE(${dia}::date, CURRENT_DATE),
          custo_material = COALESCE(${dinheiro(b.custo_material)}, custo_material),
          custo_mao_obra = COALESCE(${dinheiro(b.custo_mao_obra)}, custo_mao_obra),
          atualizado_em = NOW(), atualizado_por = ${session.id}
        WHERE id = ${id}
      `;
      para = "paga";
      nota = "Pago: R$ " + valor.toLocaleString("pt-BR", { minimumFractionDigits: 2 }) + " pelo " + pagador + ".";
      break;
    }

    /**
     * Corrigir um valor já lançado, sem mexer na fase da OS (21/12/2026).
     *
     * O formulário que lança cada valor desaparece assim que a OS avança, e
     * não havia outro caminho: o Emilton lançou R$ 1,20 no lugar de R$ 1.200
     * e ficou sem como arrumar. Só mexe nos campos que vierem no corpo.
     *
     * O executor corrige o orçamento e o material; o valor pago e a mão de
     * obra continuam do administrativo, como no resto da tela.
     */
    case "corrigir_valores": {
      const DELE = ["orcamento_valor", "custo_material"];
      const mudancas: string[] = [];
      const novo: Record<string, number | null> = {};

      for (const campo of Object.keys(CAMPOS_DINHEIRO)) {
        if (!(campo in b)) continue;
        if (!opera && !DELE.includes(campo)) {
          return NextResponse.json(
            { error: "O valor pago e a mão de obra são do administrativo." },
            { status: 403 }
          );
        }
        const valor = dinheiro((b as Record<string, unknown>)[campo]);
        const antes = os[campo] == null ? null : Number(os[campo]);
        if (valor === antes) continue;
        novo[campo] = valor;
        mudancas.push(
          `${CAMPOS_DINHEIRO[campo]}: ${antes == null ? "em branco" : "R$ " + antes.toLocaleString("pt-BR", { minimumFractionDigits: 2 })}` +
          ` → ${valor == null ? "em branco" : "R$ " + valor.toLocaleString("pt-BR", { minimumFractionDigits: 2 })}`
        );
      }

      if (!mudancas.length) {
        return NextResponse.json({ error: "Nenhum valor mudou." }, { status: 400 });
      }

      const mexe = (c: string) => c in novo;
      await sql`
        UPDATE manutencao_os SET
          orcamento_valor = CASE WHEN ${mexe("orcamento_valor")}::boolean THEN ${novo.orcamento_valor ?? null}::numeric ELSE orcamento_valor END,
          valor_cobrado   = CASE WHEN ${mexe("valor_cobrado")}::boolean   THEN ${novo.valor_cobrado ?? null}::numeric   ELSE valor_cobrado END,
          custo_material  = CASE WHEN ${mexe("custo_material")}::boolean  THEN ${novo.custo_material ?? null}::numeric  ELSE custo_material END,
          custo_mao_obra  = CASE WHEN ${mexe("custo_mao_obra")}::boolean  THEN ${novo.custo_mao_obra ?? null}::numeric  ELSE custo_mao_obra END,
          atualizado_em = NOW(), atualizado_por = ${session.id}
        WHERE id = ${id}
      `;
      nota = "Valor corrigido — " + mudancas.join("; ") + ".";
      break;
    }

    case "cancelar": {
      await sql`
        UPDATE manutencao_os SET status = 'cancelada', motivo = ${texto(b.motivo)},
          atualizado_em = NOW(), atualizado_por = ${session.id}
        WHERE id = ${id}
      `;
      para = "cancelada";
      nota = "OS cancelada." + (texto(b.motivo) ? " " + texto(b.motivo) : "");
      break;
    }

    case "arquivar": {
      const arquivar = b.arquivada !== false;
      await sql`
        UPDATE manutencao_os SET arquivada = ${arquivar},
          atualizado_em = NOW(), atualizado_por = ${session.id}
        WHERE id = ${id}
      `;
      nota = arquivar ? "OS arquivada." : "OS desarquivada.";
      break;
    }

    default:
      return NextResponse.json({ error: "ação desconhecida" }, { status: 400 });
  }

  await sql`
    INSERT INTO manutencao_eventos (os_id, de_status, para_status, texto, usuario_id)
    VALUES (${id}, ${de}, ${para}, ${nota}, ${session.id})
  `;

  return NextResponse.json(await carregar(sql, id));
}
