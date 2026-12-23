# Autorizações operacionais de marcação

## Declaração em vigor · actions_v2 · revisão de apresentação 2

A identificação do negócio integra a declaração. Esta revisão editorial mantém a finalidade, os canais, as opções e a versão de autorização registada (actions_v2). O histórico Git permite consultar o texto de cada versão publicada.

> Receba confirmações, lembretes e alterações da sua marcação na [nome do estabelecimento] por WhatsApp ou SMS, sem publicidade.
>
> As notificações por WhatsApp/SMS são opcionais. Se indicar email, poderá receber informações da marcação por esse canal.

- «Confirmar e receber notificações» regista notify.
- «Confirmar sem WhatsApp/SMS» regista silent.
- No pedido de aprovação, «Enviar pedido» substitui «Confirmar». A equipa ainda tem de aprovar a marcação. A autorização fica associada ao pedido e acompanha a aprovação.

No Admin, a indicação é «Respeite a preferência de comunicação do cliente.»

- «Criar e enviar notificações» declara que o cliente autorizou as comunicações desta marcação. O profissional deve identificar o estabelecimento e explicar os canais e a finalidade ao recolher essa autorização.
- «Criar sem WhatsApp/SMS» limita a escolha a esta marcação. Em caso de dúvida, usar esta opção.
- «Criar série» substitui «Criar» na recorrência. A escolha aplica-se às ocorrências criadas. Ausências e registos já concluídos não recolhem autorização para envios.
- Um email válido continua elegível em qualquer opção. Os avisos são operacionais. Uma escolha positiva não garante envio nem prevalece sobre uma recusa SMS do contacto.
- O servidor valida a coerência da ação e dos canais. A coluna selected_action corresponde à ação v2 e fica nula nas declarações antigas. actor_type e actor_id identificam o utilizador da sessão administrativa ou o perfil autenticado em sessões anteriores. O pedido público não fornece a identidade do profissional responsável.
- A autorização de uma marcação não se estende às outras. A preferência de contacto válida é consultada para o número e a localização respetivos, sem copiar autorizações de WhatsApp para SMS.

## Declaração anterior · booking_v1

> Quero receber confirmações, lembretes e alterações da minha marcação por WhatsApp ou SMS.
>
> Recomendado para não esquecer a marcação. Sem custos adicionais e sem publicidade. A marcação pode ser concluída sem esta autorização.

O cliente faz uma única escolha facultativa. No Admin, a equipa declara que o cliente autorizou as comunicações desta marcação ou desta série. A versão anterior apresentava uma caixa inicialmente vazia. A autorização não cobre publicidade. Novas versões do texto que alterem a finalidade ou o âmbito exigem uma nova referência de versão. Manter a redação anterior para auditoria.

## Leitura e revogação

- A tabela privada appointment_channel_consents guarda a decisão inicial na transação da marcação ou do pedido. A aprovação associa a marcação ao registo do pedido. O instante recorded_at, a origem e a versão identificam a declaração comum aos dois canais. Os valores whatsapp_opt_in e sms_opt_in são independentes. O registo não contém o telefone nem o texto de mensagens.
- Uma submissão sem o novo campo SMS é tratada como whatsapp_v1. Só uma escolha explícita conjunta pode conceder SMS através do formulário. A ausência de registo anterior à migration preserva as preferências existentes. Não criar autorizações a partir do histórico.
- O motor consulta a autorização WhatsApp atual e a revisão. Uma troca de número invalida a escolha no número anterior. Para SMS prevalece qualquer recusa do contacto na localização. O Admin mantém a preferência geral separada da decisão da marcação. Registar uma recusa SMS através da ação existente. A revogação WhatsApp deve refletir-se no estado atual da marcação pelo procedimento autorizado, preservando a auditoria. A opção de uma marcação não é uma revogação global.
- Mensagens já submetidas não podem ser retiradas por uma alteração posterior. Manter reconciliação, reservas e recibos. Ausências de consentimento e falta de contactos sem falhas efetivas não requerem intervenção. Os limites e diagnósticos financeiros continuam privados.
- Manter as regras próprias da confirmação agregada de séries. Os lembretes individuais continuam sujeitos às verificações de cada marcação.

## Publicação autorizada futuramente

1. Confirmar o destino, o ledger, os checksums, o papel PostgreSQL da aplicação, as permissões e os controlos de suspensão. Usar a migration 0049 do próprio projeto. A revisão anterior só foi ensaiada localmente. Se já existir 0049 no destino com outro checksum, interromper e preparar uma evolução separada. Esperado localmente 48 → 49 incluindo a baseline 0000. Não fazer backfill nem reabrir eventos.
2. Aplicar a migration antes do código. Verificar RLS e acesso do papel legítimo. Evitar coexistência de workers antigos com novas marcações. Suspender temporariamente as novas submissões SMS até à saída da versão antiga e validar o fluxo antes de retomar. Preservar a reconciliação. Manter os canais reais desligados em DEV.
3. Recuo de código com dados novos exige manter suspensas as submissões SMS. O código antigo desconhece a recusa na marcação e pode voltar a inferir autorização WhatsApp numa criação manual. Restringir esse percurso durante a recuperação e preferir uma correção compatível. Não remover a tabela nem apagar decisões. Confirmar a fila e os recibos antes de retomar.

Referências de integração

- https://business.whatsapp.com/policy
- https://www.bulkgate.com/en/legal/terms-and-conditions/
- https://www.bulkgate.com/en/docs/advanced-api/advanced-transactional/2.0/
