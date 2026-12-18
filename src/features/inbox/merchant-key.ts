// Prefixos de meio de pagamento que os bancos colocam antes do nome do estabelecimento.
// Ordem importa: os mais longos primeiro.
export const PAYMENT_PREFIXES: readonly string[] = [
  "transferencia recebida",
  "transferencia enviada",
  "compra cartao",
  "pix recebido",
  "pix enviado",
  "pagamento",
  "compra",
  "pagto",
  "cartao",
  "debito",
  "credito",
  "pix",
  "pag",
  "pg",
  "ted",
  "doc",
];

export function merchantKey(descriptionRaw: string): string {
  let s = descriptionRaw
    .normalize("NFD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .replace(/\d{1,2}\/\d{1,2}(?:\/\d{2,4})?/g, " ")
    .replace(/\d{3,}/g, " ")
    .replace(/[^a-z0-9 ]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  for (let stripped = true; stripped; ) {
    stripped = false;
    for (const p of PAYMENT_PREFIXES) {
      if (s === p) return "";
      if (s.startsWith(`${p} `)) {
        s = s.slice(p.length + 1).trim();
        stripped = true;
        break;
      }
    }
  }
  return s;
}
