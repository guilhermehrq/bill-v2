export type DomainId = "invoice" | "account" | "budget" | "goal" | "recurrence";

export type ProposalItem = {
  /** Único dentro da proposta. */
  id: string;
  domain: DomainId;
  action: "create" | "update" | "delete";
  /** Ex.: "Alterar: Mercado X". */
  title: string;
  /** "Antes → depois", uma por linha, já formatadas em pt-BR. */
  lines: string[];
  reason: string;
  risk: "normal" | "alert";
  riskLabel: string | null;
  /** Operação validada do domínio. */
  op: unknown;
  /** Estado lido na proposta, para revalidar ao aplicar. */
  before: unknown | null;
};

export type ChatProposalPayload = {
  kind: "chat";
  title: string;
  items: ProposalItem[];
  notes: string[];
  /** Ex.: "Fatura vai de R$ X para R$ Y". */
  footer: string | null;
  applied?: string[];
};

export type ApplyResult = { ok: boolean; error?: string };

export type BuildResult = {
  items: ProposalItem[];
  notes: string[];
  footer: string | null;
};

export type DomainHandler<Op = unknown> = {
  id: DomainId;
  /** Valida e enriquece; descarta o que não for do usuário e devolve notas dos descartes. */
  build(userId: string, ctx: Record<string, unknown>, ops: Op[]): Promise<BuildResult>;
  /** Revalida contra o estado atual e executa pelas ações existentes. */
  apply(userId: string, item: ProposalItem, confirmRisk: boolean): Promise<ApplyResult>;
};
