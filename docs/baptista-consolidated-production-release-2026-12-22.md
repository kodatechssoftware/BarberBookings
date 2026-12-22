# Baptista Production — candidata consolidada de 22/12/2026

## Referências

- Production de origem e rollback inicial: `d4884889643e72338fb82a9e747e1186952eb653` (Render `srv-da1msfgn74is73ac8ufg`, Supabase `yuzncyllwlvqcsosdfzf`, PostgreSQL `postgres`, schema `public`).
- Candidata anterior preservada: `7830ad7ffff2e48dbee7f88d9e4a0fc6957e2165`, branch `release/baptista-communications-robustness`.
- Baptista DEV aprovada: `2b30234d14b796672e2955043cdd4eb7d92eb062`, ledger 30/30. A árvore `f83df95a401a93beada5b98c37485246d1a34cde` corresponde ao commit local validado `07b80a998c47556a74cdeed6cead2704a3430f90`. Beauty DEV aprovada: `d10c7fdab3f43a1406e13479f2d497859797b5be`, ledger 48/48. As duas referências DEV continuam publicadas.
- Integração: `release/baptista-consolidated-accepted-2026-12-22`. O manifesto externo fixa o SHA e a árvore finais e as evidências de execução. A avaliação independente foi 8,5/10 no público e Admin dos dois DEV; o perfil Production tem regressão própria.

## Inventário de publicação

| Área | Alterações relativamente a Production Live |
| --- | --- |
| Comunicações | Cadeia WhatsApp, SMS e email; distinção entre aceitação e entrega; recibos Meta fora de ordem e Resend/BulkGate autenticados; prevenção de duplicados e tentativas ambíguas; contacto manual por evento e revisão; alerta por situação operacional, atualização automática, histórico de canais e tentativas, preferências SMS com auditoria. A resolução manual agregada de uma série recorrente permanece como melhoria futura. |
| SMS e segurança financeira | SMS PT-PT até um segmento, nomes originais e parágrafos quando possível, identificação do salão, precisão em micros de euro/crédito, reserva por tentativa, limites por hora/dia/mês/contacto/marcação, suspensão e reconciliação, carteira, estados retidos/desconhecidos, submissão e recibos correlacionados. Dados financeiros e diagnósticos internos exclusivamente KodaTechs, incluindo API, exportações e Admin global. |
| Agenda e horários | Feriados nacionais informativos; horários especiais por estabelecimento e barbeiro, incluindo domingos; encerramento e ausências como bloqueios próprios com confirmação de conflitos, sem cancelamento automático; gestão de bloqueios históricos, remoção, reposição semanal e atualização de disponibilidade; contadores por estado separados de bloqueios e receita. |
| Multilocalização | Escolhas do site e Admin independentes, seleção persistida, barreiras por localização e profissional nas consultas, preferências e disponibilidade. Mantém autenticação e autorização históricas da Production, incluindo a Agenda financeira. |
| Booking e comprovativos | Acesso por cartão de serviço ou perfil de profissional, Sem preferência, categoria e localização preservadas, resumo de serviço/duração/preço/profissional/loja/morada/data/hora, política do negócio, WhatsApp facultativo. Data explícita preservada perante pedidos concorrentes de disponibilidade, invalidação da hora antiga e alternativas. Comprovativo recuperado com detalhes essenciais quando registados, compatibilidade com comprovativos antigos. |
| Stories | Revalidação antes de exportar, escopo por localização, modelos e personalização local por estabelecimento, PNG vertical/quadrado, link de booking com contexto da loja, preparação de Instagram. |
| Admin e apresentação | Menu compacto mobile, separador guardado, indicadores de versão e canais operacionais, foco e seleção de serviços por teclado, preços PT-PT e validação no servidor, erros localizados e carregamentos localizados, confirmação de cancelamento, exclusão de canceladas das próximas marcações e serviço indisponível corretamente tratado. |

