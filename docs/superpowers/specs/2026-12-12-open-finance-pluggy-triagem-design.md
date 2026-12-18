# Open Finance (Pluggy), caixa de entrada e categorização pelo histórico — Design

**Data:** 2026-12-12
**Status:** Aprovado pelo usuário em 2026-12-17; revisão de construtor feita (ver "Decisões da revisão de construtor")

## Contexto e motivação

Hoje tudo entra no Bill por lançamento manual. A Pierre (pierre.finance) busca contas,
cartões e transações sozinha pelo Open Finance e já entrega tudo categorizado, e esse é o
principal ponto em que ela é melhor que o Bill.

O usuário achou um caminho gratuito para uso pessoal: o **Meu Pluggy** (meu.pluggy.ai). Ele
conecta as contas pessoais (Nubank e Itaú) pelo Open Finance e expõe os dados pela API da
Pluggy, com `CLIENT_ID` e `CLIENT_SECRET` de uma conta de desenvolvedor.

O usuário não quer que o banco escreva direto no Bill. Os meses passados já estão fechados e
conferidos, e um lançamento errado custa caro (ver o incidente de conciliação descrito em
`2026-12-06-assistente-ia-gemini-design.md`). O desenho que ele pediu:

1. O Pluggy devolve os dados do banco **uma vez por dia**.
2. Tudo cai numa **etapa de curadoria**. Nada vira transação sem aprovação humana.
3. O Bill analisa cada entrada e tenta **cruzar com o que já existe**: parcelas previstas,
   recorrências previstas e lançamentos manuais.
4. Ao sugerir um vínculo, mostra o **grau de confiança**.
5. O que não casar ele **categoriza e renomeia** com base no histórico de transações
   passadas.
6. Uma **tela de triagem** mostra tudo para o usuário vincular, criar do zero, editar,
   aprovar ou ignorar.

## Objetivos

1. Sincronização diária com o Pluggy (Meu Pluggy) para as contas e cartões que o usuário
   vincular.
2. **Data de corte por conta ou cartão**: nada anterior a ela é lido nem alterado.
3. Uma **caixa de entrada** com cada lançamento do banco, de onde nada sai sem decisão do
   usuário.
4. Sugestão de **vínculo** com transação existente, com confiança alta, média ou baixa e
   uma explicação.
5. Para o que não tiver vínculo, sugestão de **nome e categoria** aprendida do histórico, com
   regras "aplicar sempre" criadas pelo próprio usuário.
6. Reconhecer **pagamento de fatura** e **transferência entre contas próprias**, para que o
   mesmo dinheiro não entre duas vezes.
7. Compra parcelada nova cria as **parcelas futuras como previstas**, que casam sozinhas
   com a sugestão de vínculo nos meses seguintes. Isso alimenta a visão de comprometimento
   (spec separada).
8. Aprovação em lote dos itens de confiança alta, com um clique e confirmação.
9. Mudanças que o banco faz depois da aprovação (valor alterado, item que sumiu) **voltam
   para a triagem**, sem nada ser alterado sozinho.

## Não objetivos (por agora)

- Webhooks do Pluggy. O Meu Pluggy só atualiza uma vez por dia, e o cron basta.
- IA (Gemini) na sugestão. Fica para depois, como camada extra (ver "Evolução").
- Importar ou reconciliar meses anteriores à data de corte.
- Investimentos, empréstimos e outros produtos do Pluggy. Só contas (corrente e poupança) e
  cartões de crédito.
- Faturas do Pluggy (`/bills`). O Bill continua calculando a fatura pelas regras dele.
- Uso por outros usuários do Bill. O Meu Pluggy é pessoal (até 5 conexões) e as credenciais
  são da conta de desenvolvedor do dono.
- Importação de OFX e CSV. A tela `/importar` passa a ser a caixa de entrada, mas o
  importador de arquivo é outro projeto.
- Logo de loja e fatura estimada (spec de cartões).

## Anti-objetivos (falha mesmo que "funcione")

- Uma transação criada, alterada ou apagada sem o usuário ter decidido aquele item (ou o
  lote que ele confirmou).
- O mesmo gasto contado duas vezes: entrada do banco mais o lançamento manual, ou os dois
  lados de uma transferência ou de um pagamento de fatura.
