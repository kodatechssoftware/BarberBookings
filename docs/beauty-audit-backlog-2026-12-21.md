# Backlog da auditoria BeautySalon — 21/12/2026

Base auditada para este ciclo: `e9c5fc890ed940b5da0785c8282fc5461e2a4e71`. A avaliação original foi de 6,5/10 no site e 6,5/10 no Admin. A lista abaixo corresponde às prioridades confirmadas pelo responsável do projeto. Todas as verificações de envio utilizam simulação ou canais desligados.

| ID | Requisito | Estado nesta branch e evidência |
| --- | --- | --- |
| P1.1 | Rotas /team e /team/:id, equipa, perfis, Conhecer toda a equipa, Marcar com | Implementado: aliases da rota canónica /equipa, identificador legado resolvido só no catálogo público da localização. Playwright: perfis e cartões. |
| P1.2 | Resumo do pedido, referência, serviços, profissionais, horários, estabelecimento, preço, estado, comprovativo e recuperação | Implementado: resumo da resposta persistida, consulta por ligação privada, opção explícita de guardar num dispositivo pessoal, recuperação do pedido idempotente na mesma sessão e CTA na página inicial. Referência pública visível e pesquisável no Admin. Testes PostgreSQL e Playwright. A recuperação noutra máquina sem a ligação original, ou após fechar o browser antes de receber a resposta, continua a exigir confirmação da identidade pelo salão. |
| P1.2a | Cancelamento e alteração de pedidos pelo cliente | Desistência implementada por comprovativo privado e revisão; edição autónoma avaliada na atualização de 22/12. |
| P1.3 | Reserva temporária de pedidos pendentes, Agenda, expiração e proteção contra abusos | Implementado com prazo por localização, desligado por omissão enquanto se decide o prazo inicial. Migration 0048 e testes PostgreSQL. |
| P1.4 | Atualização de pedidos, Agenda, marcações, contadores e avisos sem reload | Reutilizadas as consultas periódicas já existentes (pedidos 15 s, detalhe 10 s, contador 12 s e agenda 10 s) e invalidada a consulta de avisos após decisões. Playwright: aprovação, estados, contadores e ligações da inbox. |
| P1.5 | Remover bloqueio, Repor semanal, feedback e disponibilidade | Confirmações dentro da aplicação, mensagens explícitas de sucesso/erro e invalidação das consultas. Teste PostgreSQL agenda-blocks-postgres. A limpeza de QA DEV de 15/01/2027 está limitada ao horário especial do estabelecimento e ao bloqueio Teste Rumi da profissional arquivada em teste-marcelo, sujeita à revisão dos registos identificados. |
| P1.6 | Preços negativos, associação de serviços por defeito, validação, confirmação de cancelamento, próximas marcações, pedidos expirados, lista e pesquisa | Implementado: parser comum que mantém o sinal e valida cêntimos, validação do servidor existente, associação por defeito dos serviços disponíveis, diálogo de cancelamento, exclusão de canceladas e tabela com contacto, profissionais, referência, preço, horário final e proposta expirada. PostgreSQL: fim de serviços separados e referência pública sem código privado. Testes de preço, Admin e catálogo. |
| P2.1 | Sem preferência por serviço | Implementado: escolha mista, plano concreto e revalidação transacional. |
| P2.2 | Início de booking nos cartões de serviço, categorias, perfis e especialidades | Implementado: ligação com serviço e localização, seleção inicial com disponibilidade e categorias mantidas. |
| P2.3 | Explicações de indisponibilidade, horizonte de agendamento | Mensagens públicas sem revelar outras marcações; horizonte da janela efetiva apresentado nas etapas de horário. |
| P2.4 | Horário semanal público e contactos/morada em falta | Implementado: horário semanal usa o mesmo cálculo de disponibilidade e identifica a possibilidade de exceções. Configuração assinala campos em falta. |
| P2.5 | Validação pública específica | Campos de nome, contacto e email têm mensagens específicas, associação acessível e foco no campo inválido no booking de pedidos; consentimento WhatsApp continua facultativo. |
| P2.6 | Persistência do separador Admin e ligações diretas | Separador guardado por sessão do browser, validado face às permissões correntes; a ligação direta de notificações de pedidos já existente mantém-se. Uma URL universal para todos os separadores fica como possível melhoria futura. |
| P2.7 | Triagem de notificações | Filtro Por ler/Todas na inbox dos pedidos; os alertas de comunicação mantêm a lógica já validada. |
| P2.8 | PT-PT, legibilidade, mobile, acessibilidade e carregamentos | Alterações localizadas em carregamentos públicos, formatos horários/preços, controlos, validação e contraste. Regressão dos percursos relevantes em Playwright; larguras 390, 540, 1440 e 1920 px no resumo e Admin. |
| FUT.1 | Resolver manualmente uma comunicação agregada de série recorrente | Melhoria futura após validação integrada das comunicações. |

