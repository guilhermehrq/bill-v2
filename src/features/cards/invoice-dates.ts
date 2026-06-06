// Pure invoice-date math shared by the invoice-assignment trigger's TS twin
// (transactions/getOrCreateInvoiceId) and the card-edit recompute path.
//
// referenceMonth is YYYY-MM-DD with day=01 (as produced by fn_assign_invoice).
// The closing date sits in the reference month; the due date sits in the same
// month when it falls after closing, otherwise it rolls into the next month.
// Both are clamped to the last day of their target month.
export function computeInvoiceDates(
  referenceMonth: string,
  closingDay: number,
  dueDay: number,
): { closingDate: string; dueDate: string } {
  const [y, m] = referenceMonth.split("-").map(Number) as [number, number];
  const monthEnd = new Date(y, m, 0).getDate();
  const nextYear = m === 12 ? y + 1 : y;
  const nextMonth = m === 12 ? 1 : m + 1;
  const nextMonthEnd = new Date(nextYear, nextMonth, 0).getDate();

  const closingD = Math.min(closingDay, monthEnd);
  const closingDate = `${y}-${String(m).padStart(2, "0")}-${String(closingD).padStart(2, "0")}`;

  let dueDate: string;
  if (dueDay > closingDay) {
    const d = Math.min(dueDay, monthEnd);
    dueDate = `${y}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
  } else {
    const d = Math.min(dueDay, nextMonthEnd);
    dueDate = `${nextYear}-${String(nextMonth).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
  }

  return { closingDate, dueDate };
}
