# BeautySalon DEV | Reteste de 31/12/2026

Base local `3b8e9ae`. Candidata independente em `fix/beauty-agenda-retest31`. Sem alteração do schema, das preferências de comunicação ou das regras de aprovação.

## Resultados

- 100 movimentos na matriz principal. Todos abriram a confirmação esperada. Dez gravações cruzadas com a base descartável, oito em perfis móveis, com uma revisão e um evento por alteração. Nas oito gravações móveis o deslocamento observado após a gravação foi 0 px.
- Num teste adicional, o segundo serviço foi deslocado das 09h30 para as 10h30. A pré-visualização, o diálogo e o segundo registo de serviço indicaram 10h30. O pedido de alteração do plano usou corretamente as 10h00. A base conservou ambos os profissionais e o intervalo entre inícios. O cancelamento da alternativa por botão foi igualmente validado. Mantiveram-se as regras de movimento do plano existente.
- Testadas reservas de aprovação, conflitos noutro serviço, escrita obsoleta, competências, preparação, simultaneidade, separação, reagendamento, lembretes, permissões e idempotência. TypeScript e build aprovados. Baterias de 99 testes dirigidos e 80 de notificações, oito testes do fluxo de pedidos em PostgreSQL descartável e provas separadas de atomicidade e arrastamento. Não somar baterias sobrepostas.
- No regresso à lista após 18 segundos, um novo pedido podia não aparecer. A cache considerava os dados sempre frescos. Mantêm-se os intervalos de atualização de avisos, lista e detalhe de 12, 15 e 10 segundos respetivamente. Reutiliza-se o aviso para descartar projeções inativas da localização. Reabrir um pedido aprovado depois de mover uma marcação apresenta o horário atual, mantendo o pedido original consultável. O perfil de consulta recebe os campos de horário e estado necessários, sem nova informação de contacto, preços privados ou tokens.
- Uma reserva vencida sai da lista pendente mesmo antes do processamento de expiração. Uma proposta expirada não extingue por si só um pedido ainda elegível. A leitura não altera os registos de auditoria.
- O fundo de um serviço apontado confundia-se com a escolha. A seleção incompleta podia reutilizar um horário anterior. A perda da vaga com «Sem preferência» mantinha a hora premida. A escolha de um novo horário retira a mensagem antiga. Os testes de componentes usaram dados e HTTP simulados, inclusive para a alteração originada por outra sessão. Não se demonstrou uma falha permanente de uma lista mantida aberta.
- Com serviços separados, a hora contígua da última etapa era oferecida e rejeitada quando o plano inteiro não tinha qualquer pausa. Essa opção deixa de ser oferecida. Não se alterou a cadência, a preparação de zero minutos nem a possibilidade de serviços consecutivos ou parcialmente simultâneos.
- A aprovação fica no histórico do pedido. A alteração e as revisões ficam associadas à marcação. Um evento interno pode ficar sem tentativa. A autorização não equivale a uma submissão e a aceitação não comprova entrega. As provas de comunicações são simuladas. Não se criou histórico nem se inferiram entregas reais.
- A lista fictícia com 54 pedidos desceu de 112 para cinco instruções SQL por leitura, incluindo a transação. As propostas ativas podem exigir mais uma leitura em lote. O regresso à lista e a reabertura de um detalhe alterado passaram de três a cinco leituras HTTP no cenário dirigido. Booking manteve dez pedidos, três de disponibilidade. Na Agenda, os totais mantiveram-se em 33 HTTP e 255 SQL no cenário individual, 35 e 267 no partilhado. Observou-se um aviso do controlador pg sobre consultas num cliente ocupado antes e depois, sem falha da bateria.

## Gesto e confirmação

O ensaio anterior deslocava a régua, parava no centro, esperava pela pré-visualização e só depois largava. A asserção procurava a hora no texto inteiro do diálogo, que também inclui o horário antigo. O ensaio novo lê a nova hora e o profissional nos campos de destino e, nas gravações, compara também o PATCH e o registo PostgreSQL.

