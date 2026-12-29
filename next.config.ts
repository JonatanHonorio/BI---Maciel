import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  /*
   * O modelo do contrato é lido do disco em tempo de execução
   * (`minutas/modelo-venda.docx`, ver `src/lib/minuta.ts`). Sem isto o
   * rastreador do Next não o enxerga — ninguém o importa — e ele fica de
   * fora do pacote: funciona na máquina e quebra no Vercel.
   */
  outputFileTracingIncludes: {
    "/api/venda": ["minutas/**"],
  },
};

export default nextConfig;
