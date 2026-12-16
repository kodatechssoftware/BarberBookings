# BeautySalon · Publicação da consulta de pedidos e marcações

## Comportamento

A cliente recebe uma ligação de consulta após criar o pedido. A confirmação, a proposta ativa e as comunicações de pedido por email podem incluir a mesma ligação quando a regra existente já prevê esse envio. O Admin pode obter uma ligação para pedidos pendentes ou para marcações na Agenda, incluindo as criadas manualmente.

A ligação mostra o horário e os serviços atuais. As ligações de proposta e de gestão existentes continuam a ser necessárias para aceitar, alterar ou cancelar. A impressão e a opção de guardar em PDF do browser apresentam um comprovativo de agendamento. A referência visível identifica a marcação e permanece estável quando a ligação é substituída.

Guarde ou partilhe a ligação completa apenas com a cliente. A referência visível, o telefone e o email não permitem procurar uma marcação. Se a cliente perder a ligação, a equipa deve confirmar a identidade pelo seu procedimento habitual antes de fornecer outra. A fase não cria um canal de verificação de identidade.

## Migrações e segurança

- `0039` acrescenta planos de serviços separados e só disponibiliza os horários separados para ofertas explicitamente autorizadas.
- `0040` acrescenta a opção de emissão por localização, uma tabela de comprovativos e dois triggers de revogação. A emissão vem desligada e as comunicações mantêm a cadeia WhatsApp → SMS → email existente.
- Cada ligação tem 365 dias de validade. Existe, no máximo, um registo de consulta por pedido ou marcação. Uma nova emissão substitui a ligação anterior. A eliminação do pedido ou marcação elimina também o registo associado. A conservação do registo expirado preserva a referência visível para uma eventual reemissão pela equipa.
- O código de consulta usa 256 bits e fica no fragmento do endereço. A API recebe-o no corpo de um POST, aplica um limite de 30 pedidos por endereço em 15 minutos por instância e responde sem armazenamento em cache. Na base ficam o resumo criptográfico e o nonce para recuperar o código através de HMAC com domínio próprio. A leitura valida o resumo existente e continua possível após uma rotação de `SESSION_SECRET`. Uma nova emissão administrativa poderá substituir uma ligação que o segredo atual já não consegue reproduzir.
- A alteração do nome ou dos contactos revoga a ligação na mesma transação. O horário atual continua consultável após reagendamento ou cancelamento enquanto o contacto e a localização permanecerem válidos. A API mantém permissões de consulta separadas das de alteração e não devolve contactos, identificadores internos ou chaves de gestão.
- O navegador consome o fragmento antes de apresentar o comprovativo. O endereço da página passa a conter apenas `/consultar-marcacao` e o histórico guarda um identificador interno sem valor de acesso. O código fica disponível na memória e no armazenamento da sessão do separador para permitir recarregar ou voltar à consulta. A partilha fica disponível por ação explícita e os controlos com ligações privadas ficam fora da impressão. O servidor envia `Referrer-Policy: no-referrer` e `Cache-Control: no-store` na consulta, que fica fora da cache da aplicação.

## Janela autorizada no Beauty DEV

