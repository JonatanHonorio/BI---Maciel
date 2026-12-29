import SolicitacaoContrato from "@/components/SolicitacaoContrato";

/**
 * /venda — o corretor manda a venda para o setor de contratos (02/12/2026).
 *
 * A página inteira virou `@/components/SolicitacaoContrato` em 29/12/2026,
 * quando entrou a irmã dela, `/locacao`. A URL não mudou: está no celular de
 * corretor e em grupo de WhatsApp.
 */
export default function PaginaVenda() {
  return <SolicitacaoContrato tipo="venda" />;
}
