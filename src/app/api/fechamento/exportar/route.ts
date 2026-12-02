import { NextRequest, NextResponse } from "next/server";
import ExcelJS from "exceljs";
import { getDb } from "@/lib/db";
import { getSession } from "@/lib/auth";
import { calcularStatusPagamento, escopoUnidade, escopoTipo, type Papel } from "@/lib/fechamento";
import { pctTexto } from "@/lib/comissao";
import { podeAcessarPeriodo, unidadesFechamento, tiposFechamento } from "@/lib/permissoes";
import { IDS_DIRETORIA, unidadeDoCorretor, nomeCorrigido } from "@/lib/unidade";
import { LOGO_MACIEL_BASE64, LOGO_MACIEL_PROPORCAO } from "@/lib/logo-maciel";

interface Rateio {
  corretor_id: number | null; nome: string; papel: Papel; percentual: number | null;
  pagamentos: { valor: number }[];
}

const labelStatus = { pendente: "Pendente", parcial: "Parcial", pago: "Pago" } as const;

/** "1,5" e "2" — captação dividida vale meio negócio, inteiro não leva vírgula. */
const fmtQuantidade = (n: number) =>
  (Math.round(n * 2) / 2).toLocaleString("pt-BR", { maximumFractionDigits: 1 });

/**
 * Gera o .xlsx do período no mesmo espírito do modelo antigo — uma linha por
 * negócio real (QTDE), com Levantamento/Fechamento listando todos os
 * corretores daquele papel (não só 1), já que o rateio aqui é N-a-N.
 */
