# FinPessoal

Plataforma web de controle financeiro pessoal — inspirada em Organizze e Mobills, com diferenciais técnicos e de UX. Uso individual inicialmente, arquitetura multi-usuário desde o dia 1.

Fase atual: **0 — fundação** (bootstrap local concluído). Próxima fase: **1 — Schema + Auth**.

## Documentos de especificação

Fontes de verdade para requisitos e arquitetura:

- [`prompt-claude-code-max-finanpessoal-v2.md`](./prompt-claude-code-max-finanpessoal-v2.md) — requisitos, stack, fases, critérios de pronto.
- [`adr-finpessoal-v2.md`](./adr-finpessoal-v2.md) — decisões arquiteturais (imutáveis sem autorização).
- [`wireframes-finpessoal-v2.md`](./wireframes-finpessoal-v2.md) — especificação visual de 18 telas.

## Stack

| Camada        | Tecnologia                                  |
| ------------- | ------------------------------------------- |
| Runtime       | Node.js 20 LTS                              |
| Framework     | Next.js 15 (App Router) + TypeScript strict |
| UI            | Tailwind CSS v4 + shadcn/ui + lucide-react  |
| Forms         | react-hook-form + zod                       |
| Data fetching | TanStack Query + Server Actions             |
| Estado local  | Zustand                                     |
| DB            | PostgreSQL via Supabase                     |
| ORM           | Drizzle ORM + drizzle-kit                   |
| Auth          | Supabase Auth                               |
| Storage       | Supabase Storage                            |
| Datas         | date-fns (pt-BR)                            |
| Dinheiro      | centavos (BIGINT) + dinero.js v2            |
| Testes        | Vitest (unit) + Playwright (e2e)            |
| Qualidade     | ESLint + Prettier + Husky + lint-staged     |
| Deploy        | Vercel + Supabase Cloud                     |

Ver ADRs em [`adr-finpessoal-v2.md`](./adr-finpessoal-v2.md) para o racional de cada escolha.

## Pré-requisitos

