import { resendAppointmentReceiptTag } from "./appointment-resend-webhook";
﻿import { Resend } from "resend";
import "dotenv/config";
import type { CommunicationsCopy } from "@shared/business/copy/types";
import {
  formatServiceScheduleClock, formatServiceSchedulePrice, summarizeAppointmentServices,
  type AppointmentServiceScheduleEntry,
} from "@shared/appointment-service-schedule";
import { getPublicBaseUrl } from "./public-url";
import { resolvedBusinessConfig } from "./runtime-environment";

const resendApiKey = process.env.RESEND_API_KEY?.trim();
const fromEmail = process.env.RESEND_FROM_EMAIL?.trim();
const resend = resendApiKey && fromEmail ? new Resend(resendApiKey) : null;
const isProduction = process.env.NODE_ENV === "production";
const communicationsCopy = resolvedBusinessConfig.copy.communications;
const shopName = process.env.SHOP_NAME?.trim()
  || (resolvedBusinessConfig.vertical === "beauty"
    ? resolvedBusinessConfig.branding.defaultName
    : communicationsCopy.establishmentFallback);
const shopAddress = process.env.SHOP_ADDRESS?.trim()
  || (resolvedBusinessConfig.vertical === "beauty" ? resolvedBusinessConfig.branding.defaultAddress : "");
const shopTimeZone = process.env.SHOP_TIME_ZONE?.trim() || "Europe/Lisbon";
const emailFrom = fromEmail ? `${shopName} <${fromEmail}>` : "";

interface SendConfirmationParams {
  receiptUrl?: string;
  customerName: string;
  customerEmail: string;
  barberName: string;
  serviceName: string;
  startTime: Date;
  cancelToken: string;
  durationMinutes?: number;
  depositRequired?: boolean;
  depositReason?: string | null;
  cancellationPolicyHours?: number;
  locationName?: string;
  locationAddress?: string;
  locationTimeZone?: string;
  idempotencyKey?: string;
  resendReceiptToken?: string;
  serviceSchedule?: AppointmentServiceScheduleEntry<Date>[];
}

interface SendCancellationParams {
  customerName: string;
  customerEmail: string;
  barberName: string;
  serviceName: string;
  startTime: Date;
  lateCancellation?: boolean;
  includeLateCancellationNotice?: boolean;
  cancellationPolicyHours?: number;
  locationName?: string;
  locationTimeZone?: string;
  idempotencyKey?: string;
  resendReceiptToken?: string;
  serviceSchedule?: AppointmentServiceScheduleEntry<Date>[];
}

interface SendRescheduleParams {
  customerName: string;
  customerEmail: string;
  barberName: string;
  serviceName: string;
  startTime: Date;
  cancelToken: string;
  durationMinutes?: number;
  locationName?: string;
  locationAddress?: string;
  locationTimeZone?: string;
  idempotencyKey?: string;
  resendReceiptToken?: string;
  serviceSchedule?: AppointmentServiceScheduleEntry<Date>[];
}

export interface SendUpdatedParams extends SendRescheduleParams {}

export interface SendReminderParams extends SendRescheduleParams {}

export interface SendRecurringConfirmationParams {
  customerName: string;
  customerEmail: string;
  locationName: string;
  locationAddress: string;
  locationTimeZone: string;
  serviceName: string;
  barberName: string;
  intervalWeeks: number;
  durationMonths: number;
  occurrences: Date[];
  idempotencyKey?: string;
  resendReceiptToken?: string;
}

export type EmailDeliveryResult = {
  sent: boolean;
  providerMessageId: string | null;
  errorCode: string | null;
};

export type StaffRequestNotificationEmailParams = {
  recipientEmail: string;
  recipientName: string;
  locationName: string;
  locationTimeZone: string;
  requestId: number;
  locationId: number;
  customerName: string;
  serviceNames: string[];
  requestedStartTime: Date;
  notificationType: "new_request" | "pending_reminder";
  idempotencyKey: string;
};

export type AppointmentRequestProposalEmailParams = {
  receiptUrl?: string;
  customerName: string;
  customerEmail: string;
  locationName: string;
  locationTimeZone: string;
  requestedStartTime: Date;
  proposedStartTime: Date;
  expiresAt: Date;
  services: AppointmentServiceScheduleEntry<Date>[];
  responseUrl: string;
  idempotencyKey: string;
};

export type AppointmentRequestLifecycleEmailParams = {
  receiptUrl?: string;
  communicationType: "request_received" | "request_refused" | "proposal_expired";
  customerName: string;
  customerEmail: string;
  locationName: string;
  locationTimeZone: string;
  requestedStartTime: Date;
  proposedStartTime?: Date | null;
  services: Array<{ name: string; professionalName: string }>;
  refusalReason?: string | null;
  idempotencyKey: string;
};

const escapeHtml = (value: string) =>
  value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#039;");

const toCalendarDate = (date: Date) =>
  date.toISOString().replace(/[-:]/g, "").replace(/\.\d{3}Z$/, "Z");