## Atualização de 22/12/2026 — reservas, desistência e profissionais

Base Beauty `f77bd23945ad4e2a300ea03034055446cf892be8`. A migration `0048_beauty_pending_request_reservations.sql` acrescenta reservas na mesma tabela protegida pela exclusão PostgreSQL dos horários confirmados. Os pedidos anteriores não ganham reservas retroativas. Reserva e aprovação preservam os segmentos, competências, horários, buffers e localização. A agenda identifica os pedidos pendentes sem os contabilizar como marcações. Recusa, desistência e expiração libertam os horários. As reservas vencidas deixam de impedir disponibilidade mesmo antes de o worker as limpar. Uma proposta alternativa substitui a reserva numa transação, sem prolongar o prazo original. A configuração admite 15–1440 minutos e limita o prazo ao primeiro serviço. Recomendação inicial: duas horas, configuráveis; o valor operacional continua por decidir, com NULL (desligado) nas localizações existentes. Limites: um pedido reservado por contacto normalizado, 50 por localização e proteção preexistente por origem.

A opção «Sem preferência» pode coexistir com escolhas explícitas. O servidor só devolve horários com um plano completo e profissionais elegíveis; o resumo mostra a atribuição. A procura de combinações simultâneas e separadas é limitada para proteger catálogos grandes; pode apresentar um subconjunto de horários válidos. O envio revalida o plano escolhido antes de adquirir a reserva.

A desistência através da ligação segura valida o token e a revisão sob lock, invalida propostas e cria histórico e auditoria. A repetição da ação é idempotente. Os pedidos aprovados continuam sujeitos às regras de marcações. A edição direta de pedidos pela cliente é uma possibilidade futura: requer nova decisão sobre aceitação de preço/serviços e prazo após alteração, revisão do plano e do comprovativo, substituição da reserva numa única transação e manutenção da anterior em caso de conflito. A alternativa administrativa já usa a substituição atómica; não introduzimos uma segunda regra de aprovação.

P2.7: triagem Por ler/Todas mantém contadores independentes. P2.4: horários e contactos usam dados da localização; administração identifica campos em falta. P2.3: respostas públicas explicam indisponibilidade sem identificar outros clientes; submissão respeita também o horizonte. P2.8: corrigido o espaço reservado durante carregamento do catálogo, incluindo a ação Marcar nas larguras pequenas, e o regresso de foco ao botão Menu ao fechar a navegação mobile por teclado. O tratamento dos pedidos expirados inclui estado terminal, filtro, histórico e comprovativo.

Recuperação: restauro do backup fresco cifrado de 22/12/2026 às 12:38:42 UTC validado numa instância descartável (71 tabelas, ledger 47/47, comparação integral). Ensaio da migration 0048 no objeto restaurado: ledger 48/48, checksum `a3ba4c76ad37921768e6a9a254ad4fd13c967026817900e6409ceeda037cc0e1`, dados anteriores preservados, constraint de exclusão inalterada, sequência privada e revogação das permissões externas excessivas das tabelas de pedidos e ocupação. Depois de existirem reservas ou estados novos, a versão anterior não constitui rollback de código autónomo seguro. Suspender novos prazos e corrigir em versão compatível preserva reservas em vigor e históricos; a recuperação por backup exige preservar alterações posteriores legítimas.


## Condições preservadas

Feriados informativos, possibilidade de abertura aos domingos e feriados, consentimento WhatsApp facultativo, resumo financeiro detalhado na Gestão do Salão, isolamento dos estabelecimentos e financeiro das comunicações, cadeia WhatsApp → SMS → Email, reconciliação, histórico, alertas e preferência SMS. Sem módulo autónomo de clientes. A migration 0048 é exclusiva da Beauty. Os fornecedores e a política de comunicações permanecem independentes.

## Evidências reproduzíveis

- `npm run check`, `npm run build`.
- `tests/unit/service-price-input.test.ts`, `tests/unit/agenda-blocks-postgres.test.ts`, `tests/unit/appointment-requests-postgres.test.ts` (PostgreSQL descartável: aprovação, concorrência, separação, recuperação, sobreposição e permissões).
- `tests/e2e/beauty-v2-booking.spec.ts`: confirmação de pedidos e consulta guardada, perda de resposta, perfis, aprovações, notificações, estados e lista, seleção de profissionais, sobreposição parcial e associação de serviços.
- A publicação e as evidências de saúde, ledger, dados protegidos e configurações dos DEV pertencem ao relatório de intervenção. Produção depende de autorização específica.

- 22/12: TypeScript e build, 8/8 testes PostgreSQL de pedidos, teste PostgreSQL e browser real de Agenda/booking/desistência, Playwright de triagem, perfis, catálogo, navegação e consulta de pedidos. O prazo 120 foi exercitado apenas nos dados descartáveis.