Na base deste ramo, em Chromium e WebKit, uma última passagem para as 14h00 e largada no mesmo ciclo ainda confirmava as 11h00. Quando a célula anterior era ocupada, o gesto terminava sem diálogo. Em desktop, pegar no fundo do cartão e apontar às 12h00 mostrava 11h30. Não se reproduziu a sequência literal das 15h00 para as 16h00 nem a frequência observada no equipamento físico.

No toque, o último movimento ficava à espera de um frame. No desktop, a posição relativa no cartão podia deslocar o destino em relação à célula sob o ponteiro. O arrastamento passa a guardar o início apresentado assim que a célula muda. O scroll da régua ou da página atualiza essa mesma escolha. A largada pode invalidar uma escolha que deixou de ser válida, mas nunca substituí-la por outra hora. A pré-visualização tem a duração do serviço. As regras de disponibilidade e a validação transacional permanecem em vigor.

## Como repetir localmente

Usar uma cópia DEV sem credenciais, dependências locais existentes e sem ficheiros de ambiente reais. Preparar o build do respetivo tema. No PowerShell da cópia local, escolher uma pasta de prova vazia fora do Git. O teste utiliza um PostgreSQL descartável com dados de demonstração e o servidor local. As imagens não são adicionadas ao repositório.

```powershell
$env:RUN_AGENDA_BROWSER_TEST = "true"
$env:MOVE_EVIDENCE = (New-Item -ItemType Directory -Path (Join-Path $env:TEMP ([guid]::NewGuid().ToString()))).FullName
$env:AGENDA_GESTURES = "after"
node --import tsx --test tests/unit/agenda-blocks-postgres.test.ts
Remove-Item Env:AGENDA_GESTURES
$env:RUN_MOVE_TEST = "true"
node --import tsx --test tests/unit/agenda-blocks-postgres.test.ts
Remove-Item Env:RUN_MOVE_TEST
Remove-Item Env:RUN_AGENDA_BROWSER_TEST
Remove-Item Env:MOVE_EVIDENCE
```

Para diagnóstico da base, o modo `before` serve recursos estáticos anteriores guardados na subpasta `before` da pasta de provas. É uma reprodução do defeito, sem exigir ao código anterior que passe as novas asserções.

A matriz usa duas versões de motor local, Chromium e WebKit, a 1366, 360, 390, 430 e 540 px. Cada perfil exercita dez movimentos com ritmos diferentes, incluindo pausas, correções de percurso e margens nos dois sentidos. Os casos com latência atrasam a resposta de ocupação do profissional partilhado. Um movimento de 45 minutos por perfil é confirmado e persistido. Os outros nove terminam por cancelamento deliberado no diálogo. A reposição da linha sintética para a prova seguinte passa pela API com revisão. Há verificações adicionais de largada no mesmo ciclo, saída da grelha, movimento mínimo, bloqueios, concorrência e competências.

O rato usa Playwright. No Chromium móvel há também sequências táteis CDP. WebKit móvel e provas de temporização exata usam eventos sintéticos. Não se demonstrou comportamento de um iPhone físico. Repetir nesse equipamento a pressão prolongada, manter o dedo na margem, largar ainda em movimento, comparar hora e profissional e testar a alternativa «Mover marcação». Não criar marcações de teste em Production.

## Limites de medição

No percurso de custo há dois gestos, um cancelado e um confirmado. Antes e depois, o movimento e o cancelamento geraram zero pedidos e zero instruções SQL. O início com profissional exclusivo usou os dados da Agenda. Com profissional partilhado manteve uma leitura de ocupação e seis instruções SQL por início. Os totais incluem abrir o Admin, navegar para a outra semana, largar, confirmar e atualizar. As medições locais não permitem concluir o egress faturado, o Log Ingestion, a memória retida ou o custo do Render. Não se adicionou polling.
