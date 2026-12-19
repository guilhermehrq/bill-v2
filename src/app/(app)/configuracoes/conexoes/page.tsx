import { redirect } from "next/navigation";
import { isPluggyUser } from "@/features/bank-sync/config";
import { ConnectionsView } from "@/features/bank-sync/components/connections-view";
import { getConnectionsOverview } from "@/features/bank-sync/queries";
import { listFormCardOptions } from "@/features/cards/queries";
import { RulesList } from "@/features/inbox/components/rules-list";
import { createDbRulesStore } from "@/features/inbox/rules-store";
import { listFormAccountOptions, listFormCategoryOptions } from "@/features/transactions/queries";
import { createClient } from "@/lib/supabase/server";

export const metadata = { title: "Conexões bancárias · FinPessoal" };

export default async function ConexoesPage() {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) redirect("/login");
  // A função fica escondida de quem não é o usuário habilitado.
  if (!isPluggyUser(user.id)) redirect("/configuracoes");

  const [connections, accounts, cards, rules, categories] = await Promise.all([
    getConnectionsOverview(user.id),
    listFormAccountOptions(user.id),
    listFormCardOptions(user.id),
    createDbRulesStore().list(user.id),
    listFormCategoryOptions(user.id),
  ]);

  return (
    <div className="max-w-3xl space-y-4 py-4">
      <h1 className="text-xl font-semibold">Conexões bancárias</h1>
      <ConnectionsView connections={connections} accounts={accounts} cards={cards} />
      <RulesList rules={rules} categories={categories.map((c) => ({ id: c.id, name: c.name }))} />
    </div>
  );
}