- Qualquer mudança em transação com data anterior ao corte.
- Um usuário do Bill vendo dados do Pluggy de outro, ou registrando um item que não é dele.
- Credencial do Pluggy ou payload bruto do banco no navegador ou em log.
- O total da fatura deixar de fechar com a soma dos lançamentos, ou a soma das divisões de
  categoria deixar de fechar com o valor da transação.
- A caixa ficar tão cheia de ruído (duplicatas, os dois lados de uma transferência) que o
  usuário desiste de usar.

## Restrições

- Stack existente: Next.js 15 (ações de servidor e rotas), Drizzle, Supabase (auth,
  Postgres e RLS), **Vercel Hobby** (cron no máximo 1x por dia por job, função com teto de
  ~300 s). Valores em centavos (BIGINT, sempre > 0; a direção vem de `type`).
- **API da Pluggy**, verificada em docs.pluggy.ai em 2026-12-12:
  - `POST /auth` devolve uma apiKey válida por 2 h. Só no servidor.
  - Usar **`GET /v2/transactions`** (cursor, 500 por página). O `/transactions` antigo para
    em **2026-12-31**.
  - Para pegar o que chegou depois com data no passado, filtrar por `createdAtFrom`, não por
    `dateFrom`.
  - Itens do Meu Pluggy: `GET /v2/items` não os lista, e o `itemId` é copiado do dashboard
    da Pluggy. Não aceitam atualização manual (`PATCH`); o Meu Pluggy atualiza sozinho a
    cada 24 h.
  - A autorização do Meu Pluggy **vale 1 ano** (`consentExpiresAt` em `GET /items/{id}`).
    Depois disso as listas vêm vazias e o item fica `LOGIN_ERROR` /
    `USER_AUTHORIZATION_EXPIRED`. A renovação é manual, e **o `itemId` e os ids de
    transação podem mudar**.
  - Datas vêm em UTC; o Bill trabalha em GMT-3.
  - Cartão: valor positivo é compra e negativo é pagamento ou estorno. A direção vem do campo
    `type` (DEBIT/CREDIT), não do sinal.
  - Parcelas: o Open Finance **não manda id que ligue as parcelas** de uma compra, nem o
    total. Vêm `creditCardMetadata.installmentNumber`, `totalInstallments` e às vezes
    `purchaseDate`. As futuras podem vir como `PENDING`.
  - Pendente que vira definitivo **mantém o id** na maioria dos casos. Se mudar demais, vem
    como apagado mais criado com outro id. Uma transação pode sumir num sync e voltar no
    seguinte.
  - `category` e `merchant` da Pluggy **podem vir nulos** (talvez exijam plano pago; não
    confirmado). O desenho não depende deles.
  - Limite de 360 requisições por minuto.
- Regra já conhecida do app: o trigger `fn_assign_invoice` trata o dia de fechamento como do
  mês corrente, e o banco o trata como da fatura seguinte. Transação de cartão criada pela
  triagem deve ter a **fatura definida de forma explícita**, como já faz a Etapa 1 da IA, e
  não pelo trigger.
- As transações têm divisões de categoria (`transaction_category_splits`), e
  `transactions.categoryId` é gravado junto. Qualquer criação ou alteração passa pelas ações
  que já mantêm isso.

## Abordagens consideradas

Para a análise (vínculo, nome e categoria):

- **A. Regras e histórico (escolhida).** Nota determinística para vínculo (valor, datas,
  descrição, número da parcela) e sugestão de nome e categoria pelo que o usuário já fez com
  descrições iguais ou parecidas, mais regras "aplicar sempre". Custo zero, resposta
  imediata, explicável e testável. Contra: sem histórico, não sugere.
- **B. IA (Gemini) analisa cada entrada.** Entende descrições inéditas, mas custa por
  entrada, esbarra em cota, é menos previsível e hoje está desligada
  (`GEMINI_BILLING_ENABLED`). Descartada para agora.
- **C. Híbrido: A primeiro, IA só no que sobrar.** Fica como evolução.

O usuário escolheu **A agora, C depois**.

Para a entrada dos dados: **cron diário** (escolhido) ou webhooks do Pluggy. Webhook exige
endpoint público com verificação HMAC e não ganha nada, já que o Meu Pluggy só atualiza uma
vez por dia. Pode entrar depois sem mudar o resto.

Para a curadoria: **sempre com aprovação** (escolhido pelo usuário) ou criação automática do
que tiver confiança alta. Criar sozinho fere o objetivo principal. A aprovação em lote
resolve o volume.

