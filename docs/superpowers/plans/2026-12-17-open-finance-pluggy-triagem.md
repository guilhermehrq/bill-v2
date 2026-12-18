# Open Finance (Pluggy) e caixa de entrada — Plano de implementação

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Sincronizar uma vez por dia as contas e cartões do Meu Pluggy para uma caixa de entrada (`bank_entries`), sugerir vínculo, nome e categoria pelo histórico, e só criar, vincular ou ignorar transações depois da decisão do usuário.

**Architecture:** Dois módulos novos, `src/features/bank-sync/` (cliente Pluggy, normalização, sincronização, conexões) e `src/features/inbox/` (análise, resolução e tela). O cron só lê a API e grava `bank_entries` (e roda a análise, que só grava `suggestion`). Nenhuma transação nasce fora de uma ação de servidor da triagem, que relê a entrada com o `userId` da sessão, revalida e chama o núcleo das ações de transação (extraído para funções que recebem `userId`).

**Tech Stack:** Next.js 15 (ações de servidor e rotas), Drizzle + Postgres (Supabase), Vitest, Vercel Cron, API REST da Pluggy (`https://api.pluggy.ai`).

**Spec:** `docs/superpowers/specs/2026-12-12-open-finance-pluggy-triagem-design.md` (aprovada em 2026-12-17, com a seção "Decisões da revisão de construtor"). Em conflito, a spec manda.

**Pré-requisito de ambiente:** `.env.local` com `PLUGGY_CLIENT_ID` e `PLUGGY_CLIENT_SECRET` (hoje o arquivo usa `CLIENT_ID`/`CLIENT_SECRET`; renomear), `PLUGGY_ALLOWED_USER_ID` (uuid do usuário do Bill) e, só para a Task 1, `PLUGGY_ITEM_IDS` (itemIds copiados do dashboard do Meu Pluggy, separados por vírgula). A autenticação com as credenciais foi testada em 2026-12-17 (HTTP 200).

**Branch:** `feat/open-finance-triagem`, criada a partir de `docs/open-finance-pluggy` (que tem a spec e este plano) ou do `main` depois de a branch de docs ser mergeada.

## Global Constraints

- Valores em centavos (`BIGINT`, sempre > 0); a direção vem de `direction`/`type`. Datas do Bill em GMT-3 (`todayInSaoPaulo` em `src/features/ai/today.ts`).
- **Nada vira transação sem decisão do usuário** (ou do lote que ele confirmou). O cron nunca chama ação de transação.
- **Nada anterior ao corte** é lido, vinculado ou alterado: candidatos de vínculo têm `date >= corte`; entradas com data anterior ao corte são descartadas no sync.
- `raw jsonb` e as credenciais nunca vão ao navegador nem a log. `bank_entries` e `bank_connections` **não têm GRANT para `authenticated`**: só o servidor (`db`) as lê, sempre com `eq(userId)`.
- Toda função exportada nova de servidor que lê ou grava dados recebe `userId` como parâmetro; ações de servidor tiram o `userId` da sessão, nunca do cliente.
- Tabelas novas com `tenantColumns` e RLS, no padrão das migrations 0010/0011/0013 (RLS escrito à mão no SQL gerado). Constraints `chk_<tabela>_<o_que>`, índices `idx_*`, únicos `uq_*`.
- Transação de cartão criada ou vinculada pela triagem tem **`invoiceId` explícito** (nunca o trigger `fn_assign_invoice`), pela regra do banco `bankReferenceMonth(date, closingDay)` de `src/features/ai/bank-invoice.ts` (dia de fechamento vai para a fatura seguinte) com `getOrCreateInvoiceId`.
- Mudança que afete fatura paga, parcial, fechada ou vencida usa `classifyInvoiceRisk`/`invoiceEffect` de `src/features/ai/risk.ts`: aviso claro, confirmação extra e **fora do lote**.
- Transações têm divisões de categoria; criação e alteração passam pelas ações que mantêm `transaction_category_splits` e `transactions.categoryId` (`insertSplits`/`replaceSplits`).
- Pluggy: `POST /auth` (apiKey de 2 h, uma vez por execução); `GET /v2/transactions` (cursor, 500 por página); novidades por `createdAtFrom` (último sync − 2 dias), revisão por `dateFrom` = maior entre corte e hoje − 45 dias; limite de 360 req/min. `/transactions` antigo está proibido (para em 2026-12-31).
- Sem `import "server-only"` em módulo que testes do Vitest importem diretamente; módulos que importam `@/db` são mockados nos testes que os alcançam (padrão de `ai/chat-acceptance.test.ts`).
- Textos de interface e docs em pt-BR. Commits `tipo(escopo): resumo` em pt-BR, terminando com a linha `Co-Authored-By: Claude Sonnet 5.5 <noreply@anthropic.com>`.
- Cada tarefa roda `pnpm vitest run <arquivos>`; o fim de cada parte roda `pnpm vitest run`, `pnpm typecheck` e `pnpm lint`. `pnpm build` não roda sem `DATABASE_URL`.

## Review Focus

Entradas e condições que a spec implica e que os testes por tarefa não cobririam sozinhos. Cada linha tem o teste na tarefa dona.

1. **Duas entradas iguais, um só lançamento do Bill** (duas compras de R$ 10 no mesmo dia, um lançamento manual): só uma pode ficar com o candidato; a outra vai para "criar". Dono: Task 11.
2. **Parcela repetindo a data da compra** e parcela `k > 1` anterior ao corte: não pode ser descartada pelo corte nem mover a data do lançamento do Bill. Dono: Tasks 4, 11 e 16.
3. **Item expirado ou leitura vazia**: lista vazia da Pluggy (`USER_AUTHORIZATION_EXPIRED`) não pode marcar tudo como "sumiu". Dono: Task 6.
4. **Duplo clique e dois lados da mesma transferência/pagamento**: aplicar duas vezes a mesma entrada (ou o par) cria uma só transação. Dono: Tasks 16 a 19 (resolução por comparação e troca atômica do status `pending`).
5. **Renovação com ids novos**: a entrada nova herda a decisão, a antiga fica `superseded`, o lançamento do Bill recebe o novo `source_external_id` e nada muda de valor, data ou categoria. Dono: Tasks 5 e 6.

## File Structure

| Arquivo                                                                        | Responsabilidade                                                                                 |
| ------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------ |
| `scripts/pluggy-sample.mjs`                                                    | Spike descartável: confirma o formato real das datas e das parcelas (só imprime fatos agregados) |
| `src/db/schema/bank-connections.ts`, `bank-entries.ts`, `description-rules.ts` | Tabelas novas                                                                                    |
| `src/db/schema/import-mappings.ts`, `transactions.ts`                          | Colunas novas no mapeamento; índice único de `source_external_id`                                |
| `drizzle/00NN_*.sql`                                                           | Migration com RLS/grants à mão                                                                   |
| `src/features/bank-sync/config.ts`                                             | `getPluggyConfig`, `isPluggyUser`                                                                |
| `src/features/bank-sync/pluggy-client.ts`                                      | Cliente HTTP da Pluggy                                                                           |
| `src/features/bank-sync/normalize.ts`                                          | Transação da Pluggy → `NormalizedEntry`                                                          |
| `src/features/bank-sync/entry-diff.ts`                                         | Decisão pura de upsert (novo, silencioso, `changed`, renovação)                                  |
| `src/features/bank-sync/sync.ts`, `sync-store.ts`                              | Orquestração e acesso a dados do sync                                                            |
| `src/features/bank-sync/connections.ts`, `actions.ts`, `queries.ts`            | Conexões, mapeamentos, corte, renovação                                                          |
| `src/features/bank-sync/components/`                                           | Tela de conexões e aviso de validade                                                             |
| `src/app/api/cron/bank-sync/route.ts`                                          | Cron diário                                                                                      |
| `src/lib/trigram.ts`                                                           | Similaridade de trigramas                                                                        |
| `src/features/inbox/merchant-key.ts`                                           | `merchantKey`                                                                                    |
| `src/features/inbox/score.ts`, `candidates.ts`                                 | Nota, faixas, atribuição gulosa                                                                  |
| `src/features/inbox/suggest-name.ts`, `special-cases.ts`, `analyze.ts`         | Nome e categoria, casos especiais, orquestração                                                  |
| `src/features/transactions/core.ts`                                            | Núcleos com `userId` extraídos das ações                                                         |
| `src/features/inbox/resolve/*.ts`, `actions.ts`, `batch.ts`                    | Resolução, ações de servidor e lote                                                              |
| `src/features/inbox/components/`, `src/app/(app)/importar/page.tsx`            | Tela da caixa de entrada                                                                         |
| `src/features/inbox/rules-actions.ts`                                          | Regras "aplicar sempre"                                                                          |

---

# Parte A — Fundação e sincronização (Tasks 1–8)

### Task 1: Amostra real do Pluggy (spike) e confirmação das decisões 2 e 4

**Files:**

- Create: `scripts/pluggy-sample.mjs`
- Modify: `.env.example` (nomes `PLUGGY_CLIENT_ID`, `PLUGGY_CLIENT_SECRET`, `PLUGGY_ALLOWED_USER_ID`, `PLUGGY_ITEM_IDS` comentado, só para o spike), `docs/superpowers/specs/2026-12-12-open-finance-pluggy-triagem-design.md` (seção "Decisões da revisão de construtor": resultado)

**Interfaces:**

- Consumes: `.env.local` (`PLUGGY_CLIENT_ID`, `PLUGGY_CLIENT_SECRET`, `PLUGGY_ITEM_IDS`).
- Produces: uma linha de ledger `Task 1: Ruling: <resultado>` e a spec atualizada. Decide se a exceção de `effectiveDate` (decisão 2) e a regra `00:00:00Z` (decisão 4) ficam como estão, mudam ou somem. As Tasks 4, 11 e 16 leem esse resultado.

Spike descartável: sem teste automatizado (exceção do TDD para protótipo, por ser leitura de API real).

- [ ] **Step 1: Escrever o script**

