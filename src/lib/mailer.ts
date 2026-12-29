import nodemailer from "nodemailer";

let transporter: ReturnType<typeof nodemailer.createTransport> | null = null;

function getTransporter() {
  if (transporter) return transporter;
  transporter = nodemailer.createTransport({
    host: process.env.SMTP_HOST,
    port: Number(process.env.SMTP_PORT || 465),
    secure: true,
    auth: {
      user: process.env.SMTP_USER,
      pass: process.env.SMTP_PASS,
    },
  });
  return transporter;
}

export async function enviarEmailRedefinirSenha(destino: string, nome: string, link: string) {
  await getTransporter().sendMail({
    from: `"BI Maciel" <${process.env.SMTP_USER}>`,
    to: destino,
    subject: "Defina sua senha — BI Maciel",
    text:
      `Olá, ${nome}.\n\n` +
      `Clique no link abaixo para definir sua senha de acesso ao BI Maciel (válido por 1 hora):\n${link}\n\n` +
      `Se você não pediu isso, pode ignorar este e-mail.`,
    html: `
      <p>Olá, ${nome}.</p>
      <p>Clique no botão abaixo para definir sua senha de acesso ao BI Maciel. O link vale por 1 hora.</p>
      <p><a href="${link}" style="background:#2563eb;color:#fff;padding:10px 18px;border-radius:8px;text-decoration:none;display:inline-block">Definir senha</a></p>
      <p style="color:#666;font-size:13px">Se você não pediu isso, pode ignorar este e-mail.</p>
    `,
  });
}

interface AvisoContrato {
  senha: number | null;
  ref: string;
  fase: string;
  tipo: string;
  endereco: string | null;
  corretor: string | null;
  quem: string;
  comentario: string | null;
  link: string;
}

/**
 * Aviso de andamento de contrato para o gerente da unidade.
 *
 * O assunto carrega ref e fase porque é o que aparece na notificação do
 * celular — "BI Maciel: atualização" mandaria o gerente abrir o e-mail só pra
 * descobrir de qual contrato se trata.
 */
export async function enviarEmailContrato(destino: string, nome: string, a: AvisoContrato) {
  const linhas = [
    `Senha: ${a.senha == null ? "—" : String(a.senha).padStart(3, "0")}`,
    `Referência: ${a.ref}`,
    `Tipo: ${a.tipo}`,
    a.endereco ? `Imóvel: ${a.endereco}` : null,
    a.corretor ? `Corretor: ${a.corretor}` : null,
    `Fase: ${a.fase}`,
    `Movido por: ${a.quem}`,
    a.comentario ? `Observação: ${a.comentario}` : null,
  ].filter(Boolean) as string[];

  await getTransporter().sendMail({
    from: `"BI Maciel" <${process.env.SMTP_USER}>`,
    to: destino,
    subject: `Contrato ${a.ref} (senha ${a.senha == null ? "—" : String(a.senha).padStart(3, "0")}) — ${a.fase}`,
    text: `Olá, ${nome}.\n\n${linhas.join("\n")}\n\nAbrir no BI: ${a.link}\n`,
    html: `
      <p>Olá, ${nome}.</p>
      <table style="border-collapse:collapse;font-size:14px">
        ${linhas
          .map((l) => {
            const [rotulo, ...resto] = l.split(": ");
            return `<tr><td style="padding:2px 12px 2px 0;color:#666">${rotulo}</td><td style="padding:2px 0"><strong>${resto.join(": ")}</strong></td></tr>`;
          })
          .join("")}
      </table>
      <p style="margin-top:16px"><a href="${a.link}" style="background:#2563eb;color:#fff;padding:10px 18px;border-radius:8px;text-decoration:none;display:inline-block">Abrir contrato no BI</a></p>
    `,
  });
}

export interface AvisoVenda {
  tipo: "venda" | "locacao";
  id: number;
  senha: number | null;
  ref: string;
  unidade: string;
  corretor: string;
  endereco: string;
  valor: string;
  pagamento: string;
  vendedores: string[];
  compradores: string[];
  /** Só locação; vazio em venda. */
  garantia: string;
  /** Rascunho do contrato em .docx. Só vai para quem precisa redigi-lo. */
  anexo?: { nome: string; conteudo: Buffer };
}

