# Preparação da release de comunicações da Baptista

Este documento conserva o levantamento inicial. A sequência atual, incluindo as migrations 0040–0046, o Gateway Resend único e os canais inicialmente desligados, está em [Release consolidada de comunicações](./communications-consolidated.md). A ativação e a recuperação posteriores seguem [Recibos Resend](./appointment-resend-delivery.md). Os SHAs publicados e as contagens deste levantamento são históricos.

## Base e âmbito

O levantamento em leitura confirmou a Baptista Production no serviço Render `srv-da1msfgn74is73ac8ufg`, SHA `d4884889643e72338fb82a9e747e1186952eb653`, e Supabase `yuzncyllwlvqcsosdfzf`, base `postgres`, schema `public`, ledger 15/15 e Auto-Deploy Off. Estavam abertos 155 eventos, todos com data futura. WhatsApp, lembretes, webhook Meta, respostas automáticas e email continuavam configurados. O simulador estava ausente.

Um segundo pedido de leitura confirmou `/health` HTTP 200 na Production, previews Off e recuperação configurada em `optional`. Neste passo, os endpoints de saúde dos dois DEV não foram reconfirmados. Os SHAs Live, a configuração e os ledgers dos DEV foram confirmados diretamente pelo Render e PostgreSQL.

A Baptista DEV estava no SHA `d92aa83945287df87eb1654169064ad0346f7f00`, ledger 25/25, e a Beauty DEV no SHA `532225ea2ecb57f9751a8b06713a51b62372ea96`, ledger 43/43. Ambos tinham o worker, os lembretes e o webhook de notificações desativados. A configuração Meta da Baptista DEV continha chaves de integração, com envio e webhook desativados por configuração. Os totais de fila eram 81 e 67, sem leases ativos. Estes números são uma fotografia operacional e devem ser recolhidos novamente na janela.

A branch `release/baptista-production-sms-preparation` parte do SHA Live e integra os commits de comunicação da candidata local `1d929b96`. Conserva as migrations, autenticação, recuperação de reservas, navegação e rotas de Production. As alterações DEV de autenticação canónica, disponibilidades, branding, multi-localização e performance ficaram fora da integração. O adaptador BulkGate do piloto continua limitado a PostgreSQL descartável em loopback, com quota partilhada pelo piloto, e fica fora do arranque do Render. O simulador exige ativação explícita, runtime local de desenvolvimento, base assinalada, isolamento de fornecedores e ligação em loopback. Na Production normal, o motor continua com os adaptadores Meta e Resend existentes e sem adaptador SMS.

## Operação e histórico

- **Comunicações a resolver** e os avisos da Agenda utilizam os mesmos eventos atuais filtrados pelo backend. Uma entrega WhatsApp ou SMS confirmada, prova de entrega por email ou contacto manual confirmado resolve o evento. As falhas anteriores permanecem no histórico. A lista indica as marcações que requerem intervenção e a revisão atual é separada da anterior.
- As tentativas SMS pendentes, aceites, enviadas ou com resultado desconhecido mantêm a janela de dez minutos antes de aparecerem na lista. O limite é operacional e nunca ordena uma segunda submissão. Um email aceite indica entrega por confirmar. Só as novas tentativas com seguimento Resend entram na janela de acompanhamento pela ausência do recibo.
- Cada evento apresenta o resultado principal, canais e tentativas expansíveis. O histórico do cliente abre a mesma informação por marcação, só em leitura, com a autorização já aplicada pela rota de detalhe. As preferências ficam separadas. A ação manual preserva data, pessoa e método quando indicado. A contagem da Agenda continua a consumir a projeção de alertas.
- O estado `email_status='sent'` mantém o significado técnico de aceitação. A prova de entrega vem do [webhook autenticado do Resend](./appointment-resend-delivery.md), inicialmente desligado. A migration 0044 mantém a projeção da candidata anterior. A 0045 guarda os recibos e estabelece a ligação a uma tentativa explícita, sem promover aceitações históricas a entregas ou falhas.
- Os resumos operacionais excluem a identidade do fornecedor, identificadores externos, erros técnicos, chaves, segmentos, limites, créditos e custos. A consulta financeira mantém-se interna à KodaTechs, através de `script/notification-sms-internal-usage.sql`. As rotas DEV com diagnósticos técnicos exigem uma credencial de operador distinta da sessão administrativa.

## Migrations da Baptista Production

| Ficheiro | Alteração |
|---|---|
| `0040_simulated_sms_fallback.sql` | Preferências, tentativas, recibos e contabilização do SMS |
| `0041_baptista_sms_preference_audit.sql` | Auditoria das preferências associada à identidade autenticada do administrador ou barbeiro legacy. O ficheiro DEV tem uma FK para o sistema canónico e pertence a outro ledger |
| `0042_sms_operational_controls.sql` | Orçamento em micros, controlo de submissão, tarifa e reconciliação |
| `0043_private_communication_records.sql` | Protege relações e sequências de comunicações, cumpre RLS e valida ausência de grants Data API nos novos objetos |
| `0044_appointment_email_delivery_evidence.sql` | Campo aditivo de prova de entrega. Exige um envio correlacionável previamente aceite |
| `0045_appointment_resend_email_receipts.sql` | Liga a tentativa aos recibos privados do Resend e cria a projeção de entrega |
| `0046_appointment_bulkgate_reports.sql` | Guarda os identificadores de segmento e os recibos BulkGate em relações privadas |

