import { describe, it, expect } from "vitest";
import { computeInvoiceDates } from "./invoice-dates";

describe("computeInvoiceDates", () => {
  it("places closing/due in the reference month when due > closing", () => {
    // Ultravioleta card configured as closing 4 / due 10.
    expect(computeInvoiceDates("2026-06-01", 4, 10)).toEqual({
      closingDate: "2026-06-04",
      dueDate: "2026-06-10",
    });
  });

  it("reproduces the dates a closing 11 / due 18 card would have stored", () => {
    // The June/2026 invoice was created while the card was still 11/18, which
    // is exactly why it shows 11/06 and 18/06 after the card was edited to 4/10.
    expect(computeInvoiceDates("2026-06-01", 11, 18)).toEqual({
      closingDate: "2026-06-11",
      dueDate: "2026-06-18",
    });
  });

  it("rolls the due date into the next month when due <= closing", () => {
    expect(computeInvoiceDates("2026-06-01", 20, 5)).toEqual({
      closingDate: "2026-06-20",
      dueDate: "2026-07-05",
    });
  });

  it("rolls the due date into next year when reference month is December", () => {
    expect(computeInvoiceDates("2026-12-01", 20, 5)).toEqual({
      closingDate: "2026-12-20",
      dueDate: "2027-01-05",
    });
  });

  it("clamps the closing day to the last day of a short month", () => {
    expect(computeInvoiceDates("2026-02-01", 31, 31).closingDate).toBe("2026-02-28");
  });

  it("clamps a next-month due day to that month's last day", () => {
    // due (30) <= closing (30) -> due rolls to February, clamped to the 28th.
    expect(computeInvoiceDates("2026-01-01", 30, 30).dueDate).toBe("2026-02-28");
  });
});