## Design

### 1. Configuração (tela "Conexões bancárias")

Nova seção em `/configuracoes` (ou `/configuracoes/conexoes`):

- **Variáveis de ambiente** (servidor): `PLUGGY_CLIENT_ID`, `PLUGGY_CLIENT_SECRET` e
  `PLUGGY_ALLOWED_USER_ID`. Sem as duas primeiras, a função fica escondida. Com a terceira,
  só esse usuário do Bill vê e usa a função, porque as credenciais são pessoais do dono.
- **Adicionar conexão**: o usuário cola o `itemId` que copiou do dashboard da Pluggy, com um
  passo a passo curto na tela de como obtê-lo pelo Meu Pluggy. O Bill chama
  `GET /items/{id}`. Se responder, mostra o banco (nome e logo do conector) e a validade, e
  grava a conexão.
- **Vincular contas**: o Bill lista as contas do item (`GET /accounts?itemId`). Para cada
  uma, o usuário escolhe:
  - a conta ou o cartão do Bill correspondente, ou "não importar";
  - a **data de corte**, por padrão o **dia 1 do mês corrente**. _(Decisão do design: os
    meses passados estão fechados, e os lançamentos manuais do mês corrente são justamente
    os que a triagem deve vincular. "Último lançamento existente" não serve, porque
    recorrências e parcelas já existem no futuro.)_

  Conta do Pluggy do tipo `BANK` só pode ser ligada a conta do Bill, e `CREDIT` só a cartão.

- **Estado da conexão**: última sincronização, quantos itens pendentes, validade da
  autorização. Há um aviso no topo do app 30 dias antes de expirar e um alerta quando
  expirou. Também há um botão **"Buscar agora"**, que roda a mesma sincronização sob
  demanda; ele relê a API, mas não força o banco a atualizar.
- **Renovar**: depois de renovar no Meu Pluggy, o usuário cola o novo `itemId` **na conexão
  existente**. O Bill remapeia as contas pelo número da conta ou do cartão e pelo nome, e
  pede confirmação do que não casar.

### 2. Modelo de dados

Tudo com `tenantColumns` (`user_id`) e RLS, igual às tabelas atuais. Migrations pelo fluxo de
sempre do projeto.

- **`bank_connections`** (nova): `provider` (`'pluggy'`), `external_item_id`, `institution_name`,
  `institution_logo_url`, `consent_expires_at`, `status` (`active` | `expired` | `error`),
  `last_sync_at`, `last_sync_import_id`, `last_error`.
- **`import_mappings`** (existente, nunca usada) passa a guardar o vínculo de conta:
  `source='pluggy'`, `source_type` `account` ou `card`, `source_value` = id da conta no
  Pluggy, `target_type` e `target_id` = conta ou cartão do Bill. **Novas colunas
  anuláveis**:
  - `connection_id` → `bank_connections`;
  - `cutoff_date date`;
  - `external_label`: nome e número mascarado da conta no banco, usado no remapeamento.

  Mapeamento de categoria do Pluggy para categoria do Bill (`source_type='category'`) também
  cabe aqui (ver §5, último nível).

- **`imports`** (existente): cada sincronização cria um registro com `source='pluggy'`,
  `filename` = rótulo da conexão e data, e `status`. Lidos e novos vão em `row_count` e
  `imported_count`; alterados e sumidos, em `metadata`. Transações criadas ou vinculadas pela triagem gravam `import_id` dele.
- **`bank_entries`** (nova, a caixa de entrada). Uma linha por transação do banco:
  - **Identificação:** `connection_id`, `mapping_id`, `external_id` (id da transação no
    Pluggy, único por usuário e conexão), `provider_id` (quando vier) e `fingerprint` (hash
    de conta, data, valor e descrição bruta, usado para reconhecer a mesma transação depois
    de uma renovação).
  - **Dados normalizados:** `account_id` ou `credit_card_id` (destino, copiado do
    mapeamento), `date` (GMT-3), `purchase_date`, `amount_cents` (> 0), `direction` (`in` |
    `out`), `description_raw`, `merchant_key` (§5), `installment_number`,
    `installment_total`, `bank_status` (`PENDING` | `POSTED`).
  - **Dado bruto:** `raw jsonb`, o payload do Pluggy, que nunca vai para o navegador.
  - **Triagem:**
    - `status`: `pending` | `linked` | `created` | `ignored` | `changed` | `missing` |
      `superseded`;
    - `suggestion jsonb`: ação sugerida, candidatos com nota e explicação, nome e categoria
      sugeridos e nível de confiança;
    - `resolved_transaction_id`, `resolved_at` e `resolution` (o que o usuário fez);
    - `pair_entry_id`, que liga o outro lado de uma transferência ou de um pagamento de
      fatura.
  - **Controle de sync:** `first_seen_at`, `last_seen_at`, `missing_count`,
    `last_payload_hash`.