export function buildStaffRequestNotificationEmail(params: StaffRequestNotificationEmailParams) {
  const { date, time } = formatAppointmentForEmail(params.requestedStartTime, params.locationTimeZone);
  const adminUrl = `${getPublicUrl()}/admin?${new URLSearchParams({
    tab: "appointment-requests",
    locationId: String(params.locationId),
    requestId: String(params.requestId),
  }).toString()}`;
  const isReminder = params.notificationType === "pending_reminder";
  const serviceList = params.serviceNames.map((name) => `<li style="margin: 4px 0;">${escapeHtml(name)}</li>`).join("");
  return {
    subject: isReminder
      ? `Pedido de marcação ainda por analisar - ${params.locationName}`
      : `Novo pedido de marcação - ${params.locationName}`,
    html: `
      <div style="font-family: Arial, sans-serif; max-width: 600px; margin: 0 auto; padding: 24px; border: 1px solid #eee; border-radius: 14px; color: #111;">
        <h2 style="color: #8f4965; margin-top: 0;">${isReminder ? "Pedido pendente" : "Novo pedido de marcação"}</h2>
        <p>Olá <strong>${escapeHtml(params.recipientName)}</strong>,</p>
        <p>${isReminder
          ? "Este pedido continua a aguardar uma decisão do estabelecimento."
          : "Foi recebido um novo pedido de marcação."}</p>
        <div style="background-color: #f8f5f6; padding: 16px; border-radius: 10px; margin: 20px 0;">
          <p style="margin: 6px 0;"><strong>Cliente:</strong> ${escapeHtml(params.customerName)}</p>
          <p style="margin: 6px 0;"><strong>Data:</strong> ${escapeHtml(date)}</p>
          <p style="margin: 6px 0;"><strong>Hora:</strong> ${escapeHtml(time)}</p>
          <p style="margin: 12px 0 4px;"><strong>Serviços:</strong></p>
          <ul style="margin: 0; padding-left: 20px;">${serviceList}</ul>
        </div>
        <p style="text-align: center; margin-top: 24px;">
          <a href="${escapeHtml(adminUrl)}" style="background-color: #8f4965; color: white; padding: 12px 20px; text-decoration: none; border-radius: 7px; font-weight: bold; display: inline-block;">Consultar pedido no Admin</a>
        </p>
        <p style="font-size: 12px; color: #666; margin-top: 20px;">O acesso requer autenticação e permissões para esta localização.</p>
      </div>
    `,
  };
}

export async function sendStaffRequestNotificationEmail(
  params: StaffRequestNotificationEmailParams,
): Promise<EmailDeliveryResult> {
  if (!resend) {
    console.warn("RESEND_API_KEY or RESEND_FROM_EMAIL not found; staff request email was skipped.");
    return { sent: false, providerMessageId: null, errorCode: "EMAIL_NOT_CONFIGURED" };
  }
  const content = buildStaffRequestNotificationEmail(params);
  try {
    const response = await resend.emails.send({
      from: emailFrom,
      to: params.recipientEmail,
      subject: content.subject,
      html: content.html,
    }, { idempotencyKey: params.idempotencyKey });
    if (response.error) {
      console.error("Resend error while sending staff request notification:", response.error.name);
      return { sent: false, providerMessageId: null, errorCode: "EMAIL_PROVIDER_REJECTED" };
    }
    return { sent: true, providerMessageId: response.data?.id || null, errorCode: null };
  } catch (error) {
    console.error("Error sending staff request notification:", error instanceof Error ? error.name : "UnknownError");
    return { sent: false, providerMessageId: null, errorCode: "EMAIL_NETWORK_ERROR" };
  }
}

function renderServiceScheduleForEmail(services: AppointmentServiceScheduleEntry<Date>[], timeZone: string) {
  const summary = summarizeAppointmentServices(services);
  const items = services.map((service) => {
    const start = service.startTime;
    const end = start && new Date(start.getTime() + service.durationMinutes * 60_000);
    const hours = start && end
      ? `${formatServiceScheduleClock(start, timeZone)}–${formatServiceScheduleClock(end, timeZone)}`
      : "";
    return `<li style="margin: 6px 0;">${escapeHtml([
      service.name, service.professionalName, hours, `${service.durationMinutes} min`,
      service.priceCents === undefined ? "" : formatServiceSchedulePrice(service.priceCents),
    ].filter(Boolean).join(" · "))}</li>`;
  }).join("");
  return `<ul style="margin: 0; padding-left: 20px;">${items}</ul>
    ${summary.modeLabel ? `<p>${summary.modeLabel} · ${summary.totalServiceMinutes} min de serviços</p>` : ""}
    ${summary.totalPriceCents === null ? "" : `<p><strong>Total dos serviços:</strong> ${escapeHtml(formatServiceSchedulePrice(summary.totalPriceCents))}</p>`}`;
}

function renderReceiptEmailLink(url?: string) {
  return url ? `<p><a href="${escapeHtml(url)}">Consultar pedido ou marcação</a></p>` : "";
}

export function buildAppointmentRequestProposalEmail(params: AppointmentRequestProposalEmailParams) {
  const requested = formatAppointmentForEmail(params.requestedStartTime, params.locationTimeZone);
  const proposed = formatAppointmentForEmail(params.proposedStartTime, params.locationTimeZone);
  const expires = formatAppointmentForEmail(params.expiresAt, params.locationTimeZone);
  return {
    subject: `Proposta de novo horário - ${params.locationName}`,
    html: `
      <div style="font-family: Arial, sans-serif; max-width: 600px; margin: 0 auto; padding: 24px; border: 1px solid #eee; border-radius: 14px; color: #111;">
        <h2 style="color: #8f4965; margin-top: 0;">Proposta de novo horário</h2>
        <p>Olá <strong>${escapeHtml(params.customerName)}</strong>,</p>
        <p>A equipa de ${escapeHtml(params.locationName)} propôs outro horário para o seu pedido de marcação.</p>
        <div style="background-color: #f8f5f6; padding: 16px; border-radius: 10px; margin: 20px 0;">
          <p style="margin: 6px 0;"><strong>Horário pedido:</strong> ${escapeHtml(requested.date)}, às ${escapeHtml(requested.time)}</p>
          <p style="margin: 6px 0;"><strong>Novo horário:</strong> ${escapeHtml(proposed.date)}, às ${escapeHtml(proposed.time)}</p>
          <p style="margin: 14px 0 4px;"><strong>Serviços:</strong></p>
          ${renderServiceScheduleForEmail(params.services, params.locationTimeZone)}
        </div>
        <p style="text-align: center; margin-top: 24px;">
          <a href="${escapeHtml(params.responseUrl)}" style="background-color: #8f4965; color: white; padding: 12px 20px; text-decoration: none; border-radius: 7px; font-weight: bold; display: inline-block;">Consultar e responder</a>
        </p>
        ${renderReceiptEmailLink(params.receiptUrl)}
        <p style="font-size: 13px; color: #555; margin-top: 20px;">Pode aceitar ou recusar até ${escapeHtml(expires.date)}, às ${escapeHtml(expires.time)}. A marcação só fica confirmada depois de aceitar e de a disponibilidade ser novamente validada.</p>
      </div>
    `,
  };
}

