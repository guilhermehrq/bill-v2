# Assistente de IA (Gemini) — Design

**Data:** 2026-12-06
**Status:** Rascunho para aprovação

## Contexto e motivação

Em 2026-12-06 o total da fatura Itaú de dezembro no Bill (R$ 13.840,82) divergia do PDF do
banco (R$ 13.334,90). A causa eram 22 lançamentos errados: duplicatas, uma compra à vista
que o banco cobra em parcelas, uma data digitada no mês errado, itens faltando, créditos de
centavos e parcelas arredondadas diferente do banco. A conciliação foi feita à mão
(extrair as linhas do PDF, cruzar valores com o banco, corrigir via SQL) e levou horas. No
meio disso foi cometido um erro: um ajuste direto no banco sobrescreveu divisões de
categoria de transações multi-categoria.

O usuário quer que o Bill faça isso sozinho: ler o PDF da fatura (ou texto), apontar
divergências, dar insights sobre a fatura e propor correções que ele aprova, além de um chat
geral sobre as finanças dentro do app.

## Objetivos

1. Botão **"Conferir com o PDF"** na tela da fatura (`/cartoes/[cardId]?mes=...`): o usuário
   anexa o PDF do banco e recebe uma lista de divergências com correções propostas.
2. **Nada é alterado sem aprovação explícita** do usuário, linha a linha.
3. As correções aprovadas são aplicadas pelas **mesmas regras e ações que o app já usa**
   (validação, divisões de categoria, parcelas, recálculo da fatura), nunca por SQL gerado
   por IA.
4. Etapa 2: **chat geral** que responde perguntas de leitura ("por que a fatura subiu?",
   "quanto gastei com mercado em novembro?") e pode propor correções pelo mesmo fluxo de
   aprovação.
5. Funcionar de graça para validar (chave gratuita do Google AI Studio) e seguir para o
   plano pago/crédito Google AI Pro antes de uso com dados reais.

## Não objetivos

- Aplicar alterações automaticamente, sem aprovação.
- Garantir leitura de PDFs de todos os bancos: **Itaú primeiro**, outros em melhor esforço.
- OCR próprio, serviço de OCR externo ou guardar os PDFs enviados.
- Histórico persistente de conversas, voz, app mobile, Open Finance.
- Substituir a tela de importação (`/importar`, hoje só um esqueleto).

## Anti-objetivos (falha mesmo que "funcione")

- Uma alteração silenciosa ou errada em dado financeiro.
- A IA alterar qualquer lançamento sem o usuário ter aprovado **aquela linha**, e, em
  fatura paga, parcial ou fechada, sem a confirmação extra (ver Regras de segurança).
- A IA ver ou alterar dados de outro usuário.
- Custo inesperado (laço de chamadas, chave exposta no navegador).
- Total da fatura divergir da soma dos lançamentos ou das divisões de categoria.

## Restrições

- Stack existente: Next.js 15 (ações de servidor e rotas), Drizzle, Supabase (auth e
  Postgres), hospedado na **Vercel gratuita (Hobby)**. Não há Edge Functions do Supabase.
- Limite de execução na Vercel Hobby com Fluid compute: 300 s por padrão (confirmar na
  documentação atual antes de depender do teto). Análise de PDF leva ~10–40 s.
- Chave da API só no servidor (`GEMINI_API_KEY`); sem a chave, o recurso fica desligado.
- Plano gratuito do Gemini: o Google pode usar os dados enviados para melhorar produtos.
  Dados reais (PDF da fatura, com nome e endereço no cabeçalho) só depois de ativar
  faturamento no projeto Google. Até lá, apenas dados de teste.
- Regra de negócio já conhecida do app: a fatura é identificada por cartão + mês de
  referência; o dia de fechamento do cartão pertence à **fatura seguinte** na regra do
  banco, mas o trigger `fn_assign_invoice` trata o dia de fechamento como mês corrente.
  Criações propostas pela IA devem ter a fatura determinada de forma explícita e
  verificada, não pelo trigger.
- A soma das divisões de categoria (`transaction_category_splits`) tem de fechar com o
  valor da transação; transações podem ter várias divisões.

