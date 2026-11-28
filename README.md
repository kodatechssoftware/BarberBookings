# BarberBookings

Sistema de gestao de clientes para barbearias.

## Ambiente local

### Requisitos

- Node.js 20+
- Docker Desktop ou PostgreSQL local

### Configuracao incluida neste repositorio

- `.env` com defaults locais
- `.env.example` como referencia
- `docker-compose.yml` com PostgreSQL em `localhost:5432`

### Arranque rapido

1. Subir a base de dados:

```powershell
docker compose up -d
```

2. Instalar dependencias:

```powershell
npm install
```

3. Criar o schema numa base de dados vazia e aplicar as migrations:

```powershell
npm run db:bootstrap
```

Beauty installations with recurring expense management use migration `0018`.
Due occurrences are normalized idempotently into the existing expense ledger
at startup and by a periodic worker, always capped at the current calendar date
of each location. Report and Excel reads never materialize occurrences, and
normal exports therefore include realized expenses only. Future projections
remain pure calculations until their business date arrives. Future changes
create an effective-dated version; past materialized occurrences keep their
original values.

Appointment day-before reminders use migration `0022` and the existing
transactional notification outbox. They remain fail-closed until
`APPOINTMENT_REMINDERS_ENABLED=true` is configured after the migration and the
`appointment_reminder_day_before` Meta template have been validated. Scheduling
uses the location timezone and never sends a retroactive reminder for a booking
created after its intended previous-day delivery time.

### Branding Beauty por deployment

`BUSINESS_VERTICAL=beauty` seleciona uma vertical Beauty genérica: **Beauty
Studio**, copy transversal a serviços de beleza e bem-estar e assets neutros em
`/images/beauty-logo.svg` e `/images/beauty-hero.svg`. A vertical, por si só,
não ativa Ana Isabel nem pressupõe unhas ou nail art.

O deployment Ana Isabel preserva a apresentação existente através de uma
camada explícita sobre os defaults Beauty:

```env
BUSINESS_VERTICAL=beauty
BUSINESS_THEME=beauty-clean
BUSINESS_BRANDING_PROFILE=ana-isabel
SHOP_NAME=Ana Isabel Nail Art & Design
```

O perfil controla Home, logos, favicon, metadata social e manifest. Os
`VITE_SHOP_*` existentes continuam disponíveis para identidade, morada e
assets. Overrides opcionais `VITE_HERO_*`, `VITE_HOME_*`, `VITE_META_*`,
`VITE_SOCIAL_IMAGE_URL` e `VITE_MANIFEST_*` permitem personalizar outro
deployment sem alterar os defaults da vertical. A precedência é:

```text
overrides explícitos VITE_* > BUSINESS_BRANDING_PROFILE > defaults da vertical
```

As mesmas variáveis devem estar disponíveis ao runtime do servidor para que
`/api/runtime-config` e `/manifest.webmanifest` permaneçam coerentes com o
cliente. `SHOP_NAME`/`SHOP_ADDRESS` continuam a ser os overrides server-side
das comunicações quando definidos.

4. Arrancar a aplicacao:

```powershell
npm run dev
```

### Testes automaticos

Os projetos sintéticos da matriz E2E arrancam a aplicação em portas próprias, com `USE_MEMORY_STORAGE=true` e autenticação legada explícita. A campanha canónica multi-localização usa PostgreSQL descartável. As fixtures isolam o branding e a autenticação da configuração local em `.env`; não devem ser apontadas para uma base de dados ou fornecedores de produção.

```powershell
npm run test:e2e
```

A matriz inclui Barber, Beauty, o projeto de UI Beauty v2, a campanha canónica multi-localização e as composições específicas do UI-Kit. O smoke partilhado de Barber corre no projeto Barber, não na fixture Beauty. Os projetos adicionais também podem ser executados separadamente:

```powershell
npm run test:beauty-v2-request-lifecycle-browser
npm run test:e2e:ui-kit
```

Para abrir o runner visual do Playwright:

```powershell
npm run test:e2e:ui
```

### Intervalo dos novos horários de marcação

`BOOKING_SLOT_INTERVAL_MINUTES` controla a granularidade dos novos horários apresentados e
aceites pelo Booking, reagendamento e marcação manual. Aceita apenas `15`, `30` ou `60`.
Sem a variável, mantém-se o comportamento histórico de 30 minutos. Os inícios são alinhados
ao relógio (por exemplo, um turno às 09:30 com intervalo 60 começa a oferecer slots às 10:00).

