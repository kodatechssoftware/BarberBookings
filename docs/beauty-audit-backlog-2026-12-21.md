# Backlog da auditoria BeautySalon — 21/12/2026

Base auditada para este ciclo: `e9c5fc890ed940b5da0785c8282fc5461e2a4e71`. A avaliação original foi de 6,5/10 no site e 6,5/10 no Admin. A lista abaixo corresponde às prioridades confirmadas pelo responsável do projeto. Todas as verificações de envio utilizam simulação ou canais desligados.

| ID | Requisito | Estado nesta branch e evidência |
| --- | --- | --- |
| P1.1 | Rotas /team e /team/:id, equipa, perfis, Conhecer toda a equipa, Marcar com | Implementado: aliases da rota canónica /equipa, identificador legado resolvido só no catálogo público da localização. Playwright: perfis e cartões. |
| P1.2 | Resumo do pedido, referência, serviços, profissionais, horários, estabelecimento, preço, estado, comprovativo e recuperação | Implementado: resumo da resposta persistida, consulta por ligação privada, opção explícita de guardar num dispositivo pessoal, recuperação do pedido idempotente na mesma sessão e CTA na página inicial. Referência pública visível e pesquisável no Admin. Testes PostgreSQL e Playwright. A recuperação noutra máquina sem a ligação original, ou após fechar o browser antes de receber a resposta, continua a exigir confirmação da identidade pelo salão. |
| P1.2a | Cancelamento e alteração de pedidos pelo cliente | Avaliado; proposta adiante. Os fluxos existentes de aprovação, propostas e marcações mantêm-se. |
| P1.3 | Reserva temporária de pedidos pendentes, Agenda, expiração e proteção contra abusos | Pendente de decisão de negócio. Proposta adiante, sem mudança do motor. |
| P1.4 | Atualização de pedidos, Agenda, marcações, contadores e avisos sem reload | Reutilizadas as consultas periódicas já existentes (pedidos 15 s, detalhe 10 s, contador 12 s e agenda 10 s) e invalidada a consulta de avisos após decisões. Playwright: aprovação, estados, contadores e ligações da inbox. |
| P1.5 | Remover bloqueio, Repor semanal, feedback e disponibilidade | Confirmações dentro da aplicação, mensagens explícitas de sucesso/erro e invalidação das consultas. Teste PostgreSQL agenda-blocks-postgres. A limpeza de QA DEV de 15/01/2027 está limitada ao horário especial do estabelecimento e ao bloqueio Teste Rumi da profissional arquivada em teste-marcelo, sujeita à revisão dos registos identificados. |
| P1.6 | Preços negativos, associação de serviços por defeito, validação, confirmação de cancelamento, próximas marcações, pedidos expirados, lista e pesquisa | Implementado: parser comum que mantém o sinal e valida cêntimos, validação do servidor existente, associação por defeito dos serviços disponíveis, diálogo de cancelamento, exclusão de canceladas e tabela com contacto, profissionais, referência, preço, horário final e proposta expirada. PostgreSQL: fim de serviços separados e referência pública sem código privado. Testes de preço, Admin e catálogo. |
| P2.1 | Sem preferência por serviço | Avaliado; proposta adiante. |
| P2.2 | Início de booking nos cartões de serviço, categorias, perfis e especialidades | Implementado: ligação com serviço e localização, seleção inicial com disponibilidade e categorias mantidas. |
| P2.3 | Explicações de indisponibilidade, horizonte de agendamento | Mensagens públicas sem revelar outras marcações; horizonte da janela efetiva apresentado nas etapas de horário. |
| P2.4 | Horário semanal público e contactos/morada em falta | Implementado: horário semanal usa o mesmo cálculo de disponibilidade e identifica a possibilidade de exceções. Configuração assinala campos em falta. |
| P2.5 | Validação pública específica | Campos de nome, contacto e email têm mensagens específicas, associação acessível e foco no campo inválido no booking de pedidos; consentimento WhatsApp continua facultativo. |
| P2.6 | Persistência do separador Admin e ligações diretas | Separador guardado por sessão do browser, validado face às permissões correntes; a ligação direta de notificações de pedidos já existente mantém-se. Uma URL universal para todos os separadores fica como possível melhoria futura. |
| P2.7 | Triagem de notificações | Filtro Por ler/Todas na inbox dos pedidos; os alertas de comunicação mantêm a lógica já validada. |
| P2.8 | PT-PT, legibilidade, mobile, acessibilidade e carregamentos | Alterações localizadas em carregamentos públicos, formatos horários/preços, controlos, validação e contraste. Regressão dos percursos relevantes em Playwright; larguras 390, 540, 1440 e 1920 px no resumo e Admin. |
| FUT.1 | Resolver manualmente uma comunicação agregada de série recorrente | Melhoria futura após validação integrada das comunicações. |

