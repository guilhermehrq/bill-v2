import { PgDialect } from "drizzle-orm/pg-core";
import { describe, expect, it, vi } from "vitest";

vi.mock("@/db", () => ({ db: {} }));

import type { BankEntryRow } from "@/db/schema";
import { assignCandidates, candidateWhere, type ScoredCandidate } from "./candidates";

const sc = (transactionId: string, score: number): ScoredCandidate => ({
  transactionId,
  score,
  band: score >= 80 ? "high" : score >= 60 ? "medium" : "low",
  explanation: "x",
});

describe("assignCandidates", () => {
  it("duas entradas iguais e um só lançamento: a primeira fica com ele, a segunda fica sem candidato", () => {
    const out = assignCandidates([
      { entryId: "e1", candidates: [sc("t1", 95)] },
      { entryId: "e2", candidates: [sc("t1", 95)] },
    ]);
    expect(out.get("e1")!.map((c) => c.transactionId)).toEqual(["t1"]);
    expect(out.get("e2")).toEqual([]);
  });

  it("maior nota vence a disputa, mesmo que a entrada venha depois", () => {
    const out = assignCandidates([
      { entryId: "e1", candidates: [sc("t1", 85)] },
      { entryId: "e2", candidates: [sc("t1", 95)] },
    ]);
    expect(out.get("e2")!.map((c) => c.transactionId)).toEqual(["t1"]);
    expect(out.get("e1")).toEqual([]);
  });

  it("quem perde passa a ter o segundo colocado como primeiro", () => {
    const out = assignCandidates([
      { entryId: "e1", candidates: [sc("t1", 95)] },
      { entryId: "e2", candidates: [sc("t1", 90), sc("t2", 70)] },
    ]);
    expect(out.get("e1")!.map((c) => c.transactionId)).toEqual(["t1"]);
    expect(out.get("e2")!.map((c) => c.transactionId)).toEqual(["t2"]);
  });

  it("devolve no máximo 3 por entrada, em ordem de nota", () => {
    const out = assignCandidates([
      {
        entryId: "e1",
        candidates: [sc("a", 50), sc("b", 90), sc("c", 70), sc("d", 60), sc("e", 45)],
      },
    ]);
    expect(out.get("e1")!.map((c) => c.transactionId)).toEqual(["b", "c", "d"]);
  });
});

describe("candidateWhere", () => {
  const entry = {
    userId: "u1",
    accountId: "acc-1",
    creditCardId: null,
    direction: "out",
    effectiveDate: "2026-12-10",
    installmentNumber: null,
  } as unknown as BankEntryRow;
  const q = new PgDialect().sqlToQuery(candidateWhere(entry, "2026-12-01"));

  it("filtra por usuário, destino, data >= corte e sem source_external_id", () => {
    expect(q.sql).toContain('"user_id"');
    expect(q.sql).toContain('"account_id"');
    expect(q.sql).toMatch(/"date" >= \$\d+/);
    expect(q.params).toContain("2026-12-01");
    expect(q.params).toContain("u1");
    expect(q.sql).toMatch(/"source_external_id" is null/i);
  });

  it("transferência manual de saída entra para entrada 'out'", () => {
    expect(q.sql).toContain('"transfer_direction"');
    expect(q.sql).toContain('"type"');
  });

  it("o corte vale para a data do candidato, não para a compra original", () => {
    expect(q.sql).not.toContain("purchase_date");
  });
});
