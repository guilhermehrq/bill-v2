# Reembolso de despesas compartilhadas — Design

**Data:** 2026-06-20
**Branch base:** `feat/transaction-category-splits`
**Status:** aprovado para implementação

## Problema

O usuário frequentemente paga o valor cheio de despesas compartilhadas (rolês com
amigos) e depois recebe reembolsos como entradas na conta. Hoje há dois lançamentos
soltos: a despesa cheia (ex.: R$300) e a entrada do reembolso (ex.: R$225). O fluxo
de caixa fica correto (saldo muda −75), mas:

- A despesa continua aparecendo no valor cheio em relatórios, orçamentos e dashboard.
- O reembolso infla o total de "receitas".
- Não há como saber **quanto daquela despesa foi de fato seu** (R$75), por categoria.

## Objetivo

Permitir vincular reembolsos às despesas que eles cobrem, para que relatórios,
orçamentos e movimentações possam mostrar o **valor líquido** (o que o usuário
realmente pagou), por categoria. Sem controle de saldo por pessoa (não é um
Splitwise) — o reembolso é puramente um abatimento da despesa.

### Decisões de escopo (definidas no brainstorm)

- **Apenas líquido**, sem ledger de "quem me deve".
- **Vários↔vários**: um reembolso pode cobrir várias despesas; uma despesa pode ser
  coberta por vários reembolsos.
- **Atribuição por categoria escolhida pelo usuário** (não proporcional automático).
- **Entrada pelos dois lados**: dá pra linkar abrindo a despesa ou abrindo o reembolso.
- **Toggle visão líquida ↔ bruta** (setting global; default líquido).
- **Sobra não alocada conta como receita normal** (não há estado "pendente").
- **Extrato mantém valores reais** nas linhas (senão o saldo não fecha); o líquido
  aparece como anotação/badge. O toggle afeta análises (relatórios/orçamentos/
  dashboard) e os totais do período, não os valores das linhas individuais.

## Arquitetura

Segue a filosofia já presente no projeto: tudo que é analítico é calculado a partir
de linhas (hoje `transaction_category_splits`). Reembolsos viram um novo tipo de
linha — **alocações** — que as análises subtraem quando em visão líquida. "Ser um
reembolso" é **derivado** de "ter alocações", análogo ao badge "N categorias"
derivado dos splits; não há flag booleano na transação.

### Modelo de dados

**Nova tabela `reimbursement_allocations`** (`src/db/schema/reimbursement-allocations.ts`):

| coluna                         | tipo                                            | observações                                  |
| ------------------------------ | ----------------------------------------------- | -------------------------------------------- |
| `...tenantColumns`             |                                                 | `id`, `user_id` (padrão `_shared.ts`)        |
| `reimbursement_transaction_id` | uuid, FK→`transactions.id`, `on delete cascade` | a entrada (income) que caiu na conta         |
| `expense_transaction_id`       | uuid, FK→`transactions.id`, `on delete cascade` | a despesa abatida                            |
| `category_id`                  | uuid, FK→`categories.id`, `on delete set null`  | categoria da despesa que recebe o abatimento |
| `amount_cents`                 | bigint (`mode: number`)                         | valor abatido nesse trio                     |

Constraints / índices:

- `chk_ra_amount_positive`: `amount_cents > 0`
- `unique(reimbursement_transaction_id, expense_transaction_id, category_id)`
- índice em `reimbursement_transaction_id`
- índice em `expense_transaction_id`
- índice em `category_id`
- RLS por `user_id` (espelhar a policy de `transaction_category_splits`)

A entrada de reembolso permanece `type = 'income'`. Nenhuma coluna nova em
`transactions`.

**Migração** (mesmo padrão da migration `0010` que criou `transaction_category_splits`):
criar `src/db/schema/reimbursement-allocations.ts`, registrar em
`src/db/schema/index.ts`, rodar `pnpm db:generate` e, no SQL gerado, adicionar à mão
o bloco de RLS (o `drizzle-kit` não gera policies):

