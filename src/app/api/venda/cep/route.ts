import { NextRequest, NextResponse } from "next/server";

/**
 * CEP -> rua, bairro, cidade e estado, para o formulário público de
 * solicitação de contrato. Pedido do Jonatan em 31/12/2026: nem todo corretor
 * manda a foto do comprovante de endereço, e digitar o endereço inteiro no
 * celular é onde ele desiste.
 *
 * Por que passa pelo nosso servidor em vez de o celular chamar o ViaCEP
 * direto:
 *
 * 1. **Cache.** CEP praticamente não muda. Com `revalidate` de 30 dias, a
 *    segunda consulta ao mesmo CEP não sai daqui — e num bairro de
 *    lançamento o mesmo CEP se repete o dia inteiro.
 * 2. **Trocar de fonte é um arquivo só.** Se o ViaCEP cair ou passar a
 *    cobrar, o formulário não precisa ser tocado.
 * 3. **O aparelho do corretor não fala com terceiro.** Sai daqui só o CEP —
 *    nenhum nome, CPF ou telefone de cliente atravessa a rede.
 *
 * Rota PÚBLICA, como o resto de /api/venda (ver o matcher em src/proxy.ts).
 * O que ela entrega é dado público dos Correios e nada do banco, então não
 * vale como porta de entrada para ninguém.
 */

const SO_DIGITOS = /\D+/g;
const TRINTA_DIAS = 60 * 60 * 24 * 30;

export async function GET(req: NextRequest) {
  const cep = (req.nextUrl.searchParams.get("cep") ?? "").replace(SO_DIGITOS, "");
  if (cep.length !== 8) {
    return NextResponse.json({ error: "CEP precisa ter 8 dígitos." }, { status: 400 });
  }

  try {
    const r = await fetch(`https://viacep.com.br/ws/${cep}/json/`, {
      next: { revalidate: TRINTA_DIAS },
      // Formulário de celular na rua: melhor dizer "digite à mão" em 6 s do
      // que deixar a tela pendurada esperando.
      signal: AbortSignal.timeout(6000),
    });
    if (!r.ok) throw new Error(`viacep ${r.status}`);

    const j = (await r.json()) as {
      erro?: boolean | string;
      logradouro?: string;
      bairro?: string;
      localidade?: string;
      uf?: string;
    };
    // CEP inexistente volta 200 com {"erro": true} — e em algumas respostas
    // como a string "true". Tratar os dois.
    if (j.erro) {
      return NextResponse.json({ error: "CEP não encontrado." }, { status: 404 });
    }

    return NextResponse.json({
      // Cidade pequena com CEP único não tem logradouro nem bairro: devolve
      // vazio, e o formulário preenche só o que veio.
      endereco: j.logradouro ?? "",
      bairro: j.bairro ?? "",
      cidade: j.localidade ?? "",
      estado: j.uf ?? "",
    });
  } catch {
    return NextResponse.json(
      { error: "Não deu para consultar o CEP agora. Digite o endereço à mão." },
      { status: 502 }
    );
  }
}