export async function sendAppointmentRequestProposalEmail(
  params: AppointmentRequestProposalEmailParams,
): Promise<EmailDeliveryResult> {
  if (!resend) {
    console.warn("RESEND_API_KEY or RESEND_FROM_EMAIL not found; appointment request proposal email was skipped.");
    return { sent: false, providerMessageId: null, errorCode: "EMAIL_NOT_CONFIGURED" };
  }
  const content = buildAppointmentRequestProposalEmail(params);
  try {
    const response = await resend.emails.send({
      from: emailFrom,
      to: params.customerEmail,
      subject: content.subject,
      html: content.html,
    }, { idempotencyKey: params.idempotencyKey });
    if (response.error) {
      console.error("Resend error while sending appointment request proposal:", response.error.name);
      return { sent: false, providerMessageId: null, errorCode: "EMAIL_PROVIDER_REJECTED" };
    }
    return { sent: true, providerMessageId: response.data?.id || null, errorCode: null };
  } catch (error) {
    console.error("Error sending appointment request proposal:", error instanceof Error ? error.name : "UnknownError");
    return { sent: false, providerMessageId: null, errorCode: "EMAIL_NETWORK_ERROR" };
  }
}

export function buildAppointmentRequestLifecycleEmail(params: AppointmentRequestLifecycleEmailParams) {
  const requested = formatAppointmentForEmail(params.requestedStartTime, params.locationTimeZone);
  const proposed = params.proposedStartTime
    ? formatAppointmentForEmail(params.proposedStartTime, params.locationTimeZone)
    : null;
  const services = params.services.map((service) => `
    <li style="margin: 6px 0;">${escapeHtml(service.name)} — ${escapeHtml(service.professionalName)}</li>
  `).join("");
  const content = params.communicationType === "request_received"
    ? {
        subject: `Pedido de marcação recebido - ${params.locationName}`,
        heading: "Pedido recebido",
        message: "Recebemos o seu pedido de marcação. A marcação ainda não está confirmada e será analisada pela equipa.",
        detail: "Receberá nova informação quando o pedido for analisado.",
      }
    : params.communicationType === "request_refused"
      ? {
          subject: `Pedido de marcação não confirmado - ${params.locationName}`,
          heading: "Pedido não confirmado",
          message: "A equipa analisou o seu pedido, mas não foi possível confirmar esta marcação.",
          detail: params.refusalReason?.trim()
            ? `Informação do estabelecimento: ${params.refusalReason.trim()}`
            : "Pode contactar o estabelecimento para procurar outra opção.",
        }
      : {
          subject: `Proposta de horário expirada - ${params.locationName}`,
          heading: "Proposta expirada",
          message: "A proposta de alteração de horário terminou sem resposta e não foi criada qualquer marcação.",
          detail: "O pedido voltou a aguardar análise do estabelecimento.",
        };
  return {
    subject: content.subject,
    html: `
      <div style="font-family: Arial, sans-serif; max-width: 600px; margin: 0 auto; padding: 24px; border: 1px solid #eee; border-radius: 14px; color: #111;">
        <h2 style="color: #8f4965; margin-top: 0;">${escapeHtml(content.heading)}</h2>
        <p>Olá <strong>${escapeHtml(params.customerName)}</strong>,</p>
        <p>${escapeHtml(content.message)}</p>
        <div style="background-color: #f8f5f6; padding: 16px; border-radius: 10px; margin: 20px 0;">
          <p style="margin: 6px 0;"><strong>Horário pedido:</strong> ${escapeHtml(requested.date)}, às ${escapeHtml(requested.time)}</p>
          ${proposed ? `<p style="margin: 6px 0;"><strong>Horário proposto:</strong> ${escapeHtml(proposed.date)}, às ${escapeHtml(proposed.time)}</p>` : ""}
          <p style="margin: 14px 0 4px;"><strong>Serviços:</strong></p>
          <ul style="margin: 0; padding-left: 20px;">${services}</ul>
        </div>
        <p>${escapeHtml(content.detail)}</p>
        ${renderReceiptEmailLink(params.receiptUrl)}
        <p style="font-size: 12px; color: #666; margin-top: 20px;">Esta é uma comunicação operacional sobre o seu pedido de marcação.</p>
      </div>
    `,
  };
}

