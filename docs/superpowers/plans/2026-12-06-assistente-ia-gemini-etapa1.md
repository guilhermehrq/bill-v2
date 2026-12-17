# Assistente de IA (Gemini) — Etapa 1 "Conferir com o PDF" — Plano de implementação

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Botão "Conferir com o PDF" na fatura: o usuário anexa o PDF do banco, o Gemini extrai as linhas, o app compara com a fatura, a IA propõe correções e o usuário aprova linha a linha antes de qualquer alteração.

**Architecture:** Rota de API recebe o PDF (≤ 4 MB) → Gemini extrai linhas (saída estruturada, Zod) → verificação da soma contra o total impresso → comparação determinística em código → Gemini propõe operações (`apagar`/`alterar`/`criar`) com ferramentas de leitura → proposta salva em `ai_proposals` → tela de aprovação → ação de servidor aplica cada operação selecionada pelas ações existentes. A IA nunca escreve no banco.

**Tech Stack:** Next.js 15 (rota de API + ações de servidor), Drizzle/Postgres (Supabase), Vitest + Testing Library, Zod, Vercel AI SDK (`ai`, `@ai-sdk/google`).

**Spec:** `docs/superpowers/specs/2026-12-06-assistente-ia-gemini-design.md`. A etapa 2 (chat) tem só o esboço no fim deste plano.

## Global Constraints

