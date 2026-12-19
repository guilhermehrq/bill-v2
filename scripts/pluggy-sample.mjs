// Spike descartável: confirma o formato real das datas e das parcelas da Pluggy.
// Imprime SÓ fatos agregados (nunca descrição, id, valor, número de conta nem payload).
// Uso: node --env-file=.env.local scripts/pluggy-sample.mjs
const BASE = "https://api.pluggy.ai";
const { PLUGGY_CLIENT_ID, PLUGGY_CLIENT_SECRET, PLUGGY_ITEM_IDS } = process.env;

if (!PLUGGY_CLIENT_ID || !PLUGGY_CLIENT_SECRET) {
  console.error("Defina PLUGGY_CLIENT_ID e PLUGGY_CLIENT_SECRET.");
  process.exit(1);
}
const itemIds = (PLUGGY_ITEM_IDS ?? "")
  .split(",")
  .map((s) => s.trim())
  .filter(Boolean);
if (itemIds.length === 0) {
  console.error("PLUGGY_ITEM_IDS não definido: sem amostra real.");
  process.exit(2);
}

async function api(path, apiKey, init = {}) {
  const res = await fetch(`${BASE}${path}`, {
    ...init,
    headers: { "content-type": "application/json", ...(apiKey ? { "X-API-KEY": apiKey } : {}) },
    signal: AbortSignal.timeout(20_000),
  });
  if (!res.ok) throw new Error(`HTTP ${res.status} em ${path.split("?")[0]}`);
  return res.json();
}

const { apiKey } = await api("/auth", null, {
  method: "POST",
  body: JSON.stringify({ clientId: PLUGGY_CLIENT_ID, clientSecret: PLUGGY_CLIENT_SECRET }),
});

const from = new Date(Date.now() - 60 * 864e5).toISOString().slice(0, 10);

async function allTransactions(accountId) {
  const out = [];
  let cursor = null;
  do {
    const qs = new URLSearchParams({ accountId, dateFrom: from });
    if (cursor) qs.set("after", cursor);
    const page = await api(`/v2/transactions?${qs}`, apiKey);
    out.push(...(page.results ?? []));
    cursor = page.next ? new URLSearchParams(page.next).get("after") : null;
  } while (cursor);
  return out;
}

for (const itemId of itemIds) {
  const item = await api(`/items/${itemId}`, apiKey);
  console.log(
    `\n== ${item.connector?.name} | status=${item.status} | consentExpiresAt=${item.consentExpiresAt ?? "-"}`,
  );
  const accounts = await api(`/accounts?itemId=${itemId}`, apiKey);
  for (const acc of accounts.results ?? []) {
    const txs = await allTransactions(acc.id);
    const today = new Date().toISOString().slice(0, 10);
    const inst = txs.filter((t) => t.creditCardMetadata?.installmentNumber != null);
    const later = inst.filter((t) => t.creditCardMetadata.installmentNumber > 1);
    const signs = {};
    for (const t of txs) {
      const k = `${t.type}/${t.amount < 0 ? "neg" : "pos"}`;
      signs[k] = (signs[k] ?? 0) + 1;
    }
    console.log(`-- ${acc.type}/${acc.subtype} ••${String(acc.number ?? "").slice(-4)}`);
    console.log(`   total=${txs.length}`);
    console.log(
      `   date 00:00:00Z=${txs.filter((t) => String(t.date).endsWith("T00:00:00.000Z")).length}`,
    );
    console.log(`   com parcela=${inst.length}`);
    console.log(
      `   parcelas k>1=${later.length}; destas, date==purchaseDate=${
        later.filter(
          (t) =>
            String(t.date).slice(0, 10) ===
            String(t.creditCardMetadata.purchaseDate ?? "").slice(0, 10),
        ).length
      }`,
    );
    console.log(
      `   category nulo=${txs.filter((t) => !t.category).length}; merchant nulo=${txs.filter((t) => !t.merchant).length}`,
    );
    console.log(
      `   PENDING=${txs.filter((t) => t.status === "PENDING").length}; data futura=${txs.filter((t) => String(t.date).slice(0, 10) > today).length}`,
    );
    if (acc.type === "CREDIT") console.log(`   (type, sinal)=${JSON.stringify(signs)}`);
  }
}