export async function sendAppointmentRequestLifecycleEmail(
  params: AppointmentRequestLifecycleEmailParams,
): Promise<EmailDeliveryResult> {
  if (!resend) {
    console.warn("RESEND_API_KEY or RESEND_FROM_EMAIL not found; appointment request lifecycle email was skipped.");
    return { sent: false, providerMessageId: null, errorCode: "EMAIL_NOT_CONFIGURED" };
  }
  const content = buildAppointmentRequestLifecycleEmail(params);
  try {
    const response = await resend.emails.send({
      from: emailFrom,
      to: params.customerEmail,
      subject: content.subject,
      html: content.html,
    }, { idempotencyKey: params.idempotencyKey });
    if (response.error) {
      console.error("Resend error while sending appointment request lifecycle email:", response.error.name);
      return { sent: false, providerMessageId: null, errorCode: "EMAIL_PROVIDER_REJECTED" };
    }
    return { sent: true, providerMessageId: response.data?.id || null, errorCode: null };
  } catch (error) {
    console.error("Error sending appointment request lifecycle email:", error instanceof Error ? error.name : "UnknownError");
    return { sent: false, providerMessageId: null, errorCode: "EMAIL_NETWORK_ERROR" };
  }
}

export function formatAppointmentForEmail(startTime: Date, timeZone = shopTimeZone) {
  return {
    date: startTime.toLocaleDateString("pt-PT", {
      timeZone,
      weekday: "long",
      year: "numeric",
      month: "long",
      day: "numeric",
    }),
    time: `${startTime.toLocaleTimeString("pt-PT", {
      timeZone,
      hour: "2-digit",
      minute: "2-digit",
    })}h`,
  };
}

export function formatRecurringPeriodicity(intervalWeeks: number) {
  return intervalWeeks === 1 ? "Semanal" : `A cada ${intervalWeeks} semanas`;
}

export function buildRecurringBookingEmail(
  params: SendRecurringConfirmationParams,
  copy: CommunicationsCopy = communicationsCopy,
) {
  const occurrences = [...params.occurrences].sort((left, right) => left.getTime() - right.getTime());
  if (occurrences.length < 2) throw new Error("A recurring confirmation requires at least two occurrences.");
  const first = formatAppointmentForEmail(occurrences[0], params.locationTimeZone);
  const periodicity = formatRecurringPeriodicity(params.intervalWeeks);
  const duration = `${params.durationMonths} ${params.durationMonths === 1 ? "mês" : "meses"}`;
  const occurrenceItems = occurrences.map((occurrence, index) => {
    const formatted = formatAppointmentForEmail(occurrence, params.locationTimeZone);
    return `<li style="margin: 6px 0;">${index + 1}. ${escapeHtml(formatted.date)} às ${escapeHtml(formatted.time)}</li>`;
  }).join("");
  return {
    subject: `Confirmação de marcações recorrentes - ${params.locationName}`,
    html: `
      <div style="font-family: Arial, sans-serif; max-width: 600px; margin: 0 auto; padding: 24px; border: 1px solid #eee; border-radius: 14px; color: #111;">
        <h2 style="color: #d4af37; text-align: center; margin-top: 0;">${escapeHtml(params.locationName)}</h2>
        <p>Olá <strong>${escapeHtml(params.customerName)}</strong>,</p>
        <p>A sua série de marcações foi confirmada com sucesso.</p>
        <div style="background-color: #f9f9f9; padding: 16px; border-radius: 10px; margin: 20px 0;">
          <p style="margin: 6px 0;"><strong>Cliente:</strong> ${escapeHtml(params.customerName)}</p>
          <p style="margin: 6px 0;"><strong>Localização:</strong> ${escapeHtml(params.locationName)}</p>
          <p style="margin: 6px 0;"><strong>Serviço:</strong> ${escapeHtml(params.serviceName)}</p>
          <p style="margin: 6px 0;"><strong>${escapeHtml(copy.professionalLabel)}:</strong> ${escapeHtml(params.barberName)}</p>
          <p style="margin: 6px 0;"><strong>Periodicidade:</strong> ${escapeHtml(periodicity)}</p>
          <p style="margin: 6px 0;"><strong>Duração configurada:</strong> ${escapeHtml(duration)}</p>
          <p style="margin: 6px 0;"><strong>Primeira marcação:</strong> ${escapeHtml(first.date)} às ${escapeHtml(first.time)}</p>
          <p style="margin: 6px 0;"><strong>Total:</strong> ${occurrences.length} marcações</p>
          <p style="margin: 6px 0;"><strong>Morada:</strong> ${escapeHtml(params.locationAddress)}</p>
        </div>
        <h3 style="margin-bottom: 8px;">Datas da série</h3>
        <ol style="padding-left: 22px;">${occurrenceItems}</ol>
        <p style="font-size: 0.92em; color: #555; margin-top: 20px;">${escapeHtml(copy.recurringSeriesManagementHelp)}</p>
      </div>
    `,
  };
}

export async function sendRecurringBookingConfirmation(
  params: SendRecurringConfirmationParams,
): Promise<EmailDeliveryResult> {
  if (!resend) {
    console.warn("RESEND_API_KEY or RESEND_FROM_EMAIL not found; recurring booking confirmation email was skipped.");
    return { sent: false, providerMessageId: null, errorCode: "EMAIL_NOT_CONFIGURED" };
  }
  const content = buildRecurringBookingEmail(params);
  try {
    const response = await resend.emails.send({
      from: emailFrom,
      to: params.customerEmail,
      ...(params.resendReceiptToken && { tags: [{ name: resendAppointmentReceiptTag, value: params.resendReceiptToken }] }),
      subject: content.subject,
      html: content.html,
    }, params.idempotencyKey ? { idempotencyKey: params.idempotencyKey } : undefined);
    if (response.error) {
      console.error("Resend error while sending recurring booking confirmation:", response.error.name);
      return { sent: false, providerMessageId: null, errorCode: "EMAIL_PROVIDER_REJECTED" };
    }
    if (!isProduction) console.log("Recurring booking confirmation email sent.");
    return { sent: true, providerMessageId: response.data?.id || null, errorCode: null };
  } catch (error) {
    console.error("Error sending recurring confirmation email:", error instanceof Error ? error.name : "UnknownError");
    return { sent: false, providerMessageId: null, errorCode: "EMAIL_NETWORK_ERROR" };
  }
}

