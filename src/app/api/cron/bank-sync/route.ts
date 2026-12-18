import { NextResponse } from "next/server";
import { runSyncAll } from "@/features/bank-sync/run";

// Cron diário (vercel.json). A Vercel envia `Authorization: Bearer <CRON_SECRET>`.
// O cron só lê a API da Pluggy e grava a caixa de entrada: nunca cria transações.
export async function GET(request: Request) {
  const expected = process.env.CRON_SECRET;
  if (!expected) {
    return NextResponse.json({ error: "CRON_SECRET not configured" }, { status: 503 });
  }
  if (request.headers.get("authorization") !== `Bearer ${expected}`) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  try {
    const results = await runSyncAll();
    return NextResponse.json({
      ok: true,
      connections: results.length,
      inserted: results.reduce((n, r) => n + r.inserted, 0),
      errors: results.filter((r) => r.status === "error").length,
      ranAt: new Date().toISOString(),
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : "sync failed";
    return NextResponse.json({ ok: false, error: message }, { status: 500 });
  }
}

export const dynamic = "force-dynamic";
