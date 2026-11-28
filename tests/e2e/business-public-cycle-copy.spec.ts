import { expect, test, type APIRequestContext, type Page } from "@playwright/test";

const futureAppointment = {
  id: 901,
  locationId: 1,
  locationName: "Estabelecimento Central",
  locationAddress: "Rua de Teste, 1",
  locationTimeZone: "Europe/Lisbon",
  barberId: 11,
  rescheduleBarber: { id: 11, serviceIds: [21] },
  serviceId: 21,
  bufferBeforeMinutes: 0,
  bufferAfterMinutes: 0,
  startTime: "2026-12-10T10:00:00.000Z",
  status: "booked",
  customerName: "Cliente Teste",
  depositRequired: false,
  depositReason: null,
  cancellationPolicyHours: 4,
  isLateCancellation: false,
  barberName: "Ana",
  serviceName: "Tratamento",
  duration: 30,
  price: 2500,
  extras: [],
  totalPrice: 2500,
  manualOutsideHours: false,
};

async function loginAdmin(request: APIRequestContext) {
  const response = await request.post("/api/admin/login", {
    data: { username: "admin", password: "Playwright-Test-Admin-2026!" },
  });
  expect(response.ok(), await response.text()).toBe(true);
}

async function mockAppointment(page: Page, token: string, patch: Record<string, unknown> = {}) {
  await page.route(`**/api/appointments/token/${token}`, (route) => route.fulfill({
    json: { ...futureAppointment, ...patch },
  }));
}

test("a customer can retry cancellation after a failed request", async ({ page }) => {
  const token = "b5a-cancel-barber";
  await mockAppointment(page, token);
  let attempts = 0;
  await page.route(`**/api/appointments/cancel/${token}`, async (route) => {
    attempts += 1;
    if (attempts === 1) {
      await route.fulfill({ status: 409, json: { message: "Esta marcação já não pode ser cancelada." } });
      return;
    }
    await route.fulfill({ json: { message: "Marcação cancelada com sucesso.", status: "cancelled" } });
  });

  await page.goto(`/cancel/${token}`);
  await page.getByRole("button", { name: "Cancelar marcação" }).click();
  await expect(page.getByRole("alert")).toBeVisible();
  await page.getByRole("button", { name: "Cancelar marcação" }).click();
  await expect(page.getByRole("button", { name: "Cancelar marcação", exact: true })).toHaveCount(0);
  expect(attempts).toBe(2);
});

test("assisted rescheduling does not offer or submit a self-service change", async ({ page }) => {
  const token = "b5a-reschedule-assisted";
  await mockAppointment(page, token, { requiresAssistedReschedule: true });
  let mutations = 0;
  await page.route(`**/api/appointments/reschedule/${token}`, async (route) => {
    mutations += 1;
    await route.fulfill({ status: 500, json: { message: "unexpected mutation" } });
  });
  await page.goto(`/reschedule/${token}`);
  await expect(page.getByRole("button", { name: "Cancelar marcação" })).toBeVisible();
  await expect(page.getByRole("button", { name: /Confirmar novo horário/i })).toHaveCount(0);
  expect(mutations).toBe(0);
});

test("public invite password labels focus their associated fields", async ({ page }) => {
  await page.route("**/api/barber-invites/b5a-invite-barber", (route) => route.fulfill({
    json: { barberName: "João", barberEmail: "joao@example.test", expiresAt: "2026-12-31T00:00:00.000Z" },
  }));
  await page.goto("/barber-invite/b5a-invite-barber");
  await page.getByText("Nova palavra-passe", { exact: true }).click();
  await expect(page.getByLabel("Nova palavra-passe")).toBeFocused();
  await page.getByText("Confirmar palavra-passe", { exact: true }).click();
  await expect(page.getByLabel("Confirmar palavra-passe")).toBeFocused();
});

test("public-cycle endpoints reject invalid identities and tokens", async ({ request }) => {
  await loginAdmin(request);
  const invalidProfessional = await request.post("/api/barbers/not-a-number/invite", { data: {} });
  expect(invalidProfessional.status()).toBe(400);
  const invalidInvite = await request.get("/api/barber-invites/unknown-b5a-token");
  expect(invalidInvite.status()).toBe(404);
  const invalidReschedule = await request.post("/api/appointments/reschedule/unknown-b5a-token", {
    data: { startTime: "2026-12-10T10:00:00.000Z" },
  });
  expect(invalidReschedule.status()).toBe(404);
  const invalidCancellation = await request.post("/api/appointments/cancel/unknown-b5a-token");
  expect(invalidCancellation.status()).toBe(404);
});