function getPublicUrl() {
  return getPublicBaseUrl();
}

export function buildAppointmentManagementLinks(cancelToken: string) {
  const publicUrl = getPublicUrl();
  return {
    rescheduleUrl: `${publicUrl}/reschedule/${cancelToken}`,
    cancelUrl: `${publicUrl}/cancel/${cancelToken}`,
  };
}

export function buildAppointmentReminderEmail({
  customerName,
  barberName,
  serviceName,
  startTime,
  serviceSchedule,
  cancelToken,
  locationName = shopName,
  locationAddress = shopAddress,
  locationTimeZone = shopTimeZone,
}: Omit<SendReminderParams, "customerEmail" | "idempotencyKey">,
  copy: CommunicationsCopy = communicationsCopy,
) {
  const { date, time } = formatAppointmentForEmail(startTime, locationTimeZone);
  const { cancelUrl, rescheduleUrl } = buildAppointmentManagementLinks(cancelToken);
  return {
    subject: `Lembrete de marcação - ${locationName}`,
    html: `
      <div style="font-family: Arial, sans-serif; max-width: 600px; margin: 0 auto; padding: 24px; border: 1px solid #eee; border-radius: 14px; color: #111;">
        <h2 style="color: #d4af37; text-align: center; margin-top: 0;">${escapeHtml(locationName)}</h2>
        <p>Olá <strong>${escapeHtml(customerName)}</strong>,</p>
        <p>Lembramos que tem uma marcação amanhã.</p>
        <div style="background-color: #f9f9f9; padding: 16px; border-radius: 10px; margin: 20px 0;">
          <p style="margin: 6px 0;"><strong>Serviço:</strong> ${escapeHtml(serviceName)}</p>
          ${serviceSchedule?.length ? "" : `<p style="margin: 6px 0;"><strong>${escapeHtml(copy.professionalLabel)}:</strong> ${escapeHtml(barberName)}</p>`}
          <p style="margin: 6px 0;"><strong>Data:</strong> ${escapeHtml(date)}</p>
          ${serviceSchedule?.length ? renderServiceScheduleForEmail(serviceSchedule, locationTimeZone)
            : `<p style="margin: 6px 0;"><strong>Hora:</strong> ${escapeHtml(time)}</p>`}
          <p style="margin: 6px 0;"><strong>Morada:</strong> ${escapeHtml(locationAddress)}</p>
        </div>
        <p>Caso não consiga comparecer, pode reagendar ou cancelar a sua marcação.</p>
        <p style="text-align: center; margin-top: 20px;">
          <a href="${rescheduleUrl}" style="background-color: #d4af37; color: #111; padding: 10px 18px; text-decoration: none; border-radius: 6px; font-weight: bold; display: inline-block; margin: 4px;">Reagendar</a>
          <a href="${cancelUrl}" style="background-color: #ef4444; color: white; padding: 10px 18px; text-decoration: none; border-radius: 6px; font-weight: bold; display: inline-block; margin: 4px;">Cancelar</a>
        </p>
      </div>
    `,
  };
}

export async function sendAppointmentReminder(params: SendReminderParams): Promise<EmailDeliveryResult> {
  if (!resend) {
    console.warn("RESEND_API_KEY or RESEND_FROM_EMAIL not found; appointment reminder email was skipped.");
    return { sent: false, providerMessageId: null, errorCode: "EMAIL_NOT_CONFIGURED" };
  }
  const content = buildAppointmentReminderEmail(params);
  try {
    const response = await resend.emails.send({
      from: emailFrom,
      to: params.customerEmail,
      ...(params.resendReceiptToken && { tags: [{ name: resendAppointmentReceiptTag, value: params.resendReceiptToken }] }),
      subject: content.subject,
      html: content.html,
    }, params.idempotencyKey ? { idempotencyKey: params.idempotencyKey } : undefined);
    if (response.error) {
      console.error("Resend error while sending appointment reminder:", response.error.name);
      return { sent: false, providerMessageId: null, errorCode: "EMAIL_PROVIDER_REJECTED" };
    }
    if (!isProduction) console.log("Appointment reminder email sent.");
    return { sent: true, providerMessageId: response.data?.id || null, errorCode: null };
  } catch (error) {
    console.error("Error sending appointment reminder email:", error instanceof Error ? error.name : "UnknownError");
    return { sent: false, providerMessageId: null, errorCode: "EMAIL_NETWORK_ERROR" };
  }
}

export function buildGoogleCalendarUrl({
  locationName,
  locationAddress,
  serviceName,
  barberName,
  startTime,
  durationMinutes,
}: {
  locationName: string;
  locationAddress: string;
  serviceName: string;
  barberName: string;
  startTime: Date;
  durationMinutes: number;
}) {
  const endTime = new Date(startTime.getTime() + durationMinutes * 60000);
  const calendarParams = new URLSearchParams({
    action: "TEMPLATE",
    text: `${locationName} - ${serviceName}`,
    dates: `${toCalendarDate(startTime)}/${toCalendarDate(endTime)}`,
    details: `${serviceName} com ${barberName}`,
    location: locationAddress,
  });
  return `https://calendar.google.com/calendar/render?${calendarParams.toString()}`;
}