- **Node.js 20** (ver `.nvmrc`). Com [nvm](https://github.com/nvm-sh/nvm): `nvm use`.
- **pnpm 10+** (ver `packageManager` em `package.json`).
- Conta no [Supabase](https://supabase.com) (quando for integrar cloud).

## Setup

```bash
pnpm install
cp .env.example .env.local
# preencher chaves do Supabase quando o projeto for criado
pnpm dev
```

App sobe em `http://localhost:3000`.

## Scripts

| Comando            | Ação                                |
| ------------------ | ----------------------------------- |
| `pnpm dev`         | Servidor de desenvolvimento         |
| `pnpm build`       | Build de produção                   |
| `pnpm start`       | Rodar build                         |
| `pnpm lint`        | ESLint                              |
| `pnpm typecheck`   | `tsc --noEmit`                      |
| `pnpm test`        | Vitest run-once                     |
| `pnpm test:watch`  | Vitest watch                        |
| `pnpm test:e2e`    | Playwright E2E                      |
| `pnpm db:push`     | Aplicar schema via drizzle-kit      |
| `pnpm db:studio`   | Drizzle Studio                      |
| `pnpm db:generate` | Gerar migrations a partir do schema |
| `pnpm format`      | Prettier em tudo                    |

## Estrutura

```
src/
├── app/                 # App Router
│   ├── (auth)/          # rotas públicas (login, signup) — Fase 1
│   ├── (app)/           # rotas autenticadas — Fase 1+
│   ├── api/             # route handlers (webhooks, cron) — Fase 1+
│   ├── layout.tsx
│   └── page.tsx
├── components/
│   └── ui/              # shadcn/ui
├── features/            # lógica de domínio por feature (vazia até Fase 1)
├── lib/
│   ├── money.ts         # helpers de dinheiro (centavos ↔ BRL)
│   ├── dates.ts         # helpers de datas (pt-BR)
│   ├── utils.ts         # cn() e utilidades gerais
│   └── supabase/        # clients (browser, server, admin)
├── db/
│   ├── index.ts         # Drizzle client
│   └── schema/          # schema das tabelas (Fase 1)
└── server/              # Server Actions (Fase 1+)

supabase/
├── config.toml
└── migrations/          # SQL migrations aplicadas via drizzle-kit ou supabase CLI
```

## Variáveis de ambiente

Ver `.env.example`. As chaves essenciais são `NEXT_PUBLIC_SUPABASE_URL`, `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY`, `POSTGRES_URL` e `POSTGRES_URL_NON_POOLING`.

Quando criar o projeto Supabase:

1. Copiar a URL e as chaves publishable e secret de **Project Settings → API Keys** (`NEXT_PUBLIC_SUPABASE_URL`, `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY`, `SUPABASE_SECRET_KEY`). Na Vercel, a integração com o Supabase cria essas variáveis e as de Postgres automaticamente.
2. Copiar `POSTGRES_URL` (pooled) e `POSTGRES_URL_NON_POOLING` (direct) de **Project Settings → Database → Connection string**.
3. Rodar `pnpm db:push` para aplicar a migration inicial (`supabase/migrations/0000_init_extensions.sql`).

## Assistente de IA (Gemini)

Na fatura do cartão, o botão **Conferir com o PDF** compara o PDF do banco com os lançamentos do app e propõe ajustes (apagar, alterar, criar). **A IA nunca executa nada**: você aprova linha a linha. Faturas pagas, parcialmente pagas ou atrasadas vêm desmarcadas e exigem um segundo aceite.

- **Chave:** crie em <https://aistudio.google.com/apikey> e defina `GEMINI_API_KEY`.
- **Variáveis:** `GEMINI_API_KEY`, `GEMINI_MODEL` (padrão `gemini-2.5-flash`; confirme o id vigente na documentação do Google), `GEMINI_BILLING_ENABLED`, `AI_DAILY_PDF_LIMIT` (padrão 20) e `AI_DAILY_CHAT_LIMIT` (padrão 100). Sem `GEMINI_API_KEY` o botão não aparece.
- **Privacidade:** no plano gratuito da API, o Google pode usar os dados enviados. Faturas reais têm nome, endereço e compras. Ative o faturamento no projeto Google e só então defina `GEMINI_BILLING_ENABLED=true`; enquanto estiver desligado, o envio de PDF é bloqueado (use apenas dados de teste).
- **Limites:** PDF de até 4 MB; cota diária por usuário (America/Sao_Paulo); propostas expiram em 24 h.
- **Banco:** a feature usa as tabelas `ai_proposals` e `ai_usage` (migração `0013`, com RLS). Aplique com `pnpm db:migrate` antes de usar.
- **Testes:** `pnpm vitest run src/features/ai src/app/api/ai` (o teste de aceite usa o caso real de dezembro/2026 com o Gemini simulado).

### Chat do assistente

O botão **Assistente** (canto da tela, em qualquer página) abre um chat. Você pergunta ("por que a fatura de dezembro subiu?", "quanto gastei com mercado em novembro?") e a IA consulta os seus dados por ferramentas **somente de leitura**.

- **A IA só propõe, nunca executa.** Quando você pede um ajuste, a proposta aparece **na própria conversa** como um cartão com os itens ("antes → depois"), **Aprovar** e **Recusar**. Itens de risco (fatura paga, parcial ou fechada) vêm desmarcados e pedem um segundo aceite. O resultado da sua decisão volta para o chat e o assistente continua a partir dele.
- **O que o chat propõe hoje:**
  - Faturas de cartão: apagar, alterar e criar lançamentos (`propor_fatura`).
  - Contas: lançar despesa ou receita, alterar, apagar e criar transferência (`propor_conta`). Datas de mês anterior ao corrente vêm desmarcadas como "Mês já fechado" e pedem segundo aceite.
  - Não mexe, pelo chat, em transferência já criada, parcelamento, recorrência ou lançamento com vínculo de reembolso (nesses casos o assistente avisa que é manual).
  - Orçamentos: definir o orçado de uma categoria de despesa num mês e copiar os orçamentos de um mês para outro (`propor_orcamento`; o que já existe no mês de destino não é sobrescrito).
  - Metas: aporte manual em meta sem conta vinculada (`propor_meta`; meta ligada a conta tem o progresso calculado pelo saldo).
  - Recorrências: criar (conta ou cartão), alterar descrição, valor, data final ou dia do mês, e pausar ou reativar (`propor_recorrencia`). Ao aprovar uma recorrência nova, os lançamentos dos próximos 30 dias são gerados na hora.
  - O chat nunca cria nem edita categorias: se faltar uma, ele pede para você criá-la na tela de categorias.
- **Fora do chat, de propósito:** apagar ou mesclar conta, cartão e categoria; criar ou editar categorias; login, perfil, configurações e notificações.
- **Anexar PDF** no chat usa o mesmo fluxo do botão da fatura e consome a cota de PDF.
- **Limites:** 30 mensagens de histórico, 4000 caracteres por mensagem, 5 passos de ferramenta por resposta e cota diária `AI_DAILY_CHAT_LIMIT` (padrão 100). A conversa **não é guardada**: some ao recarregar a página.
- **Faturamento:** o chat envia lançamentos reais ao Gemini, então também fica bloqueado enquanto `GEMINI_BILLING_ENABLED` não for `true`.

## Open Finance (Pluggy)

Importa os lançamentos dos seus bancos pelo **Meu Pluggy** (Open Finance) para a **Caixa de entrada** (`/importar`). **Nada vira lançamento sozinho:** cada entrada espera você vincular a um lançamento existente, criar, registrar transferência ou pagamento de fatura, ou ignorar. É de uso pessoal: só o usuário em `PLUGGY_ALLOWED_USER_ID` vê a função.

- **Variáveis:** `PLUGGY_CLIENT_ID`, `PLUGGY_CLIENT_SECRET` (aplicação em <https://dashboard.pluggy.ai>) e `PLUGGY_ALLOWED_USER_ID` (uuid do seu usuário no Bill). `CRON_SECRET` protege o cron. As credenciais são lidas de `process.env` sob demanda (nenhuma é exigida na importação nem no CI) e nunca vão ao navegador nem aos logs.
- **Como obter o `itemId`:** conecte o banco em <https://meu.pluggy.ai>, abra a conexão e copie o `itemId` da URL. Em **Configurações → Conexões bancárias**, cole o `itemId`, mapeie cada conta/cartão do Pluggy para uma conta/cartão do Bill e informe a **data de corte** (nada anterior a ela é importado).
- **O que o cron faz:** `GET /api/cron/bank-sync` (Vercel Cron, com `Authorization: Bearer $CRON_SECRET`) busca transações novas, detecta o que **mudou** e o que **sumiu** do banco, e prepara a sugestão de cada entrada. Janela: `createdAtFrom` = última busca − 2 dias; `dateFrom` = o maior entre a data de corte e 45 dias atrás. "Buscar agora" na tela faz o mesmo na hora.
- **O que o cron não faz:** não cria, altera nem apaga lançamentos do Bill. Mudanças do banco em algo já resolvido aparecem em **Alterados pelo banco**; o que sumiu aparece em **Sumiram do banco**. Você decide, e só apagar exige confirmação.
- **Aprovar em lote:** só entra o que tem confiança alta, sem diferença de valor ou data e sem fatura paga, parcial ou vencida. Pagamento de fatura, estorno e parcela avulsa ficam para revisão individual.
- **Regras "aplicar sempre":** ao criar mudando o nome ou a categoria sugeridos, o Bill oferece guardar a regra para aquela descrição. Edite ou exclua em **Configurações → Conexões bancárias**.
- **Renovação anual:** o consentimento do Open Finance vence em até 12 meses. A partir de 30 dias antes aparece um aviso; renove pelo Meu Pluggy e confirme em **Conexões bancárias** (se o `itemId` mudar, o Bill pede para reconfirmar o mapeamento).
- **Banco:** migração `0014` (`bank_connections`, `bank_entries`, `description_rules`). `bank_connections` e `bank_entries` não têm acesso para o papel `authenticated` (só o servidor lê), e `description_rules` tem RLS por dono. Aplique com `pnpm db:migrate` antes de usar.
- **Testes:** `pnpm vitest run src/features/bank-sync src/features/inbox`. `tests/rls.test.ts` cobre as tabelas novas, mas é pulado sem credenciais reais do Supabase.

## Convenções do projeto

Seguindo prompt §11:

- **Commits em português**, conventional commits: `feat(escopo): descrição`, `fix(escopo): descrição`, etc.
  Exemplos: `feat(contas): adicionar CRUD`, `fix(fatura): corrigir cálculo de ciclo`.
- **UI em português (pt-BR)**: labels, mensagens, toasts, datas, moeda.
- **Código em inglês**: nomes de variáveis, funções, tipos, comentários, docstrings.
- **Um commit por entidade ou feature** — evitar commits enormes.
- **Respeitar os ADRs** — mudanças requerem um novo ADR superseding o anterior, com autorização explícita.
- **Nunca use `any`** em TypeScript — use `unknown` + narrowing (enforçado via ESLint).
- **Valores monetários sempre em centavos** (BIGINT no DB, `number` em JS via `dinero.js`).
- **Datas de transação** como `DATE` sem timezone; timestamps de sistema como `TIMESTAMPTZ`.
- **RLS ativa em todas as tabelas** — nunca bypass via `service_role` no client.

## Fase 0 — o que foi feito neste bootstrap

- Next.js 15 + TS strict (com `noUncheckedIndexedAccess`, `noImplicitReturns`, `noFallthroughCasesInSwitch`).
- Tailwind v4 + shadcn/ui (tema slate + tokens semânticos do wireframe §1: `income`, `expense`, `pending`, `info`, `brand`).
- Font Inter via `next/font/google`.
- Drizzle + Supabase clients (browser, server, admin).
- ESLint com regras reforçadas: `no-explicit-any: error`, bloqueio de `dayjs|moment|luxon|prisma`.
- Prettier + Husky + lint-staged.
- Vitest + smoke test de `money.ts`.
- Playwright configurado (sem specs ainda).
- GitHub Actions CI (lint, typecheck, test, build paralelos).
- Migration inicial `0000_init_extensions.sql` (pgcrypto, pg_trgm).

## O que vem na Fase 1

Schema completo (§4 do prompt) + Auth flows + RLS + triggers + seeds de categorias pt-BR + layout autenticado (sidebar + topbar).

Ver §9 do prompt para o plano de entrega completo.
