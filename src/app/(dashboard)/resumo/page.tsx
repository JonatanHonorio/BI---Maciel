import { getSessionFromCookies } from "@/lib/auth";
import ResumoCliente from "./ResumoCliente";

/**
 * O Resumo mostrava SEMPRE as duas verticais, e para um gerente de uma só
 * vertical a outra aparece zerada o tempo todo. O Anderson, gerente de vendas
 * da Dutra, disse que o card de Receita Locação em R$ 0,00 o confundia — e ele
 * está certo: o número não é dele, é ausência de dado.
 *
 * Esta página virou servidor só para ler `session.tipo` e dizer ao cliente
 * qual vertical esconder. Admin e quem não tem tipo (diretoria, adm que cobre
 * as duas) continuam vendo tudo.
 */
export default async function ResumoPage() {
  const session = await getSessionFromCookies();
  return <ResumoCliente tipo={session?.tipo ?? null} />;
}