- **`description_rules`** (nova), para as regras "aplicar sempre": `match_key` (o
  `merchant_key` normalizado), `match_type` (`exact` | `contains`), `display_name`,
  `category_id`, `applies_to` (`any` | id da conta ou do cartão), `hits` e `last_used_at`.

### 3. Sincronização diária

Rota `GET /api/cron/bank-sync`, protegida por `CRON_SECRET` como
`/api/cron/recurrences`, e registrada em `vercel.json` em um horário depois do refresh
diário do Meu Pluggy. O horário exato fica com quem construir; se não souber, use o fim da
manhã em GMT-3. A mesma função atende o botão "Buscar agora", só para o usuário logado.

Para cada conexão ativa:

1. **Autenticar.** `POST /auth` uma vez por execução.
2. **Verificar a conexão.** `GET /items/{id}`: atualiza `consent_expires_at` e `status`. Se
   expirou, marca `expired`, registra e passa para a próxima conexão, sem apagar nada.
3. **Ler as transações de cada mapeamento**, com duas leituras, das quais o upsert tira as
   repetições:
   - **novidades:** `createdAtFrom` = último sync menos 2 dias;
   - **janela de revisão:** `dateFrom` = maior entre (corte, hoje − 45 dias).

   Paginar pelo cursor.

4. **Para cada transação lida:**
   - descarta se `date` (GMT-3) for anterior ao corte;
   - normaliza;
   - faz upsert por `external_id`. Se o id é novo mas o `fingerprint` bate com uma entrada
     já resolvida (caso de renovação), herda a resolução e marca a antiga como
     `superseded`;
   - **nova:** `pending`, e a análise roda (§4–§6);
   - **já existe e ainda está `pending`:** atualiza os dados e refaz a análise;
   - **já resolvida e com valor, data ou descrição diferentes:** vai para `changed`, guarda
     o antes e o depois, e a transação do Bill **não é alterada**;
   - **apenas `PENDING` → `POSTED` sem outra mudança:** atualiza em silêncio.
5. **Entradas sumidas.** Entrada da janela de revisão que não veio na leitura recebe
   `missing_count + 1`. Com 2 leituras seguidas sem ela, vai para `missing`; se não estava
   resolvida, sai da caixa sozinha. Se reaparecer, o contador zera e ela volta ao status
   anterior.
6. **Entradas futuras.** Entrada com data futura (parcela futura `PENDING`) é guardada mas
   não aparece na triagem até a data chegar. A análise a reavalia no sync desse dia.
7. **Registro.** Grava `imports` com os contadores e atualiza `last_sync_at`.

A execução é idempotente: rodar duas vezes no mesmo dia não duplica nada.

### 4. Vínculo com o que já existe

**Candidatos** para uma entrada:

- transações do **mesmo destino** (a mesma conta ou o mesmo cartão), com `date >= corte`;
- **sem** `source_external_id` (que ainda não vieram do banco);
- do mesmo sentido: `out` corresponde a `expense` ou a `transfer` com
  `transfer_direction` de saída; `in` corresponde a `income` ou a `transfer` de entrada.
  Transferências lançadas à mão precisam ser candidatas, senão a §6 criaria outra e o
  valor dobraria;
- com `date` a até ±7 dias da entrada. **Exceção para parcelas:** quando a entrada e o
  candidato têm número e total de parcela, a janela é o mês de fatura do candidato ±1, e
  não a data. Alguns emissores mandam a data da compra original em todas as parcelas; isso
  precisa ser verificado com Itaú e Nubank na primeira sincronização real.

**"Previsto" no Bill.** No cartão, toda transação nasce com `is_paid = true` (inclusive as
parcelas futuras de `createInstallments`), e relatórios e dashboard filtram por isso.
Portanto este design **não** muda `is_paid` para parcelas de cartão. Uma transação conta
como prevista quando não tem `source_external_id` e foi gerada pelo Bill: é parcela
(`installment_of_id` preenchido ou `installment_number = 1`) ou tem `recurrence_id`. Na
conta corrente as ocorrências de recorrência continuam com `is_paid = false`, como hoje.

