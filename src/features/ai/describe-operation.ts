import { format } from "@/lib/money";
import type { StoredOperation } from "./schemas";

type Before = { description?: string; amountCents?: number; date?: string } | null;

export function describeChange(op: StoredOperation): string {
  const before = op.before as Before;
  const was = before
    ? `${before.description ?? ""} ${format(Math.abs(before.amountCents ?? 0))}`
    : "";
  if (op.type === "delete") return `Remover: ${was}`;
  if (op.type === "update") {
    const c = op.changes;
    const parts: string[] = [];
    if (c.amountCents !== undefined) parts.push(`valor → ${format(c.amountCents)}`);
    if (c.description !== undefined) parts.push(`descrição → ${c.description}`);
    if (c.date !== undefined) parts.push(`data → ${c.date}`);
    if (c.invoiceId !== undefined) parts.push("muda de fatura");
    if (c.isPaid !== undefined) parts.push(c.isPaid ? "marcar como pago" : "marcar como não pago");
    return `${was} → ${parts.join(", ")}`;
  }
  const f = op.fields;
  const parcel = f.installmentNumber ? ` (${f.installmentNumber}/${f.installmentTotal})` : "";
  return `Criar: ${f.date} · ${format(f.amountCents)}${parcel} (${f.kind === "income" ? "receita" : "despesa"})`;
}
