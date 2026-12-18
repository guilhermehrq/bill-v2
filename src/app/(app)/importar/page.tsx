import { ComingSoon } from "@/features/nav/coming-soon";
import { isPluggyUser } from "@/features/bank-sync/config";
import { InboxView } from "@/features/inbox/components/inbox-view";
import type { InboxFilters, InboxTab } from "@/features/inbox/inbox-query";
import { countByTab, listInbox } from "@/features/inbox/queries";
import { loadRowExtras } from "@/features/inbox/row-extras";
import { listFormCardOptions } from "@/features/cards/queries";
import { listFormAccountOptions } from "@/features/transactions/queries";
import { createClient } from "@/lib/supabase/server";

export const metadata = { title: "Caixa de entrada · FinPessoal" };

const TABS: InboxTab[] = ["pending", "changed", "missing", "ignored", "resolved"];
const first = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v);

export default async function ImportarPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();

  // A integração é de uso pessoal: os demais usuários seguem vendo o aviso de "em breve".
  if (!user || !isPluggyUser(user.id)) {
    return (
      <ComingSoon
        title="Importador de transações"
        phase="2.5"
        description="Wizard de 7 passos com presets Organizze, Mobills, OFX, CSV genérico."
      />
    );
  }

  const sp = await searchParams;
  const rawTab = first(sp.tab);
  const tab = (TABS as string[]).includes(rawTab ?? "") ? (rawTab as InboxTab) : "pending";
  const filters: Omit<InboxFilters, "tab"> = {
    destination: first(sp.destino) || undefined,
    confidence: first(sp.confianca) || undefined,
    action: first(sp.tipo) || undefined,
  };

  const [accounts, cards, rows, counts] = await Promise.all([
    listFormAccountOptions(user.id),
    listFormCardOptions(user.id),
    listInbox(user.id, { tab, ...filters }),
    countByTab(user.id),
  ]);
  const extras = await loadRowExtras(user.id, rows, accounts, cards);

  return (
    <InboxView
      tab={tab}
      filters={filters}
      rows={rows}
      extras={extras}
      counts={counts}
      accounts={accounts.map((a) => ({ id: a.id, name: a.name }))}
      cards={cards.map((c) => ({ id: c.id, name: c.name }))}
    />
  );
}