A configuração é global ao deployment/barbearia, incluindo todas as suas localizações. Não
altera a duração dos serviços, a resolução visual da Agenda nem marcações já existentes. Uma
marcação histórica fora da grelha continua visível e pode receber alterações não temporais;
apenas uma nova escolha de data/hora tem de respeitar o intervalo atual.

```env
BOOKING_SLOT_INTERVAL_MINUTES=60
```

Testes dedicados:

```powershell
npm run test:slot-interval
```

### Reagendamento público e edição de ausências

O link de reagendamento usa as associações ativas do profissional original na
localização da marcação. Mantém a duração e os buffers guardados, exclui a própria
marcação dos conflitos e respeita o intervalo de horários, o funcionamento e a
janela pública existentes. A visibilidade do profissional no catálogo público não
substitui estas regras de elegibilidade.

Uma ausência existente pode mudar de data, hora ou profissional sem receber um
serviço fictício. Quando continua sem serviço, a edição preserva os termos e a
duração existentes; remover o serviço de uma marcação de cliente continua inválido.

### Horário semanal do barbeiro por loja (apenas multi-location)

Com `MULTI_LOCATION_ENABLED=true`, selecione **Loja em gestão → Equipa → Horário nesta loja**
no cartão do barbeiro. O perfil pode ser partilhado, mas este editor carrega e guarda apenas
os horários de `barberId + locationId`, por dia da semana, através dos endpoints existentes.
Não requer migration. Pode definir vários períodos por dia e dias em que não trabalha nessa loja.

- Exemplo semanal fixo: Seg–Qua 09h–19h na loja A; Qui–Sex 10h–20h e Sáb 09h–18h na loja B.
- Sem horário próprio, o barbeiro herda o horário da loja. **Usar horário da loja** repõe essa herança.
  Uma semana toda fechada é guardada explicitamente e não equivale a herdar o horário.
- A disponibilidade é a interseção do horário do barbeiro com o da loja. Um horário próprio
  não abre a loja fora do seu funcionamento. Serviços, associação e visibilidade continuam a aplicar-se.
- Os conflitos de marcações do mesmo barbeiro são globais entre lojas. O sistema não proíbe
  configurar horários sobrepostos em duas lojas; impede persistir marcações sobrepostas.
- Ausências continuam reservadas para exceções. Não existe escala rotativa automática de três dias.
- Com `MULTI_LOCATION_ENABLED=false`, este seletor/editor não é apresentado e o fluxo legado mantém-se.
- A exceção administrativa explícita para marcar fora do horário continua com o comportamento existente.

### URLs e acessos

- App local: `http://localhost:5000`
- PostgreSQL: `postgresql://postgres:postgres@localhost:5432/barberbookings`
- Admin inicial: `admin`
- Password inicial: definida através de `ADMIN_INITIAL_PASSWORD`.

No ambiente de demonstração (`DEMO_MODE=true`), define `DEMO_ADMIN_PASSWORD` com pelo menos 4 caracteres. A conta `admin` existente é sincronizada com esse valor em cada arranque do serviço demo; esta credencial simplificada nunca deve ser reutilizada em produção.

Para enviar notificacoes por email, configura no ambiente de producao:

- `RESEND_API_KEY`: chave da API Resend.
- `RESEND_FROM_EMAIL`: endereco remetente de um dominio verificado na Resend.
- `PUBLIC_URL`: URL publica da app, usada nos links de cancelamento e reagendamento.

Se `RESEND_API_KEY` ficar vazio, a app continua a funcionar, mas nao envia notificacoes.

### Teste isolado da Meta WhatsApp Cloud API em Development

Esta fase nao esta ligada às marcacoes. O endpoint existe apenas em desenvolvimento local ou
quando o deployment define explicitamente `APP_ENV=development`, exige uma sessao de
administrador e recusa qualquer destinatario que nao esteja na allowlist.

Mantem estes valores por defeito:

```env
WHATSAPP_NOTIFICATIONS_ENABLED=false
MESSAGING_PROVIDER=none
```

Para executar especificamente o teste, preenche apenas o ficheiro local `.env` (ignorado pelo
Git) com os dados apresentados no painel da app de teste da Meta:

```env
WHATSAPP_NOTIFICATIONS_ENABLED=true
MESSAGING_PROVIDER=meta
APP_ENV=development
WHATSAPP_DEFAULT_COUNTRY_CODE=351
WHATSAPP_REQUEST_TIMEOUT_MS=10000
META_WHATSAPP_GRAPH_API_VERSION=vXX.X
META_WHATSAPP_PHONE_NUMBER_ID=
META_WHATSAPP_WABA_ID=
META_WHATSAPP_ACCESS_TOKEN=
META_WHATSAPP_TEST_TEMPLATE=hello_world
META_WHATSAPP_TEST_TEMPLATE_LANGUAGE=en_US
META_WHATSAPP_CONFIRMATION_TEMPLATE=appointment_confirmation_v1
META_WHATSAPP_CONFIRMATION_TEMPLATE_LANGUAGE=pt_PT
META_WHATSAPP_RESCHEDULED_TEMPLATE=appointment_rescheduled_v1
META_WHATSAPP_RESCHEDULED_TEMPLATE_LANGUAGE=pt_PT
# Sem default em Development; definir apenas depois de o template estar aprovado na WABA desse ambiente.
META_WHATSAPP_UPDATED_TEMPLATE=
META_WHATSAPP_UPDATED_TEMPLATE_LANGUAGE=pt_PT
META_WHATSAPP_CANCELLED_TEMPLATE=appointment_cancelled_v1
META_WHATSAPP_CANCELLED_TEMPLATE_LANGUAGE=pt_PT
META_WHATSAPP_RECURRING_CONFIRMATION_TEMPLATE=appointment_recurring_confirmation_v1
META_WHATSAPP_RECURRING_CONFIRMATION_TEMPLATE_LANGUAGE=pt_PT
META_WHATSAPP_DEV_ALLOWLIST=3519XXXXXXXX
```

Os quatro templates existentes acima mantêm os defaults de Development. O template de atualização
fica deliberadamente sem default enquanto não estiver aprovado. Num deployment identificado por
`NODE_ENV=production` e `APP_ENV=production`, nao existe fallback para estes nomes: antes de uma
ativacao futura do WhatsApp, os cinco templates de Production terao de ser definidos
explicitamente:

```env
META_WHATSAPP_CONFIRMATION_TEMPLATE=appointment_confirmation_prod_v1
META_WHATSAPP_RESCHEDULED_TEMPLATE=appointment_rescheduled_prod_v2
META_WHATSAPP_UPDATED_TEMPLATE=appointment_updated_prod_v1
META_WHATSAPP_CANCELLED_TEMPLATE=appointment_cancelled_prod_v2
META_WHATSAPP_RECURRING_CONFIRMATION_TEMPLATE=appointment_recurring_confirmation_prod_v1
```

Esta configuracao nao ativa o canal por si so. As flags Production-safe e
`MESSAGING_PROVIDER=meta` continuam a ser requisitos separados. Os codigos de idioma permanecem
`pt_PT`; tokens, Phone Number ID, WABA ID e access token nunca devem ser copiados de Development.

`META_WHATSAPP_DEV_ALLOWLIST` aceita varios numeros E.164 separados por virgula. Com o numero de
teste da Meta, cada destinatario tambem tem de estar adicionado e verificado no painel da Meta.
Reinicia `npm run dev` depois de alterar o `.env`.

Num deployment DEV que execute o build com `NODE_ENV=production`, como o comando `npm start` no
Render ou Railway, `APP_ENV=development` e obrigatoria. Nao definir esta variavel em Production.

Com o backend a correr, este exemplo PowerShell autentica no backend sem colocar a password na
linha de comandos, envia o template e consulta o registo persistido:

```powershell
$baseUrl = "http://localhost:5000"
$credential = Get-Credential -UserName "admin" -Message "Credenciais do admin de Development"
$session = New-Object Microsoft.PowerShell.Commands.WebRequestSession
$loginBody = @{
  username = $credential.UserName
  password = $credential.GetNetworkCredential().Password
} | ConvertTo-Json

Invoke-RestMethod -Method Post -Uri "$baseUrl/api/admin/login" `
  -WebSession $session -ContentType "application/json" -Body $loginBody

$test = Invoke-RestMethod -Method Post -Uri "$baseUrl/api/admin/dev/whatsapp/meta/test" `
  -WebSession $session -ContentType "application/json" `
  -Body (@{ recipient = "+3519XXXXXXXX" } | ConvertTo-Json)
$test

Invoke-RestMethod -Method Get `
  -Uri "$baseUrl/api/admin/dev/whatsapp/meta/test/$($test.recordId)" `
  -WebSession $session
