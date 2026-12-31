import assert from "node:assert/strict";
import test from "node:test";
import { resolveEffectiveAccess, type AccessScope } from "@shared/auth";
import type { CanonicalAuthContext } from "../../server/auth-runtime";
import {
  getCanonicalAccessibleLocationIds,
  hasAnyCanonicalAccessAtLocation,
  hasCanonicalCapability,
  hasCanonicalOwnCapability,
  hasCanonicalOwnOrTeamCapability,
  redactTeamAgendaAppointment,
  toConsultationAppointment,
  toConsultationAppointmentRequest,
  toConsultationProfessional,
  toOperationalAppointment,
  toAdminOperationalAppointment,
  toOperationalProfessional,
} from "../../server/auth-authorization";
import { canUseRuntimeCapability } from "../../client/src/lib/auth-capabilities";

const locationA = 10;
const locationB = 20;
const professionalA = 101;
const professionalB = 202;

test("agenda and mutation responses preserve the edit revision without widening the public projection", () => {
  const row = {
    id: 8, barberId: professionalA, editRevision: 37, notificationRevision: 2, rescheduleRevision: 5,
    seriesId: "series-qa", servicePriceCentsSnapshot: 1250,
    cancelToken: "omitted", internalCosts: [{ unitCostCentsSnapshot: 123 }], commissionPercentSnapshot: 3500,
  };
  const publicView = toOperationalAppointment(row);
  const adminView = toAdminOperationalAppointment(row);
  assert.equal("editRevision" in publicView, false);
  assert.deepEqual(adminView, { ...publicView, editRevision: 37 });
  assert.equal(adminView.servicePriceCentsSnapshot, 1250);
  assert.equal(adminView.seriesId, row.seriesId);
  assert.equal(adminView.notificationRevision, 2);
  assert.equal(adminView.rescheduleRevision, 5);
  for (const field of ["cancelToken", "internalCosts", "commissionPercentSnapshot"]) {
    assert.equal(field in adminView, false);
  }
});

test("operational DTOs expose booking data but fail closed for financial and credential fields", () => {
  const appointment = toOperationalAppointment({
    id: 1,
    locationId: locationA,
    barberId: professionalA,
    serviceId: 4,
    startTime: "2036-01-01T10:00:00.000Z",
    customerName: "Cliente QA",
    customerEmail: "qa@example.test",
    customerPhone: "910000000",
    servicePriceCentsSnapshot: 3500,
    compensationModelSnapshot: "commission",
    commissionPercentSnapshot: 5000,
    cancelToken: "secret-token",
    internalCosts: [{ unitCostCentsSnapshot: 900 }],
    extras: [{ extraDefinitionId: 2, nameSnapshot: "Extra", amountCentsSnapshot: 300, quantity: 1 }],
  });
  assert.equal(appointment.customerPhone, "910000000");
  assert.equal(appointment.servicePriceCentsSnapshot, 3500);
  assert.equal("internalCosts" in appointment, false);
  assert.equal("cancelToken" in appointment, false);
  assert.equal("compensationModelSnapshot" in appointment, false);

  const team = toOperationalProfessional({
    id: professionalA,
    name: "Profissional QA",
    email: "private@example.test",
    userId: 12,
    compensationModel: "commission",
  });
  assert.equal("email" in team, false);
  assert.equal("userId" in team, false);
  assert.equal("compensationModel" in team, false);
});

test("consultation request DTO omits customer contacts and secure proposal material", () => {
  const request = toConsultationAppointmentRequest({
    id: 9,
    locationId: locationA,
    status: "proposed",
    customerName: "Cliente QA",
    customerEmail: "private@example.test",
    customerPhone: "910000000",
    responseToken: "plaintext-secret",
    activeProposal: {
      id: 4,
      proposedStartTime: "2036-01-01T11:00:00.000Z",
      status: "pending",
      responseTokenHash: "hash",
      communication: { emailStatus: "sent", emailSentAt: "2036-01-01T09:00:00.000Z", emailErrorCode: "private" },
    },
  });
  assert.equal("customerEmail" in request, false);
  assert.equal("customerPhone" in request, false);
  assert.equal("responseToken" in request, false);
  assert.deepEqual(request.activeProposal?.communication, {
    emailStatus: "sent",
    emailSentAt: "2036-01-01T09:00:00.000Z",
  });
});

