# Release consolidada de comunicações

## Ledger e publicação

Na Baptista DEV, manter intacto o ledger de 25 migrations e aplicar apenas `0044`–`0046` para obter 28/28. Preservar a migration `0041` com autenticação canónica, a recuperação em `required` e a configuração de arranque da DEV. O rollback antes de ativar os fornecedores aponta para `d92aa83945287df87eb1654169064ad0346f7f00` com o ledger 28/28 e sem desfazer as migrations. Executar fora do Start Command, com verificação dos checksums e com o papel PostgreSQL efetivo. Confirmar que os novos objetos ficam privados e que os históricos anteriores são preservados.

Publicar inicialmente com `NOTIFICATION_BULKGATE_ENABLED=false` e `RESEND_APPOINTMENT_WEBHOOK_ENABLED=false`. Confirmar a substituição das instâncias, o booking, a Agenda, a fila e os canais existentes. Ativar cada fornecedor e webhook numa janela autorizada. O [procedimento Resend](./appointment-resend-delivery.md) descreve a assinatura, os eventos e o rollback.

A publicação com ambos os flags desligados mantém os canais anteriormente configurados. A futura ativação Resend requer apenas o identificador `RESEND_APPOINTMENT_INSTALLATION`, o segredo do destino e a configuração do Gateway e do webhook existente, sem configuração BulkGate. O SMS tem configuração própria e pode ser preparado com o registo de submissões em pausa, mantendo a receção de recibos disponível, sem ativar o seguimento Resend. Em ambas as ativações, confirmar a janela de elegibilidade, o ledger, o isolamento e a referência de recuperação antes de ligar o canal. A ativação BulkGate continua condicionada à confirmação e ao cancelamento da transação retida, política de descarte, limites, cobrança e preflight de um piloto DLR autorizado.

## Configuração BulkGate

