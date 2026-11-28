# Beauty v2 — consistência do ciclo de pedidos

Esta alteração fecha as lacunas P1 identificadas no ciclo público de pedidos de marcação. É específica da Beauty v2 e permanece protegida pelo kill switch `BEAUTY_V2_FEATURES_ENABLED` e pelas flags por localização já existentes.

## Estados e disponibilidade

- Um pedido pendente valida a disponibilidade no momento da submissão, mas não reserva agenda.
- Aprovação, aceitação de proposta e reagendamento continuam a revalidar a disponibilidade dentro da transação que cria ou desloca a marcação.
- Uma proposta ativa expirada passa uma única vez a `expired`; o pedido regressa a `pending`, conserva o histórico e pode receber nova decisão.
- O worker de expiração usa locks e `SKIP LOCKED`. Execuções concorrentes não duplicam histórico, notificações nem comunicações.
- A página pública distingue propostas ativas, expiradas, substituídas, recusadas, aceites e indisponíveis. Uma falha nunca apresenta confirmação.
- O detalhe administrativo distingue o horário inicialmente pedido do horário confirmado e lê os segmentos reais da marcação criada.

## Matriz de comunicações ao cliente

| Evento | Canal nesta fase | Idempotência | Quando o fornecedor está desligado |
| --- | --- | --- | --- |
| Pedido recebido | Email operacional | Chave por pedido, tipo e revisão | Registo `disabled`, sem tentativa externa |
| Pedido recusado | Email operacional | Chave por pedido, tipo e revisão | Registo `disabled`, sem tentativa externa |
| Proposta de horário | Email operacional existente | Chave por proposta e revisão | Registo próprio permanece desativado |
| Proposta expirada | Email operacional | Chave por pedido, proposta e revisão | Registo `disabled`, sem tentativa externa |
| Aprovação/confirmação | Outbox de marcações existente | Evento/revisão da marcação | Sem envio quando o worker/provedor está desligado |
| Reagendamento/cancelamento | Outbox de marcações existente | Evento/revisão da marcação | Sem envio quando o worker/provedor está desligado |

Os novos emails têm dois controlos fail-closed:

- `APPOINTMENT_REQUEST_CLIENT_EMAILS_ENABLED`: permite criar itens pendentes na outbox.
- `APPOINTMENT_REQUEST_CLIENT_EMAIL_WORKER_ENABLED`: permite processar a outbox e exige também configuração válida do Resend.

Ativar a fila sem ativar o worker é suportado para QA controlado. Falhas do fornecedor usam lease, tentativas limitadas, backoff e a mesma chave de idempotência.

## Consentimento WhatsApp

O fluxo público Beauty v2 deixa a opção desmarcada e persiste `whatsapp_opt_in_at` apenas após escolha explícita. O texto é operacional e não autoriza marketing. A política comercial, os templates Meta aprovados e a base legal para comunicações adicionais continuam a exigir decisão formal antes de ativar envios reais.

O booking imediato legado mantém o comportamento anterior para não alterar Barber nem Beauty v1 nesta entrega. A sua revisão de consentimento deve ser tratada separadamente e não é condição para publicar a correção isolada da Beauty v2.

## Migration 0035

SHA-256 canónico: `10bd11ecc70b4fef9bf4c62acf9f393705c9022aa8e1c42d0f4e31a91c39344b`.

`0035_appointment_request_lifecycle_consistency.sql` é aditiva:

- adiciona o instante de consentimento aos pedidos;
- permite a notificação administrativa `proposal_expired`;
- cria a outbox privada de comunicações do ciclo de pedidos;
- ativa RLS sem políticas públicas e revoga privilégios de `PUBLIC`, `anon` e `authenticated`.

Não são colocados eventos históricos em fila e não existe envio retroativo.

## Validação automatizada

Além dos testes de motor PostgreSQL, existe uma campanha integrada que arranca uma aplicação real sobre PostgreSQL descartável, usa contextos Playwright isolados e percorre pedido público, idempotência, decisão administrativa, calendário persistido, proposta paralela e resposta pública. Os testes do motor cobrem ainda timeout real do PostgreSQL, rollback sem marcação parcial, concorrência e falha/retry do fornecedor simulado. Nenhum fornecedor externo é contactado.

O encerramento da campanha aguarda a saída dos dois processos HTTP e o fecho efetivo dos clientes dos pools antes de parar o PostgreSQL. `pool.end()` pode resolver antes do evento `remove` do último cliente; o teste acompanha esse evento em vez de ignorar erros de shutdown ou introduzir uma pausa fixa. A campanha passou em ambos os worktrees após esta correção.

O projeto de UI `playwright.beauty-v2.config.ts` fixa autenticação legada para a sua fixture sintética em memória. A campanha integrada usa autenticação canónica e PostgreSQL reais; uma configuração local em `.env` não deve alterar o modo de autenticação de nenhuma destas fixtures.