export async function GET(req: NextRequest) {
  const session = getSession(req);
  if (!session) return NextResponse.json({ error: "unauthorized" }, { status: 401 });

  const q = req.nextUrl.searchParams;
  const periodoId = Number(q.get("periodo_id"));
  const sql = getDb();

  /*
   * Duas formas de exportar, e a faixa NÃO é um luxo: na visão consolidada
   * (várias unidades, vários meses) não existe período, e era exatamente ali
   * que faltava o botão.
   *
   * - `periodo_id`: um mês de uma unidade, como antes.
   * - `de`/`ate`/`tipo` (+ `unidade` opcional): a mesma faixa da tela.
   */
  let periodo: Record<string, unknown> | null = null;
  let de = "", ate = "", tipoFaixa = "", unidadesEscopo: string[] | null = null;

  if (periodoId) {
    [periodo] = await sql`SELECT * FROM fechamento_periodos WHERE id = ${periodoId}`;
    if (!periodo) return NextResponse.json({ error: "período não encontrado" }, { status: 404 });
    if (!podeAcessarPeriodo(session, periodo)) {
      return NextResponse.json({ error: "sem acesso a este período" }, { status: 403 });
    }
  } else {
    de = q.get("de") || "";
    ate = q.get("ate") || de;
    for (const d of [de, ate]) {
      if (!/^\d{4}-\d{2}-01$/.test(d)) {
        return NextResponse.json({ error: "informe periodo_id ou de/ate" }, { status: 400 });
      }
    }
    // O escopo sai das MESMAS funções da tela — a exportação não pode alcançar
    // unidade que a pessoa não vê no quadro.
    const tipos = escopoTipo(tiposFechamento(session), q.get("tipo"));
    if (!tipos || tipos.length !== 1) {
      return NextResponse.json({ error: "escolha Vendas ou Locação para exportar" }, { status: 400 });
    }
    tipoFaixa = tipos[0];
    const pedida = q.get("unidade");
    unidadesEscopo = escopoUnidade(
      unidadesFechamento(session),
      pedida && pedida !== "__todas" ? pedida : null
    );
  }

  const porPeriodo = periodo !== null;
  const todasUnidades = unidadesEscopo === null;

  const negocios = (await sql`
    SELECT n.id, n.data_contrato, n.data_inicio, n.ref, n.contrato, n.endereco, n.origem,
      n.valor, n.comissao, n.pagamento, n.cancelado,
      p.unidade AS p_unidade, to_char(p.competencia, 'MM/YYYY') AS p_competencia,
      COALESCE(
        json_agg(
          json_build_object('corretor_id', rc.corretor_id,
            'nome', COALESCE(NULLIF(TRIM(cor.nome_comercial), ''), NULLIF(TRIM(cor.nome), ''), rc.nome_livre,
                     NULLIF(initcap(replace(split_part(COALESCE(cor.email, ''), '@', 1), '.', ' ')), '')),
            'papel', rc.papel, 'percentual', rc.percentual,
            'pagamentos', COALESCE(pg.pagamentos, '[]'::json))
        ) FILTER (WHERE rc.id IS NOT NULL), '[]'
      ) AS rateio
    FROM fechamento_negocios n
    JOIN fechamento_periodos p ON p.id = n.periodo_id
    LEFT JOIN fechamento_negocio_corretores rc ON rc.negocio_id = n.id
    LEFT JOIN corretores cor ON cor.id = rc.corretor_id
    LEFT JOIN LATERAL (
      SELECT json_agg(json_build_object('valor', fp.valor)) AS pagamentos
      FROM fechamento_pagamentos fp WHERE fp.negocio_corretor_id = rc.id
    ) pg ON true
    WHERE (${porPeriodo} AND n.periodo_id = ${periodoId || 0})
       OR (NOT ${porPeriodo}
           AND p.competencia BETWEEN ${de || "1900-01-01"} AND ${ate || "1900-01-01"}
           AND p.tipo = ${tipoFaixa || ""}
           AND (${todasUnidades} OR p.unidade = ANY(${unidadesEscopo ?? []}::text[])))
    GROUP BY n.id, p.unidade, p.competencia
    ORDER BY p.competencia, p.unidade, n.id
  `) as {
    id: number; data_contrato: string | null; data_inicio: string | null;
    ref: string | null; contrato: string | null;
    endereco: string | null; origem: string | null; valor: string | null; comissao: string | null;
    cancelado: boolean; p_unidade: string; p_competencia: string;
    pagamento: string | null; rateio: Rateio[];
  }[];

  const nomesPapel = (rateio: Rateio[], papel: string) =>
    rateio
      .filter((r) => r.papel === papel)
      .map((r) => (r.percentual != null ? `${r.nome} (${pctTexto(Number(r.percentual))})` : r.nome))
      .join(", ");

  const ehVenda = (porPeriodo ? periodo!.tipo : tipoFaixa) === "venda";

  /*
   * ---------------------------------------------------------------- PÓDIO
   *
   * O bloco "PARA USO DO CPD" que a Maciel escreve à mão no fim da planilha
   * (02/12/2026): os 3 maiores vendedores do mês e o maior captador. Só no
   * export de UM período — numa faixa de vários meses e unidades o pódio não
   * significa nada, e a planilha consolidada é outro documento.
   *
   * Vale também com o período já ENVIADO: o pódio é calculado na hora, a
   * partir das linhas, e não fica gravado em lugar nenhum. Reexportar depois
   * de uma correção devolve o pódio certo.
   *
   * As duas regras saíram da conferência dos fechamentos de novembro/2026 de
   * Satélite (vendas e locação) — o resultado deste código reproduz os dois
   * à risca:
   *
   * 1. VENDEDOR: soma o VALOR do negócio para quem está no Fechamento.
   *    Negócio fechado a dois conta METADE para cada um — é a mesma regra de
   *    "0,5 por cabeça" do ranking, e não o percentual do rateio. Sem isso o
   *    Thales (R$ 380.000 divididos com a Regina + R$ 390.375) apareceria em
   *    1º no lugar do Anderson.
   *
   * 2. CAPTADOR: conta NEGÓCIOS, não dinheiro, para quem está no
   *    Levantamento — também 0,5 quando a captação é dividida.
   *
   * Fora dos dois pódios:
   * - a DIRETORIA (IDS_DIRETORIA: Ilson Maciel, Daniella Renovato, Jonatan e
   *   a "Secretaria Comercial", que nem pessoa é). O Ilson tinha 3 captações
   *   em novembro e não entrou no pódio do CPD.
   * - quem é de OUTRA UNIDADE. Pedido do Jonatan: "captação vale apenas os
   *   negócios da sua unidade". O Fernando Carvalho é da Esplanada, captou 2
   *   imóveis vendidos pelo Satélite e também ficou fora — a conquista é da
   *   Esplanada, mas lá ela não conta porque quem vendeu foi outra unidade.
   *
   * ⚠️ A divisão é pelo número de CABEÇAS na linha, não pelos elegíveis: o
   * Rogério Félix divide com a Daniella (diretoria) e leva 0,5, não 1.
   */
  interface Pontuado { nome: string; total: number }
  let podioVendedor: Pontuado[] = [];
  let podioCaptador: Pontuado[] = [];

  if (porPeriodo) {
    const unidadeDoPeriodo = String(periodo!.unidade);
    const ids = [...new Set(
      negocios.flatMap((n) => n.rateio.map((r) => r.corretor_id).filter((x): x is number => x != null))
    )];
    const lotacao = ids.length
      ? ((await sql`
          SELECT id, departamento_id FROM corretores WHERE id = ANY(${ids}::int[])
        `) as { id: number; departamento_id: number | null }[])
      : [];
    const depPorId = new Map(lotacao.map((c) => [c.id, c.departamento_id]));

    const concorre = (r: Rateio) =>
      r.corretor_id != null &&
      !IDS_DIRETORIA.includes(r.corretor_id) &&
      unidadeDoCorretor(r.corretor_id, depPorId.get(r.corretor_id) ?? null) === unidadeDoPeriodo;

    const somar = (papel: Papel, quanto: (n: (typeof negocios)[number]) => number) => {
      const acc = new Map<number, Pontuado>();
      for (const n of negocios) {
        if (n.cancelado) continue;
        const doPapel = n.rateio.filter((r) => r.papel === papel);
        if (!doPapel.length) continue;
        const fatia = quanto(n) / doPapel.length;
        for (const r of doPapel) {
          if (!concorre(r)) continue;
          const id = r.corretor_id as number;
          const atual = acc.get(id) ?? { nome: nomeCorrigido(id, r.nome), total: 0 };
          atual.total += fatia;
          acc.set(id, atual);
        }
      }
      return [...acc.values()].filter((p) => p.total > 0).sort((a, b) => b.total - a.total);
    };

    podioVendedor = somar("fechamento", (n) => Number(n.valor) || 0).slice(0, 3);
    podioCaptador = somar("levantamento", () => 1).slice(0, 1);
  }

  /**
   * Uma lista só descreve a coluna inteira — título, largura, formato e de
   * onde sai o valor.
   *
   * Antes eram três arrays paralelos (cabeçalho, linha, larguras) e os índices
   * de `numFmt` escritos na mão. Tirar uma coluna obrigava a contar posição em
   * quatro lugares, e a conta errada não quebra nada: só desalinha a planilha.
   */
  interface Coluna {
    titulo: string;
    largura: number;
    dinheiro?: boolean;
    /** Data: sem isto o Excel mostra o carimbo inteiro, com hora e fuso. */
    data?: boolean;
    valor: (n: (typeof negocios)[number], i: number, status: string) => unknown;
  }

  const colunas: Coluna[] = [
    { titulo: "QTDE", largura: 6, valor: (_n, i) => i + 1 },
    { titulo: ehVenda ? "Data Contrato" : "Assinatura", largura: 13, data: true, valor: (n) => n.data_contrato },
    // Início da vigência só existe em locação, e lá vale a pena: a chave
    // costuma entrar depois da assinatura, às vezes no mês seguinte.
    ...(ehVenda ? [] : [{ titulo: "Início", largura: 13, data: true, valor: (n: (typeof negocios)[number]) => n.data_inicio }]),
    // Numa faixa de vários meses a competência deixa de ser o cabeçalho da
    // planilha e precisa ir linha a linha.
    ...(porPeriodo ? [] : [{ titulo: "Competência", largura: 12, valor: (n: (typeof negocios)[number]) => n.p_competencia }]),
    { titulo: "Unidade", largura: 14, valor: (n) => (porPeriodo ? String(periodo!.unidade) : n.p_unidade) },
    { titulo: "Ref", largura: 10, valor: (n) => n.ref },
    { titulo: "Contrato", largura: 10, valor: (n) => n.contrato },
    { titulo: "Endereço", largura: 34, valor: (n) => n.endereco },
    { titulo: "Levantamento", largura: 24, valor: (n) => nomesPapel(n.rateio, "levantamento") },
    { titulo: "Fechamento", largura: 24, valor: (n) => nomesPapel(n.rateio, "fechamento") },
    // Venda cancelada entra na planilha com a marca e SEM valor: a linha
    // continua sendo a prova de que o negócio existiu, mas somar a coluna não
    // pode devolver dinheiro que a imobiliária não recebeu.
    { titulo: "Situação", largura: 12, valor: (n) => (n.cancelado ? "CANCELADA" : "") },
    {
      titulo: ehVenda ? "Valor da Venda" : "Valor", largura: 16, dinheiro: true,
      valor: (n) => (n.cancelado || !n.valor ? null : Number(n.valor)),
    },
    // Comissão, Pagamento e Status Pagamento saem da locação (pedido do
    // Jonatan em 22/09): locação não tem campo de comissão — o que a
    // imobiliária recebe já é o próprio Valor — e a forma de pagamento é
    // coisa de venda (Financiamento, FGTS, Consórcio).
    ...(ehVenda
      ? [{
          titulo: "Comissão", largura: 14, dinheiro: true,
          valor: (n: (typeof negocios)[number]) => (n.cancelado || !n.comissao ? null : Number(n.comissao)),
        }]
      : []),
    { titulo: "Origem", largura: 14, valor: (n) => n.origem },
    ...(ehVenda
      ? [
          { titulo: "Pagamento", largura: 14, valor: (n: (typeof negocios)[number]) => n.pagamento },
          { titulo: "Status Pagamento", largura: 14, valor: (_n: (typeof negocios)[number], _i: number, status: string) => status },
        ]
      : []),
  ];

  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet(
    `${ehVenda ? "Vendas" : "Locação"} - ${porPeriodo ? periodo!.unidade : "consolidado"}`
  );

  /*
   * Cabeçalho, como no papel que o CPD assina: a casa, o que é a planilha, de
   * qual unidade e de que mês. Antes a planilha começava direto na linha de
   * títulos e, impressa, não dizia de quem era.
   */
  const MESES = ["JANEIRO", "FEVEREIRO", "MARÇO", "ABRIL", "MAIO", "JUNHO",
    "JULHO", "AGOSTO", "SETEMBRO", "OUTUBRO", "NOVEMBRO", "DEZEMBRO"];
  const competenciaPorExtenso = () => {
    if (!porPeriodo) {
      return de.slice(0, 7) === ate.slice(0, 7)
        ? `${MESES[Number(de.slice(5, 7)) - 1]} ${de.slice(0, 4)}`
        : `${de.slice(5, 7)}/${de.slice(0, 4)} A ${ate.slice(5, 7)}/${ate.slice(0, 4)}`;
    }
    const d = new Date(periodo!.competencia as string);
    return `${MESES[d.getMonth()]} ${d.getFullYear()}`;
  };
  const titulo =
    `FECHAMENTO DE ${ehVenda ? "VENDAS" : "LOCAÇÃO"} — ${competenciaPorExtenso()}` +
    ` — UNIDADE ${String(porPeriodo ? periodo!.unidade : "TODAS").toUpperCase()}`;

  const larguraTotal = colunas.length;
  const faixa = (texto: string, tamanho: number) => {
    const linha = ws.addRow([texto]);
    ws.mergeCells(linha.number, 1, linha.number, larguraTotal);
    linha.getCell(1).font = { bold: true, size: tamanho };
    linha.getCell(1).alignment = { horizontal: "center", vertical: "middle" };
    return linha;
  };

  /*
   * Linha do logo (02/12/2026, pedido da Tatiane). A imagem FLUTUA sobre a
   * planilha, não ocupa célula — por isso a linha precisa ganhar altura na
   * mão, senão o logo cobre o título logo abaixo.
   *
   * `ext` em pixels, mantendo a proporção do arquivo: esticar o logo da casa
   * é pior do que não ter logo.
   */
  const ALTURA_LOGO = 34;
  const linhaLogo = ws.addRow([]);
  linhaLogo.height = 40;
  ws.addImage(
    wb.addImage({ base64: LOGO_MACIEL_BASE64, extension: "jpeg" }),
    {
      tl: { col: 0, row: linhaLogo.number - 1 + 0.08 },
      ext: { width: ALTURA_LOGO * LOGO_MACIEL_PROPORCAO, height: ALTURA_LOGO },
      editAs: "oneCell",
    }
  );

  faixa(titulo, 12).height = 18;
  ws.addRow([]);

  const linhaTitulos = ws.addRow(colunas.map((c) => c.titulo));
  linhaTitulos.font = { bold: true };
  // Congela o cabeçalho inteiro, não só a primeira linha — senão rolar a
  // planilha some com os títulos das colunas e deixa a faixa do nome.
  ws.views = [{ state: "frozen", ySplit: linhaTitulos.number }];

  negocios.forEach((n, i) => {
    const pool = ehVenda ? n.comissao : n.valor;
    const { status } = calcularStatusPagamento(pool, n.rateio);
    ws.addRow(colunas.map((c) => c.valor(n, i, labelStatus[status])));
  });

  /*
   * Bloco do CPD, embaixo da tabela, com uma linha em branco de respiro. Fica
   * nas duas primeiras colunas, como no papel — não é uma tabela nova, é um
   * carimbo no rodapé.
   */
  if (porPeriodo && (podioVendedor.length || podioCaptador.length)) {
    ws.addRow([]);

    /*
     * O bloco ocupa as 5 primeiras colunas, com o NOME em duas mescladas e o
     * número em outras duas. Sem mesclar, o nome herda a largura da coluna
     * "Data Contrato" (13) e sai cortado — "Anderson Olimp", "Marcondes Mac".
     * Largura de coluna aqui é da tabela de cima, não deste bloco.
     */
    const COL_FIM = Math.min(5, larguraTotal);
    const mesclar = (linha: number, de: number, ate: number) => {
      if (ate > de && ate <= larguraTotal) ws.mergeCells(linha, de, linha, ate);
    };
    const cabecalhoBloco = (texto: string) => {
      const l = ws.addRow([texto]);
      mesclar(l.number, 1, COL_FIM);
      l.getCell(1).font = { bold: true, color: { argb: "FFFFFFFF" } };
      l.getCell(1).fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FF1F3864" } };
      l.getCell(1).alignment = { horizontal: "center" };
    };

    cabecalhoBloco("PARA USO DO CPD");
    cabecalhoBloco("PÓDIO");
    podioVendedor.forEach((p, i) => {
      const l = ws.addRow([`${i + 1}º`, p.nome, null, p.total]);
      l.getCell(1).font = { bold: true };
      mesclar(l.number, 2, 3);
      mesclar(l.number, 4, COL_FIM);
      l.getCell(4).numFmt = "R$ #,##0.00";
      l.getCell(4).alignment = { horizontal: "left" };
    });

    cabecalhoBloco("PÓDIO CAPTADOR");
    for (const p of podioCaptador) {
      // Aqui o número é quantidade de negócios, não dinheiro — e sai com
      // casa decimal de propósito: captação dividida vale 0,5.
      const l = ws.addRow([fmtQuantidade(p.total), p.nome]);
      l.getCell(1).font = { bold: true };
      mesclar(l.number, 2, COL_FIM);
    }
    if (!podioCaptador.length) {
      const l = ws.addRow(["—", "sem captador da unidade no mês"]);
      mesclar(l.number, 2, COL_FIM);
    }
  }

  colunas.forEach((c, i) => {
    const col = ws.getColumn(i + 1);
    col.width = c.largura;
    if (c.dinheiro) col.numFmt = "R$ #,##0.00";
    if (c.data) col.numFmt = "dd/mm/yyyy";
  });

  const buffer = await wb.xlsx.writeBuffer();
  let nomeArquivo: string;
  if (porPeriodo) {
    // periodo.competencia vem do driver como Date — formatar antes de usar no
    // nome do arquivo (senão vira "Tue Sep 01 2026 00:00:00 GMT-0300 (...)").
    const comp = new Date(periodo!.competencia as string);
    const competenciaFmt = `${comp.getFullYear()}-${String(comp.getMonth() + 1).padStart(2, "0")}`;
    nomeArquivo = `fechamento_${periodo!.tipo}_${periodo!.unidade}_${competenciaFmt}.xlsx`;
  } else {
    const quais = unidadesEscopo === null ? "todas" : unidadesEscopo.join("-");
    nomeArquivo = `fechamento_${tipoFaixa}_${quais}_${de.slice(0, 7)}_a_${ate.slice(0, 7)}.xlsx`;
  }
  nomeArquivo = nomeArquivo
    .normalize("NFD").replace(/[̀-ͯ]/g, "").replace(/[^\w.\-]+/g, "_");

  return new NextResponse(Buffer.from(buffer), {
    headers: {
      "Content-Type": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
      "Content-Disposition": `attachment; filename="${nomeArquivo}"`,
    },
  });
}
