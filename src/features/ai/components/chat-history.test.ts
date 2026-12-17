import { describe, expect, it } from "vitest";
import { MAX_HISTORY, trimHistory } from "./chat-history";

const msg = (i: number, role: "user" | "assistant") => ({ id: String(i), role, parts: [] });

describe("trimHistory", () => {
  it("mantém tudo quando cabe", () => {
    const m = [msg(1, "user"), msg(2, "assistant")];
    expect(trimHistory(m)).toEqual(m);
  });

  it("corta para as últimas mensagens e começa por uma mensagem de usuário", () => {
    const m = Array.from({ length: 60 }, (_, i) => msg(i, i % 2 === 0 ? "user" : "assistant"));
    const out = trimHistory(m);
    expect(out.length).toBeLessThanOrEqual(MAX_HISTORY);
    expect(out[0]?.role).toBe("user");
    expect(out.at(-1)).toBe(m.at(-1));
  });
});
