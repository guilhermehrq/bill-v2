import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

// RLS integration test (ADR 007).
// Creates two users via the service_role admin client, inserts private data as each,
// then verifies each user can only read their own rows when authenticated.
//
// Requires real Supabase credentials in .env.local. Skipped when env vars look like
// the CI placeholders so the unit suite stays hermetic.

const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL;
const anonKey = process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY;
const serviceRoleKey = process.env.SUPABASE_SECRET_KEY;

const hasRealCredentials =
  supabaseUrl !== undefined &&
  anonKey !== undefined &&
  serviceRoleKey !== undefined &&
  !supabaseUrl.includes("placeholder") &&
  !anonKey.includes("placeholder") &&
  !serviceRoleKey.includes("placeholder");

const describeIfReal = hasRealCredentials ? describe : describe.skip;

type Ctx = {
  admin: SupabaseClient;
  userA: { id: string; email: string; password: string; client: SupabaseClient };
  userB: { id: string; email: string; password: string; client: SupabaseClient };
};

describeIfReal("RLS — accounts isolation between tenants", () => {
  const ctx = {} as Ctx;

  beforeAll(async () => {
    ctx.admin = createClient(supabaseUrl!, serviceRoleKey!, {
      auth: { autoRefreshToken: false, persistSession: false },
    });

    const stamp = Date.now();
    ctx.userA = await createTestUser(ctx.admin, `rls-a-${stamp}@test.local`);
    ctx.userB = await createTestUser(ctx.admin, `rls-b-${stamp}@test.local`);
  });

  afterAll(async () => {
    if (ctx.userA?.id) await ctx.admin.auth.admin.deleteUser(ctx.userA.id);
    if (ctx.userB?.id) await ctx.admin.auth.admin.deleteUser(ctx.userB.id);
  });

  it("user A cannot read user B's accounts", async () => {
    const { error: insertErrorA } = await ctx.userA.client
      .from("accounts")
      .insert({ name: "Conta A", type: "checking" });
    expect(insertErrorA).toBeNull();

    const { error: insertErrorB } = await ctx.userB.client
      .from("accounts")
      .insert({ name: "Conta B", type: "checking" });
    expect(insertErrorB).toBeNull();

    const { data: aSees } = await ctx.userA.client.from("accounts").select("name");
    const names = (aSees ?? []).map((r: { name: string }) => r.name);
    expect(names).toContain("Conta A");
    expect(names).not.toContain("Conta B");
  });

  it("user A cannot insert a row impersonating user B", async () => {
    const { error } = await ctx.userA.client
      .from("accounts")
      .insert({ name: "Forjada", type: "checking", user_id: ctx.userB.id });
    expect(error).not.toBeNull();
  });

  it("user B cannot read user A's ai_proposals", async () => {
    const expiresAt = new Date(Date.now() + 3_600_000).toISOString();
    // Escrita é só do servidor: insere com service role, em nome do usuário A.
    const { error } = await ctx.admin.from("ai_proposals").insert({
      user_id: ctx.userA.id,
      kind: "invoice_check",
      payload: {},
      status: "pending",
      expires_at: expiresAt,
    });
    expect(error).toBeNull();

    const { data: bSees } = await ctx.userB.client.from("ai_proposals").select("id");
    expect(bSees ?? []).toHaveLength(0);
  });

  // Open Finance (Pluggy): bank_connections e bank_entries são só do servidor (sem GRANT ao
  // authenticated); description_rules é do dono, com RLS.
  it("authenticated não lê bank_entries nem bank_connections, nem as próprias linhas", async () => {
    const { data: conn, error: connErr } = await ctx.admin
      .from("bank_connections")
      .insert({
        user_id: ctx.userA.id,
        external_item_id: `item-${Date.now()}`,
        institution_name: "Teste",
        status: "active",
      })
      .select("id")
      .single();
    expect(connErr).toBeNull();

    const { data: ownConns, error: e1 } = await ctx.userA.client
      .from("bank_connections")
      .select("id");
    expect(e1 !== null || (ownConns ?? []).length === 0).toBe(true);

    const { data: ownEntries, error: e2 } = await ctx.userA.client
      .from("bank_entries")
      .select("id");
    expect(e2 !== null || (ownEntries ?? []).length === 0).toBe(true);

    const { error: writeErr } = await ctx.userA.client
      .from("bank_entries")
      .insert({ user_id: ctx.userA.id, connection_id: conn?.id });
    expect(writeErr).not.toBeNull();
  });

  it("o admin escreve em bank_entries (caminho do cron)", async () => {
    const { data: conn } = await ctx.admin
      .from("bank_connections")
      .select("id")
      .eq("user_id", ctx.userA.id)
      .limit(1)
      .single();
    expect(conn?.id).toBeTruthy();
    // Sem conta/cartão a linha viola o CHECK de destino: o erro prova que o admin chegou à tabela
    // (um erro de permissão teria outro código, 42501).
    const { error } = await ctx.admin
      .from("bank_entries")
      .insert({ user_id: ctx.userA.id, connection_id: conn!.id });
    expect(error?.code).not.toBe("42501");
  });

  it("description_rules: cada usuário lê e escreve as próprias e não vê as do outro", async () => {
    const { error: a } = await ctx.userA.client
      .from("description_rules")
      .insert({ match_key: "padaria a", match_type: "exact", display_name: "Padaria A" });
    expect(a).toBeNull();
    const { error: b } = await ctx.userB.client
      .from("description_rules")
      .insert({ match_key: "padaria b", match_type: "exact", display_name: "Padaria B" });
    expect(b).toBeNull();

    const { data: aSees } = await ctx.userA.client.from("description_rules").select("match_key");
    const keys = (aSees ?? []).map((r: { match_key: string }) => r.match_key);
    expect(keys).toContain("padaria a");
    expect(keys).not.toContain("padaria b");

    const { error: forged } = await ctx.userA.client.from("description_rules").insert({
      match_key: "forjada",
      match_type: "exact",
      display_name: "x",
      user_id: ctx.userB.id,
    });
    expect(forged).not.toBeNull();
  });

  it("anon client sees nothing", async () => {
    const anon = createClient(supabaseUrl!, anonKey!, {
      auth: { persistSession: false },
    });
    const { data } = await anon.from("accounts").select("name");
    expect(data ?? []).toHaveLength(0);
  });
});

async function createTestUser(admin: SupabaseClient, email: string) {
  const password = `Pw-${Math.random().toString(36).slice(2)}-${Date.now()}`;

  const { data, error } = await admin.auth.admin.createUser({
    email,
    password,
    email_confirm: true,
  });
  if (error || !data.user) throw error ?? new Error("failed to create test user");

  const client = createClient(supabaseUrl!, anonKey!, {
    auth: { persistSession: false },
  });
  const { error: signInError } = await client.auth.signInWithPassword({ email, password });
  if (signInError) throw signInError;

  return { id: data.user.id, email, password, client };
}
