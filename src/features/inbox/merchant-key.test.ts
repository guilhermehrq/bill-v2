import { describe, expect, it } from "vitest";
import { merchantKey } from "./merchant-key";

describe("merchantKey", () => {
  it.each([
    ["PG *IFOOD 88231", "ifood"],
    ["Pag*Uber Eats 02/03", "uber eats"],
    ["COMPRA CARTAO PADARIA SÃO JOSÉ", "padaria sao jose"],
    ["PIX ENVIADO Maria Silva", "maria silva"],
  ])("%s -> %s", (raw, key) => {
    expect(merchantKey(raw)).toBe(key);
  });
  it("tira sequências de 3+ dígitos, datas e espaços repetidos", () => {
    expect(merchantKey("LOJA   123456  10/12   CENTRO")).toBe("loja centro");
  });
  it("palavra de prefixo sozinha vira vazio sem lançar", () => {
    expect(merchantKey("TED")).toBe("");
  });
});