## Abordagens consideradas

- **A. A IA devolve só JSON de operações; o app executa.** Escolhida para o botão da fatura
  e para toda escrita. A IA nunca toca no banco.
- **B. Chat com chamada de funções (ferramentas).** Escolhida para as **perguntas de
  leitura** do chat (etapa 2). Escritas continuam passando por A.
- **C. Gemini escreve SQL.** Descartada: arriscada, fura as regras do app.

O usuário escolheu **A + B em duas etapas**.

## Design

### Etapa 1 — "Conferir com o PDF"

Fluxo:

1. O usuário clica no botão na fatura e anexa o PDF (somente PDF, tamanho máximo
   definido pelo construtor, na casa de 10 MB).
2. **Extração (Gemini):** o PDF vai inline ao Gemini com saída estruturada validada por
   Zod. Resultado: linhas da fatura (data, descrição, valor em centavos com sinal,
   parcela n/total quando houver, cartão final, seção: compra, internacional, encargo,
   crédito), mais total da fatura e vencimento impressos. As linhas das seções de "próximas
   faturas" não entram na conta.
3. **Verificação:** o servidor soma as linhas extraídas e compara com o total impresso. Se
   não fechar, a análise é recusada com aviso ("não consegui ler a fatura com segurança"),
   sem propor nada.
4. **Comparação (código determinístico, não IA):** casa as linhas do PDF com as transações
   da fatura do app por valor (multiconjunto), com desempate por data e descrição. Resulta
   em: casadas, só no PDF, só no app.
5. **Proposta (Gemini):** para o que sobrou, a IA recebe os dois lados mais o contexto
   (transações vizinhas, parcelas da mesma série, faturas adjacentes) e pode **consultar a
   base por ferramentas de leitura** (as mesmas da etapa 2, só leitura e com o usuário da
   sessão) quando precisar de mais contexto. Ela classifica cada
   divergência (duplicata, data no mês errado, compra à vista que o banco parcelou, item
   faltando, ajuste de centavos, crédito) e propõe operações.
6. **Operações permitidas (conjunto fechado):** `apagar(transactionId)`,
   `alterar(transactionId, campos permitidos)`, `criar(transação, parcelas opcionais)`.
   Cada operação traz motivo em texto e a linha do PDF que a justifica.
7. **Tela de aprovação:** operações agrupadas por tipo, com "antes → depois", motivo,
   checkbox por linha e o efeito no total ("fatura vai de R$ X para R$ Y; banco: R$ Z").
   Dúvidas da IA (descrição, categoria de itens novos) aparecem como campos a preencher,
   nunca como chute silencioso.
8. **Aplicação:** o servidor carrega a proposta salva (não confia no que o navegador
   reenvia), revalida cada operação e a executa pelas ações existentes
   (`createTransactionAction`, `updateTransactionAction`, `deleteTransactionAction` ou o
   código por baixo delas). Retorna relatório por operação (ok, falhou, motivo).

Regras de segurança da aplicação (fixas):

- **Nada é aplicado sem aprovação explícita** do usuário, linha a linha, em qualquer
  fatura.
- **Faturas pagas, parciais ou fechadas podem ser alteradas, mas só com confirmação
  extra:** a linha aparece com selo de alerta (ex.: "fatura paga"), vem **desmarcada** por
  padrão e exige um segundo aceite ("sei que esta fatura já está paga"). A tela mostra o
  efeito: uma fatura paga cujo total muda passa a "parcial" (ou a ter saldo a mais), com a
  diferença em reais. "Fechada/paga/parcial" segue `deriveInvoiceStatus` do app.
- Apagar atua só na transação indicada (escopo "somente esta"), nunca na série.
- Toda operação confere que a transação pertence ao usuário da sessão.
- `userId` vem sempre da sessão no servidor, nunca do modelo nem do cliente.

Persistência: tabela `ai_proposals` (id, user_id, kind, payload jsonb, status, criada em,
expira em) e `ai_usage` (user_id, dia, contagem por tipo) para limite e auditoria. O PDF
**não** é guardado.

