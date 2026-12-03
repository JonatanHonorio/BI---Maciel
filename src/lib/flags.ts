/**
 * Chaves de comportamento temporário.
 *
 * Este arquivo não importa nada de propósito. `@/lib/fechamento` puxa
 * `@/lib/unidade`, que usa `fs`/`path`, e por isso não pode ser importado por
 * componente client — o build quebra. Como a mesma chave precisa valer no
 * formulário (client) e na API (server), ela mora aqui, sozinha.
 */

/**
 * Deixa o rateio aceitar um nome DIGITADO quando a pessoa não existe no
 * cadastro do Kurole.
 *
 * Ligada em 21/09/2026 para a carga retroativa dos fechamentos de dez/2025 a
 * ago/2026: aqueles meses têm captadores e vendedores que já saíram da
 * empresa e sumiram do cadastro.
 *
 * DESLIGADA em 30/09/2026, com a carga retroativa terminada (833 negócios,
 * dez/2025 a ago/2026 enviados). Antes de desligar, a auditoria ligou ao
 * cadastro do Kurole todas as linhas com correspondência — ver
 * `scripts/corrigir-digitacao-fechamento.js`.
 *
 * Sobraram 18 linhas em 6 nomes (Doris, Rita, Kely Silva, Helen Firmino, Ana
 * Mosti, Pamela), gente que passou pela empresa e nunca teve cadastro. Elas
 * continuam aparecendo e recebendo comissão: a LEITURA nunca dependeu desta
 * chave, só a digitação de linhas novas.
 *
 * O preenchimento automático pela referência não muda — continua trazendo o
 * captador do Kurole.
 *
 * RELIGADA em 03/12/2026, desta vez para valer. O motivo é novo e não é
 * retroativo: nas campanhas de LANÇAMENTO o Sr. Maciel traz corretores
 * FREELANCE, que vendem o produto e recebem comissão sem nunca entrar no
 * cadastro do Kurole. O caso que trouxe isto foi o "André" do plantão do Ed.
 * Senses (M. Vituzzo), em novembro/2026.
 *
 * Reativar a pessoa no Kurole, que era a alternativa recomendada aqui,
 * resolve quem saiu da casa — não resolve quem nunca entrou e não vai entrar.
 *
 * ⚠️ O QUE DERRUBOU ISTO EM SETEMBRO continua valendo como risco: nome
 * digitado com grafia diferente vira uma SEGUNDA pessoa no ranking e nas
 * comissões ("Fabiana Olivera" ao lado da Fabiana Oliveira). Duas defesas na
 * tela, em @/components/FechamentoForm:
 *   1. borda âmbar em toda linha que não veio do Kurole;
 *   2. aviso de nome PARECIDO com alguém da lista, que é o caso em que o
 *      certo quase sempre é escolher da lista em vez de digitar.
 * Quem é freelance de verdade passa pelas duas sem atrito — não há nome
 * parecido para sugerir.
 */
export const PERMITE_NOME_LIVRE_NO_RATEIO = true;
