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