**Nota de 0 a 100.** Pesos iniciais; quem construir ajusta com os casos de teste:

| Sinal                                                                                       | Pontos               |
| ------------------------------------------------------------------------------------------- | -------------------- |
| Valor idêntico                                                                              | 50                   |
| Valor a até R$ 1,00 ou 1% (arredondamento de parcela)                                       | 30                   |
| Data igual ou ±1 dia                                                                        | 20                   |
| Data ±2 a 3 dias                                                                            | 12                   |
| Data ±4 a 7 dias                                                                            | 5                    |
| Semelhança da descrição (trigrama entre `merchant_key` e a descrição do Bill sem o "(N/M)") | 0 a 20               |
| Mesmo número e total de parcela                                                             | +20                  |
| Número de parcela diferente quando os dois têm parcela                                      | descarta o candidato |
| Candidato é previsto (definição acima)                                                      | +5                   |

**Faixas.** Alta ≥ 80, média 60–79, baixa 40–59. Abaixo de 40 o candidato não aparece.
São mostrados até 3 candidatos.

**Sem disputa.** Uma transação do Bill não pode ser o primeiro candidato de duas entradas.
A atribuição é gulosa pela maior nota, e a entrada que perder fica com o próximo candidato.

**Explicação** em texto curto, por exemplo "mesmo valor, 1 dia de diferença, parcela 2/12
igual".

**Ao vincular** (ação do usuário):

- a transação recebe `source_external_id`, `import_id` e `is_paid = true` (com `paid_at`
  quando estava `false`);
- se a data muda numa transação de cartão, a **fatura é recalculada de forma explícita** e
  enviada como `invoiceId`. Hoje `updateTransactionAction` muda a data sem trocar a fatura,
  e o trigger `fn_assign_invoice` só roda em INSERT;
- se o vínculo é com um lado de uma transferência, o par é tratado junto;
- **valor e data passam a ser os do banco**. A diferença aparece antes de confirmar e o
  usuário pode recusar. Descrição, categoria e divisões ficam as do Bill;
- se o valor muda e a transação tem **várias divisões de categoria**, o usuário ajusta as
  divisões antes de confirmar; nada é feito por proporção sem ele ver;
- tudo passa pelas ações de atualização que já existem, para manter fatura, divisões e
  reembolsos coerentes.

### 5. Nome e categoria pelo histórico

**`merchant_key`.** Normalização de `description_raw`:

- minúsculas e sem acentos;
- remove prefixos de meio de pagamento (`pg *`, `pag*`, `mp *`, `compra cartao`,
  `pix enviado`, `pix recebido`, `ted`, `doc` e outros; a lista é configurável no código);
- remove sufixo de parcela (`02/03`, `parc 2/3`), datas, sequências de 3 ou mais dígitos e
  espaços repetidos.

Exemplo: `"PG *IFOOD 88231"` vira `"ifood"`.

**Sugestão, em ordem de prioridade (vence a primeira que achar):**

1. **Regra do usuário** (`description_rules`, `exact` e depois `contains`, respeitando
   `applies_to`). Confiança alta.
2. **Histórico de entradas do banco já resolvidas** com o mesmo `merchant_key`. Usa o nome e
   a categoria da transação resultante; se forem vários, o mais frequente, e no empate o
   mais recente. Alta se houver 2 ou mais resoluções concordando, média se for só uma.
3. **Histórico manual** (todas as transações, inclusive antes do corte), por semelhança de
   trigrama entre o `merchant_key` e a descrição. Média se a semelhança for ≥ 0,6, baixa
   entre 0,4 e 0,6.
4. **Categoria do Pluggy**, se vier e houver mapeamento em `import_mappings`
   (`source_type='category'`). Só categoria, confiança baixa.
5. **Nada**: o nome sugerido é a descrição bruta limpa (com iniciais maiúsculas) e a
   categoria fica vazia.

A sugestão sempre diz de onde veio: "como nas últimas 12 vezes", "regra: iFood → Delivery",
"parecido com 'Uber Eats'".