### Etapa 2 — Chat geral

- Painel/gaveta de chat acessível de qualquer tela, com streaming (rota de API).
- Ferramentas **somente leitura**, finas e com `userId` fixado pela sessão: buscar
  transações, resumo de fatura, totais por categoria/período, listar faturas, orçamento
  do mês. Cada uma reaproveita as consultas existentes.
- **Escrita por domínio, sempre como proposta.** Cada domínio do app que faz sentido tem sua
  ferramenta de proposta (`propor_fatura`, depois `propor_conta`, `propor_orcamento`,
  `propor_recorrencia`, `propor_meta`). Ela só valida e salva uma proposta; quem escreve é a
  ação de servidor existente, depois da aprovação do usuário. Um **registro de domínios**
  (validar, descrever "antes → depois", classificar risco, aplicar) evita um esquema único
  gigante, que o Gemini não aguenta bem, e deixa cada domínio novo ser um módulo.
- **Aprovação dentro do chat, como cartão.** A proposta aparece na própria conversa como um
  cartão com os itens ("antes → depois"), **Aprovar** e **Recusar**. Itens de risco (fatura
  paga/parcial/fechada, mês passado em conta) vêm desmarcados e pedem confirmação extra. Ao
  decidir, o resultado volta para a conversa e o assistente continua a partir dele.
- Entram por camadas, cada uma num PR: **base + fatura do cartão**; **transações de conta e
  transferências**; **orçamentos, recorrências e metas**.
- Fora do chat, de propósito: apagar/mesclar conta, cartão ou categoria, criar/editar
  categorias (a IA continua sem mexer nelas), login, perfil, configurações, notificações.
- Anexar PDF no chat reutiliza o pipeline da etapa 1.
- Conversa mantida só no navegador durante a sessão; sem histórico no banco no início.

### Limites e custo

- Limite diário por usuário em `ai_usage` (valores iniciais: 20 análises de PDF e 100
  mensagens de chat por dia, ajustáveis por env).
- Sem chave configurada, o botão e o chat não aparecem.
- Modelo configurável por env (`GEMINI_MODEL`), padrão de uma linha "Flash" (custo
  baixo); confirmar o identificador vigente na documentação do Google na hora de
  implementar.

### Tecnologia (decisão do assistente, não do usuário)

- SDK: Vercel AI SDK (`ai` + `@ai-sdk/google`) por trazer streaming, saída estruturada e
  chamada de funções prontos; alternativa aceitável: SDK oficial `@google/genai`.
- Extração e propostas com saída estruturada (schema Zod compartilhado entre servidor e
  tela de aprovação).

### Testes e critério de aceite

- Testes unitários da comparação determinística e da validação de operações (incluindo a
  confirmação extra em fatura paga/parcial/fechada e propriedade do usuário), com o Gemini simulado.
- Fixture anonimizada do caso real de dezembro/2026 (linhas do PDF e transações do app
  antes da correção): a análise deve reproduzir as classes de divergência e o total de
  diferença de R$ 505,92.
- Teste de que a aplicação nunca deixa a soma das divisões diferente do valor da
  transação.

## Decisões complementares (chamadas do assistente, após revisão do documento)

Marcadas como chamadas do assistente; o usuário pode revertê-las.

- **Créditos do banco** (estornos, centavos de ajuste) são gravados como transação do tipo
  `income` com `creditCardId`, categoria "Reembolso". A restrição `amount_cents > 0` do
  banco impede valor negativo; o sinal vem do tipo. O total da fatura já subtrai `income`
  (`fn_recalculate_invoice`). Na comparação, linha do PDF com sinal negativo ↔ `income`.
- **Limite de tamanho do PDF: 4 MB**, enviado por rota de API (não por ação de servidor).
  Motivo: a Vercel limita o corpo de requisição a ~4,5 MB e as ações de servidor do Next
  têm limite padrão de 1 MB. Acima de 4 MB a análise é recusada com mensagem clara. Uma
  fatura Itaú típica tem ~250 KB.
