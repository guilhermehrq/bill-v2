import { describe, expect, it } from "vitest";
import type { BankEntryRow } from "@/db/schema";
import { decideUpsert } from "./entry-diff";
import { entryHash, type NormalizedEntry } from "./normalize";

const CUTOFF = "2026-12-01";

function incoming(over: Partial<NormalizedEntry> = {}): NormalizedEntry {
  return {
    externalId: "ext-1",
    providerId: null,
    fingerprint: "fp-1",
    date: "2026-12-10",
    purchaseDate: null,
    effectiveDate: "2026-12-10",
    amountCents: 1000,
    direction: "out",
    descriptionRaw: "PG *IFOOD",
    installmentNumber: null,
    installmentTotal: null,
    bankStatus: "POSTED",
    ...over,
  };
}

function row(over: Partial<BankEntryRow> = {}, base: NormalizedEntry = incoming()): BankEntryRow {
  return {
    id: "row-1",
    userId: "u",
    createdAt: new Date(),
    updatedAt: new Date(),
    connectionId: "c",
    mappingId: "m",
    externalId: base.externalId,
    providerId: null,
    fingerprint: base.fingerprint,
    accountId: "a",
    creditCardId: null,
    date: base.date,
    purchaseDate: base.purchaseDate,
    effectiveDate: base.effectiveDate,
    amountCents: base.amountCents,
    direction: base.direction,
    descriptionRaw: base.descriptionRaw,
    merchantKey: "ifood",
    installmentNumber: null,
    installmentTotal: null,
    bankStatus: base.bankStatus,
    raw: {},
    status: "linked",
    suggestion: null,
    resolvedTransactionId: "tx-1",
    resolvedAt: new Date(),
    resolution: null,
    pairEntryId: null,
    changeBefore: null,
    changeAfter: null,
    previousStatus: null,
    firstSeenAt: new Date(),
    lastSeenAt: new Date(),
    missingCount: 0,
    lastPayloadHash: entryHash(base),
    supersededById: null,
    ...over,
  };
}

const run = (i: NormalizedEntry, existing: BankEntryRow | null, byFp: BankEntryRow | null = null) =>
  decideUpsert({ incoming: i, existing, resolvedByFingerprint: byFp, cutoff: CUTOFF });

describe("decideUpsert", () => {
  it("descarta o que tem data efetiva anterior ao corte", () => {
    expect(run(incoming({ effectiveDate: "2026-11-30" }), null)).toEqual({
      kind: "skip-before-cutoff",
    });
  });
  it("insere entrada nova", () => {
    expect(run(incoming(), null)).toEqual({ kind: "insert" });
  });
  it("herda a decisão quando há resolvida com a mesma impressão e outro id", () => {
    const old = row({ externalId: "old", id: "old-id" });
    expect(run(incoming({ externalId: "new" }), null, old)).toEqual({
      kind: "inherit",
      supersedes: "old-id",
    });
  });
  it("não herda se a entrada com a mesma impressão ainda está pendente", () => {
    const pending = row({ externalId: "old", id: "old-id", status: "pending" });
    expect(run(incoming({ externalId: "new" }), null, pending)).toEqual({ kind: "insert" });
  });
  it("entrada pendente só atualiza", () => {
    expect(run(incoming({ amountCents: 1200 }), row({ status: "pending" }))).toEqual({
      kind: "refresh-pending",
    });
  });
  it("resolvida com valor diferente vira changed, com antes e depois só de data, valor e descrição", () => {
    const d = run(incoming({ amountCents: 1200 }), row());
    expect(d).toEqual({
      kind: "changed",
      before: { date: "2026-12-10", amountCents: 1000, descriptionRaw: "PG *IFOOD" },
      after: { date: "2026-12-10", amountCents: 1200, descriptionRaw: "PG *IFOOD" },
    });
  });
  it("resolvida com data ou descrição diferentes vira changed", () => {
    expect(run(incoming({ date: "2026-12-11", effectiveDate: "2026-12-11" }), row()).kind).toBe(
      "changed",
    );
    expect(run(incoming({ descriptionRaw: "OUTRA" }), row()).kind).toBe("changed");
  });
  it("só PENDING para POSTED é atualização silenciosa", () => {
    const base = incoming({ bankStatus: "PENDING" });
    expect(run(incoming({ bankStatus: "POSTED" }), row({}, base))).toEqual({
      kind: "silent-update",
    });
  });
  it("igual é unchanged", () => {
    expect(run(incoming(), row())).toEqual({ kind: "unchanged" });
  });
  it("ignorada sem mudança relevante é unchanged; com mudança só atualiza o payload (nada a comparar no Bill)", () => {
    expect(run(incoming(), row({ status: "ignored", resolvedTransactionId: null }))).toEqual({
      kind: "unchanged",
    });
    expect(
      run(incoming({ amountCents: 1500 }), row({ status: "ignored", resolvedTransactionId: null }))
        .kind,
    ).toBe("silent-update");
  });
  it("superseded com mudança de valor vai para changed se estava resolvida", () => {
    expect(run(incoming({ amountCents: 1500 }), row({ status: "superseded" })).kind).toBe(
      "changed",
    );
  });
});