`node scripts/pluggy-sample.mjs` autentica, e para cada `itemId` de `PLUGGY_ITEM_IDS` chama `GET /items/{id}`, `GET /accounts?itemId=` e `GET /v2/transactions?accountId=&dateFrom=<hoje−60d>` (paginando). **Imprime só fatos agregados**, nunca descrição, id, valor, número de conta nem payload: nome do conector, `status`, `consentExpiresAt`, por conta (tipo, subtipo, últimos 4 dígitos): total de transações; quantas têm `date` terminando em `T00:00:00.000Z`; quantas com `creditCardMetadata.installmentNumber`; entre as parcelas com `installmentNumber > 1`, quantas têm `date` igual a `purchaseDate`; quantas com `category` nulo e com `merchant` nulo; quantas `PENDING` e quantas com data futura; para cartão, contagem de (`type`, sinal do valor).

- [ ] **Step 2: Rodar com os itemIds do usuário**

Run: `node scripts/pluggy-sample.mjs`
Expected: um bloco por item e conta com as contagens acima. Se `PLUGGY_ITEM_IDS` não estiver definido, registre `Task 1: Ruling: sem amostra real — seguem as decisões 2 e 4 da spec como estão, com testes para os dois formatos; reexecutar o spike antes do primeiro sync real` e siga para a Task 2.

- [ ] **Step 3: Registrar o resultado**

Atualize a seção "Decisões da revisão de construtor" da spec com o que foi observado (por emissor) e, se algo divergir, a regra nova. Anexe o `Ruling` ao ledger.

- [ ] **Step 4: Commit**

```bash
git add scripts/pluggy-sample.mjs .env.example docs/superpowers/specs/2026-12-12-open-finance-pluggy-triagem-design.md
git commit -m "chore(open-finance): spike de amostra real do Pluggy e resultado das decisões 2 e 4"
```

### Task 2: Tabelas, colunas e migration

**Files:**

- Create: `src/db/schema/bank-connections.ts`, `src/db/schema/bank-entries.ts`, `src/db/schema/description-rules.ts`, `drizzle/00NN_<nome gerado>.sql` (próximo número livre; `0014` pode estar reservada pelo plano da Etapa 3 da IA, então use o que `pnpm db:generate` entregar)
- Modify: `src/db/schema/import-mappings.ts`, `src/db/schema/transactions.ts`, `src/db/schema/index.ts`
- Test: `src/features/bank-sync/migration-grants.test.ts`

**Interfaces:**

- Produces (todos com `...tenantColumns`):
  - `bankConnections`: `provider` text default `'pluggy'`, `externalItemId` text, `institutionName` text, `institutionLogoUrl` text?, `consentExpiresAt` timestamptz?, `status` text (`active|expired|error`) default `active`, `lastSyncAt` timestamptz?, `lastSyncImportId` uuid?, `lastError` text?. Único `uq_bank_connections_user_item (user_id, external_item_id)`.
  - `importMappings` ganha `connectionId` uuid? (FK `bank_connections`, set null), `cutoffDate` date?, `externalLabel` text?.
  - `bankEntries`: identificação (`connectionId` FK cascade, `mappingId` FK set null, `externalId` text, `providerId` text?, `fingerprint` text); destino (`accountId` FK?, `creditCardId` FK?, check XOR); normalizados (`date` date, `purchaseDate` date?, `effectiveDate` date, `amountCents` bigint com check > 0, `direction` text `in|out`, `descriptionRaw`, `merchantKey`, `installmentNumber` smallint?, `installmentTotal` smallint?, `bankStatus` text `PENDING|POSTED`); `raw` jsonb; triagem (`status` text `pending|linked|created|ignored|changed|missing|superseded` default `pending`, `suggestion` jsonb?, `resolvedTransactionId` uuid? FK transactions set null, `resolvedAt` timestamptz?, `resolution` jsonb?, `pairEntryId` uuid?, `changeBefore` jsonb?, `changeAfter` jsonb?, `previousStatus` text?); controle (`firstSeenAt`, `lastSeenAt`, `missingCount` int default 0, `lastPayloadHash` text, `supersededById` uuid?). Único `uq_bank_entries_conn_external (user_id, connection_id, external_id)`; índices `idx_bank_entries_user_status_date (user_id, status, date)` e `idx_bank_entries_fingerprint (user_id, fingerprint)`.
  - `descriptionRules`: `matchKey`, `matchType` (`exact|contains`), `displayName`, `categoryId` FK set null, `appliesTo` text default `any`, `hits` int default 0, `lastUsedAt` timestamptz?. Único `uq_description_rules_user_key_type_scope`.
  - `transactions`: índice único parcial `uq_transactions_user_source_external (user_id, source_external_id) WHERE source_external_id IS NOT NULL` (hoje só existe o não único).
  - Exports `BankEntryRow`, `BankConnectionRow` (`$inferSelect`).

- [ ] **Step 1: Teste da migration (falha primeiro)**

`// @vitest-environment node`. O teste acha o arquivo em `drizzle/` que contém `bank_entries` (por `readdirSync`, sem número fixo) e verifica: (a) não existe `GRANT ... ON "bank_entries" TO authenticated` nem para `bank_connections`; (b) as duas têm `ENABLE ROW LEVEL SECURITY`; (c) `description_rules` tem `GRANT SELECT, INSERT, UPDATE, DELETE`, política `description_rules_owner_all FOR ALL` e `SET DEFAULT auth.uid()`; (d) existe o índice único parcial de `source_external_id`.

- [ ] **Step 2: Rodar e ver falhar**

Run: `pnpm vitest run src/features/bank-sync/migration-grants.test.ts`
Expected: FAIL (nenhum arquivo com `bank_entries`).

- [ ] **Step 3: Declarar o schema, gerar e completar a migration**

Escreva os arquivos de schema, exporte em `index.ts`, rode `pnpm db:generate` e acrescente à mão no SQL gerado o bloco de RLS: `ENABLE ROW LEVEL SECURITY` nas três tabelas novas e **nenhuma** política nem GRANT em `bank_entries` e `bank_connections`; para `description_rules` o padrão `GRANT` + `_owner_all` + `SET DEFAULT auth.uid()`. Antes de aplicar, confirme que nenhuma transação tem `source_external_id` repetido (`SELECT user_id, source_external_id, count(*) ... HAVING count(*) > 1`); a tabela nunca foi usada, então deve vir vazia.

- [ ] **Step 4: Rodar e ver passar, e typecheck**

Run: `pnpm vitest run src/features/bank-sync/migration-grants.test.ts && pnpm typecheck`
Expected: PASS e sem erros.

- [ ] **Step 5: Commit**

```bash
git add src/db/schema drizzle src/features/bank-sync/migration-grants.test.ts
git commit -m "feat(open-finance): tabelas de conexões, caixa de entrada e regras de descrição"
```

### Task 3: Configuração e cliente da Pluggy

**Files:**

- Create: `src/features/bank-sync/config.ts`, `src/features/bank-sync/pluggy-client.ts`
- Test: `src/features/bank-sync/config.test.ts`, `src/features/bank-sync/pluggy-client.test.ts`

**Interfaces:**

- Produces:
  - `getPluggyConfig(env = process.env): { enabled: boolean; clientId: string | null; clientSecret: string | null; allowedUserId: string | null }` (`enabled` só com id e secret).
  - `isPluggyUser(userId: string, env?): boolean` (true só se `enabled` e `allowedUserId === userId`).
  - `createPluggyClient(cfg, fetchFn = fetch)`: `{ getItem(itemId): Promise<PluggyItem>; listAccounts(itemId): Promise<PluggyAccount[]>; listTransactions(p: { accountId: string; dateFrom?: string; createdAtFrom?: string }): Promise<PluggyTransaction[]> }`. Autentica sob demanda uma vez e reutiliza a apiKey; pagina `GET /v2/transactions` pelo cursor; em 429 espera o `Retry-After` (máx. 3 tentativas); erro de API vira `PluggyError` com `status` e **sem** corpo da resposta nem credencial na mensagem.
  - Tipos zod-inferidos e tolerantes (campos extras ignorados): `PluggyItem {id,status,consentExpiresAt|null,connector:{name,imageUrl|null}}`, `PluggyAccount {id,type:'BANK'|'CREDIT',subtype,name,number|null,marketingName|null}`, `PluggyTransaction {id,description,amount,date,type:'DEBIT'|'CREDIT',status:'PENDING'|'POSTED',creditCardMetadata?:{installmentNumber,totalInstallments,purchaseDate?,totalAmount?},category|null,merchant|null,providerId?}`.

- [ ] **Step 1: Testes**

`config.test.ts`: sem `PLUGGY_CLIENT_ID` → `enabled=false`; com os dois → `true`; `isPluggyUser` é false para outro uuid e false sem `allowedUserId`.
`pluggy-client.test.ts` (fetch falso): faz `POST /auth` uma vez para várias chamadas; `listTransactions` segue `cursor` até acabar e junta as páginas, e a URL usa `/v2/transactions` (nunca `/transactions`); `createdAtFrom` e `dateFrom` vão na query; 429 com `Retry-After: 0` tenta de novo e passa; 401 vira `PluggyError` cuja `message` não contém o `clientSecret`.

- [ ] **Step 2: Rodar e ver falhar**

Run: `pnpm vitest run src/features/bank-sync/config.test.ts src/features/bank-sync/pluggy-client.test.ts`
Expected: FAIL (módulos inexistentes).

- [ ] **Step 3: Implementar** conforme as assinaturas, com `AbortSignal.timeout(20_000)` por chamada.
- [ ] **Step 4: Rodar e ver passar**