**Aprendizado.** Toda criação ou edição feita na triagem vira histórico (nível 2) sem passo
extra. Quando o usuário **muda** o nome ou a categoria sugeridos, o Bill oferece "aplicar
sempre que vier `<merchant_key>`?", e o sim cria ou atualiza a regra. As regras podem ser
vistas, editadas e apagadas numa lista simples na tela de conexões.

### 6. Casos especiais que a análise reconhece

- **Pagamento de fatura.** Uma saída na conta corrente com valor igual ao saldo em aberto
  de uma fatura de cartão vinculado (ou descrição com padrão de pagamento de fatura e valor
  parecido), vencida ou a vencer em ±5 dias, sugere **"registrar pagamento da fatura X"**
  pelo fluxo de pagamento que já existe, inclusive o parcial.
  - Se já existe um pagamento lançado à mão para aquela fatura (tag `pagamento-fatura`),
    **vincular a ele** tem prioridade sobre "pagar fatura".
  - Se o valor do banco é **maior** que o saldo em aberto no Bill (`payInvoiceAction` recusa
    isso), a sugestão vira um aviso: "faltam R$ X em lançamentos nesta fatura", com link
    para as entradas pendentes daquele cartão. O pagamento só é registrado quando o saldo
    fechar, ou quando o usuário decidir lançar a diferença à mão. Nada é cortado ou
    inventado sozinho.

  O crédito correspondente que
  aparece no cartão é sugerido como **"ignorar: pagamento recebido"** e ligado pelo
  `pair_entry_id`. Resolver um lado resolve o outro.

- **Transferência entre contas próprias.** Duas entradas de contas vinculadas diferentes,
  com o mesmo valor, sentidos opostos e até 2 dias de diferença, sugerem **uma**
  transferência (o par `transfer` do Bill). As duas entradas ficam ligadas e se resolvem
  juntas. Se só um lado estiver vinculado ao Bill, sugere a transferência para a conta do
  Bill que o usuário escolher.
- **Estorno no cartão.** Entrada `in` no cartão com valor e descrição parecidos com uma
  compra recente sugere criar como receita no cartão e mostra a compra provável.
  Reembolso compartilhado continua sendo assunto do fluxo de reembolso.
- **Compra parcelada nova.**
  - Entrada com `installment_number = 1` e `installment_total = N` sem vínculo: a sugestão
    "criar" cria a compra com as **N parcelas** pelo `createInstallments`. A 1ª é a do
    banco e as outras ficam previstas (no sentido definido em §4: sem `source_external_id`,
    com `is_paid = true` como todo lançamento de cartão), cada uma na fatura certa. Nos
    meses seguintes, a parcela k/N do banco casa com a prevista com nota alta.
  - Entrada com parcela `k > 1` sem vínculo, típica de compra anterior ao corte: sugere criar
    só essa parcela e oferece "criar também as parcelas k+1..N como previstas". A parcela
    mais antiga criada no Bill vira a "pai" (`installment_of_id`) das seguintes. Atenção:
    o trigger `fn_set_purchase_date` roda só em `BEFORE INSERT` e grava `purchase_date =
date` em linha sem pai. Como não roda em UPDATE, o caminho é: criar a parcela mais
    antiga, corrigir `purchase_date` para a data de compra que o banco mandou **com um
    UPDATE logo em seguida**, e só então criar as seguintes com `installment_of_id`
    apontando para ela (elas herdam o valor corrigido). Não é preciso alterar o trigger.
- **Rendimento, tarifa e IOF.** Não têm tratamento especial: passam pelo histórico como
  qualquer outra entrada.

### 7. Tela de triagem ("Caixa de entrada")

Substitui o "em breve" de `/importar` (título "Caixa de entrada"; a rota pode continuar
`/importar`). Um contador de pendentes aparece no menu lateral.

```
Caixa de entrada · 14 pendentes          [Todas as contas ▾] [Confiança ▾]
                                          [Aprovar os de confiança alta (6)]
────────────────────────────────────────────────────────────────────────────
Itaú Black · 10/12   SHOPEE *MAGALU 02/12          R$ 90,40
  ↳ Vincular a "Magalu (2/12)" · prevista        ●●● alta   [Vincular] [Outro ▾] [Criar] [Ignorar]
    mesmo valor, mesma data, parcela 2/12
Nubank · 11/12   PG *IFOOD 88231                   R$ 47,90
  ↳ Criar "iFood" · Delivery                       ●●● alta   [Criar] [Editar] [Ignorar]
    como nas últimas 12 vezes
Conta Itaú · 09/12   PAGAMENTO FATURA ITAU         R$ 7.893,22
  ↳ Pagar fatura Itaú Black · dez/26               ●●○ média  [Pagar fatura] [Outro ▾] [Ignorar]
────────────────────────────────────────────────────────────────────────────
Alterados pelo banco (1) · Sumiram do banco (0) · Ignorados · Resolvidos
```

