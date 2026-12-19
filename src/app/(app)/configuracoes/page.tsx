import Link from "next/link";
import { redirect } from "next/navigation";
import { isPluggyUser } from "@/features/bank-sync/config";
import { getUserSettings } from "@/features/settings/queries";
import { SettingsForm } from "@/features/settings/settings-form";
import { createClient } from "@/lib/supabase/server";

export const metadata = { title: "Configurações · FinPessoal" };

export default async function ConfiguracoesPage() {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) redirect("/login");

  const settings = await getUserSettings(user.id);

  return (
    <div className="max-w-2xl py-4">
      <SettingsForm initial={settings} />
      {isPluggyUser(user.id) && (
        <p className="mt-6 text-sm">
          <Link href="/configuracoes/conexoes" className="underline underline-offset-2">
            Conexões bancárias (Open Finance)
          </Link>
        </p>
      )}
    </div>
  );
}