1. Identificar o serviço e o PostgreSQL Beauty DEV. Confirmar o SHA Live, schema, papel do migrador e da aplicação, disponibilidade do commit de recuperação, Auto-Deploy e Previews desligados, fornecedores simulados ou desativados e proteção dos consumidores da fila existente.
2. Comparar todo o ledger com os ficheiros da candidata. Se o DEV continuar no baseline anteriormente registado de 38 entradas, esperar 40 após a aplicação. Parar se aparecer uma migration inesperada ou houver divergência de checksum. Guardar também os totais e a impressão digital dos eventos protegidos.
3. Criar uma cópia fresca por meio do mecanismo de backup autorizado. Validar o checksum e restaurá-la num PostgreSQL isolado. Confirmar ledger, dados, permissões e capacidade do código anterior de usar a cópia.
4. Executar `npm run db:migrate` a partir do checkout exato da candidata com a ligação DEV previamente verificada. O runner deve aplicar apenas `0039` e `0040`. Confirmar as duas entradas e os checksums, o valor `false` de `appointment_receipts_enabled` em todas as localizações, a ausência de ofertas separadas autorizadas e a ausência de alterações nos eventos protegidos. Confirmar que o papel legítimo consegue usar a tabela de comprovativos e que os papéis externos não têm acesso.
5. Publicar pelo SHA exato e confirmar a saúde, Booking, Admin, Agenda e decisões de pedidos existentes. Usar testes com fornecedores simulados num ambiente descartável para validar comunicações. Confirmar que já não há instâncias da versão antiga a servir pedidos.
6. Ativar `locations.appointment_receipts_enabled` apenas na localização autorizada. Testar com um pedido fictício, consulta, atualização e revogação. Ativar separadamente as ofertas de horários separados em `beauty_separated_service_offers` apenas depois de confirmar capacidade dos profissionais e recursos dessa localização. Validar criação, proposta, aceitação, Agenda, reagendamento e cancelamento. Verificar de novo a fila protegida.

## Recuperação

- Antes de emitir ligações ou criar planos separados, a aplicação anterior pode voltar a servir sobre o schema aditivo se passar o preflight compatível. As migrations ficam aplicadas. Se o pre-deploy da versão anterior rejeitar entradas novas no ledger, usar um artefacto retido cujo arranque seja independente da execução de migrations. Confirmar isto no DEV antes da janela.
- Depois da primeira emissão, desligar a emissão por localização permite conter o problema mantendo a consulta dos comprovativos existentes. Usar um binário que reconheça os comprovativos e mantenha a proteção da impressão. O SHA `5b63bbc` antecede essa proteção. Preservar o artefacto corrigido ou preparar a recuperação sobre essa base.
- Depois de existirem planos separados, não repor um binário que só conhece planos consecutivos ou simultâneos. Suspender a adesão a novas ofertas separadas, preservar os planos já registados e usar a versão compatível com o schema e com esses planos. Se não existir um artefacto compatível e saudável, corrigir sobre a versão integrada e validar primeiro a cópia isolada. A eventual recuperação de base é uma decisão separada, pois restaurar sobre o ambiente ativo pode perder operações posteriores à cópia.

## Repetir o ensaio local

`npm run test:beauty-v2-request-lifecycle-browser` arranca a aplicação com PostgreSQL descartável e dados fictícios. As variáveis abaixo são opcionais.

| Variável | Utilização |
|---|---|
| `BEAUTY_RECEIPT_SCREENSHOTS` | Diretório para as capturas desktop e mobile. |
| `BEAUTY_RECEIPT_COMPATIBILITY_CHECKOUT` | Checkout isolado de `39f6268` para verificar o arranque e a disponibilidade sobre as migrations `0039` e `0040`, antes de ativar a emissão. |
| `BEAUTY_RECEIPT_PG_BIN` | Diretório do `pg_dump` e `pg_restore`. Ensaiar a cópia com checksum e restaurá-la numa base vazia dentro do cluster descartável. Comparar o ledger e consultar o comprovativo de uma marcação com serviços separados, já reagendada e cancelada. |
| `BEAUTY_RECEIPT_PRINT_PDFS` e `BEAUTY_RECEIPT_PDF_PYTHON` | Diretório privado para exportação e executável Python com `pypdf`. Exporta PDFs do Chromium a partir da aplicação, com e sem cabeçalhos e rodapés. Verifica o conteúdo, o URL no rodapé, o texto, as anotações de links e os metadados. |
| `BEAUTY_RECEIPT_PRINT_WEBKIT` | Com o valor `true`, verifica o endereço e a consulta após chamadas repetidas de impressão e recarregamento num viewport mobile de WebKit. O diálogo nativo de Safari/iPhone exige validação num dispositivo físico. |

A impressão utiliza a própria página com o endereço limpo. Assim, a proteção também se aplica à impressão pelo menu do navegador. O ensaio automatizado simula o regresso do diálogo à página e inspeciona em separado os PDFs gerados pelo motor de impressão do Chromium.
