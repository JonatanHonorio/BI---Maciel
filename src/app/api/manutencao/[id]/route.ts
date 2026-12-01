import { NextRequest, NextResponse } from "next/server";
import { getDb } from "@/lib/db";
import { getSession, type Session } from "@/lib/auth";
import {
  podeOperarManutencao, ehExecutor, CATEGORIAS, PRIORIDADES, PAGADORES,
} from "@/lib/manutencao";

/**
 * Uma ordem de serviço: detalhe, histórico e as transições do fluxo.
 *
 * Toda mudança passa por uma AÇÃO nomeada em vez de um PATCH solto de
 * campos. É o que permite dizer, em um lugar só, quem pode fazer o quê — o
 * funcionário lança orçamento e resultado, mas não dá o serviço por pago.
 */

type Acao =
  | "editar" | "agendar_orcamento" | "lancar_orcamento" | "aprovar" | "reprovar"
  | "agendar_execucao" | "executar" | "receber" | "cancelar" | "arquivar";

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
];

const texto = (v: unknown) => {
  const t = String(v ?? "").trim();
  return t === "" ? null : t;
};
const dinheiro = (v: unknown) => {
  if (v === "" || v == null) return null;
  const n = Number(v);
  return Number.isFinite(n) && n >= 0 ? n : null;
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
