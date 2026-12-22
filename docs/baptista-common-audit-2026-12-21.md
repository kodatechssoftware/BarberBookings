# Correções comuns da auditoria BeautySalon — 21/12/2026

Base Baptista DEV: `835a9a629f29e5c5f67bbc1ed32f6260281f66b8`. A lista completa está versionada em `docs/beauty-audit-backlog-2026-12-21.md` na branch Beauty.

| Requisito | Aplicação na Baptista |
| --- | --- |
| P1.1, P1.2 | O fluxo atual de marcação imediata e recuperação mantém-se. A Baptista não usa a aprovação de pedidos da Beauty. |
| P1.3, P1.4 | Reserva de pedidos pendentes e inbox de pedidos são funcionalidades Beauty. |
| P1.5 | Confirmações de remoção de bloqueios e reposição do horário semanal com feedback e atualização das consultas. |
| P1.6 | Validação de preços sem eliminar sinal, serviços disponíveis por defeito para novos barbeiros, confirmação de cancelamento e próximas marcações sem canceladas. |
| P2 | Cartões de serviços com acesso ao booking, horário semanal, horizonte, campos em falta, persistência do separador Admin e carregamento localizado. O booking já dispõe de Sem preferência, categorias, consentimento facultativo e validação de contacto. |

A informação financeira de negócio continua na Agenda da Baptista. Mantêm-se o isolamento financeiro das comunicações, a lógica dos alertas e as regras de fallback. Não existem novas migrations. Evidências: TypeScript, build, testes de preços, de bloqueios PostgreSQL e regressões dirigidas do booking, Admin, catálogo, horários e multilocalização em Playwright.

## Atualização de 22/12/2026

Base `2c82ad2d4b8ea3998301b1d7b2bf1646e8892670`. Corrigida a altura do carregamento do catálogo público para acompanhar o cartão com a ação Marcar, incluindo ecrãs de 320 px. Testes Playwright de carregamento do catálogo: 7/7, incluindo 320 e 1280 px. O modelo Beauty de aprovação, reserva temporária e atribuição por serviço não se aplica à Baptista. Sem alterações a migrations, API ou comunicações.

## Fecho da auditoria de 22/12/2026

Base `f3735795912cbd00887a1d231fc094bf80e40fd8`. O contador do resumo de hoje passa a identificar marcações ainda marcadas, com concluídas, canceladas (incluindo cancelamento tardio) e faltas discriminadas. O calendário mantém a contagem do estado e profissional selecionados, exclui bloqueios históricos e evita chamar «livre» a um dia apenas porque não possui registos no filtro. Receita prevista e resumo financeiro permanecem na Agenda.

Menu expansível mobile com Agenda e Marcações visíveis, área ativa identificada, acesso aos restantes módulos sem duplicar controlos e retorno de foco por Escape. A navegação desktop permanece horizontal. Persiste o separador após recarregar e mantém-se a autorização de cada módulo. O Admin mostra a versão executada e indica envios externos desligados quando o runtime o confirma; a API autenticada divulga exclusivamente esses campos operacionais.

Playwright: filtros de todos os estados e contagem desktop/mobile, resumo de hoje com bloqueio legacy, identidade, aviso, navegação/foco/reload a 320/375/390 px. TypeScript, build e testes unitários de identidade, proteções de estado e bloqueios. Sem migrations ou alterações ao sistema de comunicação. Sem introduzir aprovação ou reservas temporárias na Baptista.
## Auditoria independente de 22/12/2026 — correções finais

Base `174201b1f652a23d515e40c79ae825f3b55be443` (público 7/10, Admin 8/10).

- **P1 — data no Booking:** reproduzida a substituição da data durante o carregamento inicial. A escolha explícita passa a ter prioridade na seleção da data; mantém-se a escolha automática inicial quando não existe uma escolha explícita. As consultas mantêm a chave de data/intervalo, barbeiro e estabelecimento. A alteração dos critérios invalida a hora anterior e a submissão exige uma seleção disponível. Uma data que deixa de poder ser marcada permanece identificável e é pedida nova seleção.
- **P2/P3 — acessibilidade e português:** cartões de serviço são botões com estado de seleção e foco visível, preço em formato EUR pt-PT, horas `10h00`, mensagem de confirmação independente do consentimento WhatsApp. O resumo diário limita a largura das colunas e adequa o singular/plural.
- **P2/P3 — comprovativo recuperado:** novas confirmações persistem os detalhes essenciais no resultado idempotente já existente (serviço, duração, preço, profissional, localização e fuso horário). Resultados antigos continuam legíveis sem inventar o preço ou o serviço histórico. Não há novos dados de contacto ou tokens no comprovativo. Não há migration.

Validação: TypeScript, build, Playwright de primeira resposta atrasada, respostas diárias fora de ordem, troca de profissional, serviço e estabelecimento, submissão com data/hora persistida, multilocalização, foco e resumo mobile. PostgreSQL descartável e browser validaram ocupação, bloqueios, perda da resposta de confirmação, recuperação sem duplicar o pedido, detalhes, ausência de tentativas externas. Captura `baptista-recovery-mobile.png` no diretório privado `audit-final-polish-2026-12-22`. A bateria histórica `public-booking-recovery-postgres.test.ts` tem uma asserção de ledger obsoleta (18 esperadas, 27 efetivas na fase do fixture), existente na base; o percurso equivalente foi demonstrado no teste atualizado `agenda-blocks-postgres.test.ts`. Sem alterações à cadeia de comunicação ou a Production.
