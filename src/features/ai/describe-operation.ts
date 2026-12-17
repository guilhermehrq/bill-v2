import { format } from "@/lib/money";
import type { StoredOperation } from "./schemas";

type Before = { description?: string; amountCents?: number; date?: string } | null;

export type DescribeNames = {
  category?: (id: string) => string | undefined;
  invoice?: (id: string) => string | undefined;
};

export function describeChange(op: StoredOperation, names: DescribeNames = {}): string {
  const catName = (id: string) => names.category?.(id) ?? "categoria";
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
    if (c.categories !== undefined) {
      parts.push(
        `categoria → ${c.categories.map((x) => (x.categoryId ? catName(x.categoryId) : "sem categoria")).join(", ")}`,
      );
    }
    if (c.invoiceId !== undefined) {
      const label = names.invoice?.(c.invoiceId);
      parts.push(label ? `muda para a fatura ${label}` : "muda de fatura");
    }
    if (c.isPaid !== undefined) parts.push(c.isPaid ? "marcar como pago" : "marcar como não pago");
    return `${was} → ${parts.join(", ")}`;
  }
  const f = op.fields;
  const parcel = f.installmentNumber ? ` (${f.installmentNumber}/${f.installmentTotal})` : "";
  const cat = f.categoryId ? ` · ${catName(f.categoryId)}` : "";
  return `Criar: ${f.description} · ${f.date} · ${format(f.amountCents)}${parcel}${cat} (${f.kind === "income" ? "receita" : "despesa"})`;
}