```

Uma resposta aceite inclui `accepted=true`, `recordId`, `wamid`, `status=pending`, o HTTP da Meta
e o destinatario mascarado. O `GET` devolve o mesmo `wamid` a partir da tabela
`whatsapp_messages`. Uma recusa da Meta tambem cria um registo `failed` e devolve o respetivo
`recordId`, sem expor o access token nem o corpo integral do provider.

No fim do teste, volta a colocar `WHATSAPP_NOTIFICATIONS_ENABLED=false`. A Evolution API continua
disponivel no codigo, mas so pode ser selecionada explicitamente com
`MESSAGING_PROVIDER=evolution`; o email permanece independente.

### Notificacoes de marcacao em Development

Em Development, confirmacoes publicas/manuais, reagendamentos e cancelamentos publicos criam um
evento transacional persistente. Com opt-in, Meta e o canal principal; sem aceitacao/`wamid`, o
backend tenta uma unica vez o email. Marcacoes manuais sem opt-in continuam por email. Um worker
com lease recupera eventos pendentes apos restart sem repetir tentativas WhatsApp ambiguas.

#### Decisão funcional sobre consentimento WhatsApp

O booking publico exige um numero de telemovel e informa junto ao campo que esse numero pode ser
utilizado para confirmacoes e atualizacoes da marcacao via WhatsApp. Nao existe uma checkbox
separada: ao confirmar, a marcacao guarda `whatsappOptIn=true`, a data do registo e a origem
`public_booking`.

Na marcacao manual, o telemovel e opcional. Um numero valido guarda automaticamente o mesmo opt-in
com origem `admin_manual`; sem numero, o opt-in fica falso e o WhatsApp nao e tentado. O email
continua opcional e serve de fallback quando disponivel. Esta preferencia pertence apenas a cada
marcacao ou serie, nao ao cliente de forma global.

Uma evolucao futura podera introduzir consentimento persistente por cliente, tenant/barbearia,
canal e finalidade transacional, incluindo estado, origem, data de concessao, possibilidade de
desativacao/revogacao e respetiva auditoria.

A resposta do reagendamento inclui `notificationEventId`. Depois de autenticar como admin, o
resultado seguro pode ser consultado em:

```text
GET /api/admin/dev/notifications/appointment/:appointmentId
```

Este endpoint, a criacao do outbox e os envios automaticos ficam desativados quando
o deployment nao for reconhecido como Development.

### Webhook Meta em modo de observacao

O webhook fica desligado por defeito. Para o ativar apenas em DEV, definir no gestor de secrets:

```env
META_WHATSAPP_WEBHOOK_ENABLED=true
META_WHATSAPP_INBOUND_AUTO_REPLY_ENABLED=false
META_WHATSAPP_WEBHOOK_VERIFY_TOKEN=
META_WHATSAPP_APP_SECRET=
NOTIFICATION_OUTBOX_POLL_INTERVAL_MS=5000
```

Callback: `https://barberbookings-dev.onrender.com/api/webhooks/whatsapp/meta`. O GET valida o
verify token e o POST valida `X-Hub-Signature-256` sobre o raw body. Estados `sent`, `delivered`,
`read` e `failed` sao persistidos; nesta fase um `failed` por webhook nao envia email tardio.

A resposta informativa a mensagens WhatsApp recebidas tem uma flag independente e permanece
desligada por defeito. Quando `META_WHATSAPP_INBOUND_AUTO_REPLY_ENABLED=true`, mensagens reais do
cliente podem receber no maximo uma resposta automatica por numero em cada periodo de 24 horas.
Reacoes, estados de entrega e eventos tecnicos sao ignorados. Apenas o identificador da mensagem,
um hash do numero, o tipo e timestamps tecnicos sao persistidos; o conteudo recebido nao e guardado.
Em Development, `META_WHATSAPP_DEV_ALLOWLIST` continua obrigatoria e limita os destinatarios.

## Mensagens automaticas

As confirmacoes de marcacao e de cancelamento sao enviadas diretamente por email quando o cliente indica um endereco. O email de confirmacao inclui os detalhes da marcacao e os links para reagendar e cancelar.

## Deploy no Railway

O repositorio inclui `railway.json` para deixar o deploy explicito:

- Build command: `npm run build`
- Start command: `npm start`
- Healthcheck: `/health`

A app ja usa `process.env.PORT`, que o Railway injeta automaticamente. Se usares o dominio automatico do Railway, podes definir:

```env
PUBLIC_URL=https://${{ RAILWAY_PUBLIC_DOMAIN }}
ALLOWED_ORIGINS=https://${{ RAILWAY_PUBLIC_DOMAIN }}
```

Variaveis minimas para a app no Railway:

- `DATABASE_URL`: URL do Postgres
- `DATABASE_SCHEMA=public`
- `DATABASE_POOL_MAX=2`: limite total de ligacoes partilhadas pela app e pelas sessoes
- `SESSION_SECRET`: segredo forte para sessoes
- `PUBLIC_URL`: dominio publico da app
- `ALLOWED_ORIGINS`: mesmo dominio publico da app
- `RESEND_API_KEY` e `RESEND_FROM_EMAIL` para envio das notificacoes

Para diagnosticar latencia apenas em Development, define temporariamente
`PERFORMANCE_TIMINGS_ENABLED=true` com `APP_ENV=development`. O valor por defeito
e `false`; com `APP_ENV=production` esta instrumentacao nunca liga. Cada rota
selecionada produz uma linha `[perf]` com tempo total, sessao, middleware de
localizacao, numero/round-trip das queries, aquisicao de ligacoes (idle, nova
ou em fila) e serializacao JSON. Os tempos SQL e de aquisicao sao agregados e
podem sobrepor-se em queries paralelas; nao representam exclusivamente tempo
de execucao dentro do PostgreSQL. Os logs nao incluem query strings, corpos
dos pedidos, SQL, contactos ou tokens. Desliga a flag apos a medicao.

A mesma flag produz logs `[startup]` por fase antes do `listen`, incluindo
ensures, reparacao de encoding, sessoes e seed. Mantem a ordem e as operacoes
existentes; nao move trabalho para background nem altera o pool.
Ver [diagnostico de startup e ensaio do pool](docs/performance-startup-and-pool.md)
para interpretar os tempos, o mapa de pedidos da Agenda e o protocolo DEV 4/6/8.

## Categorias de servicos

A migration `0005_service_categories.sql` adiciona categorias opcionais e uma
referencia nullable em `services`. Nao cria categorias nem associa servicos
existentes. Quando nenhum servico visivel tem uma categoria ativa, Home e Booking
mantem o catalogo flat anterior, na mesma ordem e sem titulos adicionais.

As categorias sao globais; os filtros de loja, barbeiro e visibilidade continuam
a ser aplicados antes do agrupamento. Eliminar uma categoria nao elimina servicos:
a FK usa `ON DELETE SET NULL`. Desativar uma categoria preserva as associacoes e
reativa-las volta a apresentar automaticamente os respetivos grupos.

Limitação preexistente fora deste trabalho: eliminar diretamente um serviço que
esteja referenciado por `appointment_series` pode ser recusado pela respetiva FK.
As categorias não alteram esse comportamento nem entram em appointments, snapshots,
notificações, relatórios ou exports.

O carregamento do catalogo conta as associacoes ativas a lojas de todos os barbeiros
numa unica query, sem cache entre pedidos. O middleware reutiliza a lista de
localizacoes apenas dentro do mesmo pedido, mantendo as validacoes de acesso.
Na area administrativa, auditoria e estatisticas aguardam o carregamento inicial
dos dados da Agenda; as despesas carregam ao abrir Relatorios. O refetch com
dados existentes nao volta a bloquear estes paineis. Blacklist e dados necessarios
as marcacoes continuam disponiveis no carregamento inicial.

Numa instalação nova, usa `npm run db:bootstrap`. O comando instala a baseline
legacy apenas quando o schema está realmente vazio e aplica depois as migrations
versionadas. É idempotente e também pode ser usado nos deploys seguintes. Não uses
`db:push` como substituto das migrations num ambiente persistente.

## Deploy separado

Para publicar o frontend na Cloudflare e a API no Render:

- Cloudflare Pages
  - Build command: `npm run build:client`
  - Output directory: `dist/public`
  - Environment variable: `VITE_API_URL=https://api.teudominio.com`
- Render Web Service
  - Build command numa instalação com base de dados persistente: `npm ci && npm run build && npm run db:bootstrap`
  - Start command: `npm start`
  - Environment variables:
    - `DATABASE_URL=postgresql://...`
    - `DATABASE_SCHEMA=public` ou o schema usado na BD, por exemplo `barberbooking`
    - `PUBLIC_URL=https://app.teudominio.com`
    - `ALLOWED_ORIGINS=https://app.teudominio.com`
    - `SESSION_SAME_SITE=lax`

Se precisares de aceitar mais do que uma origem no backend, usa `ALLOWED_ORIGINS` com valores separados por virgula.
Se estiveres a testar com dominios diferentes do fornecedor, como `pages.dev` e `onrender.com`, usa `SESSION_SAME_SITE=none`.