test("consultation distinguishes a lapsed proposal from an expired hold and sees the approved slot after a move", () => {
  const pending = toConsultationAppointmentRequest({
    status: "pending", latestProposalStatus: "expired", holdExpiresAt: "2030-01-02T12:00:00Z",
  });
  assert.equal(pending.status, "pending");
  assert.equal(pending.latestProposalStatus, "expired");
  assert.equal(pending.holdExpiresAt, "2030-01-02T12:00:00Z");
  const approved = toConsultationAppointmentRequest({
    status: "approved", appointmentId: 15, requestedStartTime: "2030-01-03T09:00:00Z",
    finalStartTime: "2030-01-03T13:00:00Z", finalEndTime: "2030-01-03T13:30:00Z",
    finalProfessionals: "Ana QA", customerPhone: "910000000", customerEmail: "private@example.test",
  });
  assert.equal(approved.requestedStartTime, "2030-01-03T09:00:00Z");
  assert.equal(approved.finalStartTime, "2030-01-03T13:00:00Z");
  assert.equal(approved.finalEndTime, "2030-01-03T13:30:00Z");
  assert.equal(approved.finalProfessionals, "Ana QA");
  assert.equal("customerEmail" in approved, false);
  assert.equal("customerPhone" in approved, false);
});

function context(
  scopes: AccessScope[],
  professionalId: number | null,
  overrides: Partial<CanonicalAuthContext> = {},
): CanonicalAuthContext {
  return {
    user: {
      id: 1,
      email: "professional-a@example.test",
      displayName: "Professional A",
      isActive: true,
    },
    username: null,
    status: "active",
    authVersion: 1,
    lastLoginAt: null,
    legacyAdminId: null,
    professionalId,
    access: resolveEffectiveAccess(scopes),
    isGlobalAdministrator: false,
    hasProfessionalAccessPreset: scopes.some((scope) => scope.preset === "professional"),
    hasConsultationAccessPreset: scopes.some((scope) => scope.preset === "consultation"),
    consultationLocationIds: scopes.flatMap((scope) => (
      scope.kind === "location" && scope.preset === "consultation" ? [scope.locationId] : []
    )),
    ...overrides,
  };
}

const professional = context([
  { kind: "location", locationId: locationA, preset: "professional" },
], professionalA);

test("professional preset grants team agenda and manual creation at its location", () => {
  assert.equal(hasCanonicalCapability(professional, "agenda.view_team", locationA), true);
  assert.equal(hasCanonicalCapability(professional, "appointments.create_manual", locationA), true);
  assert.equal(
    hasCanonicalOwnOrTeamCapability(professional, {
      ownCapability: "appointments.manage_own",
      teamCapability: "appointments.manage_team",
      ownerProfessionalId: professionalB,
      locationId: locationA,
    }),
    false,
    "creating for B must not grant later management of B",
  );
});
function ownOrTeamDecision(
  ownCapability: "appointments.manage_own" | "appointments.change_status_own" | "customers.notes_own",
  teamCapability: "appointments.manage_team" | "appointments.change_status_team" | "customers.notes_team",
  ownerProfessionalId = professionalB,
) {
  return hasCanonicalOwnOrTeamCapability(professional, {
    ownCapability,
    teamCapability,
    ownerProfessionalId,
    locationId: locationA,
  }) ? 200 : 403;
}

test("IDOR: professional A cannot edit professional B appointment", () => {
  assert.equal(ownOrTeamDecision("appointments.manage_own", "appointments.manage_team"), 403);
});

test("IDOR: professional A cannot cancel professional B appointment", () => {
  assert.equal(ownOrTeamDecision("appointments.manage_own", "appointments.manage_team"), 403);
});

test("IDOR: professional A cannot change professional B appointment status", () => {
  assert.equal(ownOrTeamDecision(
    "appointments.change_status_own",
    "appointments.change_status_team",
  ), 403);
});

