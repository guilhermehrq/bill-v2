# Divisão de transação em múltiplas categorias — Design

**Data:** 2026-06-20
**Status:** Aprovado para planejamento

## Contexto

Hoje cada transação (receita ou despesa) tem **uma única categoria**, via a coluna
`transactions.categoryId` (FK nullable). O usuário precisa lançar uma transação com um
valor total mas **contabilizar partes desse valor em categorias diferentes** (ex.: uma
compra de R$ 200 dividida em R$ 120 "Mercado" e R$ 80 "Casa"). O total continua sendo um
único lançamento (uma fatura/conta/parcela), mas o relatório, orçamento e dashboard
precisam atribuir cada fatia à sua categoria.

O objetivo é introduzir divisão por categoria de forma que **todos os pontos do sistema
que somam valores por categoria** passem a refletir as fatias, sem quebrar o caso comum
(1 categoria), e sem risco de divergência entre o total e a soma das partes.

## Decisões (confirmadas com o usuário)

1. **UX:** modo opcional. O seletor único de categoria continua sendo o padrão; um botão
   "Dividir em categorias" expande para uma lista de linhas (categoria + valor).
2. **Entrada de valor:** valor absoluto por categoria, com indicador de "restante" e ação
   de jogar o restante na última linha. A soma precisa fechar com o total. (Sem percentual.)
3. **Modelo de dados:** tabela de junção como **fonte única da verdade**. Migra cada
   transação atual para 1 split. A coluna `transactions.categoryId` é removida de forma
   **faseada** (2 deploys): Fase 1 mantém a coluna com escrita dupla e leituras já via
   splits; Fase 2 remove a coluna depois da verificação em produção.
4. **Parcelamento:** mesma proporção por parcela (distribui centavos de arredondamento).
5. **Cobertura:** todos os pontos que referenciam valor por categoria — relatórios,
   drill-down, dashboard, orçamentos, alertas de orçamento, lista do extrato, filtros.
6. **Recorrências:** _fora de escopo_ nesta entrega — template continua com categoria
   única e gera 1 split por lançamento. (Follow-up.)
7. **Transferências:** sem categoria/splits, como hoje.

## Modelo de dados

### Nova tabela `transaction_category_splits`

Arquivo: `src/db/schema/transaction-category-splits.ts` (registrar no barrel de schema)

| coluna                    | tipo                                 | nota                                                     |
| ------------------------- | ------------------------------------ | -------------------------------------------------------- |
| `id`                      | uuid PK                              | `gen_random_uuid()`                                      |
| `userId`                  | uuid NOT NULL                        | tenant; default `auth.uid()` (padrão das outras tabelas) |
| `transactionId`           | uuid NOT NULL FK → `transactions.id` | **ON DELETE CASCADE**                                    |
| `categoryId`              | uuid FK → `categories.id`            | nullable; **ON DELETE SET NULL**                         |
| `amountCents`             | bigint NOT NULL                      | CHECK `amount_cents > 0`                                 |
| `createdAt` / `updatedAt` | timestamptz                          | default `now()`                                          |

- **Unique** `(transactionId, categoryId)` — categoria não se repete numa transação.
  (Postgres permite múltiplos NULL; só pode existir 1 split sem categoria por transação,
  o que é suficiente.)
- Índices: em `transactionId` e em `categoryId` (agregações por categoria).
- RLS: espelhar as policies das demais tabelas (`userId = auth.uid()`).

### Invariante central

Para toda transação **não-transferência**: `SUM(splits.amountCents) = transactions.amountCents`.
Transferências não têm splits. Toda transação não-transferência tem **1+** splits
(a sem categoria vira 1 split com `categoryId = NULL`).

### Migração (Drizzle) — faseada em 2 deploys

**Fase 1 (esta entrega):**

