# Comunicações das campanhas QA da Beauty v2

A migration 0036 regista a origem dos pedidos e marcações de teste em duas tabelas privadas. A campanha identifica a localização, a referência, o administrador e a data. Cada associação identifica um pedido, uma marcação ou um evento histórico confirmado. As associações são permanentes. A limpeza de campanhas encerra os pedidos e cancela as marcações pelos fluxos normais, preservando os registos e a auditoria.

## Criação de dados QA

O backend disponibiliza os endpoints apenas com Beauty v2 ativa, autenticação canónica, PostgreSQL e `APP_ENV=development`. `BEAUTY_QA_LOCATION_ID` deve indicar explicitamente a localização autorizada. Na BeautySalon DEV é a localização 1. Esta configuração é necessária apenas para criar dados QA. A proteção de dados já classificados continua ativa independentemente destas opções e das flags de entrega.

Utilizar uma sessão de administrador global autorizado para a localização e com configurações de acesso válidas. Enviar `X-Location-Id: 1` na BeautySalon DEV.

1. Criar a campanha com `POST /api/admin/beauty-v2/qa/campaigns` e o corpo `{"reference":"QA-UAT-0036"}`. Guardar o ID devolvido. Uma referência repetida na mesma localização devolve 409.
2. Criar cada pedido com o mesmo payload do pedido público em `POST /api/admin/beauty-v2/qa/campaigns/{id}/requests`. Usar dados fictícios, contactos exclusivos de teste e uma chave de idempotência exclusiva por pedido. O endpoint público só cria pedidos normais.
3. Operar a proposta e os estados do pedido pelos fluxos habituais. Para criar uma marcação QA, aprovar ou aceitar o pedido QA. A marcação herda a classificação na mesma transação. Para simular conflito de agenda, usar uma segunda marcação criada desta forma. A criação manual e a recorrência independentes estão fora do fluxo QA. A consulta de propostas e as notificações internas continuam disponíveis.
4. Encerrar os pedidos e cancelar as marcações de teste. Verificar a associação a todos os IDs da campanha, as supressões e as ocupações. Tratar o plano de UAT como fechado a entregas externas, incluindo botões que abrem a aplicação de SMS e diagnósticos gerais de fornecedores.

## Cobertura de entrega

| Caminho | Proteção |
| --- | --- |
| Outbox de marcações, confirmações, cancelamentos e lembretes | O trigger grava o evento com `QA_SUPPRESSED` e processamento concluído. As seleções normal, por ID e de lease excluem a associação QA. O worker consulta o registo antes de entregar. |
| Emails da outbox do ciclo dos pedidos | O trigger grava `disabled` e `QA_SUPPRESSED`. A recuperação de leases, a seleção dos candidatos e a verificação antes do envio consultam a associação. |
| Propostas e reenvios | A proposta mantém o link e o histórico. A fila fica desativada com o motivo e o reenvio manual é rejeitado. O worker aplica a mesma exclusão na recuperação de leases e antes de enviar. |
| Emails à equipa e lembretes administrativos | A notificação interna fica disponível. O trigger desativa a entrega externa e o worker exclui a preparação de destinatários, a recuperação de leases e o processamento. |
| Fallback WhatsApp para email e webhooks tardios Meta | O sistema preserva o recibo de webhook. A associação QA impede a alteração do resultado de entrega e bloqueia a reclamação e o envio do fallback. |
| Email direto legado | A criação manual/pública e o cancelamento público verificam o ID persistido da marcação antes de chamar o Resend, incluindo quando a outbox está desativada. |

A migração é aditiva e mantém o ledger da 0035. Antes da primeira campanha, publicar a versão protegida em todos os processos que possam consumir estas filas. A versão anterior é compatível com a migração vazia. Em caso de rollback após a criação de dados QA, manter os canais e workers desligados e não operar novas transições QA com a versão anterior. Restaurar a versão protegida antes de retomar. Os processadores e contas de fornecedores fora da aplicação exigem inventário próprio.

## Eventos históricos

Na BeautySalon DEV, preservar os eventos 19 e 22. Rever individualmente os candidatos 25, 26, 31, 36, 27, 37, 38 e 39. O critério de revisão é a correspondência do ID do evento com o ID da marcação ou pedido e um registo verificável da campanha original. Usar inventários de execuções QA, IDs de correlação, autor e data do audit log e o histórico dos pedidos. Um nome, um domínio de teste ou uma profissional QA são indícios insuficientes. Guardar apenas uma referência ao documento/evidência, sem nomes, destinatários, tokens ou payload de fornecedor.

Após autorização separada e com os workers parados, confirmar ausência de leases em curso e guardar os fingerprints dos eventos e marcações originais. Na mesma transação, bloquear as linhas exatas com `FOR UPDATE`, confirmar a localização e os IDs contra o inventário aprovado e adicionar somente as associações `legacy_event_id` às campanhas correspondentes em `beauty_qa_subjects`. Cada associação deve incluir o ID do administrador e uma referência de evidência. O formato aceite usa letras maiúsculas, números e `._/-`. Nunca deduzir a campanha por nome ou por destinatário. Se houver uma associação prévia, comparar os dados existentes em vez de tentar alterar o registo. Confirmar que os fingerprints originais coincidem e que estes IDs passam a estar excluídos das seleções, incluindo a seleção por ID e o fallback de webhook. A associação é a evidência auditável da supressão e deixa intactos os eventos históricos.