## Preview UI-Kit no Render

A branch `feat/centralized-ui-kit` tem um deployment de validação separado da Beauty DEV:

- Web service: [`beauty-ui-kit-dev`](https://beauty-ui-kit-dev.onrender.com), plano Free, região Frankfurt, projeto Beauty Salon / Development.
- PostgreSQL isolado: `beauty-ui-kit-dev-db`, plano Free, Frankfurt. Não reutilizar a base de dados Beauty DEV.
- Build: `npm ci --include=dev && npm run build && npm run db:bootstrap`.
- Start: `npm start`. Os deploys são manuais; publicar a branch não altera a Beauty DEV.
- Runtime: `APP_ENV=development`, `BUSINESS_VERTICAL=beauty`, `BUSINESS_THEME=beauty-clean`, `BUSINESS_BRANDING_PROFILE=ana-isabel`, `AUTH_RUNTIME_MODE=canonical` e `USE_MEMORY_STORAGE=false`.
- Configurar `DATABASE_URL`, `SESSION_SECRET`, `PUBLIC_URL` e `ALLOWED_ORIGINS` diretamente no Render; nunca guardar credenciais no Git.
- Definir também `MIGRATION_DEFAULT_LOCATION_NAME`, `MIGRATION_DEFAULT_LOCATION_ADDRESS` e `MIGRATION_DEFAULT_LOCATION_TIME_ZONE=Europe/Lisbon`. O bootstrap exige nome e morada explícitos mesmo quando não há migrations novas; neste preview os valores identificam um ambiente sintético, não um estabelecimento real.
- A criação do administrador inicial usa o bootstrap canónico protegido por `BOOTSTRAP_ADMIN_TOKEN`. O token é removido da configuração depois da criação; não deixar o setup público configurado.
- As credenciais de fornecedores e os workers de email/WhatsApp ficam desligados neste preview. Os dados de demonstração são sintéticos e a seed é uma operação explícita, nunca parte do startup.
- A base de dados só precisa de acesso privado a partir do web service. Para bootstrap/seed externos, permitir temporariamente apenas o IP do operador e usar TLS com verificação do certificado; remover essa permissão depois da validação.

Validação alojada em 2026-11-28: login canónico pelo formulário real, pedido público com dois serviços, proposta alternativa e aceitação pela cliente, 43 marcações persistidas, três séries de despesas recorrentes e exportação XLSX com HTTP 200. O setup inicial está fechado e o acesso externo temporário ao PostgreSQL foi removido.

As credenciais administrativas geradas para este preview estão no ficheiro local `~/.config/beauty-ui-kit-dev/admin-credentials.json`, protegido com permissões `600` numa pasta `700`. Este ficheiro não pertence ao repositório e não deve ser publicado.

O PostgreSQL Free criado para este preview expira em **2026-12-28**. Exportar os dados ou escolher outro alojamento antes dessa data; não existe upgrade pago automático configurado por este deployment. O web service pode adormecer após 15 minutos sem tráfego e partilha a quota mensal de horas Free do workspace.

Depois de publicar alterações validadas, usar `render deploys create <service-id> --wait --output json --confirm` para atualizar o preview. Confirmar o deploy e testar `/health`, login administrativo e o fluxo público antes de o considerar pronto.

## Dados sintéticos Beauty DEV

A demonstração comercial Beauty usa uma seed explícita, transacional e removível.
Ela nunca corre no startup e recusa Barber, legacy auth, Production, mais do que
uma localização ou uma base sem as migrations `0017` e `0018`.

O dry-run é o modo por omissão e não altera dados:

```sh
npm run demo:beauty -- --dry-run --reference-date 2026-10-15
```

Aplicar e remover exigem uma confirmação explícita:

```sh
npm run demo:beauty -- --apply --reference-date 2026-10-15 --confirm beauty-dev
npm run demo:beauty -- --cleanup --reference-date 2026-10-15 --confirm beauty-dev
```

O ambiente tem de declarar `APP_ENV=development`, `BUSINESS_VERTICAL=beauty` e
`AUTH_RUNTIME_MODE=canonical`. A data de referência deve ser uma quinta-feira;
assim, os offsets determinísticos continuam alinhados com os horários semanais.
A seed usa apenas contactos `.invalid`, não cria Users ou convites e não cria
eventos de notificação/outbox. O cleanup para em vez de apagar dados caso o
catálogo ou a profissional de demonstração tenham sido reutilizados fora da seed.