```sql
ALTER TABLE reimbursement_allocations ENABLE ROW LEVEL SECURITY;
GRANT SELECT, INSERT, UPDATE, DELETE ON reimbursement_allocations TO authenticated;
CREATE POLICY "reimbursement_allocations_owner_all" ON reimbursement_allocations
  FOR ALL
  USING (user_id = (SELECT auth.uid()))
  WITH CHECK (user_id = (SELECT auth.uid()));
ALTER TABLE reimbursement_allocations ALTER COLUMN user_id SET DEFAULT auth.uid();
```

**`user_settings`** ganha:

- novo enum `reimbursement_view_mode` em `_enums.ts` = `['net', 'gross']`
- coluna `reimbursement_view_mode` default `'net'` não-nula

### Semântica do toggle

- **`net` (real, default):** análises subtraem alocações.
  - Receita do período = Σ receitas − Σ alocações.
  - Gasto por categoria = Σ splits da categoria − Σ alocações naquela categoria.
- **`gross`:** alocações são ignoradas; comportamento idêntico ao atual (reembolso =
  receita, despesa cheia).

Consistência (exemplo): despesa R$300 (Alimentação R$240 + Bebidas R$60), reembolso
R$225 alocado R$200/Alimentação + R$25/Bebidas. Em `net`: gasto Alimentação R$40,
Bebidas R$35, total líquido R$75; receita do reembolso = 0. Fluxo do período = −75,
igual ao movimento real de caixa.

### Invariantes (validadas na server action, não só no banco)

1. Σ alocações de um reembolso ≤ `amount_cents` da entrada. A sobra é receita (5b-i).
2. Σ alocações sobre `(despesa, categoria)` ≤ valor do split daquela categoria na
   despesa.
3. `reimbursement_transaction_id` aponta para `type = 'income'`;
   `expense_transaction_id` aponta para `type = 'expense'`.
4. Ambas as transações pertencem ao mesmo `user_id` (tenant) das alocações.

## Componentes

### Helper central de aplicação

`src/features/transactions/reimbursements.ts` (servidor) — espelha o papel de
`category-splits.ts`:

- `applyReimbursements(splitRows, allocationRows, mode)`: dado os splits de
  categoria e as alocações, devolve o valor líquido por categoria (e total) conforme
  `mode`. É a função reutilizada por reports/budgets/dashboard/notifications/statement
  para ninguém reimplementar a subtração.
- helpers de leitura/escrita das alocações dentro de uma transação drizzle
  (`insertAllocations`, `replaceAllocationsForExpense`, `replaceAllocationsForReimbursement`),
  no mesmo estilo de `insertSplits`/`replaceSplits`.

### Server actions

Em `src/features/transactions/actions.ts` (ou um arquivo dedicado importado por ele):

- criar/atualizar alocações a partir do drawer (dois lados), aplicando invariantes
  1–4 com mensagens claras de rejeição.
- as ações existentes de update de despesa e de reembolso passam a validar a
  invariante 2/1 quando o valor/categoria muda abaixo do já alocado.

### Schemas (zod)

Em `src/features/transactions/schemas.ts`: schema das alocações (uuids, `amountCents`
positivo) e wiring no schema do drawer.

### Integração nas leituras (visão líquida)

Pontos de injeção exatos confirmados por exploração do código. Todos somam
`SUM(s.amount_cents)` de `transaction_category_splits`; no `net`, subtrai-se
`SUM(reimbursement_allocations.amount_cents)` correlacionado por
`(expense_transaction_id, category_id)`:

- `reports/queries.ts → loadCategoryRowsByType()` — agrega por categoria (raw SQL,
  `GROUP BY c.id, ...`). Subtrair alocações no SELECT/subquery por categoria.
- `reports/actions.ts → loadCategoryReportTransactionsAction()` — drill-down a nível
  de transação. Anotar o líquido por transação (mostrar bruto + abatido na linha).
- `budgets/queries.ts → loadBudgetsOverview()` — `spent_cents`/`forecast_cents` são
  subqueries correlacionadas por orçamento. Subtrair alocações dentro de cada SUM
  (casando `category_id` com `b.category_id`/subcategorias).
- `notifications/queries.ts → loadBudgetAlerts()` — mesma forma de subquery do budget;
  aplicar o mesmo abatimento.
