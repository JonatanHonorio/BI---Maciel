import type { Session, Role } from "./auth";
import type { Tipo } from "./unidade";

/**
 * Quem pode o quê no fechamento. Só `import type` aqui de propósito: este
 * arquivo é importado pelo proxy (edge) e por componentes client, e
 * @/lib/fechamento puxa @/lib/unidade, que usa fs/path — importar valor de lá
 * quebra o build.
 *
 * Regra de ouro: sem unidade, a resposta é [] (nenhuma), NUNCA null (todas).
 * A Daniela é diretora de vendas com unidade nula e hoje não escreve em
 * fechamento nenhum; tratar "unidade nula" como "todas" daria a ela escrita
 * em todo fechamento de venda da empresa.
 */

/**
 * Diretoria: gerente SEM unidade fixa (hoje só a Daniela, Diretora de
 * Vendas). É o mesmo predicado que libera o "Ver como" em @/lib/auth — se um
 * dia virar coluna no cadastro, muda nos dois lugares.
 *
 * Ela enxerga o fechamento de todas as unidades da vertical dela e não
 * escreve em nenhuma; a trava de escrita está no proxy.
 */
export function ehDiretoria(s: Session | null): boolean {
  return !!s && s.role === "gerente" && !s.unidade;
}

/** Unidades que a pessoa pode ver/lançar. `null` = todas (só admin). */
export function unidadesFechamento(s: Session): string[] | null {
  if (s.role === "admin") return null;
  if (s.unidades?.length) return s.unidades;
  return s.unidade ? [s.unidade] : [];
}

/** Verticais que a pessoa pode ver/lançar. `null` = as duas. */
export function tiposFechamento(s: Session): Tipo[] | null {
  if (s.role === "admin") return null;
  if (s.tipo) return [s.tipo];
  // Gerente administrativa cuida das duas verticais da unidade dela.
  return s.role === "gerente_adm" ? null : [];
}

/**
 * `p` chega como linha crua do banco (unidade/tipo podem vir nulos se o
 * período não existir) — período sem unidade ou sem tipo não é acessível por
 * ninguém além do admin.
 */
export function podeAcessarPeriodo(s: Session, p: { unidade?: string | null; tipo?: string | null }): boolean {
  const unidades = unidadesFechamento(s);
  const tipos = tiposFechamento(s);
  const okUnidade = unidades === null || (!!p.unidade && unidades.includes(p.unidade));
  const okTipo = tipos === null || (!!p.tipo && tipos.includes(p.tipo as Tipo));
  return okUnidade && okTipo;
}

/** Lançar/apagar pagamento de comissão. O escopo de unidade é checado à parte. */
export function podeLancarComissao(s: Session): boolean {
  return s.role === "admin" || s.role === "gerente_adm";
}

/** Destravar um período já enviado — confirmado com o Jonatan: só admin. */
export function podeReabrir(s: Session): boolean {
  return s.role === "admin";
}

/** Rotas liberadas, quando o perfil só enxerga parte do BI. `null` = tudo. */
function rotasPermitidas(s: Session): string[] | null {
  // A gerente administrativa acompanha também os contratos da própria unidade
  // (26/09/2026) — ela vê o quadro, mas não cria nem edita card: quem opera é
  // a Ana, e isso é decidido em @/lib/contratos, não aqui.
  if (s.role === "gerente_adm") {
    const rotas = ["/fechamento", "/api/fechamento", "/contratos", "/api/contratos"];
    // A Erika e a Lucélia cuidam também do setor de manutenção (27/11/2026).
    // Entra pela permissão avulsa, não pelo papel: as outras cinco adms têm
    // o mesmo papel e não devem ver o setor.
    if (s.manutencao) rotas.push("/manutencao", "/api/manutencao");
    return rotas;
  }
  if (s.role === "contratos") return ["/contratos", "/api/contratos"];
  // O prestador que executa e as auxiliares que abrem OS vivem só na aba de
  // Manutenção. O que muda entre eles é o que podem fazer LÁ DENTRO, decidido
  // em @/lib/manutencao, não aqui.
  if (s.role === "manutencao" || s.role === "manutencao_adm") {
    return ["/manutencao", "/api/manutencao"];
  }
  return null;
}

/**
 * Rotas que SÓ a diretoria abre — lista de negação, ao contrário da de cima.
 *
 * O ranking (30/09/2026) compara corretor com corretor e unidade com unidade;
 * o Jonatan pediu que ficasse com a diretoria e a Suzana, que são os `admin`.
 * Gerente não vê nem o ranking da própria unidade.
 *
 * A exceção é a coluna `ranking` de usuarios_bi, uma permissão avulsa: a
 * Daniela é diretora de vendas e enxerga o ranking sem ser admin.
 */
const ROTAS_DIRETORIA = ["/ranking", "/api/ranking"];

/**
 * A aba de Manutenção é por lista de negação também: sem a permissão avulsa
 * (ou o papel do executor), ninguém entra — nem gerente, nem diretora de
 * vendas. Admin entra pelo papel, como no resto do BI.
 */
const ROTAS_MANUTENCAO = ["/manutencao", "/api/manutencao"];

export function podeVerManutencao(s: Session): boolean {
  return s.role === "admin" || s.manutencao === true
    || s.role === "manutencao" || s.role === "manutencao_adm";
}

/** Diretoria para efeito de ranking: admin, ou quem tem a permissão avulsa. */
export function podeVerRanking(s: Session): boolean {
  return s.role === "admin" || s.ranking === true;
}

export function rotaPermitida(s: Session, pathname: string): boolean {
  // Compara o caminho inteiro pra "/fechamentos" não passar por "/fechamento".
  const combina = (r: string) => pathname === r || pathname.startsWith(r + "/");
  if (!podeVerRanking(s) && ROTAS_DIRETORIA.some(combina)) return false;
  if (!podeVerManutencao(s) && ROTAS_MANUTENCAO.some(combina)) return false;
  const rotas = rotasPermitidas(s);
  return rotas === null || rotas.some(combina);
}

/** Pra onde mandar a pessoa depois do login (e quando ela bate numa rota proibida). */
export function rotaInicial(s: Session): string {
  if (s.role === "gerente_adm") return "/fechamento";
  if (s.role === "contratos") return "/contratos";
  if (s.role === "manutencao" || s.role === "manutencao_adm") return "/manutencao";
  return "/resumo";
}

/** Rótulo do rodapé da sidebar. */
export function descricaoAcesso(s: Session): string {
  if (s.role === "admin") return "Acesso total";
  if (s.role === "gerente_adm") return "Administrativo";
  if (s.role === "contratos") return "Contratos";
  if (s.role === "manutencao") return "Manutenção · execução";
  if (s.role === "manutencao_adm") return "Manutenção";
  if (s.tipo === "venda") return "Vendas";
  if (s.tipo === "locacao") return "Locação";
  return "";
}

export type { Role };