Run: `pnpm vitest run src/features/bank-sync`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/features/bank-sync/config.ts src/features/bank-sync/config.test.ts src/features/bank-sync/pluggy-client.ts src/features/bank-sync/pluggy-client.test.ts
git commit -m "feat(open-finance): cliente e configuração da Pluggy"
```

### Task 4: Normalização das transações

**Files:**

- Create: `src/features/bank-sync/normalize.ts`
- Test: `src/features/bank-sync/normalize.test.ts`

**Interfaces:**

- Consumes: `PluggyTransaction` (Task 3).
- Produces:
  - `type NormalizedEntry = { externalId: string; providerId: string | null; fingerprint: string; date: string; purchaseDate: string | null; effectiveDate: string; amountCents: number; direction: 'in' | 'out'; descriptionRaw: string; installmentNumber: number | null; installmentTotal: number | null; bankStatus: 'PENDING' | 'POSTED' }` (datas `AAAA-MM-DD`).
  - `normalizeTransaction(tx: PluggyTransaction, ctx: { accountKey: string }): NormalizedEntry` e `toBillDate(iso: string): string`.
  - `entryHash(e: NormalizedEntry): string` (hash de `date|amountCents|direction|descriptionRaw|bankStatus`, usado para `lastPayloadHash`).

Regras (spec, decisões 2 e 4; ajuste se a Task 1 mudou algo): `direction` vem de `type` (`DEBIT`→`out`, `CREDIT`→`in`), **não do sinal**, para conta e cartão; `amountCents = round(|amount| × 100)`; `toBillDate`: horário exatamente `00:00:00Z` é data de calendário (sem deslocar), qualquer outro horário converte de UTC para GMT-3; `effectiveDate = date`, exceto quando `installmentNumber > 1` e `date === purchaseDate`: aí `effectiveDate = purchaseDate + (k−1) meses` (fim de mês preservado); `fingerprint` = hash de `accountKey|date|amountCents|direction|descriptionRaw`, sem o id.

- [ ] **Step 1: Testes**

`'2026-12-10T00:00:00.000Z'` → `'2026-12-10'` (calendário); `'2026-12-10T02:30:00.000Z'` → `'2026-12-09'` (GMT-3); `'2026-12-10T15:00:00.000Z'` → `'2026-12-10'`; cartão `DEBIT` com valor 90.4 → `out`/9040; cartão `CREDIT` com valor −500 → `in`/50000 (pagamento); conta `CREDIT` positivo → `in`; parcela 2/12 com `date === purchaseDate` → `effectiveDate` é um mês depois (e 31/01 + 1 mês → 28/02); parcela 1/12 mantém `effectiveDate = date`; `fingerprint` não muda com outro `id`, muda com outro valor; sem `creditCardMetadata` → parcelas `null`.

- [ ] **Step 2: Rodar e ver falhar**

Run: `pnpm vitest run src/features/bank-sync/normalize.test.ts`
Expected: FAIL.

- [ ] **Step 3: Implementar** (usar `date-fns` para somar meses; hash com `node:crypto` `sha256`, hex).
- [ ] **Step 4: Rodar e ver passar**

Run: `pnpm vitest run src/features/bank-sync/normalize.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/features/bank-sync/normalize.ts src/features/bank-sync/normalize.test.ts
git commit -m "feat(open-finance): normalização das transações da Pluggy"
```

### Task 5: Decisão de upsert (função pura)

**Files:**

- Create: `src/features/bank-sync/entry-diff.ts`
- Test: `src/features/bank-sync/entry-diff.test.ts`

**Interfaces:**

- Consumes: `NormalizedEntry`, `entryHash` (Task 4), `BankEntryRow` (Task 2).
- Produces: `type UpsertDecision = { kind: 'insert' } | { kind: 'refresh-pending' } | { kind: 'silent-update' } | { kind: 'changed'; before: EntryChangeFields; after: EntryChangeFields } | { kind: 'inherit'; supersedes: string } | { kind: 'unchanged' }` e `decideUpsert(input: { incoming: NormalizedEntry; existing: BankEntryRow | null; resolvedByFingerprint: BankEntryRow | null; cutoff: string }): UpsertDecision | { kind: 'skip-before-cutoff' }`.

Regras (§3): `incoming.effectiveDate < cutoff` → `skip-before-cutoff`; sem `existing` e com `resolvedByFingerprint` (resolvida, de outro `externalId`) → `inherit`; sem nada → `insert`; `existing.status === 'pending'` → `refresh-pending`; resolvida com valor, data ou descrição diferentes → `changed`; só `PENDING`→`POSTED` → `silent-update`; igual → `unchanged`. Entrada `superseded` ou `ignored` com mudança de valor também vai para `changed` se estava resolvida; `ignored` sem mudança relevante é `unchanged`.

- [ ] **Step 1: Testes** (um por regra acima; mais: `inherit` não dispara se a entrada com mesma impressão ainda está `pending`; `changed` guarda antes e depois só de `date`, `amountCents`, `descriptionRaw`).
- [ ] **Step 2: Rodar e ver falhar**

Run: `pnpm vitest run src/features/bank-sync/entry-diff.test.ts`
Expected: FAIL.

- [ ] **Step 3: Implementar** a função pura.
- [ ] **Step 4: Rodar e ver passar**

Run: `pnpm vitest run src/features/bank-sync/entry-diff.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/features/bank-sync/entry-diff.ts src/features/bank-sync/entry-diff.test.ts
git commit -m "feat(open-finance): decisão pura de upsert das entradas do banco"
```

### Task 6: Sincronização, cron e "Buscar agora"

**Files:**

- Create: `src/features/bank-sync/sync-store.ts`, `src/features/bank-sync/sync.ts`, `src/app/api/cron/bank-sync/route.ts`
- Modify: `vercel.json` (cron `/api/cron/bank-sync`), `src/middleware.ts` (liberar `/api/cron/` da checagem de sessão, se hoje bloqueia; confirmar lendo o middleware), `.env.example`
- Test: `src/features/bank-sync/sync.test.ts`, `src/app/api/cron/bank-sync/route.test.ts`

**Interfaces:**

- Consumes: `createPluggyClient` (Task 3), `normalizeTransaction`, `entryHash` (Task 4), `decideUpsert` (Task 5).
- Produces:
  - `interface SyncStore` (implementado em `sync-store.ts` com `db`, e por um fake em memória nos testes): `listActiveConnections(userId?: string)`, `listMappings(connectionId)`, `findEntry(connectionId, externalId)`, `findResolvedByFingerprint(connectionId, fingerprint, excludeExternalId)`, `insertEntry`, `updateEntry`, `markSuperseded(oldId, newId)`, `relinkTransaction(transactionId, newExternalId)` (só `UPDATE transactions SET source_external_id`), `listWindowEntries(mappingId, dateFrom)`, `saveConnectionState`, `createImportRecord`, `finishImportRecord`.
  - `syncConnection(connectionId, deps: { store: SyncStore; client: PluggyClient; now?: Date }): Promise<SyncSummary>` com `SyncSummary { read; inserted; refreshed; changed; missing; superseded; skippedBeforeCutoff; status: 'ok' | 'expired' | 'error' }` e `syncAll(deps, userId?): Promise<SyncSummary[]>`.
  - `GET /api/cron/bank-sync` (Bearer `CRON_SECRET`, 503 sem a variável, 401 sem o header); `runSyncNowAction(): Promise<ActionResult<SyncSummary[]>>` em `src/features/bank-sync/actions.ts` (exige sessão e `isPluggyUser`).

Regras do sync (§3 mais decisão 3): `getItem`; se `status` é `LOGIN_ERROR` ou `USER_AUTHORIZATION_EXPIRED` (ou `consentExpiresAt` no passado) grava `expired`, **pula a conexão sem tocar em entradas nem em `missing_count`**; senão lê, por mapeamento (ignorando os que são "não importar"), as duas janelas (`createdAtFrom` = `lastSyncAt − 2 dias`; `dateFrom` = max(corte, hoje − 45 dias)), junta sem repetir por `id`, normaliza, aplica `decideUpsert`. Em `inherit`: cria a entrada nova já com o status e a resolução da antiga, chama `relinkTransaction` (decisão 3: só o id, nada de valor, data, descrição ou categoria), marca a antiga `superseded`. Em `changed`: grava `previousStatus`, `changeBefore`, `changeAfter` e muda o status; a transação do Bill **não** muda. `missing_count` só corre quando a leitura do mapeamento veio com sucesso **e** o item está `UPDATED`; entrada `superseded` nunca conta; 2 leituras seguidas sem ela → `missing` (se não resolvida, sai da caixa e vira `ignored` com `resolution = {auto: 'sumiu'}`); se reaparecer, zera e volta a `previousStatus`. Entrada com data futura é gravada, mas não aparece na triagem até a data chegar (a consulta da caixa filtra `date <= hoje`). Cada execução grava um `imports` (`source='pluggy'`, `filename` = `Instituição · AAAA-MM-DD`, contadores) e atualiza `last_sync_at`. Idempotente.

- [ ] **Step 1: Testes** (`sync.test.ts` com `FakeStore` e cliente falso; `route.test.ts` com `syncAll` mockado)
  - insere entradas novas como `pending` e grava o `imports`; rodar duas vezes no mesmo dia não duplica nada;
  - entrada anterior ao corte é descartada e contada em `skippedBeforeCutoff`; parcela `k>1` com data repetida usa `effectiveDate` e **não** é descartada quando a data prevista é ≥ corte;
  - resolvida com valor diferente → `changed` com antes e depois, e `relinkTransaction`/transações não são chamados;
  - `PENDING`→`POSTED` atualiza sem mudar o status;
  - renovação: id novo com mesma impressão de uma entrada `linked` → entrada nova `linked` com o mesmo `resolvedTransactionId`, antiga `superseded`, `relinkTransaction(txId, novoId)` chamado uma vez, e a antiga **não** vira `missing`;
  - item `LOGIN_ERROR` com lista vazia → conexão `expired`, nenhuma entrada muda, `missing_count` intacto;
  - item `UPDATED` e entrada sumida: 1ª leitura `missingCount=1`, 2ª `missing` (ou `ignored` automático se `pending`); reaparecendo, zera e volta ao status anterior;
  - falha de um mapeamento (cliente lança) não impede os outros nem apaga nada, e `status` fica `error`;
  - `route.test.ts`: 503 sem `CRON_SECRET`, 401 com segredo errado, 200 com segredo certo chamando `syncAll` uma vez.
- [ ] **Step 2: Rodar e ver falhar**

Run: `pnpm vitest run src/features/bank-sync/sync.test.ts src/app/api/cron/bank-sync/route.test.ts`
Expected: FAIL.

- [ ] **Step 3: Implementar** `sync-store.ts`, `sync.ts`, a rota (modelo: `src/app/api/cron/recurrences/route.ts`), `runSyncNowAction`, a entrada no `vercel.json` (`"0 14 * * *"`, 11h em GMT-3, depois do refresh diário do Meu Pluggy) e a liberação no middleware se for necessária. Em `.env.example` acrescente `PLUGGY_CLIENT_ID`, `PLUGGY_CLIENT_SECRET`, `PLUGGY_ALLOWED_USER_ID`.
- [ ] **Step 4: Rodar e ver passar**

Run: `pnpm vitest run src/features/bank-sync src/app/api/cron`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/features/bank-sync src/app/api/cron/bank-sync vercel.json src/middleware.ts .env.example
git commit -m "feat(open-finance): sincronização diária com o Pluggy"
```

