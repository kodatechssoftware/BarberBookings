# Recibos Resend para comunicações de marcações

O endpoint `POST /api/webhooks/email/resend` valida a assinatura com o SDK do Resend, os três cabeçalhos Svix e o corpo original. Aplica-se a emails da outbox de confirmações, lembretes, alterações, reagendamentos, cancelamentos e confirmações de séries. Os emails de pedidos, propostas e mensagens administrativas da Beauty mantêm percursos próprios. [Verificação de webhooks](https://resend.com/docs/webhooks/verify-webhooks-requests) · [Tipos de eventos](https://resend.com/docs/webhooks/event-types)

| Evento | Resultado |
| --- | --- |
| `email.sent` | Aceite. Entrega por confirmar |
| `email.delivered` | Entregue ao servidor de correio do destinatário |
| `email.delivery_delayed` | Adiado. Aguarda confirmação |
| `email.bounced` | Falha definitiva de entrega |
| `email.failed` | Falha de envio, quando o recibo identifica uma tentativa |
| `email.complained` | Entregue e assinalado como spam, com a reclamação no histórico |

A aplicação guarda um UUID opaco na tentativa já reservada, antes da submissão, e envia-o na tag `appointment_receipt`. Para uma nova tentativa com seguimento, a chave de idempotência é derivada do UUID persistido, única entre bases e ambientes. Sem seguimento, permanece a chave anterior do evento. As tentativas já iniciadas não são reenviadas com outra chave. O UUID liga o recibo ao evento, à marcação ou série e à revisão. Quando disponível, o ID da resposta do envio confirma o `email_id` do recibo. Se só chegou o recibo, uma associação assinada e inequívoca é suficiente. IDs contraditórios ficam em estado desconhecido até haver ligação inequívoca. O identificador Svix e a chave semântica deduplicam replays e entregas concorrentes.

A prova de entrega resolve a intervenção sem inferir leitura. Uma falha posterior contraditória permanece na auditoria. As tentativas seguidas sem resultado final aguardam dez minutos desde a tentativa ou último sinal de aceitação/adiamento. As aceitações anteriores à ativação mantêm-se sem prova e fora dessa regra. A entrada de recibos não submete comunicações nem muda o estado técnico da reserva do envio.

A tabela de recibos guarda apenas identificadores técnicos, estado e instantes. O corpo, endereços, assunto e motivo técnico de rejeição ficam fora da tabela, dos logs e das respostas do Admin. A tabela tem RLS. A tabela e a vista revogam os grants Data API. As vistas administrativas continuam sujeitas ao âmbito de localização e às permissões existentes.

## Ativação futura por ambiente

1. Confirmar backup, ledger, permissões e SHA do ambiente. Aplicar a migration da branch correspondente e publicar inicialmente com `RESEND_APPOINTMENT_WEBHOOK_ENABLED=false`. Confirmar os percursos atuais de booking, Agenda e comunicações.
2. Reutilizar o único webhook Resend da equipa, em `https://webhooks.kodatechs.com/resend`. O Gateway autentica o corpo original, seleciona o remetente e a tag `appointment_installation`, minimiza o conteúdo e volta a assinar para o endpoint HTTPS da instalação autorizada. Configurar `RESEND_APPOINTMENT_INSTALLATION` com um identificador estável (por exemplo `baptista-prod`, `beauty-prod`, `baptista-dev` ou `beauty-dev`), o mesmo identificador no registo do Gateway e o segredo interno `RESEND_APPOINTMENT_WEBHOOK_SECRET` exclusivo do destino, separado da chave de envio e do segredo original do Resend. O modo normal de encaminhamento é `tagged`. A opção de alias, destinatário e prazo exclusivos existe para pilotos DEV. O seguimento em Production recusa arrancar sem uma instalação válida. O modo DEV de piloto admite ausência da tag para compatibilidade.
   Ativar explicitamente `RESEND_APPOINTMENT_WEBHOOK_ENABLED=true` depois de verificar a rota, o destino e o remetente efetivo; executar uma sonda sintética assinada para uma referência aleatória, sem enviar email. Em particular, manter `NOTIFICATION_BULKGATE_ENABLED=false` se os SMS ainda estiverem em preparação. As tags são adicionadas exclusivamente aos emails da outbox inscritos para seguimento. Os envios existentes continuam sem tags quando o seguimento está desligado.
3. Observar recibos das primeiras comunicações naturais. Confirmar a associação ao evento, a ausência de alterações em registos sem tag e a ingestão após rotação do segredo. Um erro de persistência devolve 503 para o Resend poder repetir o recibo. [Retries e replay no Resend](https://resend.com/docs/webhooks/retries-and-replays)
4. Num incidente, manter o schema e a auditoria. O Gateway pode suspender apenas o destino afetado, mantendo os outros negócios ativos. Para uma rota normal identificada, um erro de encaminhamento devolve HTTP 503 para permitir repetição do recibo pelo fornecedor. Preservar o binário capaz de reconhecer as tentativas e os recibos já inscritos. Se for necessário desligar o seguimento, avaliar primeiro as tentativas em aberto e preparar a recuperação de recibos no portal após reativação. Um binário anterior à projeção de recibos e à tag de instalação só é rollback aprovado antes de ativar os novos canais. Depois, a recuperação exige uma referência que reconheça a nova evidência e mantenha o encaminhamento inequívoco.
5. O SMS mantém uma autorização e mecanismo de suspensão próprios. Ver [procedimento consolidado](./communications-consolidated.md) para a sequência completa de migrations e os requisitos antes de ativar a BulkGate.

Os dois pilotos de 21/12/2026 confirmaram uma entrega e dois recibos associados por ambiente, com reprocessamento sem duplicados. O Gateway corrigido recusa redirecionamentos através de `redirect: "manual"` e só confirma HTTP 200 do destino. Os dois destinos DEV regressaram a standby, a subscrição foi desligada e as chaves temporárias foram revogadas.

A migration Baptista `0045_appointment_resend_email_receipts.sql` é aditiva. A sequência e o ledger da candidata que inclui também a BulkGate constam no [procedimento consolidado](./communications-consolidated.md).
