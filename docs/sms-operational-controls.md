# Operação interna do SMS

## Fronteira de acesso aplicável a WhatsApp, SMS e email

A KodaTechs detém os custos, consumos agregados, partes faturadas, créditos, orçamentos, limites financeiros, faturas, contas de fornecedor e alertas de despesa. O frontend, as APIs de estabelecimento, a Data API, os relatórios e as exportações devem ficar fora desse circuito, incluindo com a sessão de administrador global do estabelecimento. Usar projeções operacionais explícitas por canal, por exemplo «Não enviado», «Entrega confirmada» ou «A aguardar confirmação», sem códigos de fornecedor nem motivos financeiros. A contabilidade das marcações e dos serviços do estabelecimento tem finalidade distinta.

A migration 0043 protege as tabelas técnicas e as sequências associadas de WhatsApp, SMS e email. Na publicação, confirmar que os papéis PostgreSQL de runtime e operação têm o acesso legítimo necessário e que as roles expostas pela Data API não o têm. A consulta financeira continua a ser executada numa sessão de base de dados da KodaTechs. As rotas DEV de diagnóstico técnico só aceitam um administrador autorizado que também apresente a credencial independente `KODATECHS_NOTIFICATION_DIAGNOSTICS_TOKEN` no cabeçalho `X-KodaTechs-Notification-Operator`. Omitir a credencial mantém as rotas inacessíveis. Guardá-la exclusivamente no ambiente do servidor e usar o cabeçalho somente em clientes operacionais controlados.

Para novos adaptadores ou projetos, colocar a cobrança, os débitos, os alertas e os metadados de fornecedores em relações privadas. Aplicar a política de grants e RLS quando forem criadas e testar o contrato das APIs e ficheiros com o papel máximo do estabelecimento. O Admin recebe apenas os estados de comunicação necessários à operação.

Os dois perfis continuam a usar fornecedores simulados. A migration 0042 mantém as tentativas e os recibos existentes. Aplicar primeiro a migration e atualizar todos os executores. Uma versão anterior pode ignorar o interruptor de submissões e usar apenas o valor em cêntimos. Manter envios reais desligados se for preciso voltar a essa versão.

## Custos

As tarifas e os limites usam milionésimos de euro. 0,017 € corresponde a 17000 unidades. O orçamento reserva o custo do texto final pelo número de segmentos. Inclui os resultados desconhecidos até existir uma cobrança verificada. Os registos antigos continuam a contar pelo seu valor original em cêntimos, convertido de forma exata. A coluna antiga recebe um valor conservador para leitura por versões anteriores.

No simulador, `segmentCostEurMicros` e `monthlyBudgetEurMicros` podem ser definidos em `limits`. Os parâmetros antigos em cêntimos continuam disponíveis. Definir simultaneamente os dois formatos para a mesma tarifa ou limite é inválido.

O motor aceita uma cobrança final em EUR pela combinação de tentativa, negócio, conta do fornecedor e ID da mensagem. Um valor confirmado de zero é válido. Repetir o mesmo valor é seguro. Um valor divergente requer investigação antes de qualquer ajuste contabilístico. Um futuro adaptador terá de autenticar a evidência, agregar partes quando aplicável e converter a unidade do fornecedor antes de registar o total. A cobrança e a entrega são independentes.

## Pausar e retomar submissões

Usar uma sessão PostgreSQL autorizada da KodaTechs no ambiente e schema pretendidos. A partir da linha do negócio, confirmar a conta já vinculada. No exemplo, `schema`, `business_key` e `provider_key` são variáveis psql.

```sql
UPDATE :"schema".appointment_sms_submission_control
SET paused = true, updated_at = clock_timestamp()
WHERE business_key = :'business_key' AND provider = :'provider_key'
RETURNING business_key, provider, paused, updated_at;
```

Confirmar uma linha e o COMMIT. Para retomar, usar a mesma operação com `paused = false` após confirmar a vinculação e os limites. Para suspender antes do primeiro evento simulado, criar a linha com `paused = true`. Manter o motor e a receção de recibos ativos durante a pausa. As submissões já iniciadas podem terminar. Uma tentativa pendente, aceite ou desconhecida continua a impedir o avanço prematuro para email. Uma nova decisão de SMS durante a pausa pode seguir para email se este for elegível. Retomar permite avaliar novos eventos sem reprocessar os anteriores.

A conta do fornecedor é identificada por uma chave sem segredos, vinculada ao negócio. Uma configuração futura de fornecedor real tem de criar a vinculação com `paused = true`, associar a política às localizações previstas e configurar explicitamente a tarifa e o teto mensal. Usar uma identidade diferente quando mudar de conta. Manter os recetores das contas antigas enquanto existirem resultados por reconciliar. As credenciais ficam no backend e nunca são valores do campo `provider`.

## Consulta de consumo

`script/notification-sms-internal-usage.sql` usa uma transação read-only. Indicar `schema`, `business_key` e `budget_month`. Para comparar com a política em vigor, indicar também `monthly_segments_limit`, `monthly_eur_micros_limit`, `hourly_limit`, `contact_24h_limit` e `appointment_limit`. O relatório agrega por localização e negócio e mostra picos de utilização sem devolver identificadores de clientes, marcações ou contactos. As tabelas financeiras e o estado de pausa destinam-se a operação interna da KodaTechs. O Admin dos estabelecimentos continua a receber os estados de comunicação.