### Task 7: Conexões, mapeamento de contas e renovação (ações de servidor)

**Files:**

- Create: `src/features/bank-sync/connections.ts`, `src/features/bank-sync/queries.ts`, `src/features/bank-sync/schemas.ts`
- Modify: `src/features/bank-sync/actions.ts`
- Test: `src/features/bank-sync/connections.test.ts`

**Interfaces:**

- Consumes: `createPluggyClient`, `isPluggyUser` (Task 3).
- Produces (ações de servidor, todas exigem sessão e `isPluggyUser`, devolvem `ActionResult`):
  - `addConnectionAction(input: { itemId: string })` → valida com `getItem`, grava a conexão; `itemId` repetido para o mesmo usuário é erro claro.
  - `listPluggyAccountsAction(connectionId)` → contas do item para o formulário de vínculo.
  - `saveMappingAction(input: { connectionId; pluggyAccountId; target: { type: 'account' | 'card'; id: string } | 'ignore'; cutoffDate: string })` → `BANK` só liga a conta, `CREDIT` só a cartão; destino precisa ser do usuário e não arquivado; `cutoffDate` padrão = dia 1 do mês corrente em GMT-3, formato e data reais validados; grava `externalLabel` (nome e número mascarado).
  - `renewConnectionAction(input: { connectionId; newItemId })` → `getItem(newItemId)`, remapeia pelo número mascarado e nome, e devolve `{ matched; needsConfirmation: { pluggyAccountId; candidates }[] }`; só troca `external_item_id` e os `sourceValue` depois da confirmação (`confirmRenewalAction`). Nenhuma entrada muda aqui.
  - `listRulesAction`/`deleteRuleAction` ficam na Task 21.
- Queries: `getConnectionsOverview(userId)` (conexão, mapeamentos, última sync, pendentes, validade, `daysToExpire`), nunca com `raw`.

- [ ] **Step 1: Testes** (db e cliente mockados): `BANK` para cartão é recusado; destino de outro usuário é recusado; `cutoffDate` inválido (`2026-02-31`) é recusado; sem `isPluggyUser` toda ação devolve erro e não chama a API; `addConnectionAction` com `itemId` que a API não reconhece não grava nada; renovação casa `Nubank ••1234` e deixa `needsConfirmation` o que não casar; `getConnectionsOverview` não inclui `raw` nem credencial.
- [ ] **Step 2: Rodar e ver falhar**

Run: `pnpm vitest run src/features/bank-sync/connections.test.ts`
Expected: FAIL.

- [ ] **Step 3: Implementar.**
- [ ] **Step 4: Rodar e ver passar**

