import SolicitacaoContrato from "@/components/SolicitacaoContrato";

/**
 * /locacao — o corretor manda a locação para o setor de contratos
 * (29/12/2026, pedido do Jonatan).
 *
 * Mesmo formulário da venda com outros rótulos (locador e locatário) e mais
 * a garantia, que só existe em locação. O card nasce com `tipo = 'locacao'`,
 * que o Kanban de contratos já sabe tratar desde setembro.
 */
export default function PaginaLocacao() {
  return <SolicitacaoContrato tipo="locacao" />;
}
