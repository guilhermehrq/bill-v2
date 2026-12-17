import { accountDomain } from "./account";
import { invoiceDomain } from "./invoice";
import type { DomainHandler, DomainId } from "./types";

export const DOMAINS: Partial<Record<DomainId, DomainHandler<never>>> = {
  invoice: invoiceDomain as DomainHandler<never>,
  account: accountDomain as DomainHandler<never>,
};

export function getDomain(id: DomainId): DomainHandler {
  const d = DOMAINS[id];
  if (!d) throw new Error(`Domínio não registrado: ${id}`);
  return d as unknown as DomainHandler;
}