Run: `pnpm vitest run src/features/bank-sync`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/features/bank-sync
git commit -m "feat(open-finance): conexões, mapeamento de contas e renovação"
```

### Task 8: Tela "Conexões bancárias" e aviso de validade

**Files:**

- Create: `src/app/(app)/configuracoes/conexoes/page.tsx`, `src/features/bank-sync/components/connections-view.tsx`, `src/features/bank-sync/components/expiry-alert.tsx`
- Modify: `src/app/(app)/configuracoes/page.tsx` (link para as conexões, só quando `isPluggyUser`), `src/app/(app)/layout.tsx` (renderizar `ExpiryAlert` quando houver conexão a ≤ 30 dias de expirar ou expirada)
- Test: `src/features/bank-sync/components/expiry-alert.test.tsx`

**Interfaces:**

- Consumes: ações e `getConnectionsOverview` (Task 7).
- Produces: página que redireciona para `/configuracoes` quando `!isPluggyUser(user.id)` (a função fica escondida); `ExpiryAlert({ daysToExpire: number | null; expired: boolean })` (não renderiza nada com `daysToExpire > 30` e sem expiração).

A tela: passo a passo curto de como pegar o `itemId` no Meu Pluggy, campo para colar, lista de contas do item com seletor de destino (só contas ou só cartões, conforme o tipo) e data de corte, estado da conexão (última sync, pendentes, validade), botão "Buscar agora" (`runSyncNowAction`), botão "Renovar" (cola o novo `itemId` na conexão existente e mostra a confirmação do remapeamento). A lista de regras entra na Task 21. Siga os componentes de `src/components/ui` e o padrão `useTransition` + `toast` de `settings-form.tsx`.

- [ ] **Step 1: Teste** do `ExpiryAlert`: 31 dias → vazio; 30 dias → mostra "expira em 30 dias"; `expired` → mostra o alerta de expirado; `null` → vazio.
- [ ] **Step 2: Rodar e ver falhar**

Run: `pnpm vitest run src/features/bank-sync/components`
Expected: FAIL.

- [ ] **Step 3: Implementar** o alerta (componente `alert.tsx` existente), a página e a visão.
- [ ] **Step 4: Rodar e ver passar; ao fim da Parte A rodar a suíte inteira**

Run: `pnpm vitest run src/features/bank-sync/components && pnpm vitest run && pnpm typecheck && pnpm lint`
Expected: tudo verde.

- [ ] **Step 5: Commit**

```bash
git add "src/app/(app)/configuracoes" "src/app/(app)/layout.tsx" src/features/bank-sync/components
git commit -m "feat(open-finance): tela de conexões bancárias e aviso de validade"
```

---

# Parte B — Análise (Tasks 9–14)

### Task 9: `merchantKey` e similaridade de trigramas

**Files:**

- Create: `src/features/inbox/merchant-key.ts`, `src/lib/trigram.ts`
- Test: `src/features/inbox/merchant-key.test.ts`, `src/lib/trigram.test.ts`

**Interfaces:**

- Produces: `merchantKey(descriptionRaw: string): string`; `PAYMENT_PREFIXES: readonly string[]` (configurável no código); `trigramSimilarity(a: string, b: string): number` (0 a 1, no estilo do `pg_trgm`: trigramas com 2 espaços à esquerda e 1 à direita por palavra, coeficiente de Jaccard).

- [ ] **Step 1: Testes**: `merchantKey('PG *IFOOD 88231') === 'ifood'`; `'Pag*Uber Eats 02/03'` → `'uber eats'`; `'COMPRA CARTAO PADARIA SÃO JOSÉ'` → `'padaria sao jose'`; `'PIX ENVIADO Maria Silva'` → `'maria silva'`; sequência de 3 ou mais dígitos, datas (`10/12`) e espaços repetidos saem; `'TED'` sozinho vira `''` sem lançar. `trigramSimilarity('ifood','ifood') === 1`; `('ifood','uber') < 0.2`; `('uber eats','ubereats') > 0.5`; simétrica; vazio vira 0.
- [ ] **Step 2: Rodar e ver falhar**

Run: `pnpm vitest run src/features/inbox/merchant-key.test.ts src/lib/trigram.test.ts`
Expected: FAIL.

- [ ] **Step 3: Implementar** (a `similarity` de `ai/matching.ts` é por tokens e não serve; esta é nova, sem mexer na outra).
- [ ] **Step 4: Rodar e ver passar**

Run: `pnpm vitest run src/features/inbox/merchant-key.test.ts src/lib/trigram.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/features/inbox/merchant-key.ts src/features/inbox/merchant-key.test.ts src/lib/trigram.ts src/lib/trigram.test.ts
git commit -m "feat(open-finance): chave de estabelecimento e similaridade de trigramas"
```

### Task 10: Nota de vínculo, faixas e explicação (funções puras)

**Files:**

- Create: `src/features/inbox/score.ts`
- Test: `src/features/inbox/score.test.ts`

**Interfaces:**

- Consumes: `trigramSimilarity` (Task 9).
- Produces: `type ScoreInput = { entry: { effectiveDate; amountCents; merchantKey; installmentNumber; installmentTotal; direction }; candidate: { date; amountCents; description; installmentNumber; installmentTotal; isPlanned: boolean; invoiceMonthDate?: string } }`; `scoreCandidate(i: ScoreInput): { score: number; band: 'high' | 'medium' | 'low'; explanation: string } | null` (`null` = descartado ou abaixo de 40); `bandOf(score: number): 'high' | 'medium' | 'low' | null`.

Pesos e faixas da spec §4: valor idêntico 50; até R$ 1,00 ou 1% 30; data ±1 dia 20, ±2 a 3 dias 12, ±4 a 7 dias 5; semelhança 0–20; mesmo número e total de parcela +20; número de parcela diferente quando os dois têm → descarta; previsto +5; alta ≥ 80, média 60–79, baixa 40–59. Janela de data: ±7 dias; para parcelas (entrada e candidato com número e total) a janela é o mês de fatura do candidato ±1 (`invoiceMonthDate`) e o sinal de data usa `effectiveDate`. A descrição do Bill entra **sem** o sufixo `(N/M)`.

- [ ] **Step 1: Testes**: valor e data idênticos + parcela igual (`2/12`) + previsto → alta e explicação `"mesmo valor, mesma data, parcela 2/12 igual"`; valor idêntico, 5 dias, descrição sem relação → 55 → baixa; valor diferente em R$ 0,50 (arredondamento) com data igual → média; parcela `3/12` contra `2/12` → `null`; fora de ±7 dias (não parcela) → `null`; parcela com `effectiveDate` no mês seguinte ao da fatura do candidato (dentro do ±1) → mantém candidato; nota < 40 → `null`; `bandOf(79) === 'medium'`, `bandOf(80) === 'high'`, `bandOf(39) === null`.
- [ ] **Step 2: Rodar e ver falhar**

Run: `pnpm vitest run src/features/inbox/score.test.ts`
Expected: FAIL.

- [ ] **Step 3: Implementar** com os pesos numa constante exportada `SCORE_WEIGHTS`.
- [ ] **Step 4: Rodar e ver passar**

Run: `pnpm vitest run src/features/inbox/score.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/features/inbox/score.ts src/features/inbox/score.test.ts
git commit -m "feat(open-finance): nota e faixas de confiança do vínculo"
```

### Task 11: Candidatos e atribuição sem disputa

**Files:**

- Create: `src/features/inbox/candidates.ts`
- Test: `src/features/inbox/candidates.test.ts`

**Interfaces:**

- Consumes: `scoreCandidate` (Task 10), `BankEntryRow` (Task 2).
- Produces:
  - `loadCandidates(userId: string, entry: BankEntryRow, cutoff: string): Promise<CandidateTx[]>` (consulta: mesmo destino, `date >= cutoff`, `source_external_id IS NULL`, mesmo sentido — `out` casa com `expense` ou `transfer` com `transfer_direction='out'`, `in` com `income` ou `transfer` de entrada —, `date` em ±7 dias, ou, para parcela, no mês de fatura ±1; sempre com `eq(userId)`).
  - `type CandidateTx = { id: string; date: string; amountCents: number; description: string; type: 'income'|'expense'|'transfer'; installmentNumber: number|null; installmentTotal: number|null; isPlanned: boolean; invoiceReferenceMonth: string|null }` (`isPlanned` = sem `source_external_id` e (`installment_of_id` preenchido ou `installment_number = 1` ou `recurrence_id`), como na spec §4).
  - `assignCandidates(entries: { entryId: string; candidates: ScoredCandidate[] }[]): Map<string, ScoredCandidate[]>`: atribuição gulosa pela maior nota; uma transação do Bill é o 1º candidato de no máximo uma entrada; quem perde recebe o próximo; devolve até 3 por entrada.

- [ ] **Step 1: Testes** (`assignCandidates` é pura; `loadCandidates` com `db` mockado só confere o filtro construído por um teste da função auxiliar `candidateWhere`): duas entradas de R$ 10 no mesmo dia e um só lançamento do Bill → a primeira (maior nota, ou a mais antiga no empate) fica com ele e a segunda fica sem candidato; entrada que perde passa a ter o 2º colocado como 1º; no máximo 3 candidatos; `candidateWhere` inclui o `userId`, `date >= corte` e `source_external_id IS NULL`; transferência manual de saída é candidata a entrada `out`; parcela `k>1` anterior ao corte, com lançamento previsto no mês certo, entra como candidata (o corte vale para a data do candidato, não para a compra original).
- [ ] **Step 2: Rodar e ver falhar**

Run: `pnpm vitest run src/features/inbox/candidates.test.ts`
Expected: FAIL.

- [ ] **Step 3: Implementar.**
- [ ] **Step 4: Rodar e ver passar**

Run: `pnpm vitest run src/features/inbox/candidates.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/features/inbox/candidates.ts src/features/inbox/candidates.test.ts
git commit -m "feat(open-finance): candidatos de vínculo e atribuição sem disputa"
```

### Task 12: Sugestão de nome e categoria pelo histórico

**Files:**

- Create: `src/features/inbox/suggest-name.ts`
- Test: `src/features/inbox/suggest-name.test.ts`

**Interfaces:**

- Consumes: `merchantKey`, `trigramSimilarity` (Task 9).
- Produces: `type NameSuggestion = { name: string; categoryId: string | null; confidence: 'high' | 'medium' | 'low'; origin: string }`; `suggestName(input: { userId: string; entry: { merchantKey; descriptionRaw; accountId: string | null; creditCardId: string | null; pluggyCategory: string | null }; deps: SuggestDeps }): Promise<NameSuggestion>`, com `SuggestDeps` injetável (`loadRules`, `loadResolvedByKey`, `loadManualHistory`, `loadCategoryMapping`) e uma implementação real em `suggest-queries.ts` (sempre com `eq(userId)`).

Ordem (§5, vence a primeira): 1) regra do usuário (`exact` antes de `contains`, respeita `appliesTo`) → alta, origem `"regra: iFood → Delivery"`; 2) entradas resolvidas com o mesmo `merchantKey`: o nome e a categoria da transação resultante, o mais frequente, empate pelo mais recente; alta com 2+ resoluções concordando, média com 1, origem `"como nas últimas N vezes"`; 3) histórico manual (todas as transações, inclusive antes do corte) por trigrama: média se ≥ 0,6, baixa entre 0,4 e 0,6, origem `"parecido com 'Uber Eats'"`; 4) categoria do Pluggy com mapeamento (`import_mappings.source_type='category'`): só categoria, baixa; 5) nada: nome = descrição bruta limpa com iniciais maiúsculas, categoria `null`, baixa.

- [ ] **Step 1: Testes** (deps falsas): regra `exact` vence `contains`; regra de outra conta (`appliesTo` ≠ destino) é ignorada; 2 resoluções concordando → alta, 1 → média; empate de frequência pega a mais recente; trigrama 0,65 → média e 0,5 → baixa e 0,3 → cai para o nível 4 ou 5; categoria do Pluggy sem mapeamento é ignorada; sem nada → `'Padaria Sao Jose'`-style (iniciais maiúsculas), `categoryId: null`; a `origin` nunca fica vazia.
- [ ] **Step 2: Rodar e ver falhar**

Run: `pnpm vitest run src/features/inbox/suggest-name.test.ts`
Expected: FAIL.

- [ ] **Step 3: Implementar** a função com as deps e `suggest-queries.ts` (o histórico manual pode usar `ILIKE` + trigrama em memória nas 200 mais recentes por `merchantKey`; o índice `idx_transactions_description_trgm` ajuda).
- [ ] **Step 4: Rodar e ver passar**

Run: `pnpm vitest run src/features/inbox/suggest-name.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/features/inbox/suggest-name.ts src/features/inbox/suggest-queries.ts src/features/inbox/suggest-name.test.ts
git commit -m "feat(open-finance): sugestão de nome e categoria pelo histórico"
```

### Task 13: Casos especiais (pagamento de fatura, transferência, estorno, parcelas)

**Files:**

- Create: `src/features/inbox/special-cases.ts`, `src/features/inbox/special-queries.ts`
- Test: `src/features/inbox/special-cases.test.ts`

**Interfaces:**

- Consumes: `NormalizedEntry`/`BankEntryRow`, `invoiceEffect` e `classifyInvoiceRisk` (`src/features/ai/risk.ts`), `deriveInvoiceStatus` (`src/features/cards/invoice-status.ts`).
- Produces: `type SpecialSuggestion = { action: 'payInvoice'; invoiceId: string; linkToTransactionId?: string } | { action: 'ignorePayment'; pairEntryId: string } | { action: 'invoiceShort'; invoiceId: string; missingCents: number } | { action: 'transfer'; pairEntryId: string | null; destinationAccountId: string | null } | { action: 'createRefund'; likelyPurchaseId: string | null } | { action: 'createInstallments'; from: number; total: number } | { action: 'createOneInstallment'; offerRest: { from: number; total: number } }`; `detectSpecialCase(entry, ctx: SpecialCtx): SpecialSuggestion | null` (pura, `SpecialCtx` traz as consultas já feitas) e `loadSpecialCtx(userId, entry)` em `special-queries.ts`.

Regras (§6): **pagamento de fatura** — saída em conta com valor igual ao saldo em aberto de uma fatura de cartão vinculado (ou descrição com padrão de pagamento e valor parecido), vencimento a ±5 dias; se já existe pagamento manual com a tag `pagamento-fatura` para a fatura, `linkToTransactionId` tem prioridade; se o valor do banco > saldo em aberto → `invoiceShort` com `missingCents`; o crédito correspondente no cartão → `ignorePayment` ligado pelo `pairEntryId`. **Transferência** — duas entradas de contas vinculadas diferentes, mesmo valor, sentidos opostos, ≤ 2 dias → `transfer` com `pairEntryId`; se só um lado é vinculado, `transfer` com `destinationAccountId = null` (o usuário escolhe). **Estorno** — entrada `in` no cartão com valor e descrição parecidos com compra recente → `createRefund`. **Parcela nova** — `installmentNumber = 1` e `total = N` sem vínculo → `createInstallments`; `k > 1` sem vínculo → `createOneInstallment` com `offerRest`. Rendimento, tarifa e IOF não têm regra própria.

- [ ] **Step 1: Testes** (casos puros com contexto montado à mão): saída de R$ 7.893,22 igual ao saldo da fatura Itaú Black vencendo em 3 dias → `payInvoice`; com pagamento manual `pagamento-fatura` existente → `payInvoice` traz `linkToTransactionId`; valor 100 acima do saldo → `invoiceShort` com `missingCents: 10000` e **não** `payInvoice`; crédito no cartão com valor do pagamento → `ignorePayment` com o `pairEntryId`; saída R$ 500 na conta A e entrada R$ 500 na conta B no dia seguinte → `transfer` nas duas com `pairEntryId` cruzado; mesmo par com 3 dias → `null`; só um lado vinculado → `transfer` sem destino; `in` de R$ 90,40 no cartão com compra de R$ 90,40 de 5 dias atrás de nome parecido → `createRefund` com `likelyPurchaseId`; parcela `1/6` sem vínculo → `createInstallments {from:1,total:6}`; `3/6` → `createOneInstallment` com `offerRest {from:4,total:6}`; compra comum sem nada → `null`.
- [ ] **Step 2: Rodar e ver falhar**

Run: `pnpm vitest run src/features/inbox/special-cases.test.ts`
Expected: FAIL.

- [ ] **Step 3: Implementar** a função pura e as consultas.
- [ ] **Step 4: Rodar e ver passar**

Run: `pnpm vitest run src/features/inbox/special-cases.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/features/inbox/special-cases.ts src/features/inbox/special-queries.ts src/features/inbox/special-cases.test.ts
git commit -m "feat(open-finance): reconhecimento de pagamento de fatura, transferência, estorno e parcelas"
```

### Task 14: Orquestração da análise e gancho no sync

**Files:**

- Create: `src/features/inbox/analyze.ts`, `src/features/inbox/analyze-store.ts`
- Modify: `src/features/bank-sync/sync.ts` (chamar `analyzePending` ao fim de cada conexão), `src/features/inbox/queries.ts` (novo: `listInbox`, `countPending`)
- Test: `src/features/inbox/analyze.test.ts`

**Interfaces:**

- Consumes: Tasks 9 a 13.
- Produces: `type Suggestion = { action: 'link' | 'create' | 'createInstallments' | 'createOneInstallment' | 'transfer' | 'payInvoice' | 'ignorePayment' | 'invoiceShort' | 'createRefund' | 'ignore'; confidence: 'high' | 'medium' | 'low'; candidates: { transactionId: string; score: number; band: 'high'|'medium'|'low'; explanation: string }[]; name: string | null; categoryId: string | null; origin: string; invoiceId?: string; pairEntryId?: string; destinationAccountId?: string | null; offerRest?: { from: number; total: number }; missingCents?: number; likelyPurchaseId?: string | null; linkToTransactionId?: string }`; `analyzeEntries(userId, entryIds: string[], deps?): Promise<void>` (grava `suggestion` e `pair_entry_id`; **só escreve `bank_entries`**); `listInbox(userId, filters: { destination?: string; confidence?: string; action?: string; tab: 'pending' | 'changed' | 'missing' | 'ignored' | 'resolved' }): Promise<InboxRow[]>` (sem `raw`; só `date <= hoje`; `pending` e `changed`); `countPending(userId): Promise<number>`.

Regras: ordem de decisão por entrada: caso especial → candidato de vínculo (se houver, `link` com a faixa do 1º) → `create` com `suggest-name`; sem candidato e sem caso especial, `create` com a confiança da sugestão de nome. Entradas futuras (`date > hoje`) não entram. A análise reavalia no sync do dia em que a data chega e quando o usuário muda algo (Task 19). Tolerância: falha da análise de uma entrada grava `suggestion = null` e segue.

- [ ] **Step 1: Testes** (deps falsas): entrada com candidato alto → `link` alta com `explanation`; sem candidato e histórico forte → `create` com nome e categoria e origem; parcela `1/12` → `createInstallments` (caso especial vence); duas entradas competindo pelo mesmo lançamento → uma `link` e a outra `create`; `analyzeEntries` só chama `update` em `bank_entries` (spy no `db`/store: nenhuma escrita em `transactions`); entrada futura é ignorada; erro numa entrada não impede as outras; `listInbox` filtra por `userId` e não devolve `raw`.
- [ ] **Step 2: Rodar e ver falhar**

Run: `pnpm vitest run src/features/inbox/analyze.test.ts`
Expected: FAIL.

- [ ] **Step 3: Implementar** e ligar no `syncConnection` (depois do upsert, sobre as entradas novas ou refeitas `pending`).
- [ ] **Step 4: Rodar e ver passar; ao fim da Parte B rodar a suíte inteira**

Run: `pnpm vitest run src/features/inbox/analyze.test.ts && pnpm vitest run && pnpm typecheck && pnpm lint`
Expected: tudo verde.

- [ ] **Step 5: Commit**

```bash
git add src/features/inbox src/features/bank-sync/sync.ts
git commit -m "feat(open-finance): análise das entradas e sugestão gravada na caixa"
```

---

# Parte C — Triagem e aplicação (Tasks 15–22)

### Task 15: Núcleos de transação com `userId`

**Files:**

- Create: `src/features/transactions/core.ts`
- Modify: `src/features/transactions/actions.ts` (as ações passam a ser cascas), `src/features/cards/invoice-actions.ts` (`payInvoiceAction` casca de `payInvoiceForUser`)
- Test: `src/features/transactions/core.test.ts`; os testes existentes de `actions` e `ai/apply` seguem verdes

**Interfaces:**

- Produces (todos recebem `userId` e **não** chamam `revalidatePath`, que fica na casca): `createTransactionForUser(userId, input: CreateTransactionInput, extra?: { sourceExternalId?: string; importId?: string; invoiceId?: string | null }): Promise<ActionResult<{ id: string; ids: string[] }>>` (transferência devolve os dois ids); `updateTransactionForUser(userId, id, input, extra?)`; `deleteTransactionForUser(userId, id, scope?)`; `createInstallmentsForUser(userId, params): Promise<{ ids: string[] }>` (a `createInstallments` hoje privada, agora devolvendo todos os ids e aceitando `firstExtra?: { sourceExternalId; importId }` para a 1ª parcela); `payInvoiceForUser(userId, input: PayInvoiceInput): Promise<ActionResult<{ ids: string[] }>>`.
- **`sourceExternalId` e `importId` NÃO entram nos schemas zod públicos** (`schemas.ts`): só o parâmetro `extra` interno os aceita, para um cliente nunca poder definir esses campos pela ação de servidor.

- [ ] **Step 1: Testes** (`core.test.ts`, `db` mockado): `createTransactionForUser` com `extra.sourceExternalId` grava a coluna; a ação pública `createTransactionAction` com `{...input, sourceExternalId: 'x'}` não grava (o schema o descarta); transferência devolve dois ids; `createInstallmentsForUser` devolve N ids e só a 1ª recebe `sourceExternalId`; `invoiceId` explícito em `extra` vence o trigger (a inserção leva `invoiceId`); nenhuma função de `core.ts` importa `next/cache` nem `requireUserId`. Rodar a suíte inteira antes e depois: o número de testes existentes que passam não cai.
- [ ] **Step 2: Rodar e ver falhar**

Run: `pnpm vitest run src/features/transactions/core.test.ts`
Expected: FAIL.

- [ ] **Step 3: Extrair** o núcleo de `createTransactionAction` (linhas 60–190), `updateTransactionAction`, `deleteTransactionAction`, `createInstallments` e `payInvoiceAction`, mantendo a ação como casca (`requireUserId` → núcleo → `revalidate`). Antes de editar, ler `ai/build-operations.ts` e `ai/installment-row.ts` (`insertInstallmentRow` já existe com `userId`) e reaproveitar o que servir em vez de duplicar. Registrar no ledger o que foi reaproveitado.
- [ ] **Step 4: Rodar e ver passar, mais a suíte inteira**

Run: `pnpm vitest run src/features/transactions src/features/ai src/features/cards && pnpm vitest run`
Expected: verde, sem teste existente quebrado.

- [ ] **Step 5: Commit**

```bash
git add src/features/transactions src/features/cards/invoice-actions.ts
git commit -m "refactor(transacoes): núcleos com userId extraídos das ações de servidor"
```

### Task 16: Resolver — vincular, ignorar, aplicar mudança, manter

**Files:**

- Create: `src/features/inbox/resolve/context.ts`, `src/features/inbox/resolve/link.ts`, `src/features/inbox/resolve/simple.ts`
- Test: `src/features/inbox/resolve/link.test.ts`, `src/features/inbox/resolve/simple.test.ts`

**Interfaces:**

- Consumes: `updateTransactionForUser` (Task 15), `invoiceEffect`/`classifyInvoiceRisk` (`ai/risk.ts`), `bankReferenceMonth`, `getOrCreateInvoiceId`.
- Produces (todas puras em relação ao cliente, recebem `userId`):
  - `claimEntry(userId, entryId, from: 'pending' | 'changed' | 'missing'): Promise<BankEntryRow | null>` — troca atômica do status para `resolving` (`UPDATE ... WHERE id AND user_id AND status = from RETURNING`); `null` se outra chamada ganhou. `releaseEntry` devolve o status em caso de erro. É o que impede o duplo clique (Review Focus 4).
  - `linkEntry(userId, entryId, p: { transactionId: string; acceptDiff: boolean; confirmedRisk: boolean; splits?: SplitInput[] }): Promise<ActionResult<{ transactionId: string }>>`.
  - `ignoreEntry(userId, entryId, p?: { pairToo?: boolean }): Promise<ActionResult>`; `applyChange(userId, entryId, p: { confirmedRisk: boolean }): Promise<ActionResult>`; `keepAsIs(userId, entryId): Promise<ActionResult>`; `confirmMissingDelete(userId, entryId): Promise<ActionResult>` (apaga a transação só neste chamado explícito) e `keepMissing(userId, entryId)`.
  - `previewLink(userId, entryId, transactionId): Promise<{ diff: { amountCents?: {from,to}; date?: {from,to} }; risk: { needsConfirm: boolean; message: string | null }; needsSplitAdjust: boolean }>`.

Regras do vínculo (§4): revalida na hora (entrada do usuário, `date >= corte`, transação do usuário, mesmo destino, sem `source_external_id`, mesmo sentido); grava `source_external_id`, `import_id` e `is_paid = true` (com `paid_at` se estava `false`); **valor e data passam a ser os do banco**, exceto **parcela `k > 1` com `effectiveDate ≠ date`, em que a data do Bill não é sobrescrita** (decisão 2) e só o valor muda; descrição, categoria e divisões ficam as do Bill; se o valor muda e há várias divisões, exige `splits` somando o novo valor, nada por proporção; mudança de data em cartão recalcula e envia `invoiceId` explícito; transferência vincula o par junto; fatura paga/parcial/fechada/vencida exige `confirmedRisk`; diferença de valor ou data exige `acceptDiff`. Vincular não cria nem apaga transação.

- [ ] **Step 1: Testes** (`db` e núcleos mockados): `claimEntry` devolve `null` na segunda chamada (duplo clique) e `linkEntry` não chama `updateTransactionForUser` quando perde a corrida; vincula com mesmo valor e data: grava `sourceExternalId`, `importId`, `isPaid:true`, `paidAt`; valor diferente sem `acceptDiff` → erro e nada muda; parcela `3/12` com data repetida: `updateTransactionForUser` recebe o valor novo e **não** a data; cartão com mudança de data manda `invoiceId` explícito pela regra do banco; fatura paga sem `confirmedRisk` → erro com a mensagem de `invoiceEffect`; várias divisões + valor novo sem `splits` → erro, e com `splits` que não somam → erro; transação de outro usuário → erro; data anterior ao corte → erro; transferência vincula os dois lados; `ignoreEntry` marca `ignored` com `resolution` e nada em `transactions`; `applyChange` aplica o `changeAfter` e volta a `linked`; `keepAsIs` volta ao `previousStatus` sem tocar em `transactions`; `confirmMissingDelete` chama `deleteTransactionForUser` uma vez, e `keepMissing` nenhuma vez.
- [ ] **Step 2: Rodar e ver falhar**

Run: `pnpm vitest run src/features/inbox/resolve`
Expected: FAIL.

- [ ] **Step 3: Implementar.**
- [ ] **Step 4: Rodar e ver passar**

Run: `pnpm vitest run src/features/inbox/resolve`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/features/inbox/resolve
git commit -m "feat(open-finance): resolução por vínculo, ignorar e alterações do banco"
```