1. Criar a tabela `transaction_category_splits` + constraints + índices + RLS.
2. Backfill: `INSERT INTO transaction_category_splits (userId, transactionId, categoryId, amountCents)
SELECT user_id, id, category_id, amount_cents FROM transactions WHERE type <> 'transfer'`.
   (Inclui `category_id NULL` → split sem categoria.)
3. Validar a invariante (query de conferência: nenhuma transação não-transferência com
   `SUM(splits) <> amount_cents`).
4. **Escrita dupla:** `transactions.categoryId` é mantida e continua sendo gravada nos
   write paths — quando há 1 split, recebe esse `categoryId`; quando há 2+, recebe `NULL`.
   Serve apenas de rede de segurança/rollback; **nenhuma leitura usa mais a coluna**.
5. **Leituras:** todas as agregações/filtros já passam a usar os splits (ver seção de
   leitura). Após o deploy, conferir em produção que relatórios, orçamentos, dashboard e
   extrato batem.

**Fase 2 (follow-up, PR separada, após verificação em produção):** 6. Remover a escrita dupla de `categoryId` nos write paths. 7. `ALTER TABLE transactions DROP COLUMN category_id`.

> Tirar um backup/snapshot do Supabase antes de rodar o backfill da Fase 1.

## Distribuição de valores (centavos exatos)

Novo helper: `src/features/transactions/split-amounts.ts`

- `distribute(totalCents: number, weights: number[]): number[]` — divide inteiros somando
  **exatamente** ao total, distribuindo o resto (mesma técnica já usada em
  `createInstallments` em `src/features/transactions/actions.ts`). Reaproveitar/extrair a
  lógica de resto existente para um único utilitário com testes.

### Parcelamento × divisão

1. Calcular `splitTotal`: `{categoryId, amountCents}[]` somando o total da compra.
2. Para **cada** categoria, distribuir sua fatia entre as N parcelas com `distribute`.
3. `parcela[i].amountCents = Σ categorias da parcela i`; os splits da parcela i são as
   fatias `> 0` daquela parcela.

- Garante exatidão **por categoria** (soma das parcelas = fatia da categoria) e **por
  parcela** (soma das categorias = valor da parcela). Fatias que arredondam para 0 não
  geram linha (respeita CHECK `> 0`).

## Backend — escrita

### Zod (`src/features/transactions/schemas.ts`)

- Substituir `categoryId` por `categories: { categoryId: string | null; amountCents: number }[]`
  em `createIncomeOrExpenseSchema` e `updateTransactionSchema`.
  - Min 1 item. Modo simples = array de 1 (categoria pode ser `null` = "Sem categoria").
  - `.refine`: `Σ categories.amountCents === amountCents`.
  - `.refine`: sem `categoryId` duplicado.
  - Modo dividido (2+ itens): cada item exige `categoryId` não-nulo (não permitir fatia
    "sem categoria" quando o usuário divide explicitamente).
- Transfer schema: inalterado (sem categorias).

### Actions (`src/features/transactions/actions.ts`)

- `createTransactionAction`: dentro da transação de banco, inserir a transação e seus
  splits (caso 1x) ou usar a matriz parcela×categoria (caso parcelado).
- `createInstallments`: aplicar a distribuição parcela×categoria descrita acima.
- `updateTransactionAction`: **replace** dos splits (deletar e reinserir dentro da mesma
  transação de banco), mantendo a invariante. Para transferências, nada de splits.
- `loadTransactionForEditAction`: retornar `categories: {categoryId, amountCents}[]` em vez
  de `categoryId`.
- `duplicateTransactionAction`: copiar os splits junto.
- **Fase 1 (escrita dupla):** ao gravar splits, também setar `transactions.categoryId` =
  o `categoryId` quando houver 1 split, ou `NULL` quando houver 2+ (rede de segurança;
  removido na Fase 2).

### Merge de categorias (`src/features/categories/actions.ts`)

