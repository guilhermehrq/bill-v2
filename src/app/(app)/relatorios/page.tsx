import { redirect } from "next/navigation";
import { ReportsView } from "@/features/reports/components/reports-view";
import { PERIOD_LABELS, periodToRange, type PeriodPreset } from "@/features/reports/period";
import { loadComparisonData, loadReportData, type ReportFilter } from "@/features/reports/queries";
import { listFormCardOptions } from "@/features/cards/queries";
import { getUserSettings } from "@/features/settings/queries";
import { listFormAccountOptions } from "@/features/transactions/queries";
import { createClient } from "@/lib/supabase/server";

export const metadata = { title: "Relatórios · FinPessoal" };

const VALID_PERIODS: PeriodPreset[] = [
  "this_month",
  "last_month",
  "last_3_months",
  "last_6_months",
  "last_12_months",
  "year_to_date",
];

type SearchParams = Promise<{ periodo?: string; conta?: string; cartao?: string }>;

export default async function RelatoriosPage({ searchParams }: { searchParams: SearchParams }) {
  const sp = await searchParams;

  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) redirect("/login");

  const period: PeriodPreset = VALID_PERIODS.includes(sp.periodo as PeriodPreset)
    ? (sp.periodo as PeriodPreset)
    : "last_3_months";

  const range = periodToRange(period);
  const settings = await getUserSettings(user.id);

  const [accounts, cards] = await Promise.all([
    listFormAccountOptions(user.id),
    listFormCardOptions(user.id),
  ]);

  // Card scope wins over account scope (mutually exclusive in the UI). Drop a
  // stale id that no longer matches an existing account/card.
  const cardId = sp.cartao && cards.some((c) => c.id === sp.cartao) ? sp.cartao : null;
  const accountId =
    !cardId && sp.conta && accounts.some((a) => a.id === sp.conta) ? sp.conta : null;
  const filter: ReportFilter = { accountId, cardId };

  const [data, comparison] = await Promise.all([
    loadReportData(user.id, range.from, range.to, settings.creditCardReportMode, filter),
    loadComparisonData(
      user.id,
      { from: range.from, to: range.to },
      { from: range.previousFrom, to: range.previousTo },
      settings.creditCardReportMode,
      filter,
    ),
  ]);

  return (
    <ReportsView
      data={data}
      comparison={comparison}
      period={period}
      periodLabel={PERIOD_LABELS[period]}
      previousLabel="período anterior"
      creditCardMode={settings.creditCardReportMode}
      accounts={accounts}
      cards={cards}
      accountId={accountId}
      cardId={cardId}
    />
  );
}