export function buildBookingConfirmationEmail({
  receiptUrl,
  customerName,
  barberName,
  serviceName,
  startTime,
  serviceSchedule,
  cancelToken,
  durationMinutes = 30,
  locationName = shopName,
  locationAddress = shopAddress,
  locationTimeZone = shopTimeZone,
}: Omit<SendConfirmationParams, "customerEmail" | "idempotencyKey">,
  copy: CommunicationsCopy = communicationsCopy,
) {
  const { date: dateStr, time: timeStr } = formatAppointmentForEmail(startTime, locationTimeZone);
  const { cancelUrl, rescheduleUrl } = buildAppointmentManagementLinks(cancelToken);
  const googleCalendarUrl = serviceSchedule?.length ? null : buildGoogleCalendarUrl({
    locationName, locationAddress, serviceName, barberName, startTime, durationMinutes,
  });

  return {
    subject: `Confirmação de marcação - ${locationName}`,
    html: `
      <div style="font-family: Arial, sans-serif; max-width: 600px; margin: 0 auto; padding: 24px; border: 1px solid #eee; border-radius: 14px; color: #111;">
        <h2 style="color: #d4af37; text-align: center; margin-top: 0;">${escapeHtml(locationName)}</h2>
        <p>Olá <strong>${escapeHtml(customerName)}</strong>,</p>
        <p>A sua marcação foi confirmada com sucesso.</p>
        ${renderReceiptEmailLink(receiptUrl)}
        <div style="background-color: #f9f9f9; padding: 16px; border-radius: 10px; margin: 20px 0;">
          ${serviceSchedule?.length ? "" : `<p style="margin: 6px 0;"><strong>${escapeHtml(copy.professionalLabel)}:</strong> ${escapeHtml(barberName)}</p>`}
          <p style="margin: 6px 0;"><strong>Serviço:</strong> ${escapeHtml(serviceName)}</p>
          <p style="margin: 6px 0;"><strong>Data:</strong> ${escapeHtml(dateStr)}</p>
          ${serviceSchedule?.length ? renderServiceScheduleForEmail(serviceSchedule, locationTimeZone)
            : `<p style="margin: 6px 0;"><strong>Hora:</strong> ${escapeHtml(timeStr)}</p>`}
          <p style="margin: 6px 0;"><strong>Morada:</strong> ${escapeHtml(locationAddress)}</p>
        </div>
        <p style="font-size: 0.92em; color: #555;">
          Caso não consiga comparecer, pode reagendar ou cancelar a sua marcação através dos links abaixo.
        </p>
        <p style="text-align: center; margin-top: 20px;">
          ${googleCalendarUrl ? `<a href="${googleCalendarUrl}" style="background-color: #111; color: white; padding: 10px 18px; text-decoration: none; border-radius: 6px; font-weight: bold; display: inline-block; margin: 4px;">Adicionar ao Google Calendar</a>` : ""}
          <a href="${rescheduleUrl}" style="background-color: #d4af37; color: #111; padding: 10px 18px; text-decoration: none; border-radius: 6px; font-weight: bold; display: inline-block; margin: 4px;">Reagendar</a>
          <a href="${cancelUrl}" style="background-color: #ef4444; color: white; padding: 10px 18px; text-decoration: none; border-radius: 6px; font-weight: bold; display: inline-block; margin: 4px;">Cancelar</a>
        </p>
      </div>
    `,
  };
}

export async function sendBookingConfirmation(params: SendConfirmationParams): Promise<EmailDeliveryResult> {
  if (!resend) {
    console.warn("RESEND_API_KEY or RESEND_FROM_EMAIL not found; booking confirmation email was skipped.");
    return { sent: false, providerMessageId: null, errorCode: "EMAIL_NOT_CONFIGURED" };
  }

  const content = buildBookingConfirmationEmail(params);

  try {
    const response = await resend.emails.send({
      from: emailFrom,
      to: params.customerEmail,
      ...(params.resendReceiptToken && { tags: [{ name: resendAppointmentReceiptTag, value: params.resendReceiptToken }] }),
      subject: content.subject,
      html: content.html,
    }, params.idempotencyKey ? { idempotencyKey: params.idempotencyKey } : undefined);

    if (response.error) {
      console.error("Resend error while sending booking confirmation:", response.error.name);
      return { sent: false, providerMessageId: null, errorCode: "EMAIL_PROVIDER_REJECTED" };
    }

    if (!isProduction) {
      console.log("Booking confirmation email sent.");
    }

    return { sent: true, providerMessageId: response.data?.id || null, errorCode: null };
  } catch (error) {
    console.error("Error sending confirmation email:", error instanceof Error ? error.name : "UnknownError");
    return { sent: false, providerMessageId: null, errorCode: "EMAIL_NETWORK_ERROR" };
  }
}