- `dashboard/queries.ts → loadDashboard()` — top categorias (`GROUP BY c.id`) e o
  bloco de receitas. Subtrair alocações por categoria; receita perde a parte alocada.
- `transactions/list-queries.ts → searchTransactions()` — fetch de splits por
  transação (~linha 177). Carregar também as alocações dessas transações para o badge
  e o líquido por linha.
- `transactions/statement-data.ts → computeTotals()` — **não usa splits**: soma direto
  de `transactions`. No `net`, subtrair `Σ alocações` **tanto do total de receita
  quanto do total de despesa** do período (ambos caem o mesmo valor → líquido
  receita−despesa preservado, igual ao caixa real). `statement-totals.tsx` é só
  apresentação, herda os números.

**Leitura do setting:** `settings/queries.ts → getUserSettings(userId)` (já usado por
reports/notifications/dashboard). Adicionar `reimbursement_view_mode` ao tipo
`UserSettings` e ao `DEFAULT_SETTINGS` em `settings/constants.ts`, e ao SELECT do
`getUserSettings`. Cada consumidor lê `settings.reimbursementViewMode` do mesmo jeito
que hoje lê `creditCardReportMode`/`statementViewMode`.

### UI

`transaction-drawer.tsx` — seção "Reembolsos" adaptativa, espelhando o componente
`SplitEditor` existente (mesma estrutura de linhas: select + `MoneyInput` + botão
"+ adicionar" + rodapé com restante/líquido). Inserir um novo bloco após a seção de
categoria; criar `ReimbursementEditor` análogo ao `SplitEditor`. Estado no form como
`reimbursementAllocations: Array<{ id; transactionId; categoryId; amountCents }>`.

- **Despesa aberta:** "Reembolsado por" → linha = entrada (income) + categoria (das
  categorias da despesa) + valor; rodapé mostra "líquido R$X".
- **Entrada aberta:** "Reembolsa as despesas" → linha = despesa + categoria + valor;
  rodapé mostra "alocado R$X de R$Y · sobra R$Z (receita)".
- Seletor de transação reaproveita a busca por descrição/valor/data do filtro do
  extrato; sugere só candidatos do mesmo `user_id`; sem filtro de data.

`transaction-row.tsx → describeMeta()` — badge no mesmo estilo do "N categorias"
(que já vive nessa função). Requer expor as alocações no `TransactionListItem`
(`list-queries.ts`):

- despesa: `↩ reembolsado R$225 · líquido R$75`
- entrada: `↩ reembolso · 2 despesas`

Configurações — toggle do `reimbursement_view_mode` (global), ao lado dos toggles
existentes. Um toggle rápido em Relatórios/Dashboard fica como melhoria futura (YAGNI).

## Casos de borda

- **Editar despesa abaixo do alocado** (valor menor, ou trocar/remover categoria com
  alocação): server action rejeita (invariante 2) com mensagem clara.
- **Reduzir reembolso abaixo do alocado:** rejeita (invariante 1).
- **Deletar despesa ou reembolso:** `on delete cascade` limpa as alocações.
- **Parcelamento / duplicação de despesa:** alocações **não** são copiadas — são
  específicas de um evento real. Documentado no código.
- **Categoria deletada:** `category_id` da alocação vira null; no `net` o abatimento
  é tratado como "sem categoria" (subtrai do total, não de uma categoria específica),
  consistente com splits de categoria null.

## Testes

Seguindo `split-amounts.test.ts` / `schemas.test.ts`:

- `applyReimbursements`: net vs gross, categoria null, múltiplas alocações por
  despesa, múltiplos reembolsos por despesa.
- invariantes das server actions (rejeições 1 e 2) e validação de tipo (invariante 3).
- zod schema das alocações.
- e2e curto do fluxo do drawer pelos dois lados, se o custo se justificar.

## Fora de escopo (YAGNI)

- Controle de saldo por pessoa / quem deve o quê.
- Atribuição proporcional automática por categoria.
- Toggle rápido por tela (só o setting global por enquanto).
- Estado "pendente de alocação" para sobras (sobra = receita normal).
- Copiar alocações em parcelamento/duplicação.