test("IDOR: professional A cannot read or mutate professional B customer notes", () => {
  assert.equal(ownOrTeamDecision("customers.notes_own", "customers.notes_team"), 403);
});

test("IDOR: professional A cannot read professional B finance", () => {
  assert.equal(
    hasCanonicalOwnCapability(professional, "finance.view_own", professionalB, locationA)
      ? 200
      : 403,
    403,
  );
});

test("IDOR: professional A cannot export professional B or global data", () => {
  assert.equal(
    hasCanonicalOwnCapability(professional, "reports.export_own", professionalB, locationA)
      ? 200
      : 403,
    403,
  );
  assert.equal(
    hasCanonicalCapability(professional, "reports.export_team", locationA) ? 200 : 403,
    403,
  );
});

test("professional A may create a manual appointment for B but cannot later manage it", () => {
  assert.equal(
    hasCanonicalCapability(professional, "appointments.create_manual", locationA),
    true,
  );
  assert.equal(ownOrTeamDecision("appointments.manage_own", "appointments.manage_team"), 403);
});

test("professional own operations remain authorized while block time stays separate", () => {
  assert.equal(hasCanonicalOwnCapability(
    professional,
    "appointments.manage_own",
    professionalA,
    locationA,
  ), true);
  assert.equal(hasCanonicalOwnCapability(
    professional,
    "appointments.change_status_own",
    professionalA,
    locationA,
  ), true);
  assert.equal(hasCanonicalOwnCapability(
    professional,
    "customers.notes_own",
    professionalA,
    locationA,
  ), true);
  assert.equal(hasCanonicalCapability(professional, "appointments.block_time", locationA), false);
});

test("customer history and customer notes remain independent grants", () => {
  const historyOnly = context([{
    kind: "location",
    locationId: locationA,
    capabilities: ["customers.view_own"],
  }], professionalA);
  assert.equal(hasCanonicalOwnCapability(
    historyOnly,
    "customers.view_own",
    professionalA,
    locationA,
  ), true);
  assert.equal(hasCanonicalOwnCapability(
    historyOnly,
    "customers.notes_own",
    professionalA,
    locationA,
  ), false);
});

test("team appointment management does not imply access to private customer data", () => {
  const managerWithoutCustomerAccess = context([{
    kind: "location",
    locationId: locationA,
    capabilities: ["agenda.view_team", "appointments.manage_team"],
  }], null);
  assert.equal(hasCanonicalOwnOrTeamCapability(managerWithoutCustomerAccess, {
    ownCapability: "appointments.manage_own",
    teamCapability: "appointments.manage_team",
    ownerProfessionalId: professionalB,
    locationId: locationA,
  }), true);
  assert.equal(hasCanonicalCapability(
    managerWithoutCustomerAccess,
    "customers.view_team",
    locationA,
  ), false);
});

test("location scope fails closed for an arbitrary second location", () => {
  assert.equal(hasAnyCanonicalAccessAtLocation(professional, locationA), true);
  assert.equal(hasAnyCanonicalAccessAtLocation(professional, locationB), false);
  assert.equal(hasCanonicalCapability(professional, "agenda.view_team", locationB), false);
  assert.deepEqual(Array.from(getCanonicalAccessibleLocationIds(professional) ?? []), [locationA]);
});

test("professionalId by itself grants no operational access", () => {
  const linkedOnly = context([], professionalA);
  assert.equal(hasCanonicalCapability(linkedOnly, "agenda.view_own", locationA), false);
  assert.equal(hasCanonicalOwnCapability(
    linkedOnly,
    "appointments.manage_own",
    professionalA,
    locationA,
  ), false);
});

test("Bruno can be administrator and professional through one canonical identity", () => {
  const bruno = context(
    [{ kind: "global", preset: "administrator" }],
    professionalA,
    { isGlobalAdministrator: true },
  );
  assert.equal(hasCanonicalCapability(bruno, "users.manage"), true);
  assert.equal(hasCanonicalCapability(bruno, "appointments.manage_team", locationB), true);
  assert.equal(hasCanonicalCapability(bruno, "finance.view_team", locationB), true);
  assert.equal(getCanonicalAccessibleLocationIds(bruno), null);
});