### Task 17: Resolver — criar lançamento e compra parcelada

**Files:**

- Create: `src/features/inbox/resolve/create.ts`
- Test: `src/features/inbox/resolve/create.test.ts`

**Interfaces:**

- Consumes: `createTransactionForUser`, `createInstallmentsForUser`, `updateTransactionForUser` (Task 15), `claimEntry` (Task 16).
- Produces: `createFromEntry(userId, entryId, p: { name: string; categories: SplitInput[]; date?: string; amountCents?: number; invoiceId?: string | null; moveToNextOpenInvoice?: boolean; confirmedRisk: boolean; tags?: string[]; notes?: string; installments?: 'this' | 'all' | 'thisAndRest' }): Promise<ActionResult<{ transactionIds: string[] }>>`.

Regras: revalida destino, corte, categorias do usuário e tipo (receita/despesa) conforme a direção, e soma das divisões = valor; grava `source_external_id` e `import_id` na transação da própria entrada; cartão com `invoiceId` explícito (regra do banco, ou a escolhida pelo usuário; `moveToNextOpenInvoice` usa a próxima aberta) e `confirmedRisk` quando a fatura estiver paga, parcial, fechada ou vencida; `in` no cartão cria receita (estorno). **Parcela 1/N** (`'all'`): `createInstallmentsForUser` com N parcelas, a 1ª é a do banco (`sourceExternalId`), as demais previstas (`is_paid = true`, sem `source_external_id`), cada uma na fatura certa. **Parcela k>1**: `'this'` cria só a parcela (`description (k/N)`, `installment_number = k`) e `'thisAndRest'` cria também k+1..N; a mais antiga criada é a "pai", e como `fn_set_purchase_date` só roda em `BEFORE INSERT`, o caminho é **criar a mais antiga, corrigir `purchase_date` para a data de compra do banco com um UPDATE e só então criar as seguintes** com `installment_of_id` apontando para ela. Resolve o `pair` quando houver (Task 18).