A transição esperada é 15/15 para 22/22. Aplicar apenas a sequência da branch Production. Comparar SHA-256 no script de migrations e confirmar os 15 registos antigos antes e depois. A execução é versionada e separada do Start Command. As alterações preservam as correções de ACL e defaults já realizadas e não reativam a Data API. Ensaiar a operação com o papel PostgreSQL efetivo e confirmar acesso do backend aos novos objetos e ausência de privilégios de `anon`, `authenticated` e `service_role`.

## Publicação futura, com SMS desligados

1. Numa janela autorizada, comparar o Live, Auto-Deploy, previews, preflight, configuração PostgreSQL, ACL, Data API, ledger, versão do Node e estado das filas. Rever integrações de push e confirmar o commit que o Render consegue selecionar. Verificar os SHAs da candidata e do rollback no Git.
2. Obter backup fresco cifrado com checksum e prova de recuperação em PostgreSQL isolado. Guardar a fotografia operacional, a configuração de arranque e o artefacto anterior. Preservar a configuração `PUBLIC_BOOKING_RECOVERY_MODE=optional`.
3. Confirmar a integridade de 15/15, manter SMS e o novo webhook Resend desligados e aplicar 0040 a 0046 pelo executor separado. Validar 22/22, permissões, evidência de email histórica nula e zero tentativas SMS. A instância anterior deve poder servir o schema atualizado.
4. Publicar manualmente pelo SHA aprovado e acompanhar o health, substituição de instâncias, booking, recuperação, Admin, Agenda e comunicações. Confirmar, através de tráfego natural, WhatsApp, email, webhooks, lembretes e confirmações recorrentes. Comparar a fila e os leases com o preflight. Preservar dados, flags, chaves e funcionamento de Click to Chat na mesma janela, incluindo Safari/iPhone.
5. Se o deploy regredir na primeira fase, com o webhook desligado e zero tentativas SMS, regressar ao SHA `d4884889643e72338fb82a9e747e1186952eb653` com as configurações atuais e o ledger 22/22, preservando a base e as ACL. Verificar health, login, Booking e outbox. Após ativar o Resend, preferir desligar apenas o webhook para conservar a leitura dos recibos no mesmo binário. Usar o backup apenas em caso de recuperação de dados especificamente autorizada.

## Antes de ligar SMS

- O adaptador normal fica desligado até ser configurado explicitamente. Seguir o [procedimento consolidado](./communications-consolidated.md), que incorpora o ticket BulkGate MVM-BXPBX-971. Validar o ingress autenticado antes de autorizar envios reais.
- Manter as opções separadas no booking e informar o cliente da finalidade do SMS. Nenhuma preferência existente ou autorização WhatsApp é convertida em autorização SMS. Um contacto sem autorização registada continua inelegível. O Admin pode registar a indicação explícita do cliente, incluindo origem, ator, data e estado anterior. Preservar as chaves de associação por negócio entre publicações. Definir o texto do booking e o processo de opt-out antes da ativação.
- A ativação futura deve usar um instante de corte imutável, por estabelecimento, sobre a criação do evento. As falhas de antes do corte e os lembretes já agendados, mesmo que vençam depois, continuam pela cadeia WhatsApp/email vigente. Novos lembretes e revisões elegíveis posteriores podem entrar no SMS. As confirmações de série permanecem no percurso WhatsApp/email e não são convertidas em SMS. Uma falha ambígua nunca autoriza o próximo canal.
- Antes do primeiro envio real, ensaiar o adaptador autenticado, validade do remetente, tarifa e orçamento da conta certa, separação por negócio, recibos tardios, duplicação, pausa e ausência de fuga de informação. Guardar a configuração de pausa em PostgreSQL e manter o consumidor de recibos e a reconciliação disponíveis quando novas submissões estiverem suspensas.
- Com tentativas SMS existentes, `d488488` deixa de ser um alvo de rollback operacional. Usar um novo SHA que preserve a interpretação dos recibos, o bloqueio de email para SMS pendente, desconhecido ou entregue, e a suspensão de novas submissões. Ensaiar esse segundo rollback após terminar a integração BulkGate. A ativação real do Resend segue a janela independente do procedimento de recibos.

## BeautySalon

Na Beauty, a reconciliação autenticada foi integrada separadamente a partir de `c2b4b430`, na branch `feat/beauty-resend-delivery`. A Agenda, o detalhe e o histórico usam o resultado do Resend sem alterações ao agendamento, aos pedidos ou à apresentação SMS aprovada.

O ensaio local desta candidata arrancou com o schema de 22 entradas e os envios desligados, com regressão funcional em booking, Admin, fila e comunicações simuladas. Antes de ativar os novos canais, arrancou também o rollback `d4884889643e72338fb82a9e747e1186952eb653` sobre o mesmo schema, com o ledger e o evento de teste intactos. Este ensaio aplica-se à reversão antes de existir tráfego BulkGate ou de ser ativado o webhook Resend. Depois da ativação, a primeira resposta é pausar novas submissões no PostgreSQL e manter o consumidor compatível a reconciliar recibos. A publicação real exige reconfirmar o ambiente e o backup na janela.
