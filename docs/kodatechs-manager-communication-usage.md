# Integração interna de comunicações com o KodaTechs Manager

## Responsabilidades e acesso

Cada aplicação é a fonte dos eventos, decisões de envio, recibos e reservas. O Manager agrega e apresenta evidências operacionais à KodaTechs. Uma indisponibilidade do Manager não altera a admissão de envios, a reconciliação, a resolução de alertas dos estabelecimentos ou a proteção contra duplicados.

O primeiro consumidor pode recolher snapshots através da consulta PostgreSQL interna em `script/notification-sms-internal-usage.sql`. A integração futura deve usar uma identidade de serviço KodaTechs com leitura limitada às agregações autorizadas, isolada das sessões dos estabelecimentos. Validar o escopo em cada leitura, relatório e exportação. Os papéis de estabelecimento, incluindo o administrador global, recebem apenas estados operacionais e ações permitidas. O Manager não recebe credenciais de fornecedor através dos dados de diagnóstico. O contrato não abre endpoints nem concede acessos.

## Contrato de leitura v1

| Grupo | Campos e semântica |
| --- | --- |
| Identidade e atualidade | `schemaVersion=1`, `environment`, `businessKey`, `locationId` opcional, `channel`, `providerAccountRef` opaca, `observedAt` UTC, `windowStart` inclusivo, `windowEnd` exclusivo, `businessTimeZone`. `locationId` ausente representa o total do negócio. |
| Estados operacionais agregados | Contagens de tentativas iniciadas, aceites, entregues, falhadas, rejeitadas, retidas e de resultado desconhecido. Expor separadamente a quantidade por reconciliar e a idade da tentativa mais antiga. A aceitação não demonstra entrega. |
| Medição e valores | Segmentos planeados/reservados, submetidos e faturados. Custos em micros de euro inteiros, incluindo custo estimado, cobrado e saldo por reconciliar. Créditos em micros de crédito separados, com timestamp e origem da evidência. Na serialização JSON, usar inteiros decimais em texto para as grandezas contabilísticas. |
| Restrições | Limite interno, utilização, janela e fuso. Quando o fornecedor documentar o limite e o respetivo acesso, recolher como observação distinta, com timestamp e origem. Um campo indisponível vale `null`, enquanto zero representa um valor observado. |
| Alertas privados | Condição, primeira e última observação, número de ocorrências, estado da ocorrência, responsável, reconhecimento e resolução auditados. Incluir saldo insuficiente ou não verificável, API indisponível, quotas locais ou do fornecedor, retenções, reconciliação vencida e desvios de faturação. |

Não incluir números de telefone, emails, nomes, mensagens, códigos de acesso, cabeçalhos, identificadores de clientes, de marcações ou recibos em bruto. Uma investigação que exija correlação individual continua no procedimento interno do sistema de origem, com acesso restrito e auditado. O contrato suporta os três canais. Nesta versão apenas os agregados efetivamente medidos são preenchidos. As métricas financeiras de WhatsApp e email ficam sem valor até existir fonte validada.

## Alertas e reconciliação

Agrupar por ambiente, negócio, conta de fornecedor, canal e condição. Para quotas com janela fixa, usar a janela de origem como parte da chave, por exemplo o dia no fuso configurado. Para problemas persistentes, manter uma ocorrência aberta por condição e atualizar a última observação e contagem. Fechar apenas com evidência de normalização. Um snapshot ausente ou obsoleto deve sinalizar falta de visibilidade, sem fechar o alerta anterior. Após resolução, uma nova ocorrência pode abrir um novo alerta. Os avisos da BulkGate são uma proteção independente.

Separar tempo de reconciliação de tempo de vida de uma chave de idempotência. Dez minutos tornam um resultado não confirmado visível para acompanhamento. Nenhum alerta ordena uma nova submissão, fallback, libertação de mensagem ou alteração de limites. Recibos e débitos confirmados atualizam o histórico da tentativa original. Um débito validado pode atualizar a reserva correspondente uma única vez. Nunca interpretar uma retenção, um timeout, um portal sem correspondência ou uma cobrança ainda indisponível como custo zero.

## Novo negócio

1. Confirmar identidade, fuso, localizações e papéis de runtime e de recolha. Manter as chaves de contacto e negócio estáveis. Criar credenciais, aplicação API, carteira, remetente, quotas e ingress exclusivos quando a integração for autorizada.
2. Confirmar ledger e ACL por ambiente. Testar acesso operacional com o papel da aplicação e ausência de leitura financeira para papéis públicos e sessões de estabelecimento. Validar Admin e exportações com um administrador de estabelecimento.
3. Ensaiar a cadeia em base descartável, incluindo um segmento, corridas, recibos tardios, retenções, pausa e viragem do dia. Verificar que o caminho de recuperação mantém as tentativas e respectivos controlos.
4. Subir com SMS e novos webhooks desativados. Verificar a substituição das instâncias, preservação da fila e estado do booking. Só depois abrir uma janela separada e autorizada para os webhooks e o piloto.
5. Provisionar a recolha no Manager quando disponível. Validar segregação de ambientes, deduplicação de alertas, timestamps, retenção e auditoria. As proteções locais continuam efetivas sem a recolha.