As alterações ao modelo Beauty de aprovação, reserva temporária de pedidos, profissionais por serviço, planos de vários serviços e Gestão do Salão pertencem ao perfil Beauty. Na Baptista mantêm-se marcação imediata, serviços individuais e combinados e resumo financeiro na Agenda. Gestão de recursos partilhados e contacto manual agregado de série continuam no backlog. Os modelos de Stories são guardados no navegador por localização. A integração mantém as migrations, autenticação e permissões próprias da Production. Os probes DEV de piloto, chaves, dados e credenciais de teste ficam nos respetivos ambientes.

## Configuração da primeira publicação

| Elemento | Production | Baptista DEV (referência) |
| --- | --- | --- |
| Ambiente e autenticação | production, autenticação histórica, papel PostgreSQL postgres | development, autenticação canónica |
| Base/ledger | Supabase Production, 15/15 → 24/24 | Supabase DEV, 30/30 |
| Recuperação | optional, booking aberto | required |
| Multilocalização | false, máximo 1 (preservar) | true, máximo 3 |
| Intervalo e janela | 60 minutos, janela mensal ativa | 60 minutos, janela mensal ativa |
| Notificações | outbox, lembretes, WhatsApp, Meta webhook, respostas automáticas e confirmação recorrente ativos; email Resend existente configurado | envios e consumidores desligados |
| Novos canais | BulkGate, reconciliação Resend e simulador desligados | desligados |
| Preferências SMS | chaves próprias PRD ainda não configuradas; edição indisponível até provisionamento autorizado | chaves próprias configuradas |
| Deploy | Auto-Deploy Off, Previews Off, Start npm run start, Pre-Deploy npm run db:migrate | Auto-Deploy Off, preflight DEV específico |

Preservar domínio público, configurações de sessão, remetente, templates e credenciais Meta, regras de cancelamento e despesas recorrentes da PRD. Manter Data API Off, ACL e defaults corrigidos. Projetos, Gateway e aplicações BulkGate de teste permanecem isolados.

## Migrations e checksums

Ledger atual 15/15. Aplicar nove migrations desta branch, de 0040 a 0048, chegando a 24/24. Os 15 checksums já registados permanecem idênticos. Os SHA-256 abaixo usam LF, conforme o runner.

| Migration | SHA-256 |
| --- | --- |
| 0040_simulated_sms_fallback.sql | `170e2a7328da39cd4a3320195b806c121e3161a69dd0413e5511add5c71dc64d` |
| 0041_baptista_sms_preference_audit.sql | `b54e4d4096c9fa9e84f1d70665164599d299c38411e959f750b35ff51e3ed88c` |
| 0042_sms_operational_controls.sql | `f24eebb9f49f6a5604ec7a893e54894015aff818f640055833044ac939c6f0a8` |
| 0043_private_communication_records.sql | `19a41f483d8ab24315a2b1789afad728d6fbc55f26c448283a92ccbbb36b70a1` |
| 0044_appointment_email_delivery_evidence.sql | `185a66045a81a9e8e249b4eba0bfa67113b3301e4705048fd2cefcb59a560f5b` |
| 0045_appointment_resend_email_receipts.sql | `ce371a7fe64d6756d716ef9aa8bee9b69b563674349160628eb2eba6160ebd53` |
| 0046_appointment_bulkgate_reports.sql | `3d16394afdfb41bdac6385c7b17358381cbec9cdb76f0ea1cd59f6257af904bf` |
| 0047_agenda_blocks.sql | `77217ff36602078d8fe852337f98dce4c01fdf53ac940c8a7ea1244bb3aad95c` |
| 0048_agenda_special_hours.sql | `18395bf6f3d92bd907337a617b6f4756e891788aea74f2fd32de9c777ce220de` |