- [ ] **Step 1: Testes**: cria despesa em conta com `sourceExternalId`/`importId` e marca a entrada `created` com `resolvedTransactionId`; cartão manda `invoiceId` explícito e **nunca** deixa o trigger decidir (a chamada ao núcleo leva `invoiceId` não nulo); fatura paga sem `confirmedRisk` → erro; `moveToNextOpenInvoice` usa a fatura aberta seguinte; categoria de despesa numa entrada `in` → erro; divisões que não somam → erro; categoria de outro usuário → erro; `1/6` com `'all'` cria 6 parcelas e só a primeira tem `sourceExternalId`; `3/6` com `'thisAndRest'` cria 3, 4, 5 e 6 nessa ordem e a ordem das chamadas é: insert da 3ª, UPDATE de `purchase_date`, inserts das demais com `installmentOfId` = id da 3ª; duas chamadas simultâneas na mesma entrada criam uma só vez (`claimEntry`); falha no meio da criação devolve o status da entrada a `pending` e não deixa a entrada marcada `created`.
- [ ] **Step 2: Rodar e ver falhar**

Run: `pnpm vitest run src/features/inbox/resolve/create.test.ts`
Expected: FAIL.

- [ ] **Step 3: Implementar.**
- [ ] **Step 4: Rodar e ver passar**

Run: `pnpm vitest run src/features/inbox/resolve`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/features/inbox/resolve/create.ts src/features/inbox/resolve/create.test.ts
git commit -m "feat(open-finance): criação de lançamentos e parcelas a partir da caixa"
```

### Task 18: Resolver — transferência, pagamento de fatura e pares

**Files:**

- Create: `src/features/inbox/resolve/transfer.ts`, `src/features/inbox/resolve/pay-invoice.ts`
- Test: `src/features/inbox/resolve/transfer.test.ts`, `src/features/inbox/resolve/pay-invoice.test.ts`

**Interfaces:**

- Consumes: `createTransactionForUser` (transferência), `payInvoiceForUser` (Task 15), `claimEntry` (Task 16).
- Produces: `resolveTransfer(userId, entryId, p: { destinationAccountId?: string; confirmedRisk?: boolean }): Promise<ActionResult<{ transactionIds: string[] }>>`; `resolvePayInvoice(userId, entryId, p: { invoiceId: string; amountCents?: number; confirmedRisk: boolean }): Promise<ActionResult>`; `resolvePairOnly(userId, entryId): Promise<ActionResult>` (marca o crédito do cartão como `ignored` com `resolution.pair`).

Regras: a transferência cria **uma** transferência (o par `transfer` do Bill) e resolve as **duas** entradas juntas (`pair_entry_id`), cada uma com o `source_external_id` do seu lado; com um lado só, exige `destinationAccountId` do usuário; o pagamento de fatura usa `payInvoiceForUser` (inclusive parcial), nunca com valor maior que o saldo em aberto (`invoiceShort` não oferece ação de pagar), grava `source_external_id` na saída da conta e resolve o crédito do cartão pelo `pair`; se existe pagamento manual para a fatura, a sugestão `link` tem prioridade e esta função recusa duplicar (erro "já existe pagamento lançado à mão").

- [ ] **Step 1: Testes**: transferência com par resolve as duas entradas, cria dois lados no Bill e cada lado leva o seu `sourceExternalId`; resolver o lado B depois de o A já ter resolvido o par é erro idempotente (nenhuma transação nova); destino de outro usuário → erro; `resolvePayInvoice` parcial atualiza o `paidCents` pelo núcleo e marca as duas entradas; valor > saldo → erro; fatura com pagamento manual `pagamento-fatura` → erro orientando a vincular; `claimEntry` perdido não cria nada; falha no meio devolve os dois status a `pending`.
- [ ] **Step 2: Rodar e ver falhar**

Run: `pnpm vitest run src/features/inbox/resolve/transfer.test.ts src/features/inbox/resolve/pay-invoice.test.ts`
Expected: FAIL.

- [ ] **Step 3: Implementar.**
- [ ] **Step 4: Rodar e ver passar**

Run: `pnpm vitest run src/features/inbox/resolve`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/features/inbox/resolve
git commit -m "feat(open-finance): transferência e pagamento de fatura pela caixa"
```

### Task 19: Ações de servidor da caixa e aprovação em lote

**Files:**

- Create: `src/features/inbox/actions.ts`, `src/features/inbox/batch.ts`, `src/features/inbox/schemas.ts`
- Test: `src/features/inbox/actions.test.ts`, `src/features/inbox/batch.test.ts`

**Interfaces:**

- Consumes: Tasks 14 a 18, `isPluggyUser`.
- Produces: ações de servidor (sessão obrigatória, `userId` da sessão, `isPluggyUser`, uuids e enums validados com zod, nada de `userId` no corpo): `linkAction`, `previewLinkAction`, `createAction`, `transferAction`, `payInvoiceAction2` (nome final a escolher sem colidir com a de cartões), `ignoreAction`, `applyChangeAction`, `keepAsIsAction`, `confirmMissingDeleteAction`, `keepMissingAction`, `reanalyzeAction`. Lote: `previewBatchAction(): Promise<ActionResult<{ count; totalCents; items: { entryId; label; action }[] }>>` e `confirmBatchAction(input: { entryIds: string[]; expected: { count: number; totalCents: number } }): Promise<ActionResult<{ applied: number; skipped: { entryId: string; reason: string }[] }>>`.

Regras do lote (§7): elegíveis só entradas `pending` com sugestão `high` cuja ação é `link` (sem diferença de valor), `create`, `createInstallments`, `ignorePayment` ou `transfer` com par; **ficam de fora** `payInvoice`, qualquer item com divergência de valor ou data no vínculo, itens que tocam fatura paga/parcial/fechada/vencida, `createOneInstallment` com `offerRest`, `invoiceShort` e `createRefund`. `confirmBatchAction` **relê e recalcula o conjunto no servidor** e recusa se `count` ou `totalCents` diferirem do que o usuário viu; aplica item por item com `claimEntry`, e a falha de um não impede os outros (vai em `skipped`). A sugestão gravada é só dica: cada item é revalidado pela função de resolução.

- [ ] **Step 1: Testes** (resolvedores mockados): toda ação sem sessão devolve erro e não chama resolvedor; sem `isPluggyUser` também; `entryId` que não é uuid → erro; o lote exclui `payInvoice`, divergência de valor, fatura de risco e `confirmBatchAction` com `expected` desatualizado (entrou mais um item) → erro sem aplicar nada; falha de um item cai em `skipped` e os outros são aplicados; item que virou `resolving` por outra chamada cai em `skipped`; o conjunto do `previewBatchAction` só inclui entradas do `userId` da sessão; nenhuma ação devolve `raw`.
- [ ] **Step 2: Rodar e ver falhar**

Run: `pnpm vitest run src/features/inbox/actions.test.ts src/features/inbox/batch.test.ts`
Expected: FAIL.

- [ ] **Step 3: Implementar**; depois de cada resolução, chamar `revalidatePath` de `/importar`, `/extrato`, `/cartoes`.
- [ ] **Step 4: Rodar e ver passar**

