import type { StatementExtraction, StatementLine } from "./schemas";

export type AppTx = {
  id: string;
  date: string;
  description: string;
  /** despesa +, receita − */
  amountCents: number;
  installmentNumber: number | null;
  installmentTotal: number | null;
};

export type MatchResult = {
  matched: { line: StatementLine; tx: AppTx }[];
  onlyPdf: StatementLine[];
  onlyApp: AppTx[];
};

export function verifyStatementTotal(e: StatementExtraction): {
  ok: boolean;
  sumCents: number;
  totalCents: number;
} {
  const sumCents = e.lines.reduce((acc, l) => acc + l.amountCents, 0);
  return {
    ok: e.lines.length > 0 && sumCents === e.statementTotalCents,
    sumCents,
    totalCents: e.statementTotalCents,
  };
}

const DAY_MS = 86_400_000;

function dayDistance(a: string, b: string): number {
  return Math.abs(Date.parse(`${a}T00:00:00Z`) - Date.parse(`${b}T00:00:00Z`)) / DAY_MS;
}

function tokens(s: string): Set<string> {
  return new Set(
    s
      .toLowerCase()
      .normalize("NFD")
      .replace(/[̀-ͯ]/g, "")
      .split(/[^a-z0-9]+/)
      .filter(Boolean),
  );
}

function similarity(a: string, b: string): number {
  const ta = tokens(a);
  const tb = tokens(b);
  if (ta.size === 0 || tb.size === 0) return 0;
  let common = 0;
  for (const t of ta) if (tb.has(t)) common++;
  return common / (ta.size + tb.size - common);
}

/**
 * Casa por valor, com multiplicidade. Dentro do mesmo valor, os pares de
 * menor distância de data são formados primeiro; empate → descrição mais parecida.
 */
export function matchStatement(lines: StatementLine[], txs: AppTx[]): MatchResult {
  const linesByAmount = new Map<number, StatementLine[]>();
  for (const l of lines) {
    const list = linesByAmount.get(l.amountCents) ?? [];
    list.push(l);
    linesByAmount.set(l.amountCents, list);
  }
  const txsByAmount = new Map<number, AppTx[]>();
  for (const t of txs) {
    const list = txsByAmount.get(t.amountCents) ?? [];
    list.push(t);
    txsByAmount.set(t.amountCents, list);
  }

  const matched: MatchResult["matched"] = [];
  const onlyPdf: StatementLine[] = [];
  const onlyApp: AppTx[] = [];

  const amounts = new Set([...linesByAmount.keys(), ...txsByAmount.keys()]);
  for (const amount of amounts) {
    const ls = linesByAmount.get(amount) ?? [];
    const ts = txsByAmount.get(amount) ?? [];

    const pairs: { li: number; ti: number; dist: number; sim: number }[] = [];
    ls.forEach((l, li) =>
      ts.forEach((t, ti) =>
        pairs.push({
          li,
          ti,
          dist: dayDistance(l.date, t.date),
          sim: similarity(l.description, t.description),
        }),
      ),
    );
    pairs.sort((a, b) => a.dist - b.dist || b.sim - a.sim);

    const usedL = new Set<number>();
    const usedT = new Set<number>();
    for (const p of pairs) {
      if (usedL.has(p.li) || usedT.has(p.ti)) continue;
      usedL.add(p.li);
      usedT.add(p.ti);
      const line = ls[p.li];
      const tx = ts[p.ti];
      if (line && tx) matched.push({ line, tx });
    }
    ls.forEach((l, i) => !usedL.has(i) && onlyPdf.push(l));
    ts.forEach((t, i) => !usedT.has(i) && onlyApp.push(t));
  }

  return { matched, onlyPdf, onlyApp };
}