export function buildBookingRescheduledEmail({
  customerName,
  barberName,
  serviceName,
  startTime,
  serviceSchedule,
  cancelToken,
  durationMinutes = 30,
  locationName = shopName,
  locationAddress = shopAddress,
  locationTimeZone = shopTimeZone,
}: Omit<SendRescheduleParams, "customerEmail" | "idempotencyKey">,
  copy: CommunicationsCopy = communicationsCopy,
) {
  const { date: dateStr, time: timeStr } = formatAppointmentForEmail(startTime, locationTimeZone);
  const { cancelUrl, rescheduleUrl } = buildAppointmentManagementLinks(cancelToken);
  const googleCalendarUrl = serviceSchedule?.length ? null : buildGoogleCalendarUrl({
    locationName, locationAddress, serviceName, barberName, startTime, durationMinutes,
  });

  return {
    subject: `Marcação reagendada - ${locationName}`,
    html: `
      <div style="font-family: Arial, sans-serif; max-width: 600px; margin: 0 auto; padding: 24px; border: 1px solid #eee; border-radius: 14px; color: #111;">
        <h2 style="color: #d4af37; text-align: center; margin-top: 0;">${escapeHtml(locationName)}</h2>
        <p>Olá <strong>${escapeHtml(customerName)}</strong>,</p>
        <p>A sua marcação foi reagendada com sucesso.</p>
        <div style="background-color: #f9f9f9; padding: 16px; border-radius: 10px; margin: 20px 0;">
          ${serviceSchedule?.length ? "" : `<p style="margin: 6px 0;"><strong>${escapeHtml(copy.professionalLabel)}:</strong> ${escapeHtml(barberName)}</p>`}
          <p style="margin: 6px 0;"><strong>Serviço:</strong> ${escapeHtml(serviceName)}</p>
          <p style="margin: 6px 0;"><strong>Nova data:</strong> ${escapeHtml(dateStr)}</p>
          ${serviceSchedule?.length ? renderServiceScheduleForEmail(serviceSchedule, locationTimeZone)
            : `<p style="margin: 6px 0;"><strong>Nova hora:</strong> ${escapeHtml(timeStr)}</p>`}
          <p style="margin: 6px 0;"><strong>Morada:</strong> ${escapeHtml(locationAddress)}</p>
        </div>
        <p style="font-size: 0.92em; color: #555;">Caso não consiga comparecer, pode voltar a reagendar ou cancelar a sua marcação.</p>
        <p style="text-align: center; margin-top: 20px;">
          ${googleCalendarUrl ? `<a href="${googleCalendarUrl}" style="background-color: #111; color: white; padding: 10px 18px; text-decoration: none; border-radius: 6px; font-weight: bold; display: inline-block; margin: 4px;">Adicionar ao Google Calendar</a>` : ""}
          <a href="${rescheduleUrl}" style="background-color: #d4af37; color: #111; padding: 10px 18px; text-decoration: none; border-radius: 6px; font-weight: bold; display: inline-block; margin: 4px;">Reagendar</a>
          <a href="${cancelUrl}" style="background-color: #ef4444; color: white; padding: 10px 18px; text-decoration: none; border-radius: 6px; font-weight: bold; display: inline-block; margin: 4px;">Cancelar</a>
        </p>
      </div>
    `,
  };
}

export async function sendBookingRescheduled(params: SendRescheduleParams): Promise<EmailDeliveryResult> {
  if (!resend) {
    console.warn("RESEND_API_KEY or RESEND_FROM_EMAIL not found; reschedule email was skipped.");
    return { sent: false, providerMessageId: null, errorCode: "EMAIL_NOT_CONFIGURED" };
  }

  const content = buildBookingRescheduledEmail(params);

  try {
    const response = await resend.emails.send({
      from: emailFrom,
      to: params.customerEmail,
      ...(params.resendReceiptToken && { tags: [{ name: resendAppointmentReceiptTag, value: params.resendReceiptToken }] }),
      subject: content.subject,
      html: content.html,
    }, params.idempotencyKey ? { idempotencyKey: params.idempotencyKey } : undefined);

    if (response.error) {
      console.error("Resend error while sending reschedule notification:", response.error.name);
      return { sent: false, providerMessageId: null, errorCode: "EMAIL_PROVIDER_REJECTED" };
    }

    if (!isProduction) console.log("Reschedule email sent.");
    return { sent: true, providerMessageId: response.data?.id || null, errorCode: null };
  } catch (error) {
    console.error("Error sending reschedule email:", error instanceof Error ? error.name : "UnknownError");
    return { sent: false, providerMessageId: null, errorCode: "EMAIL_NETWORK_ERROR" };
  }
}

export function buildBookingUpdatedEmail({
  customerName,
  barberName,
  serviceName,
  startTime,
  serviceSchedule,
  cancelToken,
  durationMinutes = 30,
  locationName = shopName,
  locationAddress = shopAddress,
  locationTimeZone = shopTimeZone,
}: Omit<SendUpdatedParams, "customerEmail" | "idempotencyKey">,
  copy: CommunicationsCopy = communicationsCopy,
) {
  const { date: dateStr, time: timeStr } = formatAppointmentForEmail(startTime, locationTimeZone);
  const { cancelUrl, rescheduleUrl } = buildAppointmentManagementLinks(cancelToken);
  const googleCalendarUrl = serviceSchedule?.length ? null : buildGoogleCalendarUrl({
    locationName, locationAddress, serviceName, barberName, startTime, durationMinutes,
  });
  return {
    subject: `Marcação atualizada - ${locationName}`,
    html: `
      <div style="font-family: Arial, sans-serif; max-width: 600px; margin: 0 auto; padding: 24px; border: 1px solid #eee; border-radius: 14px; color: #111;">
        <h2 style="color: #d4af37; text-align: center; margin-top: 0;">${escapeHtml(locationName)}</h2>
        <p>Olá <strong>${escapeHtml(customerName)}</strong>,</p>
        <p>A sua marcação foi atualizada.</p>
        <div style="background-color: #f9f9f9; padding: 16px; border-radius: 10px; margin: 20px 0;">
          <p style="margin: 6px 0;"><strong>Serviço:</strong> ${escapeHtml(serviceName)}</p>
          ${serviceSchedule?.length ? "" : `<p style="margin: 6px 0;"><strong>${escapeHtml(copy.professionalLabel)}:</strong> ${escapeHtml(barberName)}</p>`}
          <p style="margin: 6px 0;"><strong>Data:</strong> ${escapeHtml(dateStr)}</p>
          ${serviceSchedule?.length ? renderServiceScheduleForEmail(serviceSchedule, locationTimeZone)
            : `<p style="margin: 6px 0;"><strong>Hora:</strong> ${escapeHtml(timeStr)}</p>`}
          <p style="margin: 6px 0;"><strong>Localização:</strong> ${escapeHtml(locationName)}</p>
          <p style="margin: 6px 0;"><strong>Morada:</strong> ${escapeHtml(locationAddress)}</p>
        </div>
        <p style="font-size: 0.92em; color: #555;">Caso não consiga comparecer, pode reagendar ou cancelar a sua marcação.</p>
        <p style="text-align: center; margin-top: 20px;">
          ${googleCalendarUrl ? `<a href="${googleCalendarUrl}" style="background-color: #111; color: white; padding: 10px 18px; text-decoration: none; border-radius: 6px; font-weight: bold; display: inline-block; margin: 4px;">Adicionar ao Google Calendar</a>` : ""}
          <a href="${rescheduleUrl}" style="background-color: #d4af37; color: #111; padding: 10px 18px; text-decoration: none; border-radius: 6px; font-weight: bold; display: inline-block; margin: 4px;">Reagendar</a>
          <a href="${cancelUrl}" style="background-color: #ef4444; color: white; padding: 10px 18px; text-decoration: none; border-radius: 6px; font-weight: bold; display: inline-block; margin: 4px;">Cancelar</a>
        </p>
      </div>
    `,
  };
}