- Cada linha mostra a ação sugerida com o botão principal, as alternativas (outro
  candidato, criar do zero, ignorar) e a explicação da confiança.
- **Editar** abre a gaveta de lançamento que já existe (`transaction-drawer`), preenchida com
  a sugestão: nome, categoria, data, valor, conta ou cartão, fatura e parcelas. Divisão em
  várias categorias e tags funcionam como sempre.
- **Aprovar os de confiança alta** mostra quantos itens, o total e a lista resumida antes de
  aplicar. Aplica só a ação sugerida de cada item. Itens com divergência de valor num
  vínculo ficam de fora e exigem decisão individual.
- **Alterados pelo banco** mostra o antes e o depois, com "aplicar na transação" ou "manter
  como está".
- **Sumiram do banco** mostra a transação ligada, com "apagar a transação" (confirmação
  explícita) ou "manter".
- Para transações de cartão, a fatura de destino aparece na linha e pode ser trocada. A
  fatura é calculada explicitamente (restrição do trigger, acima).
- **Fatura paga, parcial ou fechada.** Criar, vincular ou "aplicar mudança" que altere o
  total de uma fatura nesses estados segue a regra da Etapa 1 da IA (`ai/risk.ts`): aviso
  claro do efeito ("a fatura de nov/26, paga, passa a parcial") e uma confirmação extra. A
  alternativa "mover para a próxima fatura aberta" também é oferecida. Esses itens **ficam
  fora da aprovação em lote**.
- Filtros: conta ou cartão, confiança, tipo de sugestão.

### 8. Reaproveitamento das ações existentes

As ações de transação são a fonte das regras (divisões, fatura, reembolsos), mas não servem
como estão:

- os schemas (`transactions/schemas.ts`) não aceitam `sourceExternalId` nem `importId`;
- `payInvoiceAction` e a criação de transferência não devolvem os ids de todas as linhas
  criadas;
- todas exigem a sessão do Supabase (`requireUserId`), e o cron não tem sessão.

O caminho é extrair o núcleo de cada ação numa função interna que recebe `userId` e devolve
os ids criados, deixando a ação de servidor como casca. Essa extração é **trabalho novo deste projeto**: a
Etapa 1 da IA (já em `main`: `ai/apply.ts`, `ai/risk.ts`, `ai/build-operations.ts`) tem
`applyOperations` e a regra de risco; antes de extrair, o plano confere o que
`build-operations.ts` já oferece com `userId`. O que faltar é trabalho novo deste projeto. A triagem chama o núcleo. O cron **só lê e grava
`bank_entries`**: nunca cria transação, então não precisa de sessão para isso.

### 9. Segurança

- `PLUGGY_CLIENT_SECRET` e a apiKey só existem no servidor. O `raw` das entradas nunca é
  enviado ao navegador nem logado.
- Toda ação da triagem é uma ação de servidor que relê a entrada e a sugestão do banco com o
  `userId` da sessão, revalida a ação (destino, corte, fatura, soma das divisões) e só então
  chama as ações de transação que já existem. A sugestão gravada é dica, não autorização.
- RLS nas tabelas novas, com teste no padrão de `tests/rls.test.ts`.
- Função limitada a `PLUGGY_ALLOWED_USER_ID`. Um `itemId` só é aceito se a API da Pluggy,
  com as credenciais do dono, o reconhecer.
- O cron só roda com `CRON_SECRET`.

### 10. Testes

- **Unitários (Vitest, ao lado do código):**
  - normalização do `merchant_key`;
  - conversão de sinal e sentido (conta e cartão) e de UTC para GMT-3;
  - nota de vínculo e faixas;
  - atribuição sem disputa;
  - ordem de prioridade da sugestão;
  - detecção de pagamento de fatura e de transferência;
  - máquina de estados da entrada (nova, pendente, resolvida, alterada, sumida, reaparecida,
    substituída por renovação);
  - corte por data.
