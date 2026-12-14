# Beauty v2 — fallback SMS simulado

A aplicação usa o fluxo da Fase 1 por defeito. A Fase 2C permite iniciar o fluxo simulado pelo mesmo comando de desenvolvimento da aplicação. Os três fornecedores são locais e os recibos simulados entram na reconciliação existente, sem expor um webhook de teste.

## Decisão por evento

1. Uma entrega ou leitura WhatsApp encerra o fluxo automático. Aceitação, envio sem confirmação, erros transitórios, erros de configuração e respostas ambíguas ficam para reconciliação.
2. Uma falha WhatsApp definitiva ou canal inelegível permite avaliar SMS. O piloto abrange a localização, o tipo de evento e a data de início definidos na política. Usa opt-in SMS explícito por localização e por contacto normalizado. Um evento antigo ou fora do piloto segue as regras da Fase 1.
3. Uma entrega SMS encerra o fluxo automático. Uma falha definitiva ou inelegibilidade permite avaliar email. Uma resposta incerta aguarda reconciliação. O email aceite pelo fornecedor é apresentado como aceite, sem inferir a entrega.
4. As revisões e o horário da marcação têm de coincidir. As comunicações que anunciam um agendamento são suprimidas depois do início da marcação. O lembrete usa a janela local existente. O cancelamento tem uma janela de 24 horas desde o evento.

O âmbito SMS cobre confirmação, lembrete, atualização, reagendamento e cancelamento de marcações individuais. A comunicação de séries e os emails do ciclo de vida de pedidos conservam o fluxo existente.

## Concorrência e persistência

A migration 0037 cria quatro tabelas privadas para preferências, tentativas, recibos e alertas de orçamento. Preserva as tabelas e os eventos existentes. A tentativa é única por evento da outbox. Uma revisão ou um evento distinto pode ser avaliado de novo. O identificador da tentativa permite associar um recibo precoce antes de ser conhecida a referência do fornecedor.

A reserva do envio e do orçamento é confirmada em PostgreSQL antes de chamar o adaptador. O envio volta a verificar a marcação, o contacto, o opt-in, a proteção QA, o contacto manual e os recibos positivos. A reserva durável impede um segundo envio após timeout ou reinício. O diagnóstico mantém estas tentativas em reconciliação. Recibos repetidos são deduplicados. Uma entrega prevalece sobre falhas anteriores ou posteriores.

O bloqueio é mantido até iniciar a chamada ao adaptador. A partir desse momento a chamada pode já ter sido aceite. Um contacto manual ou recibo recebido depois desse ponto corrige a decisão dos canais seguintes e preserva o histórico da chamada iniciada.

O banco guarda o contacto como HMAC por negócio, o custo estimado, o número de segmentos, os identificadores e os estados. Não guarda o telefone nem o texto SMS nestas quatro tabelas. A chave HMAC tem de se manter estável durante um piloto para preservar preferências e limites.

## Limites simulados

| Limite | Valor inicial |
|---|---:|
| Segmentos mensais por negócio | 100 |
| Orçamento mensal por negócio | €8 |
| Custo estimado por segmento | €0,08 |
| Por contacto em 24 horas, mesmo entre localizações do negócio | 2 |
| Por marcação, ao longo das revisões | 3 |
| Por hora e negócio | 10 |
| Circuito de falhas WhatsApp | 5 falhas e pelo menos 50% na última hora |

O primeiro limite atingido impede o SMS. O email continua sujeito às regras de elegibilidade e segurança. Os limiares de 70%, 90% e 100% são registados uma vez por mês e negócio. A contagem usa o texto final e considera os caracteres GSM-7 de dois lugares e os pares Unicode. Uma tentativa cujo resultado ficou incerto conserva a reserva.

## Arranque da simulação

Usar uma instância PostgreSQL descartável a escutar apenas em loopback. Criar uma base nova com um nome no formato `beauty_notification_sim_<16 caracteres hexadecimais>`. Aplicar o bootstrap até à migration 0037 com uma identidade exclusiva dessa base. Depois, assinalar a base descartável com `COMMENT ON DATABASE <nome_da_base> IS 'barberbookings:isolated-beauty-notification-simulation:v1';`. Preparar apenas dados fictícios, uma localização ativa e um utilizador canónico com acesso ao Admin. Para o fluxo de pedido e aprovação, ativar `appointmentRequests` na localização. Para ver os estados, ativar `notificationDeliveryStatus` na mesma localização. Os pedidos de uma campanha QA continuam sujeitos à supressão da 0036. Para exercitar os adaptadores, usar pedidos fictícios comuns na base descartável.

Usar um ambiente limpo, sem herdar o ficheiro de ambiente habitual, e configurar o runtime:

```dotenv
NODE_ENV=development
APP_ENV=development
BUSINESS_VERTICAL=beauty
BEAUTY_V2_FEATURES_ENABLED=true
AUTH_RUNTIME_MODE=canonical
DATABASE_URL=postgresql://<utilizador>:<password>@127.0.0.1:<porta>/beauty_notification_sim_<id>
DATABASE_SCHEMA=public
PORT=5000
PUBLIC_URL=http://127.0.0.1:5000
APPOINTMENT_NOTIFICATION_EVENTS_ENABLED=true
NOTIFICATION_OUTBOX_WORKER_ENABLED=true
MESSAGING_PROVIDER=none
BEAUTY_NOTIFICATION_SIMULATION_ENABLED=true
BEAUTY_NOTIFICATION_SIMULATION_CONTACT_KEY=<chave-local-aleatoria-com-pelo-menos-32-caracteres>
BEAUTY_NOTIFICATION_SIMULATION_POLICY={"locationId":1,"eligibleFrom":"<inicio-do-ensaio-em-ISO-UTC>","smsOptIn":["+447700900501","+447700900502","+447700900504","+447700900505"],"limits":{"monthlySegments":100,"monthlyCents":800}}
```

Manter a mesma chave e o mesmo `eligibleFrom` durante o ensaio e nos reinícios. O início deve ser anterior à criação dos primeiros eventos de teste. Os limites omitidos mantêm os valores da tabela. `submissionTimeoutMs` ajusta o timeout simulado, com o valor normal de cinco segundos. Os lembretes usam a flag e a janela existentes. As flags de WhatsApp, webhook Meta, respostas automáticas e workers de email paralelos devem ficar ausentes ou a `false`. A configuração rejeita valores de Resend, Meta, Twilio, Evolution, SMTP e Supabase. O HTTP fica limitado a `127.0.0.1`. O modo é recusado com `APP_ENV=production`, `NODE_ENV=production`, marcadores Render ou noutro perfil de negócio.

Com `npm run dev`, confirmar a mensagem `Beauty notification simulation ready (local adapters only)` e abrir o endereço local do Booking e do Admin. Usar apenas emails `@example.test` e, para WhatsApp e SMS simulados, os números reservados abaixo. O opt-in SMS é inicializado explicitamente pela política. O opt-in WhatsApp continua a ser recolhido pelo fluxo normal de teste.

| Telefone reservado | Comportamento simulado |
|---|---|
| `+447700900500` | WhatsApp entregue |
| `+447700900501` | WhatsApp falha com 131026, SMS entregue |
| `+447700900502` | WhatsApp e SMS falham, email elegível é aceite pelo simulador |
| `+447700900503` | WhatsApp com resultado desconhecido |
| `+447700900504` | SMS aceite, sem recibo final |
| `+447700900505` | Timeout SMS, com resultado desconhecido e sem repetição automática |

O Admin distingue um SMS cuja entrega aguarda confirmação de um email que já foi submetido. Quando o fallback aguarda o SMS, apresenta «Email a aguardar resultado do SMS». A cronologia completa dos recibos fica na base. O painel de consumo, a gestão de preferências pelo Admin e a recuperação do comprovativo sem a ligação original continuam fora do ensaio.

## Validação e publicação

Executar `npm run test:beauty-sms-fallback` para criar PostgreSQL descartável e usar três fornecedores simulados. A migração pode ser verificada com `npm run test:database-bootstrap` e `npm run test:migrations`, que preparam as suas próprias bases locais.

O teste `node --import tsx --test tests/integration/beauty-notification-simulation-runtime.test.ts` inicia a aplicação, os adaptadores e o worker com PostgreSQL descartável. Para a próxima janela, preferir uma sessão temporária local ou num executor de CI isolado, com navegador, PostgreSQL e aplicação na mesma máquina. O ensaio local reaproveita o PostgreSQL embutido e não tem custo de fornecedor. Uma instância dedicada permanente só se justifica se surgir uma necessidade de acesso partilhado. Não apontar o simulador para a base atual do BeautySalon DEV.

Para encerrar o ensaio, terminar a aplicação e descartar a base. O modo normal recusa arrancar com a base reservada para simulação. O rollback pode repor a aplicação anterior com a 0037 aditiva quando o piloto nunca esteve ativo nesse banco. Um rollback com reservas SMS ativas exige uma versão compatível com a proteção de email da Fase 2.

A ativação real depende da validação jurídica da preferência SMS, da seleção do fornecedor, da autenticação de recibos, da configuração de custo real e do teste de recuperação. Os alertas de orçamento estão persistidos. A visualização de consumo e a gestão de preferências pelo Admin podem ser acrescentadas antes de um piloto real.
