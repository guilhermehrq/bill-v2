import { redirect } from "next/navigation";
import { getAiConfig } from "@/features/ai/config";
import { isPluggyUser } from "@/features/bank-sync/config";
import { ExpiryAlert } from "@/features/bank-sync/components/expiry-alert";
import { getConnectionsOverview } from "@/features/bank-sync/queries";
import { countPending } from "@/features/inbox/queries";
import { ChatDrawer } from "@/features/ai/components/chat-drawer";
import { listFormCardOptions } from "@/features/cards/queries";
import { BottomNav } from "@/features/nav/bottom-nav";
import { KeyboardShortcuts } from "@/features/nav/keyboard-shortcuts";
import { Sidebar } from "@/features/nav/sidebar";
import { Topbar } from "@/features/nav/topbar";
import { loadNotifications } from "@/features/notifications/queries";
import { getUserSettings } from "@/features/settings/queries";
import { ThemeApplier } from "@/features/settings/theme-applier";
import { listFormAccountOptions, listFormCategoryOptions } from "@/features/transactions/queries";
import { TransactionDrawer } from "@/features/transactions/transaction-drawer";
import { createClient } from "@/lib/supabase/server";

export default async function AppLayout({ children }: { children: React.ReactNode }) {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();

  if (!user) redirect("/login");

  const metadata = (user.user_metadata ?? {}) as { full_name?: string; avatar_url?: string };
  const name = metadata.full_name || user.email || "Usuário";

  const [accounts, categories, cards, settings] = await Promise.all([
    listFormAccountOptions(user.id),
    listFormCategoryOptions(user.id),
    listFormCardOptions(user.id),
    getUserSettings(user.id),
  ]);

  const ai = getAiConfig();

  // Aviso de validade do consentimento (só para o usuário habilitado no Open Finance).
  let expiry: { daysToExpire: number | null; expired: boolean } | null = null;
  let inboxCount: number | null = null;
  if (isPluggyUser(user.id)) {
    inboxCount = await countPending(user.id);
    const conns = await getConnectionsOverview(user.id);
    const days = conns.map((c) => c.daysToExpire).filter((d): d is number => d !== null);
    expiry = {
      daysToExpire: days.length ? Math.min(...days) : null,
      expired: conns.some((c) => c.status === "expired"),
    };
  }

  const notifications = await loadNotifications(user.id, {
    notificationsLastSeenAt: settings.notificationsLastSeenAt,
    budgetAlertThresholds: settings.budgetAlertThresholds,
    creditCardReportMode: settings.creditCardReportMode,
  });

  return (
    <div className="bg-background min-h-dvh">
      <Topbar
        user={{
          name,
          email: user.email ?? "",
          avatarUrl: metadata.avatar_url ?? null,
        }}
        notifications={{ unread: notifications.unread, unreadCount: notifications.unreadCount }}
      />
      <Sidebar inboxCount={inboxCount} />
      <main className="flex-1 pt-4 pb-20 lg:pb-6 lg:pl-60">
        <div className="mx-auto w-full max-w-6xl px-4 md:px-6">
          {expiry && <ExpiryAlert {...expiry} />}
          {children}
        </div>
      </main>
      <BottomNav />
      <TransactionDrawer accounts={accounts} cards={cards} categories={categories} />
      <ChatDrawer
        aiEnabled={ai.enabled}
        billingEnabled={ai.billingEnabled}
        cards={cards}
        categoryOptions={categories.map((c) => ({
          id: c.id,
          name: c.parentName ? `${c.parentName} › ${c.name}` : c.name,
        }))}
      />
      <ThemeApplier theme={settings.theme} />
      <KeyboardShortcuts />
    </div>
  );
}