- **Fixtures** com payloads no formato da documentação da Pluggy: compra à vista, parcelada
  1/N e k/N, pendente que vira definitiva, mudança de valor, transação que some e volta,
  pagamento de fatura nos dois lados e transferência entre contas.
- **Integração:** sincronização com cliente Pluggy simulado, idempotência (rodar duas vezes)
  e RLS das tabelas novas.
- **Verificação real** com a conta do usuário, antes de ligar o cron. Uma primeira
  sincronização lê e mostra a caixa de entrada sem nenhuma aprovação.

## Evolução (fora deste projeto)

- **IA no que sobrar (abordagem C):** entradas sem vínculo e sem histórico vão em lote ao
  Gemini, que sugere nome e categoria rotulados "IA" e com confiança baixa. Depende de
  `GEMINI_BILLING_ENABLED`.
- **Webhooks do Pluggy**, se surgir motivo para algo além de uma vez por dia.
- **Importação de OFX e CSV** entrando na mesma caixa de entrada, com a mesma análise.
- **Chat (Etapa 2)** podendo consultar e explicar a caixa de entrada.

## Dependências

- **Etapa 1 da IA: já mergeada em `main`.** A §7 reaproveita a regra de risco de fatura
  (`ai/risk.ts`: `classifyInvoiceRisk`, `invoiceEffect`) e o padrão de `invoiceId` explícito de
  `applyOperations`. A triagem importa essas funções, sem versão própria.
- As Etapas 2 e 3 da IA **não** são pré-requisito.
- Specs de comprometimento e de cartões: ainda não escritas; esta spec não depende delas.

## Decisões da revisão de construtor (2026-12-17)

Respostas às perguntas que a revisão levantou. As marcadas _(escolha do construtor)_ são
decisões tomadas sem o usuário e devem ser conferidas.

1. **`is_paid` das parcelas futuras de cartão: `true`.** Vale §4: toda transação de cartão
   nasce com `is_paid = true`, como em `createInstallments`. "Prevista" é a definição de §4
   (sem `source_external_id`, gerada pelo Bill), não `is_paid = false`.
2. **Data das parcelas k > 1 _(escolha do construtor, a confirmar com dados reais)_.** A
   normalização expõe uma `effective_date`: igual a `date`, exceto quando o emissor repete a
   data da compra (`date` = `purchaseDate` com `installmentNumber > 1`). Nesse caso o corte e
   o vínculo usam a data da parcela prevista no Bill (data da compra + k−1 meses), e o
   vínculo **não sobrescreve a data** do Bill, só o valor. A primeira tarefa do plano
   captura amostras reais de Itaú e Nubank (sem salvar payload bruto no repositório) para
   confirmar qual caso ocorre; se nenhum emissor repetir a data, a exceção some.
3. **Renovação do consentimento _(escolha do construtor)_.** Ao herdar a resolução, a
   transação do Bill recebe o novo `source_external_id`: é só o vínculo de identificação, sem
   mudar valor, data, descrição ou categoria, e o usuário já decidiu aquele item. Entradas
   `superseded` não contam para `missing`. Enquanto o item estiver `LOGIN_ERROR` ou
   `USER_AUTHORIZATION_EXPIRED`, a regra de `missing_count` fica suspensa para as entradas
   dele, para não encher "Sumiram do banco" logo após a renovação.
4. **Datas do Pluggy _(escolha do construtor, a confirmar com dados reais)_.** Valor com
   horário exatamente `00:00:00Z` é tratado como data de calendário (sem deslocar); qualquer
   outro horário converte de UTC para GMT-3. O normalizador tem testes para os dois casos e a
   mesma tarefa de amostragem do item 2 confirma.

## Deixado para quem construir

- Os pesos exatos da nota e os limiares, desde que os casos de teste passem.
- A lista de prefixos da normalização.
- O horário do cron.
- O layout fino da caixa de entrada e da tela de conexões, seguindo os componentes atuais.
- Onde ficam os módulos. Sugestão: `src/features/bank-sync/` (cliente Pluggy, sync e
  normalização) e `src/features/inbox/` (análise, ações e tela).

**Resultado do spike (Task 1, 2026-12-18):** sem `PLUGGY_ITEM_IDS` no ambiente, não houve amostra real. As decisões 2 e 4 seguem como estão, com testes para os dois formatos; reexecutar `scripts/pluggy-sample.mjs` antes do primeiro sync real.
