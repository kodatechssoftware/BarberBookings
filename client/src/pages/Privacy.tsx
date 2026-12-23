import { ArrowLeft, ShieldCheck } from "lucide-react";
import type { ReactNode } from "react";
import { Link } from "wouter";
import { shopBranding } from "@/lib/branding";
import { LAST_BOOKING_RETENTION_DAYS } from "@/lib/last-booking-storage";

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="space-y-3">
      <h2 className="font-display text-xl font-bold text-white">{title}</h2>
      <div className="space-y-3 text-sm leading-7 text-gray-300">{children}</div>
    </section>
  );
}

export default function Privacy() {
  return (
    <main className="min-h-screen bg-background px-4 py-8 text-foreground sm:py-12">
      <article className="mx-auto max-w-3xl space-y-8 rounded-2xl border border-white/10 bg-card p-5 shadow-2xl sm:p-8">
        <header className="space-y-4 border-b border-white/10 pb-6">
          <Link href="/" className="inline-flex items-center gap-2 text-sm text-gray-400 transition-colors hover:text-primary">
            <ArrowLeft className="h-4 w-4" />
            Voltar ao início
          </Link>
          <div className="flex items-start gap-3">
            <ShieldCheck className="mt-1 h-7 w-7 shrink-0 text-primary" aria-hidden="true" />
            <div>
              <h1 className="font-display text-3xl font-bold text-white">Política de Privacidade</h1>
              <p className="mt-2 text-sm text-gray-400">Como {shopBranding.name} trata e protege os seus dados pessoais</p>
            </div>
          </div>
        </header>

        <Section title="1. Responsável e contacto">
          <p><strong className="text-white">Responsável pelo tratamento:</strong> Baptista Barber Shop.</p>
          <p><strong className="text-white">Morada:</strong> R. Cmte. Agatão Lança 28, 4640-142 Baião, Portugal.</p>
          <p>
            <strong className="text-white">Contacto de privacidade e exercício de direitos:</strong>{" "}
            <a href="tel:+351916852841" className="text-primary underline underline-offset-2 hover:text-primary/80">+351 916 852 841</a>.
          </p>
          <p><strong className="text-white">Subcontratante tecnológico:</strong> KodaTechs.</p>
          <p>A KodaTechs fornece, mantém e opera a plataforma tecnológica por conta do Baptista Barber Shop e segundo as suas instruções. Não utiliza os dados dos clientes para finalidades próprias.</p>
        </Section>

        <Section title="2. Dados tratados">
          <p>Para gerir marcações podem ser tratados nome, número de telemóvel, email opcional, serviço, profissional, localização, data, hora, estado da marcação, valores, extras, método de pagamento e histórico de alterações.</p>
          <p>O backoffice permite guardar notas operacionais sobre preferências de atendimento. Não devem ser registados dados de saúde nem outra informação sensível.</p>
          <p>Para gerir as notificações, registamos as escolhas de comunicação e respetivas alterações, identificadores técnicos e estados de envio e de entrega. Para proteger o acesso à plataforma e às marcações, tratamos também registos de auditoria, sessões administrativas e ligações de gestão da marcação.</p>
        </Section>

        <Section title="3. Finalidades e bases legais">
          <ul className="list-disc space-y-2 pl-5">
            <li>criação e gestão de marcações: execução de contrato ou diligências pré-contratuais solicitadas pelo cliente;</li>
            <li>confirmações, alterações, cancelamentos e lembretes transacionais: gestão e execução do serviço solicitado;</li>
            <li>segurança, registos técnicos e prevenção de abuso: interesse legítimo na proteção da plataforma, dos clientes e do negócio;</li>
            <li>dados necessários para faturação ou outras obrigações aplicáveis: cumprimento de obrigação legal, quando aplicável.</li>
          </ul>
          <p>O fluxo atual não autoriza marketing. Uma utilização futura para fins promocionais deverá ser separada das comunicações transacionais e ter informação e fundamento próprios.</p>
        </Section>

        <Section title="4. WhatsApp, SMS e email">
          <p>Usamos o número de telemóvel para enviar confirmações, lembretes, alterações e cancelamentos da marcação por WhatsApp ou SMS, de acordo com a sua escolha. Estas mensagens não incluem publicidade.</p>
          <p>Pode escolher «Confirmar e receber notificações» ou «Confirmar sem WhatsApp/SMS». Em ambos os casos pode concluir a marcação.</p>
          <p>Quando a equipa faz a marcação por si, regista a sua escolha para essa marcação ou, no caso de uma série, para as marcações da série. A escolha não altera as restantes marcações.</p>
          <p>Quando autorizado e disponível, o WhatsApp é a primeira opção. Se não puder ser usado ou a entrega falhar de forma definitiva, podemos enviar um SMS se estiver autorizado. Se indicar um email, poderá receber informações da marcação por esse canal em qualquer das opções.</p>
          <p>Pode retirar a autorização para futuras notificações por WhatsApp ou SMS a qualquer momento, contactando a barbearia pelos meios indicados na secção 1. Se tiver recusado SMS para o seu número neste estabelecimento, essa recusa prevalece. A alteração não retira mensagens já enviadas aos fornecedores.</p>
        </Section>

        <Section title="5. Conservação">
          <p>Como regra operacional, aplicam-se os seguintes prazos:</p>
          <ul className="list-disc space-y-2 pl-5">
            <li>identidade e dados pessoais associados a marcações: anonimização após 24 meses desde a última interação ou marcação, salvo quando uma obrigação legal justificar conservação superior;</li>
            <li>dados financeiros ou fiscais legalmente necessários: conservação durante o período exigido pela legislação aplicável;</li>
            <li>backups operacionais: 14 dias;</li>
            <li>preferência <code className="text-gray-200">baptista:lastBooking</code> guardada neste browser: remoção automática após {LAST_BOOKING_RETENTION_DAYS} dias;</li>
          </ul>
          <p>A BulkGate indica um prazo máximo de 12 meses para o histórico de mensagens e relatórios de entrega na sua plataforma. O conteúdo da mensagem pode deixar de estar disponível mais cedo.</p>
          <p>Alguns dados podem ser conservados durante mais tempo quando exista uma obrigação legal, litígio ou necessidade de proteção de direitos.</p>
        </Section>

        <Section title="6. Fornecedores e destinatários">
          <p>A KodaTechs recorre aos seguintes fornecedores consoante os serviços utilizados.</p>
          <ul className="list-disc space-y-2 pl-5">
            <li><strong className="text-white">Supabase:</strong> alojamento e operação da base de dados PostgreSQL;</li>
            <li><strong className="text-white">Render:</strong> alojamento e execução da aplicação;</li>
            <li><strong className="text-white">Meta / WhatsApp:</strong> envio e estado de comunicações transacionais;</li>
            <li><strong className="text-white">BulkGate (TOPefekt s.r.o.):</strong> envio de SMS e comunicação do estado de entrega. Para esse efeito, trata o número de telemóvel, o texto da mensagem e identificadores técnicos. Podem intervir operadores móveis e outros prestadores de telecomunicações.</li>
            <li><strong className="text-white">Resend:</strong> envio de emails da marcação e comunicação do estado de entrega;</li>
            <li><strong className="text-white">Cloudflare:</strong> serviços de rede, encaminhamento de recibos de entrega e armazenamento dos backups operacionais em R2;</li>
          </ul>
          <p>Alguns fornecedores podem tratar dados fora do Espaço Económico Europeu. No caso dos SMS, o percurso da mensagem pode depender do país de destino e dos operadores envolvidos. Pode pedir informações sobre as transferências e as salvaguardas aplicáveis através do contacto da secção 1.</p>
        </Section>

        <Section title="7. Direitos">
          <p>Pode solicitar acesso aos seus dados, retificação, apagamento quando aplicável, limitação, oposição e portabilidade quando aplicável. Pode ainda apresentar reclamação à Comissão Nacional de Proteção de Dados.</p>
          <p>
            Para exercer estes direitos ou colocar uma questão de privacidade, contacte o Baptista Barber Shop através do número{" "}
            <a href="tel:+351916852841" className="text-primary underline underline-offset-2 hover:text-primary/80">+351 916 852 841</a>.
          </p>
        </Section>

        <Section title="8. Segurança, cookies e armazenamento local">
          <p>A aplicação utiliza uma sessão necessária para o acesso administrativo e medidas técnicas como ligações seguras, palavras-passe protegidas por hash, controlo de acesso, auditoria e backups.</p>
          <p>O site pode guardar localmente no dispositivo os dados da última marcação para facilitar uma repetição solicitada pelo utilizador. Este registo tem validade limitada e pode ser eliminado através das definições do browser.</p>
        </Section>

        <footer className="border-t border-white/10 pt-5 text-xs leading-6 text-gray-500">
          Última atualização: 23 de dezembro de 2026.
        </footer>
      </article>
    </main>
  );
}
