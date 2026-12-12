# Beauty v2 — fallback SMS simulado

A aplicação publicada continua a usar o fluxo da Fase 1. O piloto da Fase 2 só fica ativo quando um ensaio fornece explicitamente uma política ativa e um adaptador simulado às dependências do worker. O arranque normal não injeta esse adaptador. Não há endpoint público de recibos SMS, configuração de fornecedor real ou recolha pública de consentimento.

## Decisão por evento

1. Uma entrega ou leitura WhatsApp encerra o fluxo automático. Aceitação, envio sem confirmação, erros transitórios, erros de configuração e respostas ambíguas ficam para reconciliação.
2. Uma falha WhatsApp definitiva ou canal inelegível permite avaliar SMS. O piloto abrange a localização, o tipo de evento e a data de início definidos na política. Usa opt-in SMS explícito por localização e por contacto normalizado. Um evento antigo ou fora do piloto segue as regras da Fase 1.
3. Uma entrega SMS encerra o fluxo automático. Uma falha definitiva ou inelegibilidade permite avaliar email. Uma resposta incerta aguarda reconciliação. O email aceite pelo fornecedor é apresentado como aceite, sem inferir a entrega.
4. As revisões e o horário da marcação têm de coincidir. As comunicações que anunciam um agendamento são suprimidas depois do início da marcação. O lembrete usa a janela local existente. O cancelamento tem uma janela de 24 horas desde o evento.

O âmbito SMS cobre confirmação, lembrete, atualização, reagendamento e cancelamento de marcações individuais. A comunicação de séries e os emails do ciclo de vida de pedidos conservam o fluxo existente.

## Concorrência e persistência

A migration 0037 cria quatro tabelas privadas para preferências, tentativas, recibos e alertas de orçamento. Preserva as tabelas e os eventos existentes. A tentativa é única por evento da outbox. Uma revisão ou um evento distinto pode ser avaliado de novo. O identificador da tentativa permite associar um recibo precoce antes de ser conhecida a referência do fornecedor.

A reserva do envio e do orçamento é confirmada em PostgreSQL antes de chamar o adaptador. O envio volta a verificar a marcação, o contacto, o opt-in, a proteção QA, o contacto manual e os recibos positivos. A reserva durável impede um segundo envio após timeout ou reinício. O diagnóstico mantém estas tentativas em reconciliação. Recibos repetidos são deduplicados. Uma entrega prevalece sobre falhas anteriores ou posteriores.

O bloqueio é mantido até iniciar a chamada ao adaptador. A partir desse momento a chamada pode já ter sido aceite. Um contacto manual ou recibo recebido depois desse ponto corrige a decisão dos canais seguintes e preserva o histórico da chamada iniciada.

O banco guarda o contacto como HMAC por negócio, o custo estimado, o número de segmentos, os identificadores e os estados. Não guarda o telefone nem o texto SMS nestas quatro tabelas. A chave HMAC tem de se manter estável durante um piloto para preservar preferências e limites.

## Limites simulados

| Limite | Valor inicial |
|---|---:|
| Segmentos mensais por negócio | 100 |
| Orçamento mensal por negócio | €8 |
| Custo estimado por segmento | €0,08 |
| Por contacto em 24 horas, mesmo entre localizações do negócio | 2 |
| Por marcação, ao longo das revisões | 3 |
| Por hora e negócio | 10 |
| Circuito de falhas WhatsApp | 5 falhas e pelo menos 50% na última hora |

O primeiro limite atingido impede o SMS. O email continua sujeito às regras de elegibilidade e segurança. Os limiares de 70%, 90% e 100% são registados uma vez por mês e negócio. A contagem usa o texto final e considera os caracteres GSM-7 de dois lugares e os pares Unicode. Uma tentativa cujo resultado ficou incerto conserva a reserva.

## Validação e publicação

Executar `npm run test:beauty-sms-fallback` para criar PostgreSQL descartável e usar três fornecedores simulados. A migração pode ser verificada com `npm run test:database-bootstrap` e `npm run test:migrations`, que preparam as suas próprias bases locais.

Para uma janela DEV futura, validar os checksums e a fila em leitura, manter as integrações reais desligadas e exercitar o adaptador exclusivamente com base e contactos descartáveis. O rollback pode repor a aplicação anterior com a 0037 aditiva quando o piloto nunca esteve ativo nesse banco. Um rollback enquanto existirem reservas SMS ativas exige uma versão compatível com a proteção de email da Fase 2.

A ativação real depende da validação jurídica da preferência SMS, da seleção do fornecedor, da autenticação de recibos, da configuração de custo real e do teste de recuperação. Os alertas de orçamento estão persistidos. A visualização de consumo e a gestão de preferências pelo Admin podem ser acrescentadas antes de um piloto real.
