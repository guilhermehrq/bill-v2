import { beforeEach, describe, expect, it, vi } from "vitest";

const getUser = vi.fn();
const runSyncAll = vi.fn();
vi.mock("@/lib/supabase/server", () => ({
  createClient: async () => ({ auth: { getUser: () => getUser() } }),
}));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("./run", () => ({ runSyncAll: (...a: unknown[]) => runSyncAll(...a) }));
vi.mock("./connections-repo", () => ({ createDbConnectionsRepo: () => ({}) }));
vi.mock("./pluggy-client", () => ({
  createPluggyClient: () => {
    throw new Error("a API não pode ser chamada");
  },
}));

import {
  addConnectionAction,
  confirmRenewalAction,
  listPluggyAccountsAction,
  renewConnectionAction,
  runSyncNowAction,
  saveMappingAction,
} from "./actions";

const U = "11111111-1111-4111-8111-111111111111";
const ID = "22222222-2222-4222-8222-222222222222";

beforeEach(() => {
  getUser.mockReset();
  runSyncAll.mockReset();
  delete process.env.PLUGGY_CLIENT_ID;
  delete process.env.PLUGGY_CLIENT_SECRET;
  delete process.env.PLUGGY_ALLOWED_USER_ID;
});

const calls = [
  () => addConnectionAction({ itemId: "x" }),
  () => listPluggyAccountsAction(ID),
  () => saveMappingAction({ connectionId: ID, pluggyAccountId: "p", target: "ignore" }),
  () => renewConnectionAction({ connectionId: ID, newItemId: "n" }),
  () => confirmRenewalAction({ connectionId: ID, newItemId: "n", choices: [] }),
  () => runSyncNowAction(),
];

describe("guarda das ações", () => {
  it.each(calls.map((c, i) => [i, c] as const))(
    "ação %i sem sessão devolve erro",
    async (_i, call) => {
      getUser.mockResolvedValue({ data: { user: null } });
      expect(await call()).toMatchObject({ ok: false });
      expect(runSyncAll).not.toHaveBeenCalled();
    },
  );
  it.each(calls.map((c, i) => [i, c] as const))(
    "ação %i com sessão mas sem isPluggyUser devolve erro e não chama a API",
    async (_i, call) => {
      getUser.mockResolvedValue({ data: { user: { id: U } } });
      expect(await call()).toMatchObject({ ok: false });
      expect(runSyncAll).not.toHaveBeenCalled();
    },
  );
});
