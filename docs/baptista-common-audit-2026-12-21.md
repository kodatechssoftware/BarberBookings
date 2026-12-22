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