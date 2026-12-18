"use client";

import { toast } from "sonner";
import { saveRuleAction } from "../rules-actions";
import type { Learned } from "../resolve/create";

// Depois de criar a partir da caixa: se o usuário mudou o nome ou a categoria sugeridos,
// oferece virar regra. A criação já valeu como histórico; a regra só nasce com o "sim".
export function offerAlwaysRule(learned: Learned) {
  if (!learned.changed || !learned.merchantKey) return;
  toast(`Aplicar sempre que vier "${learned.merchantKey}"?`, {
    description: `Vira "${learned.name}" nas próximas vezes.`,
    duration: 12000,
    action: {
      label: "Aplicar sempre",
      onClick: async () => {
        const r = await saveRuleAction({
          matchKey: learned.merchantKey,
          matchType: "exact",
          displayName: learned.name,
          categoryId: learned.categoryId,
          appliesTo: "any",
        });
        if (r.ok) toast.success(r.data.created ? "Regra criada" : "Regra atualizada");
        else toast.error(r.error);
      },
    },
  });
}