## Identidade, fontes e faturação partilhada

Na instalação do coletor, registar `businessKey`, `projectKey`, `environment` e `installationId` estável, com associação verificada ao serviço e base de dados de origem. Estes valores não são escolhidos por uma sessão de estabelecimento. `provider` identifica o fornecedor (por exemplo `meta`, `resend`, `bulkgate` ou `simulated`); `channel` é independente (`whatsapp`, `sms`, `email`). Uma `providerAccountRef` opaca identifica a conta ou equipa e uma `billingScopeRef` distingue carteira, aplicação ou contrato faturado. Vários negócios podem partilhar esse escopo: saldo e quota do fornecedor são observações do escopo de faturação, recolhidas uma vez e nunca somadas como se fossem saldos distintos por negócio. O consumo atribuído localmente continua separado por instalação e localização. Os dados simulados podem ser observados com identificação própria, mas são excluídos de totais financeiros reais.

Cada métrica monetária ou de quota tem `sourceKind` (`local`, `provider`, `verified_invoice`), `sourceRef` opaca, `observedAt` e a janela aplicável. Distinguir estimativa, reserva, cobrança confirmada e diferença por reconciliar. Uma cobrança conhecida do fornecedor pode ser não atribuível a um negócio até existir evidência. Guardar a diferença no escopo interno, sem inventar uma distribuição. EUR `0,017` equivale a `"17000"` micros, e créditos do fornecedor têm unidade própria. Os valores JSON devem usar strings inteiras decimais. Os limites têm unidade e escopo explícitos, incluindo diário, mensal, contacto, marcação e hora. Os limites por contacto e marcação entram apenas como agregados, sem identificadores pessoais. Incluir a expiração ou próxima reposição da janela quando conhecida. Não atribuir custo zero a uma fonte indisponível.

A recolha é unidirecional e assíncrona, por snapshots de leitura a intervalos definidos no Manager. Usar identidade KodaTechs dedicada e credenciais geridas fora dos estabelecimentos; autorização explícita por instalação; TLS; sem endpoints públicos nem acesso do Manager a operações de envio, pausa, libertação ou replay. O coletor pode inicialmente usar consultas privadas e mais tarde uma API interna autenticada que implemente o mesmo contrato. Deduplicar snapshots por instalação/escopo, canal, janela, fonte e instante da observação, atualizar ocorrências de alerta pela chave estável e fechar com prova da resolução. Separar alertas financeiros internos de alertas operacionais da marcação. O Manager não recebe identificadores de destinatários, marcações, conteúdo, payloads, segredos ou URLs privadas.

Estado atual: `script/notification-sms-internal-usage.sql` permite ler os agregados efetivamente contabilizados e os alertas SMS. Os estados de WhatsApp e email provêm dos eventos e recibos privados, incluindo as aceitações sem prova de entrega. A integração central e os coletores de custos/saldos/quotas dos fornecedores continuam por implementar conforme as fontes e autorizações disponíveis. O contrato não inventa métricas nem requer que o Manager esteja instalado para publicar ou operar os sistemas de marcações.

## Gateway de recibos Resend

O Worker permanente da KodaTechs recebe os eventos da equipa Resend e encaminha apenas recibos autenticados por instalação. Usar o mesmo `installationId` do inventário interno e da tag `appointment_installation`. A referência identifica o projeto, negócio e ambiente, sem dados de destinatários. O UUID de correlação da tentativa permanece exclusivamente na aplicação e no circuito autenticado de recibos.

Acrescentar aos snapshots de leitura um grupo operacional de ingress com `gatewayId`, `installationId` quando conhecido, `observedAt` UTC, janela, fonte, estado de saúde e rota ativa, contagens de encaminhamentos confirmados, falhas de destino HTTP, indisponibilidade do destino e configurações inválidas. Assinaturas inválidas e eventos alheios podem ser contabilizados globalmente se a fonte os medir sem recolher payloads. Uma rota fechada por decisão autorizada não representa indisponibilidade inesperada. Um erro de encaminhamento não é falha de entrega do email nem autorização para reenviar.

O endpoint de health fornece apenas estado e número de destinos ativos. Os logs sanitizados já identificam a instalação para encaminhamentos e falhas. Os coletores, alertas internos de idade do último recibo, falhas repetidas e ausência de telemetria exigem implementação posterior no Manager. Distinguir disponibilidade do Gateway, aceitação do fornecedor, confirmação de entrega e actualização do estado na aplicação. Deduplicar por escopo e condição, sem criar um alerta por retry. A recuperação depende de evidência nova, não da ausência de dados.

A quota Resend Free é uma observação do escopo de faturação da equipa; não multiplicar o saldo diário ou mensal por estabelecimento. Os pilotos confirmaram dois emails consumidos e zero consumo adicional pela repetição dos recibos. Manter a informação financeira, quotas e estado privado da infraestrutura exclusivamente no Manager. O Gateway e o envio/reconciliação das aplicações funcionam sem o Manager.