- Trocar `UPDATE transactions SET category_id = target WHERE category_id = source` por
  atualização dos splits, **somando** quando a transação já tiver as duas categorias
  (senão viola o unique). Estratégia: para transações com split em source **e** target,
  somar no target e remover o de source; para as demais, `UPDATE ... SET category_id =
target`. Fazer numa transação de banco.

### Recorrências (`src/features/recurrences/generator.ts`)

- Sem mudança de modelo. Cada lançamento gerado nasce com **1 split** a partir do
  `categoryId` do template. (Follow-up: template com splits.)

## Backend — leitura / agregação

Todas as queries abaixo deixam de ler `transactions.categoryId` e passam a juntar
`transaction_category_splits` e somar `splits.amount_cents`:

- `src/features/reports/queries.ts` — GROUP BY categoria + hierarquia pai/filho; somar
  splits no lugar de `amount_cents` da transação.
- `src/features/reports/actions.ts` — drill-down por categoria: filtrar por
  `splits.category_id` e exibir o **valor parcial** (`splits.amount_cents`), não o total.
- `src/features/dashboard/queries.ts` — top categorias por gasto.
- `src/features/budgets/queries.ts` — gasto por categoria com match hierárquico
  (`tc.id = b.category_id OR tc.parent_id = b.category_id`), agora via splits.
- `src/features/notifications/queries.ts` — alertas de orçamento (mesma lógica de budgets).
- `src/features/transactions/list-queries.ts` — trazer os splits da transação (para o
  display de N categorias) e ajustar filtro por categoria para `EXISTS (split na
categoria)`.
- Filtros do extrato (`transaction-filters.tsx`) — filtrar por categoria = transação que
  tem split naquela categoria.

> Cuidado em agregações: ao juntar transações com seus splits, **não** somar
> `transactions.amount_cents` (causaria multiplicação por fan-out). Somar sempre
> `splits.amount_cents`.

## Frontend

### Drawer (`src/features/transactions/transaction-drawer.tsx`)

- Estado padrão: `SearchableSelect` único (como hoje).
- Botão "Dividir em categorias" → expande lista de linhas: `SearchableSelect` (categoria,
  via `buildCategoryOptions`) + `MoneyInput` por linha; adicionar/remover linha.
- Indicador de **restante** (`total - Σ linhas`) e ação "jogar restante na última linha".
- Bloquear salvar enquanto a soma ≠ total; mensagem clara.
- Em edição: carregar splits existentes; se 2+ → abrir já no modo dividido.
- Reaproveitar `MoneyInput`, `SearchableSelect`, `buildCategoryOptions`, `lib/money.ts`
  (`distribute` para o "restante").

### Lista do extrato (`src/features/transactions/transaction-row.tsx`)

- 1 split → exibição atual (glyph + label da categoria).
- 2+ splits → glyph da **maior fatia** + badge "N categorias"; detalhe completo ao editar.
- Ajustar `TransactionListItem` para carregar `categories: {…, amountCents}[]`.

## Testes / verificação

- **Unit (`vitest`)** para `distribute` e para a matriz parcela×categoria: soma exata por
  categoria e por parcela; casos com resto, fatias que zeram, 1 categoria, N categorias.
- **Schema**: validação Zod (soma ≠ total rejeita; duplicado rejeita; 1 item passa).
- **Manual / e2e**: criar despesa dividida em 2 categorias → conferir relatório (cada
  categoria com sua fatia), drill-down (valor parcial), dashboard, orçamento e extrato
  (badge "2 categorias"); editar para 3 categorias e reconferir; parcelar uma compra
  dividida e conferir somas por parcela e por categoria; merge de categorias que ambas
  aparecem na mesma transação.
- **Invariante**: query de conferência pós-migração e após criar/editar
  (`SUM(splits) = amount_cents` para não-transferências).

## Fora de escopo (YAGNI)

- Entrada por percentual.
- Divisão em transferências.
- Template de recorrência com splits (follow-up).
