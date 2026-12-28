# Revisão de Agenda para BeautySalon DEV

Base acordada com o Pedro · b4b2dafd39e76e7be675c8d53c2f4b377ac17414. Branch local • feat/beauty-agenda-move.

## Comportamento e limites

- Arrastar no computador ou manter o dedo sobre a marcação durante 420 ms. A régua tátil temporária permite escolher a hora e deslocar a lista nas extremidades. Sair da régua ou cancelar não grava. A ação «Mover marcação» permite usar o teclado. O diálogo permite mudar o dia e a profissional mesmo que não estejam visíveis na Agenda. Confirmar é obrigatório.
- Só marcações confirmadas e editáveis da mesma localização. Arrastar um segmento muda a profissional desse serviço. O plano inteiro acompanha a variação de hora, mantendo distâncias relativas, profissionais dos outros serviços, durações, preparação, intervalos, preços e extras. A pré-visualização na grelha corresponde ao segmento arrastado. Rever o plano completo no diálogo.
- Os pedidos pendentes não são arrastáveis. As suas reservas continuam a ocupar os períodos protegidos. Usar a edição existente para janelas de ocupação personalizadas, planos múltiplos fora do horário ou segmentos incompatíveis com a grelha. Serviços sem associação ao catálogo não são transferíveis para outra profissional. A aplicação não modela inventário de salas ou equipamentos.
- O cliente filtra pelo horário, pausas, dia especial, competências, ocupação e bloqueios já disponíveis, incluindo profissionais fora do filtro visual. O servidor volta a validar permissões, vínculos e condições de todos os serviços na gravação. Alterações entretanto ocorridas podem invalidar um encaixe. Atualizar a página perante uma revisão desatualizada, sem repetir automaticamente o pedido.
- A revisão de edição é independente das revisões das notificações e do reagendamento. Só a gravação confirmada gera o evento elegível. Em DEV manter fornecedores, workers e webhooks reais desligados.

## Medição local

Frontend compilado, sessão administrativa autenticada, API e PostgreSQL descartável. Contagem dos pedidos /api/ e das chamadas a pg.Client.query, incluindo sessão, autorização e controlo transacional. Excluem-se 43 pedidos de página e recursos estáticos, iguais antes e depois. Valores de um ensaio local com um serviço, sem extrapolar bytes ou faturação.

| Ação | Base HTTP / SQL | Candidata HTTP / SQL |
|---|---:|---:|
| Abrir Admin na Agenda | 25 / 163 | 25 / 163 |
| Semana seguinte | 2 / 17 | 2 / 17 |
| Iniciar com informação completa | 0 / 0 | 0 / 0 |
| Iniciar com profissional partilhada | 0 / 0 | 1 / 6 |
| Movimento de 20 passos | 0 / 0 | 0 / 0 |
| Cancelar gesto | 0 / 0 | 0 / 0 |
| Largar e preparar confirmação | 0 / 0 | 1 / 7 |
| Gravar e atualizar Agenda | 4 / 55 | 4 / 62 |

A base gravava logo ao largar. A confirmação acrescenta a pré-visualização dos canais e do lembrete. Sem dados completos sobre reservas ou ocupação entre lojas, move-busy consulta uma única vez o dia e as profissionais pertinentes. Devolve intervalos anónimos e o identificador da profissional, sem nomes de clientes, referências ou detalhes de outras lojas. Se falhar, o gesto não disponibiliza destinos. Sem polling adicional.

## Publicação a cargo do Pedro

1. Rever a branch num worktree separado. Verificar a base, diferenças do trabalho em paralelo e se 0050 continua livre. Se houver divergência, parar e compatibilizar antes de publicar. Nunca substituir branches à força.
2. Confirmar serviço e base BeautySalon DEV, envio externo desligado, Auto-Deploy e Previews desligados, backup e restauro verificados. Comparar checksums de todo o ledger com a referência. Esperam-se 49 entradas incluindo a baseline 0000, até 0049. Confirmar que só falta 0050_appointment_edit_revision.sql.
3. Rever o push e o SHA integral. Na janela controlada aplicar pelo processo habitual de migrations do projeto (npm run db:migrate, apenas se a publicação não o fizer). O checksum SHA-256 normalizado para LF é 8108d436cdc21d7b4a94adff0472f70b4d579deadde432cae7d6b5120726a524. A operação adiciona edit_revision com valor inicial 0 e um trigger de incremento. Esperam-se 50 entradas com a baseline. Não executar em PRD.
4. Publicar o mesmo SHA no DEV, verificar health, ledger e logs. Recarregar separadores abertos antes da publicação para obter a nova revisão obrigatória. Testar com dados QA a movimentação simples e com vários serviços, mudança concorrente, pedido com reserva, desfazer o gesto e histórico. Conferir os lembretes e a ausência de envios externos.
5. Se necessário, suspender alterações concorrentes e voltar ao código DEV anterior mantendo a coluna e o trigger aditivos. Recarregar os clientes. A versão anterior não protege contra edições desatualizadas. Não apagar o ledger nem repor o backup por rotina, pois isso perderia alterações posteriores.

## Testes locais

TypeScript, build, testes de encaixes, PostgreSQL isolado e testes funcionais de tests/unit/agenda-blocks-postgres.test.ts com RUN_MOVE_TEST=true e RUN_AGENDA_BROWSER_TEST=true. Verificados Chromium e WebKit com rato e toque simulado, alteração de dia e profissional, permissões, conflito simultâneo, serviço sem associação, reserva pendente e desistência, horários especiais, planos consecutivos, simultâneos, parcialmente sobrepostos e separados, histórico, comunicação simulada, repetição e lembretes. Testes de notificações e lembretes em separado com os perfis de teste do projeto. Ainda falta validar em dispositivos físicos e no DEV publicado.
