/**
 * Regra do banco: a compra feita no dia do fechamento (ou depois) entra na
 * fatura seguinte. Devolve o mês de referência da fatura (`YYYY-MM-01`).
 */
export function bankReferenceMonth(date: string, closingDay: number): string {
  const [y = 0, m = 1, d = 1] = date.split("-").map(Number);
  let year = y;
  let month = m;
  if (d >= closingDay) {
    month += 1;
    if (month > 12) {
      month = 1;
      year += 1;
    }
  }
  return `${year}-${String(month).padStart(2, "0")}-01`;
}
