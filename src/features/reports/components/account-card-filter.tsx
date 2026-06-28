"use client";

import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { useMemo, useTransition } from "react";
import { SearchableSelect, type SearchableSelectItem } from "@/components/ui/searchable-select";
import type { FormAccountOption } from "@/features/transactions/types";

const ACCOUNT_PREFIX = "acc:";
const CARD_PREFIX = "card:";

type Props = {
  accounts: FormAccountOption[];
  cards: FormAccountOption[];
  accountId: string | null;
  cardId: string | null;
};

// Combined "Conta / Cartão" report scope. Accounts and cards live in separate
// tables, so values are prefixed and persisted to distinct URL params
// (`conta` / `cartao`).
export function AccountCardFilter({ accounts, cards, accountId, cardId }: Props) {
  const router = useRouter();
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const [isPending, startTransition] = useTransition();

  const value = cardId
    ? `${CARD_PREFIX}${cardId}`
    : accountId
      ? `${ACCOUNT_PREFIX}${accountId}`
      : "all";

  const items = useMemo<SearchableSelectItem[]>(
    () => [
      { value: "all", label: "Todas as contas e cartões" },
      ...accounts.map((a) => ({
        value: `${ACCOUNT_PREFIX}${a.id}`,
        label: a.name,
        group: "Contas",
      })),
      ...cards.map((c) => ({ value: `${CARD_PREFIX}${c.id}`, label: c.name, group: "Cartões" })),
    ],
    [accounts, cards],
  );

  function setScope(next: string | null) {
    const params = new URLSearchParams(searchParams.toString());
    params.delete("conta");
    params.delete("cartao");
    if (next && next.startsWith(CARD_PREFIX)) {
      params.set("cartao", next.slice(CARD_PREFIX.length));
    } else if (next && next.startsWith(ACCOUNT_PREFIX)) {
      params.set("conta", next.slice(ACCOUNT_PREFIX.length));
    }
    startTransition(() => {
      router.push(`${pathname}?${params.toString()}`);
    });
  }

  return (
    <div className="w-44" aria-busy={isPending}>
      <SearchableSelect
        value={value}
        onValueChange={setScope}
        items={items}
        placeholder="Todas as contas e cartões"
        searchPlaceholder="Buscar conta ou cartão…"
        emptyMessage="Nenhuma conta ou cartão encontrado"
      />
    </div>
  );
}