0040–0046 introduzem estruturas privadas para SMS, preferências/auditoria, finanças, evidência de email e recibos Resend/BulkGate. 0047–0048 criam tabelas independentes de bloqueios e horários especiais, índices, triggers de integridade e permissões restritas. O papel postgres da aplicação deve conservar acesso. O runner tem uma transação por migration; após executar, nova execução deve indicar 0 aplicadas e 24 já aplicadas. Nenhuma migration cria eventos retroativos, altera a validade de comprovativos ou atribui entrega a aceitação histórica. Os bloqueios históricos mantêm os registos anteriores; a nova apresentação exclui-os das estatísticas.

## Preservação e ensaios históricos

A suite histórica usa PostgreSQL descartável e dados fictícios, subindo de 12 para 15 e depois 24 migrations com os ficheiros reais. Compara os registos e checksums históricos (projeção das colunas anteriores), mantém uma instância do SHA Live durante o upgrade e ensaia rollback no ledger 24. Os testes cobrem perda da resposta depois de COMMIT, concorrência, morte de processo, drenagem, deadline, fence, manutenção, recuperação em desktop/mobile, Story, interrupção de email, leases e expiração. O worker mantém eventos futuros válidos e revisões, impede reabertura direta de eventos concluídos sem lease, não repete um pedido incerto e ignora eventos obsoletos. A espera de dez minutos sinaliza a necessidade de acompanhamento. A ativação SMS aceita exclusivamente eventos criados a partir da data de elegibilidade configurada, incluindo lembretes futuros já existentes cuja criação antecedeu esse corte. O seguimento Resend inscreve apenas novas tentativas realmente reclamadas; aceitação histórica conserva a sua evidência anterior.

## Procedimento na janela autorizada

1. Revalidar SHA, GitHub/Cloudflare/Render sem automações de publicação, identidade da base, papel e ACL, Auto-Deploy/Previews Off, Data API Off, ledger e checksums, health e política optional aberta. Confirmar nenhuma divergência operacional, flags novos desligados, canais atuais ativos, estado de leases, notificações futuras e backlog, e disponibilidade do rollback no GitHub/Render. Confirmar novamente as versões DEV e árvore candidata limpa. A data da janela depende da autorização do utilizador.
2. Capturar backup fresco no repositório Ops, por exportação consistente e cifrada no armazenamento privado; confirmar SHA-256, objeto exato, novo download e restauro isolado em PostgreSQL compatível. Validar o ledger 15 e checksums, constraints, ACL, contagens e impressão digital das relações (marcações, série, clientes/notes, recibos, outbox, comprovativos, configurações e auditoria). Ensaiar upgrade 15 → 24 e smoke da candidata e rollback no restauro isolado com fornecedores simulados. A prova de 21/12 (backup Ops 50820330630, restauro 50821010227, objeto backups/baptista-production/daily/baptista-production-2026-12-21T141817Z.dump) é referência histórica; o ponto de recuperação fresco será criado e provado na intervenção autorizada.
3. Escolher período de baixa utilização após autorização, confirmar ausência de operações de escrita longas. Push explícito apenas do SHA aprovado para o repositório oficial e confirmar referência remota, sem merge main. Confirmar nenhuma publicação automática, nem alterações de configuração. Monitorizar duração dos locks de DDL e health, interromper perante bloqueio anormal.
4. Executar explicitamente o runner das nove migrations no alvo validado, sob o papel efetivo. Confirmar 24/24, todos os checksums, reexecução 0, RLS/grants/defaults e acesso postgres, integridade e preservação dos dados, zero tentativas SMS e nenhuma inscrição retroativa Resend; preservar a fila. Verificar aplicação Live anterior ainda operacional. O Pre-Deploy existente volta a verificar o mesmo ledger. Se houver erro, parar, verificar a última migration confirmada e diagnosticar antes de retomar. Nunca forçar a ledger nem editar ficheiros aplicados.
5. Deploy manual por commit específico, exclusivamente o SHA consolidado. Manter flags de novos canais desligados, booking optional e canais atuais ativos. Acompanhar build, arranque e saída das instâncias antigas. Confirmar SHA Live, /health 200 e ledger 24/24.
6. Validar Booking, login e Admin autenticado, Agenda, disponibilidade, comprovativos existentes, histórico, alertas, navegação, Stories, serviços, pagamentos/Multibanco, permissões, multilocalização eventualmente ativa e proteção financeira. Usar tráfego natural para confirmar confirmação, lembrete, webhook e email legítimos, comparar alterações e fila com o baseline. Sem criar marcações fictícias ou enviar comunicações de teste. Distinguir aceitação email de entrega confirmada; se não houver tráfego natural, manter essa validação em observação. Reservar o uso dos novos bloqueios/horários especiais para depois do smoke e da decisão de rollback inicial.
7. Critérios de rollback: arranque/health ou fluxos reais falham, erros persistentes no worker/DB, perda da integridade dos dados, exposição financeira ou quebra de comunicações. O rollback exato d488488 no ledger 24 foi exercitado com o schema ainda sem utilização funcional dos novos objetos e novos canais desligados. Manter schema, dados, ACL e configurações. Após criar bloqueios/horários especiais, o binário anterior não os apresenta na Agenda ou calcula a disponibilidade com a semântica nova, embora triggers continuem a impedir conflitos. Nesse caso proteger admissões e usar uma correção compatível com o ledger e dados novos. Após novos recibos/tentativas, manter também o binário que reconcilia esses estados; pausar novas submissões, preservar recibos e corrigir. Restaurar a base apenas em incidente de dados e após avaliação de escritas legítimas posteriores ao backup e autorização própria. Nunca restaurar grants antigos nem apagar novas marcações para reverter código.