export async function sendBookingUpdated(params: SendUpdatedParams): Promise<EmailDeliveryResult> {
  if (!resend) {
    console.warn("RESEND_API_KEY or RESEND_FROM_EMAIL not found; appointment update email was skipped.");
    return { sent: false, providerMessageId: null, errorCode: "EMAIL_NOT_CONFIGURED" };
  }
  const content = buildBookingUpdatedEmail(params);
  try {
    const response = await resend.emails.send({
      from: emailFrom,
      to: params.customerEmail,
      ...(params.resendReceiptToken && { tags: [{ name: resendAppointmentReceiptTag, value: params.resendReceiptToken }] }),
      subject: content.subject,
      html: content.html,
    }, params.idempotencyKey ? { idempotencyKey: params.idempotencyKey } : undefined);
    if (response.error) {
      console.error("Resend error while sending appointment update:", response.error.name);
      return { sent: false, providerMessageId: null, errorCode: "EMAIL_PROVIDER_REJECTED" };
    }
    if (!isProduction) console.log("Appointment update email sent.");
    return { sent: true, providerMessageId: response.data?.id || null, errorCode: null };
  } catch (error) {
    console.error("Error sending appointment update email:", error instanceof Error ? error.name : "UnknownError");
    return { sent: false, providerMessageId: null, errorCode: "EMAIL_NETWORK_ERROR" };
  }
}

export function buildBookingCancellationEmail({
  customerName,
  startTime,
  serviceSchedule,
  lateCancellation = false,
  includeLateCancellationNotice = true,
  cancellationPolicyHours = 4,
  locationName = shopName,
  locationTimeZone = shopTimeZone,
}: Omit<SendCancellationParams, "customerEmail" | "idempotencyKey">) {
  const { date: dateStr, time: timeStr } = formatAppointmentForEmail(startTime, locationTimeZone);

  return {
    subject: `Cancelamento de marcação - ${locationName}`,
    html: `
      <div style="font-family: Arial, sans-serif; max-width: 600px; margin: 0 auto; padding: 24px; border: 1px solid #eee; border-radius: 14px; color: #111;">
        <h2 style="color: #d4af37; text-align: center; margin-top: 0;">${escapeHtml(locationName)}</h2>
        <p>Olá <strong>${escapeHtml(customerName)}</strong>,</p>
        <p>A sua marcação foi cancelada com sucesso.</p>
        <div style="background-color: #f9f9f9; padding: 16px; border-radius: 10px; margin: 20px 0;">
          <p style="margin: 6px 0;"><strong>Data:</strong> ${escapeHtml(dateStr)}</p>
          ${serviceSchedule?.length ? renderServiceScheduleForEmail(serviceSchedule, locationTimeZone)
            : `<p style="margin: 6px 0;"><strong>Hora:</strong> ${escapeHtml(timeStr)}</p>`}
        </div>
        ${
          includeLateCancellationNotice && lateCancellation
            ? `<p style="font-size: 0.92em; color: #b45309;">Este cancelamento foi registado como tardio por estar a menos de ${cancellationPolicyHours} horas da marcação.</p>`
            : ""
        }
        <p>Se quiser voltar a marcar, estamos disponíveis para agendar uma nova data quando quiser.</p>
        <p>Obrigado,<br />${escapeHtml(locationName)}</p>
      </div>
    `,
  };
}

export async function sendBookingCancellationConfirmation(
  params: SendCancellationParams,
): Promise<EmailDeliveryResult> {
  if (!resend) {
    console.warn("RESEND_API_KEY or RESEND_FROM_EMAIL not found; booking cancellation email was skipped.");
    return { sent: false, providerMessageId: null, errorCode: "EMAIL_NOT_CONFIGURED" };
  }

  const content = buildBookingCancellationEmail(params);

  try {
    const response = await resend.emails.send({
      from: emailFrom,
      to: params.customerEmail,
      ...(params.resendReceiptToken && { tags: [{ name: resendAppointmentReceiptTag, value: params.resendReceiptToken }] }),
      subject: content.subject,
      html: content.html,
    }, params.idempotencyKey ? { idempotencyKey: params.idempotencyKey } : undefined);

    if (response.error) {
      console.error("Resend error while sending booking cancellation:", response.error.name);
      return { sent: false, providerMessageId: null, errorCode: "EMAIL_PROVIDER_REJECTED" };
    }

    if (!isProduction) {
      console.log("Booking cancellation email sent.");
    }

    return { sent: true, providerMessageId: response.data?.id || null, errorCode: null };
  } catch (error) {
    console.error("Error sending cancellation email:", error instanceof Error ? error.name : "UnknownError");
    return { sent: false, providerMessageId: null, errorCode: "EMAIL_NETWORK_ERROR" };
  }
}
