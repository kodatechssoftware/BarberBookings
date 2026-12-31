# Baptista DEV | Reteste de 31/12/2026

Base local `c4c5932`. Candidata independente em `fix/baptista-agenda-retest31`. Sem alterações ao servidor, catálogo, schema ou comunicações.

## Resultados da Agenda

- 100 movimentos na matriz principal. Todos abriram a confirmação esperada. Dez gravações cruzadas com a base descartável, oito em perfis móveis, com uma revisão e um evento por alteração. Nas oito gravações móveis o deslocamento observado após a gravação foi 0 px. As saídas da grelha, células ocupadas, cancelamentos e toques mínimos foram exercitados à parte.
- 168 testes dirigidos aprovados. A prova de integração separada verificou permissões, alterações concorrentes com 200 e 409, bloqueios, extras, botões públicos, ausência de duplicados e SMS em simulação. O percurso alternativo pelo teclado continua disponível.
- No resumo, uma resposta lenta apresentava zeros e ausência de marcações. Agora o resumo distingue carregamento, falha e lista vazia. A atualização existente permite reavaliar o relógio mesmo que a lista devolvida permaneça igual. Um serviço personalizado de cinco minutos às 14h00 deixa de aparecer como próximo às 14h07. O cartão preserva a área mínima clicável no desktop e indica 14h05, em vez de 14h15. A altura mínima aplica-se só ao desenho do cartão.
- Na edição, trocar de serviço e voltar podia repor 25,50 € após introduzir 27,80 €. O rascunho fica por opção. Na gravação confirmaram-se 47 minutos e 27,80 €. Campos inalterados deixam de ser reenviados desnecessariamente. A duração do catálogo continua vinculada ao serviço. O aviso de sucesso que cobria o detalhe passou a mensagem transitória no próprio detalhe.
- Criação, edição e cancelamento mantiveram semana e profissional. Houve uma deslocação isolada de 78 px após editar em WebKit, sem repetição em quatro edições instrumentadas. Validar o fecho do teclado num iPhone. A gravação por arrastamento é um percurso distinto.
- A série semanal de 12 meses inclui a primeira ocorrência na estimativa por meses × 4,33, truncada por intervalo. Confirmaram-se 51 ocorrências à mesma hora de Lisboa. Testaram-se mais três séries a outras cadências. Mantida esta regra histórica, sem criar edição de séries.
- Mesmos totais antes e depois em ambiente local. Na localização única, 29 HTTP API e 223 instruções SQL. Com profissional partilhado, 31 e 235. No cenário de edição mediram-se cinco leituras da janela e uma alteração, com 10 → 5 campos no corpo da alteração.
- Matriz executada antes do ajuste final de apresentação de serviços de menos de 15 minutos. Apenas este caso foi revalidado no build final em Chromium e WebKit, com a mesma marcação no cartão móvel e na grelha desktop. TypeScript e build aprovados.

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