## Ativações independentes posteriores

- Resend: manter a chave de envio PRD atual. Configurar `RESEND_APPOINTMENT_INSTALLATION=baptista-prod`, segredo interno único e encaminhamento `tagged` do Gateway único exclusivamente para a instalação autenticada. Sonda assinada sintética, sem enviar email. Ativar `RESEND_APPOINTMENT_WEBHOOK_ENABLED=true` apenas após autorização. SMS pode continuar desligado. Recibos históricos sem inscrição mantêm o significado antigo. Depois de haver inscrições em curso manter processamento de recibos e rollback compatível com os estados novos.
- SMS: aplicação API, carteira, credenciais e remetente Baptista exclusivos PRD, Discard messages, Portugal, limites e gateway HMAC/IP efetivo verificado. Gerar uma vez chaves `NOTIFICATION_SMS_BUSINESS_KEY` e `NOTIFICATION_SMS_CONTACT_KEY` próprias; estabelecer política com `eligibleFrom` futuro a partir da ativação e limites ajustados. Configurar binding de submissão pausado, validar saldo, quotas internas, isolamento, recibos e idempotência. Ativar `NOTIFICATION_BULKGATE_ENABLED=true` e levantar a pausa apenas mediante autorização; a suspensão de novas submissões é feita no registo privado `appointment_sms_submission_control`, mantendo a reconciliação. Uma retenção ou deferimento explícito e correlacionado da BulkGate ativa automaticamente essa pausa para a própria instalação/fornecedor. Os eventos novos seguem a política de email elegível, e a tentativa retida aguarda evidência conclusiva. O estado de pausa permanece após reinício e recibos tardios; só a KodaTechs pode retomar depois de investigar a caixa de saída. Manter a aplicação piloto antiga desativada e a transação retida sob investigação. Antes de carregar a carteira principal, obter prova terminal da transação antiga ou optar por financiar uma carteira independente sem ligação às antigas aplicações. Os pilotos DEV completos já passaram, e a ativação PRD permanece uma decisão autónoma.
- O contrato interno do [KodaTechs Manager](./kodatechs-manager-communication-usage.md) permanece desacoplado do booking. [Detalhes de comunicações](./communications-consolidated.md) e [recibos Resend](./appointment-resend-delivery.md).