/**
 * Aviso de negócio enviado pelo corretor em /venda (02/12/2026) ou /locacao
 * (29/12/2026).
 *
 * Vai para o corretor (comprovante de que entregou), para o gerente daquela
 * vertical na unidade e para a direção da vertical. O corpo repete o
 * essencial em vez de só mandar o link, porque o gerente lê no celular e
 * quase sempre só quer saber O QUE entrou — quem precisa do detalhe abre o
 * BI.
 */
export async function enviarEmailVendaRecebida(destino: string, nome: string, a: AvisoVenda) {
  const loc = a.tipo === "locacao";
  const senha = a.senha == null ? "—" : String(a.senha).padStart(3, "0");
  const linhas: [string, string][] = [
    ["Senha", senha],
    ["Referência", a.ref],
    ["Unidade", a.unidade],
    ["Endereço", a.endereco || "—"],
    ["Corretor", a.corretor],
    [loc ? "Valor do aluguel" : "Valor da venda", a.valor || "—"],
    [loc ? "Locador(es)" : "Vendedor(es)", a.vendedores.join(", ") || "—"],
    [loc ? "Locatário(s)" : "Comprador(es)", a.compradores.join(", ") || "—"],
    [loc ? "Encargos" : "Pagamento", a.pagamento || "—"],
  ];
  // A garantia entra logo depois do valor, que é onde a adm procura.
  if (loc) linhas.splice(6, 0, ["Garantia", a.garantia || "—"]);
  const assunto = loc
    ? `Locação enviada para contratos — Ref ${a.ref} (${a.unidade})`
    : `Venda enviada para contratos — Ref ${a.ref} (${a.unidade})`;
  const oQue = loc ? "Uma locação foi enviada" : "Uma venda foi enviada";

  await getTransporter().sendMail({
    from: `"BI Maciel" <${process.env.SMTP_USER}>`,
    to: destino,
    subject: assunto,
    attachments: a.anexo
      ? [{ filename: a.anexo.nome, content: a.anexo.conteudo }]
      : undefined,
    text:
      `Olá, ${nome}.\n\n` +
      `${oQue} para o setor de contratos pelo formulário do BI.\n\n` +
      linhas.map(([k, v]) => `${k}: ${v}`).join("\n") +
      `\n\nO card já está no quadro de contratos, na fase "Recebimento dos docs".\n` +
      `https://bi.imobiliariamaciel.com.br/contratos\n`,
    html: `
      <p>Olá, ${nome}.</p>
      <p>${oQue} para o setor de contratos pelo formulário do BI.</p>
      <table style="border-collapse:collapse;font-size:14px">
        ${linhas
          .map(
            ([k, v]) =>
              `<tr><td style="padding:3px 12px 3px 0;color:#666">${k}</td>` +
              `<td style="padding:3px 0"><b>${escaparHtml(v)}</b></td></tr>`
          )
          .join("")}
      </table>
      <p>O card já está no quadro de contratos, na fase <b>Recebimento dos docs</b>.</p>
      ${a.anexo
        ? "<p style=\"background:#fff4e5;border:1px solid #f0c48a;border-radius:8px;padding:10px 12px;font-size:13px\">" +
          "Vai em anexo o <b>rascunho do contrato</b> já com a qualificação das partes preenchida. " +
          "É rascunho: confira os trechos marcados <b>«PREENCHER»</b> antes de usar." +
          "</p>"
        : ""}
      <p><a href="https://bi.imobiliariamaciel.com.br/contratos"
            style="background:#2563eb;color:#fff;padding:10px 18px;border-radius:8px;text-decoration:none;display:inline-block">Abrir o quadro</a></p>
    `,
  });
}

/** O conteúdo vem de formulário público — nunca entra cru no HTML. */
function escaparHtml(s: string): string {
  return s
    .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;").replace(/'/g, "&#39;");
}