- Usar aplicação API, credencial, remetente, carteira, limites e webhook próprios por negócio e ambiente. Confirmar o remetente português na conta e usar `Baptista` em `NOTIFICATION_BULKGATE_VERIFIED_SENDER`. Guardar `NOTIFICATION_BULKGATE_APPLICATION_ID` e `NOTIFICATION_BULKGATE_APPLICATION_TOKEN` no cofre. Preservar `NOTIFICATION_SMS_BUSINESS_KEY` e `NOTIFICATION_SMS_CONTACT_KEY`.
- O JSON de `NOTIFICATION_BULKGATE_POLICY` exige `locationIds`, `eligibleFrom` (data ISO com fuso), `monthlySegments`, `monthlyBudgetEurMicros`, `segmentCostEurMicros`, `hourlyMessages`, `dailyMessages`, `wallet` (`id` e `minimumCreditsMicros` em micros de crédito), `dailyPerContact` e `perAppointment`. O corte é sobre a criação do evento, incluindo lembretes futuros. Validar o preço na carteira antes de configurar os limites. A referência do ticket MVM-BXPBX-971 é 17 000 micros de euro por segmento em Portugal, antes de IVA.
- Provisionar internamente o registo em `appointment_sms_submission_control` do negócio, com fornecedor `bulkgate-<ID da aplicação>` e `paused=true`. Só alterar `paused` depois de validar o webhook, a cadeia e o isolamento, com autorização. Uma suspensão altera apenas este registo, mantendo a ingestão e reconciliação de recibos.
- Cada tentativa durável reserva um segmento. O UUID serve de `Idempotency-Key` e `tag`. O filtro `duplicates_check` fica desligado para preservar marcações legítimas com texto igual. Segundo o suporte, repetir exatamente o pedido original com a mesma chave nas primeiras 24 horas recupera a resposta sem voltar a enviar ou cobrar. O software não guarda o corpo original para repetição e não executa esse replay. A KodaTechs pode consultar `Reports → History` e filtrar `Tag (TAG)`, aplicação e carteira. A ausência de registo mantém o resultado em aberto. Depois de 24 horas, a mesma chave não oferece essa garantia. [Histórico BulkGate](https://www.bulkgate.com/en/helpdesk/reporting/history/) [API Advanced Transactional 2.0](https://www.bulkgate.com/en/docs/advanced-api/advanced-transactional/2.0/)
- Os dez minutos assinalam um resultado ambíguo para acompanhamento. Uma tentativa desconhecida continua a bloquear a repetição automática e o fallback. Uma entrega confirmada resolve a intervenção. Uma falha definitiva permite avançar segundo a política e a validade da revisão. As aceitações históricas de email sem seguimento permanecem por confirmar.

## Recibos e faturação

1. Configurar a modalidade **Bulk DLRs** (POST JSON). A BulkGate indicou o IPv4 fixo `193.179.246.118` e a ausência de HMAC nativo. Em Render, preparar primeiro um ingress KodaTechs que obtenha o IP de uma fonte de rede verificável. Testar a rejeição de acessos diretos ao origin e de cabeçalhos de proxy forjados.
2. O ingress deve encaminhar o corpo inalterado para `/api/webhooks/sms/bulkgate`, com `X-KodaTechs-DLR-Timestamp` (segundos Unix) e `X-KodaTechs-DLR-Signature` (hexadecimal). Assinar com HMAC SHA-256 sobre o prefixo UTF-8 `bulkgate-dlr:v1:<providerKey>:<timestamp>:` seguido pelos bytes originais. `NOTIFICATION_BULKGATE_GATEWAY_SECRET` é uma cadeia hexadecimal de 64 caracteres, usada como texto nesta assinatura, distinta por ambiente. A aplicação exige a assinatura em todos os pedidos ao recetor, incluindo ligações diretas ao endereço público Render. A assinatura tem uma janela de cinco minutos. Usar ambientes separados por negócio, com Worker, hostname, credenciais e segredo próprios.
3. Responder 200 após guardar os recibos reconhecidos. A correlação usa negócio, aplicação e identificador do segmento. Um recibo cedo fica pendente até haver associação. Recibos repetidos são idempotentes. Se o endpoint falhar, o suporte indicou duas tentativas com intervalo de 180 segundos. Continua por confirmar uma API para recuperar recibos em falta. [Formato dos recibos BulkGate](https://www.bulkgate.com/en/docs/api-administration-tokens/api-bulk-delivery-confirmations-and-incoming-sms/)
4. O crédito informado no recibo fica numa relação privada e separado do custo em euros. Reconciliar a cobrança efetiva por tentativa na consulta interna após verificar a fonte de faturação da conta. Uma falha de entrega não prova ausência de cobrança. Os dados financeiros, identificadores do fornecedor e diagnósticos técnicos ficam inacessíveis aos estabelecimentos. [Faturação BulkGate](https://www.bulkgate.com/pt/centro-de-ajuda/informacoes-gerais/faturacao-dos-canais/)

## Pausa e reversão

Se forem identificados erros com tentativas reais já iniciadas, suspender novas submissões no PostgreSQL e manter o binário que reconhece os recibos e bloqueia o fallback para resultados ambíguos. Desligar o webhook de email separadamente se a ocorrência estiver isolada a esse canal. Preservar o ledger, as ACL, as chaves e todo o histórico. Um binário anterior à interpretação destas tentativas e recibos só é alternativa antes da ativação dos novos canais e depois de confirmar a compatibilidade com o schema já migrado.

## Verificações desta revisão

- As alterações desta revisão não acrescentam migrations. Confirmar a identidade, o SHA inicial, o ledger do perfil, os checksums, o papel PostgreSQL efetivo e as ACL na janela autorizada. A eventual publicação da Baptista Production continua condicionada a backup fresco, checksum e prova de recuperação isolada, com a sequência de migrations própria da Production.
- Uma reserva que atravesse a meia-noite do negócio antes da submissão é encerrada sem enviar SMS. A elegibilidade para email mantém a política normal. Um contacto manual confirmado, cancelamento ou revisão anterior ao início do pedido invalida a submissão para o evento anterior. Pedidos que já entraram no fornecedor só podem ser reconciliados.
- A recuperação operacional da BulkGate começa pelo `tag` em Reports → History, na aplicação e carteira certas. Guardar a evidência sanitizada e a decisão do operador. A salvaguarda de 24 horas exige o pedido original exato e a mesma chave. Não há replay automático nem reconstrução do corpo a partir de dados atuais.
- Os agregados e alertas de consumo seguem o [contrato interno do KodaTechs Manager](./kodatechs-manager-communication-usage.md). Nenhum destes dados integra o Admin dos estabelecimentos.

### Evidência de formatação

A matriz usa a ordem confirmação, lembrete, reagendamento, atualização e cancelamento. Cada célula indica unidades de um único segmento, com o remetente Baptista verificado.

| Serviço | Codificação | Unidades |
| --- | --- | --- |
| Corte de Cabelo (Degradê) | Unicode | 65 / 70 / 65 / 65 / 64 |
| Corte simples | GSM-7 | 86 / 91 / 96 / 86 / 85 |
| Corte Degradê + Barba | Unicode | 61 / 66 / 61 / 61 / 60 |
| Corte Simples + Barba | GSM-7 | 94 / 99 / 104 / 94 / 93 |

```text
Reserva confirmada!

Corte de Cabelo (Degradê)

23/12/2026, 10h00
```

Os dados obrigatórios são a identidade do estabelecimento, o estado, a data e a hora. O nome original do serviço é mantido sempre que cabe. Se os elementos obrigatórios ultrapassarem um segmento, o SMS fica indisponível e aplica-se a política existente de canais.