- PDF: somente `application/pdf`, **máximo 4 MB**, enviado por **rota de API** (não ação de servidor); acima disso, recusar com mensagem clara. O PDF **não é guardado**.
- Chave só no servidor: `GEMINI_API_KEY`. Sem a chave, botão e rota desligados. `GEMINI_MODEL` configurável (padrão de linha Flash; confirmar o identificador vigente em https://ai.google.dev/gemini-api/docs/models ao implementar). `GEMINI_BILLING_ENABLED` precisa ser `"true"` para aceitar PDF; sem ela, a tela avisa "modo de teste: não envie faturas reais" e a rota responde 403.
- Limite diário por usuário: 20 análises de PDF e 100 mensagens de chat (env `AI_DAILY_PDF_LIMIT`, `AI_DAILY_CHAT_LIMIT`).
- Proposta expira em **24 h**. Cada operação é revalidada ao aplicar; falha só aquela linha; cada operação é atômica por si; o relatório diz o que foi aplicado.
- Operações permitidas (conjunto fechado): `apagar`, `alterar`, `criar`. Campos de `alterar`: descrição, valor, data, fatura de destino, pago/não pago, categoria(s) já existentes. A IA nunca cria nem edita categorias.
- Valor alterado em transação com **várias divisões**: reescala proporcional, resto na maior divisão; a soma das divisões deve fechar com o valor.
- Valores em centavos inteiros. Créditos do banco = transação `income` com `creditCardId`, categoria "Reembolso" (id `95710078-660c-4b88-9489-983d846162ad`); valor do banco é positivo e o sinal vem do tipo. Linha do PDF com valor negativo ↔ `income`.
- **Nada é aplicado sem aprovação explícita linha a linha.** Faturas **paga, parcial ou atrasada/fechada** (status derivado `paid`, `partial`, `overdue` de `deriveInvoiceStatus`) exigem confirmação extra: linha desmarcada por padrão, selo de alerta e segundo aceite.
- `userId` vem sempre da sessão no servidor. Ferramentas de leitura têm o usuário fixado por closure.
- Apagar atua só na linha indicada. Se a linha é a **parcela 1 de uma série** com filhas (FK `installment_of_id ... ON DELETE CASCADE`), a operação é recusada.
- Regra do banco para fatura de destino: o dia de fechamento pertence à fatura **seguinte** (fechamento dia 2: compra em 01/11 → fatura de nov; em 02/11 → fatura de dez). Nunca depender do trigger `fn_assign_invoice` (ele usa a regra oposta); `invoiceId` é sempre explícito.
- Mensagens e UI em português do Brasil. Mensagens de commit no estilo `tipo(escopo): resumo` em português, terminando com a linha `Co-Authored-By` exigida pelo ambiente.

## Review Focus

1. PDF ilegível/escaneado ou com zero linhas → recusar, nenhuma proposta salva.
2. PDF de outro mês ou outro cartão (vencimento diferente da fatura aberta) → recusar com aviso.
3. Duas linhas de mesmo valor (duplicata) → comparação respeita multiplicidade (um lado com 2, outro com 1 sobra 1).
4. Apagar parcela 1 de série com filhas, ou operação com `transactionId` de outro usuário/outro cartão (inclusive vindo de texto injetado no PDF) → recusada.
5. Clique duplo em "Aplicar", ou aplicar de novo depois de aplicação parcial → nada é aplicado duas vezes.

## File Structure

Novos (todos em `src/features/ai/` salvo indicação):

| Arquivo | Responsabilidade |
|---|---|
| `config.ts` | Lê env, expõe `getAiConfig()` |
| `schemas.ts` | Zod: extração do PDF, operações, proposta |
| `matching.ts` | Puro: verificar total, comparar PDF × app |
| `splits.ts` | Puro: `rescaleSplits` |
| `risk.ts` | Puro: risco de fatura e efeito no total |
| `bank-invoice.ts` | Puro: mês de referência pela regra do banco |
| `usage.ts` | Cota diária por usuário |
| `proposals.ts` | Salvar/carregar/expirar propostas |
| `read-tools.ts` | Ferramentas de leitura para o Gemini |
| `gemini.ts` | Chamadas ao Gemini (extração, proposta) |
| `analyze-invoice.ts` | Orquestra a análise |
| `apply.ts` | Revalida e executa operações aprovadas |
| `actions.ts` | `"use server"`: `applyProposalAction` |
| `components/conferir-pdf-dialog.tsx`, `components/approval-list.tsx` | UI |
| `src/db/schema/ai.ts` + migração `drizzle/00NN_*.sql` | Tabelas `ai_proposals`, `ai_usage` |
| `src/app/api/ai/analyze-invoice/route.ts` | Upload e análise |
| `src/features/cards/invoice-ensure.ts` | `getOrCreateInvoiceId` extraído de `transactions/actions.ts` |

Modificados: `src/features/transactions/actions.ts` (importa `getOrCreateInvoiceId`), `src/features/cards/invoice-detail.tsx` e `src/app/(app)/cartoes/[cardId]/page.tsx` (botão e flags), `.env.example`, `package.json`, `src/db/schema/index.ts`.

Comandos: testes `pnpm vitest run <arquivo>`; tipos `pnpm typecheck`; lint `pnpm lint`.

---

### Task 1: Dependências, configuração e variáveis de ambiente

**Files:**
- Create: `src/features/ai/config.ts`, `src/features/ai/config.test.ts`
- Modify: `package.json` (via pnpm), `.env.example`

**Interfaces:**
- Produces: `getAiConfig(env?: Record<string, string | undefined>): AiConfig` com `AiConfig = { enabled: boolean; apiKey: string | undefined; model: string; billingEnabled: boolean; dailyPdfLimit: number; dailyChatLimit: number }`.

- [ ] **Step 1: Write the failing test** `config.test.ts`: (a) sem `GEMINI_API_KEY` → `enabled === false`; (b) com chave → `enabled === true`, `model` igual ao padrão, `dailyPdfLimit === 20`, `dailyChatLimit === 100`, `billingEnabled === false`; (c) `GEMINI_BILLING_ENABLED="true"` → `billingEnabled === true`; qualquer outro valor → `false`; (d) `AI_DAILY_PDF_LIMIT="5"` → `5`; valor inválido → cai no padrão 20.
- [ ] **Step 2: Run** `pnpm vitest run src/features/ai/config.test.ts` → FAIL (módulo não existe).
- [ ] **Step 3: Implement** `getAiConfig` em `config.ts` (função pura sobre o objeto `env`, padrão `process.env`). Instalar dependências: `pnpm add ai @ai-sdk/google`. Adicionar a `.env.example`, comentadas em português: `GEMINI_API_KEY`, `GEMINI_MODEL`, `GEMINI_BILLING_ENABLED`, `AI_DAILY_PDF_LIMIT`, `AI_DAILY_CHAT_LIMIT`.
- [ ] **Step 4: Run** o teste → PASS; `pnpm typecheck` → sem erros.
- [ ] **Step 5: Commit** `feat(ia): configuração do Gemini e variáveis de ambiente`.

---

### Task 2: Schemas do domínio (extração, operações, proposta)

**Files:**
- Create: `src/features/ai/schemas.ts`, `src/features/ai/schemas.test.ts`

**Interfaces:**
- Produces (Zod + tipos inferidos, todos exportados):
  - `statementLineSchema` → `StatementLine = { date: string /*YYYY-MM-DD*/; description: string; amountCents: number /*com sinal, int*/; installmentNumber: number | null; installmentTotal: number | null; cardLast4: string | null; kind: "purchase" | "international" | "fee" | "credit" }`
  - `statementExtractionSchema` → `StatementExtraction = { statementTotalCents: number; dueDate: string; lines: StatementLine[] }`
  - `operationSchema` (união discriminada por `type`) → `Operation`:
    - `{ id: string; type: "delete"; transactionId: string; reason: string; evidence: string }`
    - `{ id; type: "update"; transactionId: string; changes: { description?: string; amountCents?: number; date?: string; invoiceId?: string; isPaid?: boolean; categories?: { categoryId: string | null; amountCents: number }[] }; reason; evidence }`
    - `{ id; type: "create"; fields: { description: string; amountCents: number; kind: "expense" | "income"; date: string; invoiceId: string; categoryId: string | null /*null = usuário escolhe*/; installmentNumber?: number; installmentTotal?: number }; reason; evidence }`
  - `InvoiceRisk = "normal" | "alert"`
  - `StoredOperation = Operation & { risk: InvoiceRisk; riskLabel: string | null; before: unknown | null; effectCents: number }`
  - `ProposalPayload = { cardId: string; invoiceId: string; statementTotalCents: number; appTotalCents: number; operations: StoredOperation[]; notes: string[] }`

- [ ] **Step 1: Write failing tests** em `schemas.test.ts`: `operationSchema` aceita um `delete` válido; rejeita `type: "sql"`; rejeita `update` com `amountCents <= 0`; `create` aceita `categoryId: null`; `statementExtractionSchema` rejeita `lines` com `amountCents` não inteiro e data fora do formato.
- [ ] **Step 2: Run** `pnpm vitest run src/features/ai/schemas.test.ts` → FAIL.
- [ ] **Step 3: Implement** os schemas e tipos acima em `schemas.ts` (reaproveitar o padrão de `src/features/transactions/schemas.ts`: data por regex, valores inteiros).
- [ ] **Step 4: Run** → PASS; `pnpm typecheck`.
- [ ] **Step 5: Commit** `feat(ia): schemas de extração, operações e proposta`.

---

### Task 3: Verificação do total e comparação PDF × app (puro)

**Files:**
- Create: `src/features/ai/matching.ts`, `src/features/ai/matching.test.ts`, `src/features/ai/fixtures/dez-2026.ts`

**Interfaces:**
- Consumes: `StatementLine`, `StatementExtraction` (Task 2).
- Produces:
  - `AppTx = { id: string; date: string; description: string; amountCents: number /*despesa +, receita −*/; installmentNumber: number | null; installmentTotal: number | null }`
  - `verifyStatementTotal(e: StatementExtraction): { ok: boolean; sumCents: number; totalCents: number }` — ok quando a soma de `lines[].amountCents` é igual a `statementTotalCents` e há ao menos 1 linha.
  - `MatchResult = { matched: { line: StatementLine; tx: AppTx }[]; onlyPdf: StatementLine[]; onlyApp: AppTx[] }`
  - `matchStatement(lines: StatementLine[], txs: AppTx[]): MatchResult` — casa por valor com multiplicidade; desempate por data mais próxima e depois por descrição mais parecida.
- Fixture `fixtures/dez-2026.ts` exporta `PDF_AMOUNTS` (lista do Apêndice) e `buildAppAmounts()` = `PDF_AMOUNTS` menos `PDF_ONLY` mais `APP_ONLY` (Apêndice).

- [ ] **Step 1: Write failing tests** em `matching.test.ts`:
  - `verifyStatementTotal` ok quando soma = total; falha quando difere em 1 centavo; falha com `lines: []`.
  - `matchStatement` com `pdf=[4441]`, `app=[4441,4441]` → `onlyApp.length === 1`, `onlyPdf.length === 0`, `matched.length === 1`.
  - Valores quase iguais (`5562` no app × `5563` no PDF) **não** casam: aparecem um em cada lista.
  - Caso real: com a fixture, `onlyPdf` (valores ordenados) igual a `PDF_ONLY` ordenado, `onlyApp` igual a `APP_ONLY` ordenado, e `soma(app) − soma(pdf) === 50592`.
- [ ] **Step 2: Run** `pnpm vitest run src/features/ai/matching.test.ts` → FAIL.
- [ ] **Step 3: Implement** `matching.ts`: agrupar por `amountCents`, casar pares por menor distância de data; tudo o que restar vai para `onlyPdf`/`onlyApp`.
- [ ] **Step 4: Run** → PASS; `pnpm typecheck`.
- [ ] **Step 5: Commit** `feat(ia): comparação determinística do PDF com a fatura`.

---

### Task 4: Reescala de divisões, risco de fatura e regra de fatura do banco (puros)

**Files:**
- Create: `src/features/ai/splits.ts`, `src/features/ai/risk.ts`, `src/features/ai/bank-invoice.ts` e os respectivos `*.test.ts`

**Interfaces:**
- Consumes: `SplitInput` de `@/features/transactions/split-amounts`; `DerivedInvoiceStatus` de `@/features/cards/invoice-status`.
- Produces:
  - `rescaleSplits(splits: SplitInput[], newAmountCents: number): SplitInput[]` — proporcional ao valor atual, divisão fechando exatamente em `newAmountCents`, resto (positivo ou negativo) na **maior** divisão; nenhuma divisão com valor ≤ 0 (se ficaria, lança `Error("Não foi possível reescalar as divisões")`).
  - `classifyInvoiceRisk(status: DerivedInvoiceStatus): InvoiceRisk` — `paid | partial | overdue` → `"alert"`; `current | future` → `"normal"`.
  - `riskLabel(status: DerivedInvoiceStatus): string | null` — "Fatura paga", "Fatura parcialmente paga", "Fatura fechada (atrasada)"; `null` em `normal`.
  - `invoiceEffect(inv: { totalCents: number; paidCents: number }, deltaCents: number): { totalCents: number; paidCents: number; becomes: "paid" | "partial" | "unpaid"; diffCents: number }`.
  - `bankReferenceMonth(date: string, closingDay: number): string` — `YYYY-MM-01`; dia < `closingDay` → mês da data; dia ≥ `closingDay` → mês seguinte.

- [ ] **Step 1: Write failing tests:**
  - `rescaleSplits` com `[994, 2780, 2973]` (soma 6747) e novo valor `6748` → soma 6748, resto `+1` na divisão de 2973; com `[2350, 3213]` para `5563` → inalterado; nunca devolve divisão ≤ 0; soma sempre igual ao novo valor (varrer 50 casos com valores aleatórios fixos).
  - `classifyInvoiceRisk`: os cinco status.
  - `invoiceEffect({ totalCents: 100, paidCents: 100 }, +5)` → `becomes: "partial"`, `diffCents: 5`.
  - `bankReferenceMonth("2026-11-01", 2) === "2026-11-01"`, `("2026-11-02", 2) === "2026-12-01"`, `("2026-11-03", 2) === "2026-12-01"`, `("2026-12-31", 2) === "2027-01-01"`.
- [ ] **Step 2: Run** `pnpm vitest run src/features/ai/splits.test.ts src/features/ai/risk.test.ts src/features/ai/bank-invoice.test.ts` → FAIL.
- [ ] **Step 3: Implement** as quatro funções (maior-resto para a reescala; aritmética de mês sem `Date` com fuso).
- [ ] **Step 4: Run** → PASS; `pnpm typecheck`.
- [ ] **Step 5: Commit** `feat(ia): reescala de divisões, risco de fatura e regra de fatura do banco`.

---

### Task 5: Tabelas `ai_proposals` e `ai_usage` com RLS

**Files:**
- Create: `src/db/schema/ai.ts`, `drizzle/00NN_*.sql` (gerada)
- Modify: `src/db/schema/index.ts`, `tests/rls.test.ts`

**Interfaces:**
- Produces: `aiProposals` (`...tenantColumns`, `kind: text`, `payload: jsonb`, `status: text` com valores `pending | applied | expired | discarded`, `expiresAt: timestamptz`) e `aiUsage` (`...tenantColumns`, `day: date`, `kind: text`, `count: integer default 0`, índice único `(user_id, day, kind)`). Ambas exportadas de `@/db/schema`.

- [ ] **Step 1: Write the failing test** no `tests/rls.test.ts` (padrão do arquivo, pulado sem credenciais reais): usuário B não enxerga linhas de `ai_proposals` do usuário A.
- [ ] **Step 2: Implement** `ai.ts` seguindo `credit-card-invoices.ts`; exportar em `index.ts`; rodar `pnpm db:generate`; editar o SQL gerado acrescentando, no padrão de `drizzle/0002_rls_policies.sql`, `ENABLE ROW LEVEL SECURITY`, `GRANT SELECT, INSERT, UPDATE, DELETE ... TO authenticated`, a política `<tabela>_owner_all` e `ALTER COLUMN user_id SET DEFAULT auth.uid()` (padrão de `0003_user_id_defaults.sql`).
- [ ] **Step 3: Run** `pnpm typecheck`; aplicar a migração com `pnpm db:migrate` contra o banco **de teste/local** (nunca produção sem aviso ao usuário); `pnpm vitest run tests/rls.test.ts` → PASS (ou pulado sem credenciais, e neste caso registrar no PR que não rodou).
- [ ] **Step 4: Commit** `feat(ia): tabelas de propostas e de uso com RLS`.

---

### Task 6: Cota diária por usuário

**Files:**
- Create: `src/features/ai/usage.ts`, `src/features/ai/usage.test.ts`

**Interfaces:**
- Consumes: `aiUsage` (Task 5), `db`.
- Produces: `consumeQuota(userId: string, kind: "pdf" | "chat", limit: number): Promise<{ ok: true; used: number } | { ok: false; used: number; limit: number }>` — incremento atômico: `INSERT ... ON CONFLICT (user_id, day, kind) DO UPDATE SET count = ai_usage.count + 1 WHERE ai_usage.count < $limit RETURNING count`; se nada retornar, leu a contagem atual e devolve `ok: false`. O dia é o dia civil de São Paulo.
- Produces também (puro, testável): `quotaDay(now: Date): string` (`YYYY-MM-DD` em `America/Sao_Paulo`).

- [ ] **Step 1: Write failing tests:** `quotaDay(new Date("2026-12-07T02:30:00Z")) === "2026-12-06"`; `quotaDay(new Date("2026-12-07T03:00:00Z")) === "2026-12-07"`. Teste de `consumeQuota` com `db` simulado: devolve `ok: true` quando o upsert retorna linha e `ok: false` quando não retorna.
- [ ] **Step 2: Run** `pnpm vitest run src/features/ai/usage.test.ts` → FAIL.
- [ ] **Step 3: Implement** `quotaDay` e `consumeQuota`.
- [ ] **Step 4: Run** → PASS; `pnpm typecheck`.
- [ ] **Step 5: Commit** `feat(ia): cota diária por usuário`.

---

### Task 7: Propostas (salvar, carregar, expirar, marcar operações aplicadas)

**Files:**
- Create: `src/features/ai/proposals.ts`, `src/features/ai/proposals.test.ts`

**Interfaces:**
- Consumes: `aiProposals`, `ProposalPayload`.
- Produces:
  - `saveProposal(userId: string, kind: "invoice-pdf", payload: ProposalPayload): Promise<{ id: string; expiresAt: Date }>` (expira em 24 h).
  - `loadProposal(userId: string, id: string): Promise<{ id: string; status: string; expiresAt: Date; payload: ProposalPayload } | null>` — `null` se não existe ou é de outro usuário.
  - `isExpired(p: { expiresAt: Date; status: string }, now?: Date): boolean`.
  - `markOperationApplied(userId: string, id: string, operationId: string): Promise<void>` e `appliedOperationIds(payload: ProposalPayload & { applied?: string[] }): Set<string>` — guarda `applied: string[]` dentro do `payload` para impedir aplicar duas vezes.

- [ ] **Step 1: Write failing tests** (puros + `db` simulado): `isExpired` verdadeiro após 24 h e quando `status !== "pending"`; `loadProposal` devolve `null` para `userId` diferente; `appliedOperationIds` devolve o conjunto de ids já aplicados.
- [ ] **Step 2: Run** `pnpm vitest run src/features/ai/proposals.test.ts` → FAIL.
- [ ] **Step 3: Implement** as quatro funções.
- [ ] **Step 4: Run** → PASS; `pnpm typecheck`.
- [ ] **Step 5: Commit** `feat(ia): persistência e expiração de propostas`.

---

### Task 8: Ferramentas de leitura para o Gemini

**Files:**
- Create: `src/features/ai/read-tools.ts`, `src/features/ai/read-tools.test.ts`

**Interfaces:**
- Consumes: `searchTransactions` (`@/features/transactions/list-queries`), `getInvoiceByMonth` e `listInvoicesForCard` (`@/features/cards/invoice-queries`).
- Produces: `buildReadTools(userId: string): Record<string, Tool>` (tipo `Tool` do pacote `ai`) com quatro ferramentas, cada uma com schema Zod de entrada: `buscarTransacoes({ invoiceId?: string; from?: string; to?: string; text?: string; limit?: number })` (limite efetivo ≤ 100), `resumoFatura({ cardId: string; mes: string })`, `faturasDoCartao({ cardId: string })`, `totaisPorCategoria({ invoiceId: string })`. Todas somente leitura; `userId` vem da closure.

- [ ] **Step 1: Write failing tests** com as consultas simuladas: `buscarTransacoes` chama `searchTransactions` com o `userId` da closure (não o do argumento) e com `limit` limitado a 100 mesmo se o modelo pedir 5000; `totaisPorCategoria` soma por categoria e fecha com o total da fatura.
- [ ] **Step 2: Run** `pnpm vitest run src/features/ai/read-tools.test.ts` → FAIL.
- [ ] **Step 3: Implement** `buildReadTools` com `tool({ description, parameters, execute })` do AI SDK; `totaisPorCategoria` reaproveita `getInvoiceByMonth`/`byCategory` quando o `invoiceId` corresponde.
- [ ] **Step 4: Run** → PASS; `pnpm typecheck`.
- [ ] **Step 5: Commit** `feat(ia): ferramentas de leitura para a IA`.

---

### Task 9: Cliente Gemini (extração do PDF e proposta)

**Files:**
- Create: `src/features/ai/gemini.ts`, `src/features/ai/gemini.test.ts`

**Interfaces:**
- Consumes: `getAiConfig`, `statementExtractionSchema`, `operationSchema`, `buildReadTools`, `MatchResult` (Task 3).
- Produces:
  - `extractStatementFromPdf(pdf: Uint8Array): Promise<StatementExtraction>` — `generateObject` com o PDF como parte `file` (`mediaType: "application/pdf"`); instruções: ignorar seções "próximas faturas", datas em `YYYY-MM-DD` com o ano deduzido do vencimento, valores em centavos com sinal (crédito negativo), IOF e encargos como linhas `fee`, internacionais como `international`.
  - `proposeOperations(input: { cardId: string; invoiceId: string; userId: string; statement: StatementExtraction; match: MatchResult; invoices: { id: string; referenceMonth: string; status: string }[] }): Promise<{ operations: Operation[]; notes: string[] }>` — `generateObject` com `maxSteps: 5` e `buildReadTools(userId)`; schema de saída `{ operations: Operation[]; notes: string[] }`; a instrução diz que só pode usar `transactionId` e `invoiceId` recebidos no contexto.
  - `class AiUnavailableError extends Error` (sem chave) e `class AiExtractionError extends Error` (resposta inválida/erro do provedor).

- [ ] **Step 1: Write failing tests** simulando `ai` (`vi.mock("ai")` e `@ai-sdk/google`): `extractStatementFromPdf` lança `AiUnavailableError` sem chave; passa o PDF como parte `file` com `mediaType` `application/pdf`; converte erro do provedor em `AiExtractionError`; `proposeOperations` passa `maxSteps: 5` e as quatro ferramentas.
- [ ] **Step 2: Run** `pnpm vitest run src/features/ai/gemini.test.ts` → FAIL.
- [ ] **Step 3: Implement** as duas funções e as duas classes de erro.
- [ ] **Step 4: Run** → PASS; `pnpm typecheck`.
- [ ] **Step 5: Commit** `feat(ia): cliente Gemini para extrair o PDF e propor operações`.

---

### Task 10: `getOrCreateInvoiceId` extraído e inserção de parcela isolada

**Files:**
- Create: `src/features/cards/invoice-ensure.ts`, `src/features/ai/installment-row.ts`, `src/features/ai/installment-row.test.ts`
- Modify: `src/features/transactions/actions.ts` (remover a função local e importar de `invoice-ensure`)

**Interfaces:**
- Produces:
  - `getOrCreateInvoiceId(userId: string, cardId: string, referenceMonth: string, closingDay: number, dueDay: number): Promise<string>` (corpo idêntico ao atual, `import "server-only"`, **não** usar `"use server"`).
  - `insertInstallmentRow(userId: string, p: { creditCardId: string; invoiceId: string; description: string; amountCents: number; date: string; purchaseDate: string; categories: SplitInput[]; installmentNumber: number; installmentTotal: number; installmentOfId: string | null; type: "expense" | "income" }): Promise<string>` — insere a linha com `invoiceId` explícito, `isPaid: true`, divisões via `insertSplits` e `categoryId` via `primaryCategoryId`, tudo em uma transação.
  - `validateInstallmentRowInput(p): void` (puro) — lança se `installmentNumber` fora de `1..installmentTotal`, `amountCents ≤ 0` ou soma das `categories` ≠ `amountCents`.

- [ ] **Step 1: Write failing tests** para `validateInstallmentRowInput`: aceita `3/5` com divisões fechando; rejeita `6/5`, valor zero e soma divergente.
- [ ] **Step 2: Run** `pnpm vitest run src/features/ai/installment-row.test.ts` → FAIL.
- [ ] **Step 3: Implement** os três itens; trocar o uso em `actions.ts` pela importação, sem mudar comportamento.
- [ ] **Step 4: Run** `pnpm vitest run` (suíte inteira) → PASS (nada regride) e `pnpm typecheck`.
- [ ] **Step 5: Commit** `refactor(cartoes): extrai getOrCreateInvoiceId e adiciona inserção de parcela isolada`.

---

### Task 11: Orquestração da análise

**Files:**
- Create: `src/features/ai/analyze-invoice.ts`, `src/features/ai/analyze-invoice.test.ts`

**Interfaces:**
- Consumes: Tasks 2–4, 6–9; `getInvoiceByMonth`/`listInvoicesForCard`; `deriveInvoiceStatus`.
- Produces:
  - `analyzeInvoicePdf(p: { userId: string; cardId: string; invoiceId: string; pdf: Uint8Array }): Promise<{ ok: true; proposalId: string; summary: AnalysisSummary } | { ok: false; code: "mismatch_total" | "no_lines" | "wrong_invoice" | "invoice_not_found" | "ai_error"; message: string }>`
  - `AnalysisSummary = { appTotalCents: number; statementTotalCents: number; matchedCount: number; operations: StoredOperation[]; notes: string[] }`.
- Comportamento: (1) carrega a fatura e suas transações (somente do `userId`); (2) extrai; (3) `no_lines` se zero linhas; (4) `mismatch_total` se `verifyStatementTotal` falha, **sem salvar proposta**; (5) `wrong_invoice` se `dueDate` do PDF ≠ vencimento da fatura; (6) compara; (7) `proposeOperations`; (8) valida cada operação: `transactionId` pertence à fatura/cartão do usuário (senão descarta e registra em `notes`), `invoiceId` de destino pertence ao cartão, `create` da regra do banco coerente com `bankReferenceMonth`; (9) calcula `risk`, `riskLabel`, `before` (snapshot dos campos atuais) e `effectCents` por operação, usando o status derivado da fatura de origem **e** de destino; (10) salva a proposta.

- [ ] **Step 1: Write failing tests** com tudo simulado: `mismatch_total` não chama `saveProposal`; `no_lines`; `wrong_invoice` (vencimento diferente); operação com `transactionId` de outro cartão é descartada e aparece em `notes` (Review Focus 4); operação em fatura `paid` sai com `risk: "alert"`; caminho feliz salva a proposta com `appTotalCents` e `statementTotalCents` corretos.
- [ ] **Step 2: Run** `pnpm vitest run src/features/ai/analyze-invoice.test.ts` → FAIL.
- [ ] **Step 3: Implement** `analyzeInvoicePdf` conforme o comportamento acima.
- [ ] **Step 4: Run** → PASS; `pnpm typecheck`.
- [ ] **Step 5: Commit** `feat(ia): orquestra a análise do PDF da fatura`.

---

### Task 12: Aplicação das operações aprovadas

**Files:**
- Create: `src/features/ai/apply.ts`, `src/features/ai/apply.test.ts`

**Interfaces:**
- Consumes: `loadProposal`, `isExpired`, `markOperationApplied`, `appliedOperationIds` (Task 7); `createTransactionAction`, `updateTransactionAction`, `deleteTransactionAction` (`@/features/transactions/actions`); `insertInstallmentRow`, `getOrCreateInvoiceId` (Task 10); `rescaleSplits`, `classifyInvoiceRisk` (Task 4).
- Produces:
  - `type Selection = { operationId: string; confirmRisk: boolean; overrides?: { description?: string; categoryId?: string } }`
  - `type OpResult = { operationId: string; ok: boolean; error?: string }`
  - `applyOperations(userId: string, proposalId: string, selections: Selection[]): Promise<{ results: OpResult[]; error?: string }>` — nunca confia no cliente: lê a proposta; recusa tudo se expirada; para cada seleção, em ordem apagar → alterar → criar: pula se já aplicada; exige `confirmRisk` quando `risk === "alert"`; relê a transação e compara com `before` (diferente → falha só essa linha: "mudou desde a análise"); recusa `apagar` de parcela 1 com filhas; `alterar` com `amountCents` e várias divisões envia `categories` reescaladas por `rescaleSplits`; `criar` exige descrição e categoria (do `overrides` ou do próprio campo; senão falha), usa `createTransactionAction` para despesa/receita simples ou série a partir da parcela 1, e `insertInstallmentRow` quando `installmentNumber > 1`; marca como aplicada cada operação bem-sucedida.

- [ ] **Step 1: Write failing tests** com as ações e o `db` simulados: proposta expirada → nenhum efeito; operação `alert` sem `confirmRisk` → falha só essa linha e as demais seguem; `before` diferente do estado atual → falha só essa linha; `apagar` de parcela 1 com filhas → recusada; `alterar` valor de transação com 3 divisões → `updateTransactionAction` recebe `categories` somando o novo valor; `criar` sem categoria nem override → falha; aplicar duas vezes a mesma seleção → a segunda não chama nenhuma ação (Review Focus 5); `userId` de outro usuário → `{ error }` e nenhuma ação chamada.
- [ ] **Step 2: Run** `pnpm vitest run src/features/ai/apply.test.ts` → FAIL.
- [ ] **Step 3: Implement** `applyOperations` e os tipos.
- [ ] **Step 4: Run** → PASS; `pnpm typecheck`.
- [ ] **Step 5: Commit** `feat(ia): aplicação das operações aprovadas com revalidação`.

---

### Task 13: Rota de análise e ação de aplicação

**Files:**
- Create: `src/app/api/ai/analyze-invoice/route.ts`, `src/app/api/ai/analyze-invoice/route.test.ts`, `src/features/ai/actions.ts`, `src/features/ai/actions.test.ts`

**Interfaces:**
- Produces:
  - `POST /api/ai/analyze-invoice` (`export const maxDuration = 120`; `export const runtime = "nodejs"`): `multipart/form-data` com `file`, `cardId`, `invoiceId`. Respostas: 401 sem sessão; 503 `{ code: "disabled" }` sem chave; 403 `{ code: "billing_off" }` se `billingEnabled` é falso; 415 se não é PDF; 413 se > 4 MB; 429 `{ code: "quota" }` se a cota estourou; 422 com o `code` de `analyzeInvoicePdf` quando `ok: false`; 200 com `{ proposalId, summary }`.
  - `applyProposalAction(proposalId: string, selections: Selection[]): Promise<{ ok: true; results: OpResult[] } | { ok: false; error: string }>` (`"use server"`, `userId` da sessão, chama `applyOperations`, `revalidatePath("/cartoes")` e `revalidatePath("/extrato")`).

- [ ] **Step 1: Write failing tests** da rota (dependências simuladas): um teste por código de status acima (401, 503, 403, 415, 413, 429, 422, 200); a cota só é consumida depois das validações de tamanho/tipo. Teste da ação: sem sessão devolve `{ ok: false }`; com sessão chama `applyOperations` com o `userId` da sessão.
- [ ] **Step 2: Run** `pnpm vitest run src/app/api/ai src/features/ai/actions.test.ts` → FAIL.
- [ ] **Step 3: Implement** a rota (padrão de sessão: `createClient` de `@/lib/supabase/server`) e a ação.
- [ ] **Step 4: Run** → PASS; `pnpm typecheck`.
- [ ] **Step 5: Commit** `feat(ia): rota de análise do PDF e ação de aplicação`.

---

### Task 14: Interface — botão, diálogo e tela de aprovação

**Files:**
- Create: `src/features/ai/components/conferir-pdf-dialog.tsx`, `src/features/ai/components/approval-list.tsx`, `src/features/ai/components/approval-list.test.tsx`
- Modify: `src/features/cards/invoice-detail.tsx`, `src/app/(app)/cartoes/[cardId]/page.tsx`

**Interfaces:**
- Consumes: `AnalysisSummary`, `Selection`, `applyProposalAction`, `getAiConfig`.
- Produces:
  - `<ApprovalList summary={AnalysisSummary} proposalId={string} categoryOptions={...} onApplied={(r: OpResult[]) => void} />` — operações agrupadas (apagar, alterar, criar), cada uma com "antes → depois", motivo, evidência e checkbox; operações `alert` vêm **desmarcadas** com selo (`riskLabel`) e um segundo checkbox "Sei que esta fatura já está fechada/paga"; `criar` exige descrição e categoria preenchidas para habilitar a linha; rodapé com efeito no total ("fatura vai de R$ X para R$ Y; banco: R$ Z") e botão "Aplicar selecionadas" (desabilitado durante o envio, evita clique duplo).
  - `<ConferirPdfDialog cardId invoiceId aiEnabled billingEnabled />` — upload (aceita só PDF, avisa acima de 4 MB), estados de envio/erro (mensagens por `code`), aviso "modo de teste: não envie faturas reais" quando `billingEnabled` é falso e o botão de envio fica desabilitado.
  - `InvoiceDetailView` ganha as props opcionais `aiEnabled?: boolean` e `aiBillingEnabled?: boolean`; o botão "Conferir com o PDF" aparece ao lado de "Pagar fatura" só quando `aiEnabled`. `page.tsx` passa os valores de `getAiConfig()`.

- [ ] **Step 1: Write failing tests** de `ApprovalList` (Testing Library): operação normal vem marcada; operação `alert` vem desmarcada e só é aplicada com o segundo aceite marcado; `criar` sem descrição/categoria fica desabilitada; o clique em "Aplicar" chama `applyProposalAction` apenas com as selecionadas (com `confirmRisk` correto) e desabilita o botão até a resposta.
- [ ] **Step 2: Run** `pnpm vitest run src/features/ai/components` → FAIL.
- [ ] **Step 3: Implement** os dois componentes e integrar ao `invoice-detail.tsx`/`page.tsx`, seguindo os componentes de UI já usados em `src/features/cards` (`Card`, `Button`, diálogos como `pay-invoice-dialog.tsx`).
- [ ] **Step 4: Run** `pnpm vitest run` (suíte inteira), `pnpm typecheck`, `pnpm lint` → sem erros.
- [ ] **Step 5: Commit** `feat(ia): botão Conferir com o PDF e tela de aprovação`.

---

### Task 15: Aceite com o caso real e documentação

**Files:**
- Create: `src/features/ai/acceptance.test.ts`
- Modify: `README.md` (seção "Assistente de IA")

- [ ] **Step 1: Write the test** `acceptance.test.ts`: com a fixture `dez-2026` e o Gemini simulado, `analyzeInvoicePdf` devolve `appTotalCents − statementTotalCents === 50592`, `onlyPdf`/`onlyApp` conforme o Apêndice e nenhuma operação sobre transação de outro cartão.
- [ ] **Step 2: Run** `pnpm vitest run src/features/ai/acceptance.test.ts` → PASS.
- [ ] **Step 3: Documentar** no `README.md`: como obter a chave, as variáveis de ambiente, o aviso de privacidade (plano gratuito do Google pode usar os dados; ativar faturamento antes de enviar fatura real), limites e como rodar os testes.
- [ ] **Step 4: Verificação manual** (com chave gratuita e **dados de teste**): criar um cartão de teste, anexar um PDF de teste, conferir que a proposta aparece, que linhas de fatura paga vêm desmarcadas e que "Aplicar" só altera o selecionado. Registrar o resultado no PR.
- [ ] **Step 5: Commit** `docs(ia): documentação do assistente e teste de aceite`.

---

## Etapa 2 (esboço, a detalhar depois)

Chat geral em gaveta, acessível de qualquer tela: rota `POST /api/ai/chat` com `streamText`, ferramentas de leitura da Task 8 (ampliadas: orçamento do mês, totais por período), teto de 5 passos por mensagem, cota `chat` de 100/dia (anexar PDF no chat consome 1 da cota `pdf` e reutiliza `analyzeInvoicePdf`), ferramenta `propor_operacoes` que gera uma proposta exibida no mesmo `ApprovalList`. Conversa só no navegador (sem histórico no banco).

## Apêndice — fixture do caso real (dezembro/2026, Itaú Black)

`PDF_AMOUNTS` (132 valores em centavos, incluindo o IOF internacional de 403; soma = 1333490):

```
5800,41100,11410,5057,12554,12551,1399,1130,9115,3380,9391,5800,3469,2000,5000,2000,1995,3484,11187,4750,8988,5170,8787,1400,4807,2250,52094,2790,4788,5603,20076,1380,20000,13466,8718,15754,1998,3340,659,7914,4046,15661,5380,15000,10990,7070,799,31889,7650,3388,10420,3551,5762,4209,6747,3841,9085,-10,8525,5563,7506,-3,9040,-121,12075,9164,6810,3994,4990,10780,25510,5608,7562,12199,8444,1990,20467,4797,11162,5546,7750,42760,3585,2699,6630,6448,4841,7704,-2712,25883,10990,10003,4612,-2,5238,35059,1486,8065,6811,10539,9237,4115,3200,21850,4500,1790,11198,4441,7500,1647,2406,12933,5000,25849,68831,3215,5500,42128,9984,8670,12463,14848,90000,12519,11621,3997,15000,21494,12181,5500,11441,403
```

`PDF_ONLY` (14 valores que o app **não** tinha): `-2712, -121, -10, -3, -2, 3994, 3997, 5500, 5563, 5608, 6747, 9164, 12554, 68831`.

`APP_ONLY` (11 valores que o app tinha **a mais**): `4441, 4990, 5562, 5607, 6746, 7382, 7994, 8839, 23609, 25646, 68886`.

`buildAppAmounts()` = `PDF_AMOUNTS` sem os `PDF_ONLY` (um por ocorrência) mais os `APP_ONLY` → 129 valores com soma 1384082 (diferença de 50592 para o banco).