- **Fatura de destino:** toda criação ou mudança de data propõe a fatura de destino de
  forma explícita (mês de referência), calculada com `computeInvoiceDates` e a regra do
  banco (dia de fechamento vai para a fatura seguinte), e é validada no servidor. Por
  padrão, a fatura de destino é a que está sendo conferida. Faturas futuras inexistentes
  são criadas pelo mesmo caminho que o app já usa (`getOrCreateInvoiceId`), nunca pelo
  trigger.
- **Cartões e PDF:** o PDF do Itaú junta todos os finais (titular e adicionais) numa fatura;
  todas as linhas entram na comparação com a fatura do app. Se o vencimento ou o mês de
  referência do PDF não corresponder à fatura aberta na tela, a análise é recusada com
  aviso.
- **Ciclo de vida da proposta:** expira em 24 h. Cada operação é revalidada na hora de
  aplicar; se uma falhar (por exemplo, a transação mudou ou a fatura foi paga), só aquela
  linha falha e as outras seguem. Cada operação é atômica por si; o relatório diz o que
  foi aplicado. O usuário pode rodar a análise de novo depois de uma aplicação parcial.
- **Alerta de fatura paga vale para origem e destino:** a confirmação extra descrita nas
  Regras de segurança se aplica a toda operação que toque uma fatura paga, parcial ou
  fechada, seja a de origem ou a de destino.
- **`alterar` — campos permitidos:** descrição, valor, data, fatura de destino, pago/não
  pago e categoria(s) já existentes. A IA nunca cria nem edita categorias; categoria de item
  novo é campo que o usuário preenche. Se o valor muda e a transação tem **várias
  divisões**, as divisões são reescaladas proporcionalmente (o resto vai para a maior) e o
  novo rateio aparece na tela de aprovação; a soma das divisões tem de fechar com o valor.
- **Etapa 2 em esboço:** o plano de implementação cobre a etapa 1 em detalhe e a etapa 2
  como esboço, a ser detalhado depois. No chat, cada mensagem tem teto de 5 passos de
  ferramenta, e anexar PDF no chat conta como uma análise de PDF do limite diário.
- **Uso pessoal, com tabelas por usuário:** o app usa login do Supabase e consultas
  filtradas por usuário; as tabelas novas seguem o mesmo padrão (com RLS). Como proteção
  em código, o envio de PDF só fica habilitado quando a variável `GEMINI_BILLING_ENABLED`
  estiver `true`; sem ela, a tela avisa "modo de teste: não envie faturas reais".

## Decisões do usuário (2026-12-06)

- **Quem decide é o usuário.** A IA analisa o PDF ou qualquer outro pedido, busca as
  informações que precisar na base (pelas consultas e ferramentas de leitura do app) e dá
  recomendações. Ela **não executa nada sem o usuário pedir e aprovar**.
- **Faturas pagas, parciais ou fechadas não são bloqueadas.** Se o usuário permitir, a IA
  pode propor e aplicar alterações nelas. Isso substitui a regra anterior de "fatura paga
  intocável" (ver Regras de segurança).
- **Parcela no meio da série:** como nenhuma fatura é bloqueada, a IA pode propor criar
  as parcelas que faltam em qualquer fatura (inclusive anteriores), uma linha de aprovação
  por parcela. O construtor decide se isso pede refatorar `createInstallments` (hoje ele
  só cria séries a partir da parcela 1) ou inserir parcelas isoladas pelo mesmo código de
  validação.

## Fica para o construtor

- Esquema exato das tabelas e migração (Drizzle), nomes de arquivos e componentes.
- Redação dos prompts e dos schemas, heurística de desempate na comparação.
- Limites de tamanho do PDF, textos da interface, estados de erro e carregamento.
- Identificador do modelo e valores finais dos limites diários.

## Riscos e pontos abertos

- Cabeçalho do PDF tem nome e endereço e não dá para tarjar o binário antes do envio;
  mitigação: faturamento ativado antes de uso real e dados de teste até lá.
- Leitura do PDF pode errar; mitigação: verificação da soma contra o total impresso e
  aprovação humana de cada operação.
- Cotas do plano gratuito mudam sem aviso; mitigação: modelo e limites por env.