test("Bruno with only the professional preset receives only operational capabilities", () => {
  const brunoProfessionalOnly = context([
    { kind: "location", locationId: locationA, preset: "professional" },
  ], professionalA, {
    user: {
      id: 88,
      email: "bs881366@gmail.com",
      displayName: "Bruno Santos",
      isActive: true,
    },
  });
  assert.equal(hasCanonicalCapability(
    brunoProfessionalOnly,
    "appointments.create_manual",
    locationA,
  ), true);
  assert.equal(hasCanonicalCapability(brunoProfessionalOnly, "users.manage"), false);
  assert.equal(hasCanonicalCapability(
    brunoProfessionalOnly,
    "appointments.manage_team",
    locationA,
  ), false);
  assert.equal(hasCanonicalCapability(
    brunoProfessionalOnly,
    "finance.view_team",
    locationA,
  ), false);
});

test("the Professional preset cannot access any P4B management surface", () => {
  for (const capability of [
    "customers.block",
    "team.view",
    "team.manage_global",
    "team.assign_location",
    "catalog.manage_global",
    "catalog.manage_location",
    "hours.manage_own",
    "hours.manage_team",
    "hours.manage_establishment",
    "extras.manage",
    "finance.view_team",
    "finance.manage_expenses",
    "finance.manage_compensation",
    "reports.export_team",
    "locations.manage",
    "users.manage",
    "access.manage",
    "settings.manage",
    "audit.view",
    "system.diagnostics",
  ] as const) {
    assert.equal(
      hasCanonicalCapability(professional, capability, locationA),
      false,
      capability,
    );
  }
});

test("location-scoped management grants are isolated between locations", () => {
  const locationManager = context([{
    kind: "location",
    locationId: locationA,
    capabilities: [
      "customers.block",
      "team.assign_location",
      "catalog.manage_location",
      "hours.manage_team",
      "hours.manage_establishment",
      "extras.manage",
      "finance.manage_expenses",
      "finance.manage_compensation",
      "reports.export_team",
      "audit.view",
    ],
  }], null);

  for (const capability of [
    "customers.block",
    "team.assign_location",
    "catalog.manage_location",
    "hours.manage_team",
    "hours.manage_establishment",
    "extras.manage",
    "finance.manage_expenses",
    "finance.manage_compensation",
    "reports.export_team",
    "audit.view",
  ] as const) {
    assert.equal(hasCanonicalCapability(locationManager, capability, locationA), true, capability);
    assert.equal(hasCanonicalCapability(locationManager, capability, locationB), false, capability);
  }
});

test("global professional identity and local compensation grants remain independent", () => {
  const identityOnly = context([{
    kind: "global",
    capabilities: ["team.manage_global"],
  }], null);
  const compensationOnly = context([{
    kind: "location",
    locationId: locationA,
    capabilities: ["finance.manage_compensation"],
  }], null);

  assert.equal(hasCanonicalCapability(identityOnly, "team.manage_global"), true);
  assert.equal(hasCanonicalCapability(identityOnly, "finance.manage_compensation", locationA), false);
  assert.equal(hasCanonicalCapability(compensationOnly, "finance.manage_compensation", locationA), true);
  assert.equal(hasCanonicalCapability(compensationOnly, "finance.manage_compensation", locationB), false);
  assert.equal(hasCanonicalCapability(compensationOnly, "team.manage_global"), false);
});

