import { redirect } from "next/navigation";
import Sidebar from "@/components/Sidebar";
import VerComoBanner from "@/components/VerComoBanner";
import AvisosContratos from "@/components/AvisosContratos";
import { getSessionFromCookies } from "@/lib/auth";

export default async function DashboardLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  const session = await getSessionFromCookies();
  if (!session) redirect("/login");

  return (
    <div className="flex min-h-screen">
      <Sidebar session={session} />
      <div className="flex-1">
        {session.verComo && <VerComoBanner verComo={session.verComo} />}
        {/* Sino dos avisos de contrato: fica no layout porque o aviso serve a
            quem está em OUTRA tela. Não desenha nada para quem não tem aviso. */}
        <AvisosContratos />
        {/* Sem margem no celular: lá a barra lateral é recolhida. */}
        <main className="p-4 md:ml-56 md:p-6">{children}</main>
      </div>
    </div>
  );
}