Run: `pnpm vitest run src/features/inbox`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/features/inbox
git commit -m "feat(open-finance): ações de servidor da caixa e aprovação em lote"
```

### Task 20: Tela "Caixa de entrada", contador no menu e gaveta pré-preenchida

**Files:**

- Modify: `src/app/(app)/importar/page.tsx`, `src/features/nav/nav-items.ts` (título "Caixa de entrada", sem `phase`), `src/features/nav/sidebar.tsx` (badge de pendentes via prop vinda de `(app)/layout.tsx`), `src/app/(app)/layout.tsx` (carregar `countPending` só para `isPluggyUser`), `src/features/transactions/transaction-drawer-store.ts` e `transaction-drawer.tsx` (`Defaults` ganha `description`, `amountCents`, `date`, `categoryId`, `notes`, `invoiceId` e `bankEntryId`; quando há `bankEntryId`, "Salvar" chama `createAction` da caixa em vez de `createTransactionAction`)
- Create: `src/features/inbox/components/inbox-view.tsx`, `inbox-row.tsx`, `batch-dialog.tsx`, `changed-view.tsx`, `missing-view.tsx`
- Test: `src/features/inbox/components/inbox-row.test.tsx`, `src/features/transactions/transaction-drawer-store.test.ts`

**Interfaces:**

- Consumes: `listInbox`, `countPending` (Task 14), ações (Task 19).
- Produces: página que redireciona para `/configuracoes` quando `!isPluggyUser` e mantém `ComingSoon` para os demais; `InboxRow({ row: InboxRow })` mostra origem, destino, data, descrição, valor, a ação sugerida com o botão principal, a explicação de confiança (●●● alta, ●●○ média, ●○○ baixa), alternativas (outro candidato, criar do zero, ignorar) e a **fatura de destino editável** nos cartões; abas "Alterados pelo banco", "Sumiram do banco", "Ignorados", "Resolvidos"; filtros por conta ou cartão, confiança e tipo; selo de risco e confirmação extra quando a fatura está paga, parcial, fechada ou vencida, com a opção "mover para a próxima fatura aberta"; o `BatchDialog` mostra quantos itens, o total e a lista resumida antes de confirmar.

- [ ] **Step 1: Testes**: `InboxRow` com sugestão `link` alta mostra "Vincular a …", a explicação e os botões Vincular, Outro, Criar, Ignorar; sugestão `invoiceShort` não mostra botão de pagar e mostra "faltam R$ X"; linha com risco de fatura mostra o selo e não oferece o botão rápido; `row` nunca inclui `raw` (tipo e teste com `expect(JSON.stringify(row))` sem a chave); o store do drawer: `openCreate({ description, amountCents, date, categoryId, bankEntryId })` guarda os defaults e `close()` limpa; abrir sem defaults mantém o comportamento atual.
- [ ] **Step 2: Rodar e ver falhar**

Run: `pnpm vitest run src/features/inbox/components src/features/transactions/transaction-drawer-store.test.ts`
Expected: FAIL.

- [ ] **Step 3: Implementar** com o padrão `useTransition` + `toast`, componentes de `src/components/ui`, e a visão desktop e mobile coerentes com o restante do app.
- [ ] **Step 4: Rodar e ver passar; verificar a tela no navegador com `pnpm dev` (usuário logado, dados de teste)**

Run: `pnpm vitest run src/features/inbox src/features/transactions && pnpm typecheck && pnpm lint`
Expected: verde.

- [ ] **Step 5: Commit**

```bash
git add "src/app/(app)" src/features/inbox/components src/features/nav src/features/transactions
git commit -m "feat(open-finance): tela da caixa de entrada, contador no menu e gaveta pré-preenchida"
```

### Task 21: Regras "aplicar sempre" e aprendizado

**Files:**

- Create: `src/features/inbox/rules-actions.ts`, `src/features/inbox/components/rules-list.tsx`, `src/features/inbox/components/apply-always-prompt.tsx`
- Modify: `src/features/bank-sync/components/connections-view.tsx` (lista de regras), `src/features/inbox/resolve/create.ts` (devolver `learned: { merchantKey; name; categoryId; changed: boolean }`)
- Test: `src/features/inbox/rules-actions.test.ts`

**Interfaces:**

- Produces: `saveRuleAction(input: { matchKey; matchType: 'exact' | 'contains'; displayName; categoryId: string | null; appliesTo: 'any' | string })`, `updateRuleAction(id, patch)`, `deleteRuleAction(id)`, `listRulesAction()`. Todas com sessão, `isPluggyUser`, `categoryId` e `appliesTo` conferidos como do usuário, `matchKey` normalizado por `merchantKey`.

Regras (§5): toda criação ou edição na triagem já vira histórico (nível 2) sem passo extra, e quando o usuário **muda** o nome ou a categoria sugeridos a UI oferece "aplicar sempre que vier `<merchantKey>`?"; o sim chama `saveRuleAction` (cria ou atualiza pelo único `uq_description_rules_user_key_type_scope`). `hits` e `last_used_at` sobem quando a regra vence a sugestão (na análise da Task 14).

- [ ] **Step 1: Testes**: salvar duas vezes a mesma chave atualiza em vez de duplicar; categoria de outro usuário → erro; `matchKey` vazio → erro; excluir regra de outro usuário → erro e nada some; `appliesTo` com uuid que não é conta nem cartão do usuário → erro; a oferta só aparece quando nome ou categoria diferem da sugestão (teste do predicado puro `shouldOfferRule(suggested, final)`).
- [ ] **Step 2: Rodar e ver falhar**

Run: `pnpm vitest run src/features/inbox/rules-actions.test.ts`
Expected: FAIL.

- [ ] **Step 3: Implementar.**
- [ ] **Step 4: Rodar e ver passar**

Run: `pnpm vitest run src/features/inbox`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/features/inbox src/features/bank-sync/components
git commit -m "feat(open-finance): regras aplicar sempre e aprendizado pela triagem"
```

### Task 22: Segurança, documentação e CI

**Files:**

- Modify: `tests/rls.test.ts` (casos das tabelas novas), `README.md` (seção "Open Finance (Pluggy)": como obter o `itemId`, variáveis, corte, o que o cron faz e não faz, renovação anual), `.env.example`, `.github/workflows/*.yml` (se alguma variável nova for lida na importação)
- Test: `tests/rls.test.ts`, `src/features/bank-sync/no-raw-leak.test.ts`

**Interfaces:** nenhuma nova.

- [ ] **Step 1: Testes**: em `tests/rls.test.ts`, com dois usuários: o cliente `authenticated` **não lê** `bank_entries` nem `bank_connections` (erro de permissão ou zero linhas, mesmo as do próprio usuário); lê e escreve as próprias `description_rules` e não vê as do outro; o admin escreve em `bank_entries`. `no-raw-leak.test.ts`: percorre os módulos `bank-sync` e `inbox` com `rg`-estilo de teste de código (`readFileSync`) e verifica que nenhum arquivo `components/` nem `actions.ts` seleciona a coluna `raw` e que nenhum `console.*` imprime `clientSecret`, `apiKey` ou `raw`.
- [ ] **Step 2: Rodar e ver falhar**

Run: `pnpm vitest run src/features/bank-sync/no-raw-leak.test.ts tests/rls.test.ts`
Expected: o de código falha só se houver vazamento; os de RLS ficam pulados sem credenciais Supabase reais (anotar no ledger e na PR).

- [ ] **Step 3: Completar** o README e conferir o CI (`.github/workflows`): nenhuma variável nova pode ser obrigatória na importação; `getPluggyConfig` lê `process.env` sob demanda.
- [ ] **Step 4: Rodar tudo**

Run: `pnpm vitest run && pnpm typecheck && pnpm lint`
Expected: verde (RLS pulado sem Supabase).

- [ ] **Step 5: Commit**

```bash
git add tests README.md .env.example .github src/features/bank-sync/no-raw-leak.test.ts
git commit -m "docs(open-finance): README, testes de RLS e de vazamento do payload bruto"
```

---

## Verificação manual (depois de implementado, não é tarefa de código)

Com `PLUGGY_*`, um `itemId` real e dados de teste, na tela de conexões: adicionar a conexão, vincular uma conta e um cartão com corte no dia 1 do mês, "Buscar agora", conferir que **nada** virou transação, vincular uma entrada a um lançamento manual, criar uma do zero, criar uma compra parcelada, ignorar o crédito de pagamento da fatura, e conferir que o total da fatura e a soma das divisões fecham. Registrar o que não foi possível verificar na PR.

## Decisões que o plano tomou (revisáveis)

1. **Task 1 é um spike descartável sem TDD** e pode terminar sem amostra real (decisões 2 e 4 da spec seguem como estão, com testes para os dois formatos). Custo se errado: reabrir `normalize.ts` depois do primeiro sync real.
2. **`bank_entries` e `bank_connections` sem GRANT para `authenticated`**: o navegador nunca consegue ler `raw` nem pela API do Supabase. Custo: nenhum recurso de Realtime nelas.
3. **Estado intermediário `resolving`** (troca atômica de status) para impedir aplicação dupla, fora da lista de status da spec (é transitório e nunca persiste ao fim de uma chamada).
4. **Regra do banco para a fatura** (`bankReferenceMonth`, fechamento vai para a seguinte) com `invoiceId` explícito, em vez de `fn_assign_invoice` (trigger) e das outras duas regras do código. Custo: se o banco divergir do cálculo, o usuário troca a fatura na linha.
5. **Trigrama novo em `src/lib/trigram.ts`**: a `similarity` de `ai/matching.ts` é por tokens e a spec pede trigramas. Custo: duas funções de similaridade no código.
6. **Índice único parcial de `source_external_id`** nas transações, para garantir que o mesmo item do banco não vira duas transações. Custo: a migration falha se já houver duplicata (a tabela nunca foi usada).
7. **Número da migration**: o que `pnpm db:generate` entregar; a `0014` pode estar reservada pelo plano da Etapa 3 da IA.
8. **Cron às 14:00 UTC (11:00 GMT-3)** (`"0 14 * * *"`), depois do refresh diário do Meu Pluggy; ajustável em `vercel.json`.
9. **Reaproveitar o que já existe em `ai/`** (`insertInstallmentRow`, `apply-queries`, `risk`) em vez de reescrever; a Task 15 registra no ledger o que foi reaproveitado.
10. **Função só para `PLUGGY_ALLOWED_USER_ID`**: a rota de conexões, a caixa, o contador e o aviso de validade ficam escondidos para os demais usuários.