test("team agenda redaction excludes private customer and commercial fields", () => {
  const redacted = redactTeamAgendaAppointment({
    id: 77,
    customerName: "Visible operational name",
    customerEmail: "private@example.test",
    customerPhone: "+351910000000",
    cancelToken: "secret-token",
    paymentMethod: "cash",
    depositRequired: true,
    depositReason: "private-risk-data",
    createdAt: new Date(),
    extras: [{ nameSnapshot: "Private commercial detail" }],
    startTime: new Date("2026-10-09T09:00:00Z"),
    barberId: professionalB,
    serviceId: 1,
  });
  assert.equal(redacted.customerName, "Visible operational name");
  assert.equal(redacted.customerEmail, null);
  assert.equal(redacted.customerPhone, "");
  assert.equal(redacted.cancelToken, "");
  assert.equal(redacted.paymentMethod, "pending");
  assert.equal(redacted.depositRequired, false);
  assert.equal(redacted.depositReason, null);
  assert.equal(redacted.createdAt, null);
  assert.equal(redacted.extras, undefined);
  assert.equal(redacted.canManage, false);
});

test("consultation appointment DTO is an allowlist without customer contact or financial internals", () => {
  const dto = toConsultationAppointment({
    id: 7,
    locationId: locationA,
    barberId: professionalA,
    serviceId: 3,
    startTime: new Date("2030-01-02T10:00:00Z"),
    customerName: "Cliente",
    customerPhone: "+351911111111",
    customerEmail: "cliente@example.test",
    privateNotes: "segredo",
    paymentMethod: "card",
    internalCosts: [{ amount: 10 }],
    marginCents: 900,
    providerToken: "secret",
    durationMinutes: 45,
    serviceNameSnapshot: "Servi\u00e7o",
    servicePriceCentsSnapshot: 2500,
    status: "booked",
    serviceSegments: [{
      id: 9,
      appointmentId: 7,
      position: 0,
      executionStage: 0,
      serviceId: 3,
      barberId: professionalA,
      startTime: new Date("2030-01-02T10:00:00Z"),
      durationMinutes: 45,
      bufferBeforeMinutesSnapshot: 15,
      serviceNameSnapshot: "Servi\u00e7o",
      servicePriceCentsSnapshot: 2500,
      unexpectedSensitiveField: "hidden",
    }],
  });
  assert.deepEqual(Object.keys(dto).sort(), [
    "barberId", "canManage", "consultationView", "customerName", "durationMinutes",
    "id", "locationId", "serviceId", "serviceNameSnapshot", "servicePriceCentsSnapshot",
    "serviceSegments", "startTime", "status",
  ].sort());
  assert.equal("customerPhone" in dto, false);
  assert.equal("customerEmail" in dto, false);
  assert.equal("paymentMethod" in dto, false);
  assert.equal("bufferBeforeMinutesSnapshot" in dto.serviceSegments[0], false);
  assert.equal("unexpectedSensitiveField" in dto.serviceSegments[0], false);
});

test("consultation professional DTO excludes contact, credential and compensation fields", () => {
  const dto = toConsultationProfessional({
    id: professionalA,
    name: "Profissional",
    specialty: "Est\u00e9tica",
    avatar: "/avatar.png",
    color: "#c88192",
    isVisible: true,
    serviceIds: [1, 2],
    email: "private@example.test",
    password: "secret",
    compensationModel: "commission",
    commissionPercent: 50,
    chairRentCents: 10000,
    privateNotes: "hidden",
  });
  assert.deepEqual(Object.keys(dto).sort(), [
    "avatar", "color", "id", "isVisible", "name", "serviceIds", "specialty",
  ]);
  assert.equal("email" in dto, false);
  assert.equal("password" in dto, false);
  assert.equal("compensationModel" in dto, false);
  assert.equal("privateNotes" in dto, false);
});

test("frontend capability checks prefer canonical access and preserve legacy fallbacks", () => {
  assert.equal(canUseRuntimeCapability(
    { role: "barber", access: professional.access },
    "appointments.create_manual",
    locationA,
    () => false,
  ), true);
  assert.equal(canUseRuntimeCapability(
    { role: "barber", access: professional.access },
    "appointments.block_time",
    locationA,
    () => true,
  ), false, "canonical mode must not fall back to the displayed role");
  assert.equal(canUseRuntimeCapability(
    { role: "admin" },
    "appointments.block_time",
    locationA,
    (role) => role === "admin",
  ), true, "legacy UI behaviour remains unchanged without canonical access DTO");
});