## Decisões pendentes

**P1.3.** Os pedidos pendentes são intenções e a aprovação continua a concorrer pela disponibilidade. A alteração proposta consiste numa reserva temporária por segmento e profissional, registada atomicamente sob as mesmas proteções de ocupação dos horários confirmados. O prazo terá de ser limitado e configurado por estabelecimento. A disponibilidade pública excluirá as reservas vigentes sem revelar dados do pedido; a Agenda terá uma representação visual distinta. A aprovação converterá a ocupação numa marcação na mesma transação; recusa, cancelamento e expiração libertarão os segmentos. Limites por contacto, localização e origem, proteção contra abuso e validação no servidor são necessários. A escolha do prazo, comportamento após expirar e tratamento de propostas alternativas carecem de decisão antes de alterar a regra. Não foi introduzida migration.

**P1.2a.** A referência privada permite seguir o estado e preservar as regras de decisão existentes. Permitir desistir de um pedido pendente sem contacto com o salão exigiria nova ação autenticada pela ligação, revisão e validação transacional, incluindo invalidar propostas ativas. Uma alteração de horário de um pedido pendente deverá continuar sujeita à aprovação. Definir regras de desistência/revisão antes de implementar. Os comprovativos de marcações confirmadas preservam o seu comportamento atual.

**P2.1.** A opção por serviço terá de resolver candidatos que possuam a competência para aquele serviço na localização selecionada. O motor poderá avaliar escolhas elegíveis e devolver um plano explícito de profissionais e horários, com revalidação transacional no momento da aprovação. A procura precisa de ser limitada para catálogos grandes e considerar todas as regras para serviços consecutivos, simultâneos, parcialmente simultâneos e separados. A escolha continua explícita nesta versão.

## Condições preservadas

Feriados informativos, possibilidade de abertura aos domingos e feriados, consentimento WhatsApp facultativo, resumo financeiro detalhado na Gestão do Salão, isolamento dos estabelecimentos e financeiro das comunicações, cadeia WhatsApp → SMS → Email, reconciliação, histórico, alertas e preferência SMS. Sem módulo autónomo de clientes. Não foram efetuadas alterações ao schema ou aos fornecedores.

## Evidências reproduzíveis

- `npm run check`, `npm run build`.
- `tests/unit/service-price-input.test.ts`, `tests/unit/agenda-blocks-postgres.test.ts`, `tests/unit/appointment-requests-postgres.test.ts` (PostgreSQL descartável: aprovação, concorrência, separação, recuperação, sobreposição e permissões).
- `tests/e2e/beauty-v2-booking.spec.ts`: confirmação de pedidos e consulta guardada, perda de resposta, perfis, aprovações, notificações, estados e lista, seleção de profissionais, sobreposição parcial e associação de serviços.
- A publicação e as evidências de saúde, ledger, dados protegidos e configurações dos DEV pertencem ao relatório de intervenção. Produção depende de autorização específica.
