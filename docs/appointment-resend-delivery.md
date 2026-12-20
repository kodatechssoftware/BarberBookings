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
2. Após substituir todas as instâncias anteriores e obter autorização, criar um webhook Resend distinto por negócio/ambiente e selecionar os seis eventos. Confirmar primeiro o âmbito efetivo da subscrição na equipa Resend. A API documentada de criação não oferece filtro por chave de envio ou aplicação. Se uma equipa for partilhada com Production, no piloto usar um recetor KodaTechs que valide a assinatura original e encaminhe exclusivamente o remetente, destinatário e tag sintéticos autorizados, sem armazenar conteúdo alheio. Uma equipa isolada com domínio próprio verificado também permite receção direta. Instalar `RESEND_APPOINTMENT_WEBHOOK_SECRET` no cofre do ambiente, separado da chave de envio. Configurar a URL HTTPS do serviço correto e ativar explicitamente `RESEND_APPOINTMENT_WEBHOOK_ENABLED=true`.
3. Observar recibos das primeiras comunicações naturais. Confirmar a associação ao evento, a ausência de alterações em registos sem tag e a ingestão após rotação do segredo. Um erro de persistência devolve 503 para o Resend poder repetir o recibo. [Retries e replay no Resend](https://resend.com/docs/webhooks/retries-and-replays)
4. Num incidente, desligar o flag e manter o schema. Os recibos já gravados continuam consultáveis. Enquanto o endpoint estiver desligado, avaliar no Resend as entregas pendentes do webhook e a necessidade de replay. Se houver rollback para uma versão anterior a esta projeção, manter o webhook desligado e preservar o ledger e a auditoria. Essa versão apresenta apenas os estados que já conhecia.
5. O SMS mantém uma autorização e mecanismo de suspensão próprios. Ver [procedimento consolidado](./communications-consolidated.md) para a sequência completa de migrations e os requisitos antes de ativar a BulkGate.

A migration Baptista `0045_appointment_resend_email_receipts.sql` é aditiva. A sequência e o ledger da candidata que inclui também a BulkGate constam no [procedimento consolidado](./communications-consolidated.md).
