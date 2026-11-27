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


async function mockAppointment(page: Page, token: string) {
  await page.route(`**/api/appointments/token/${token}`, (route) => route.fulfill({
    json: futureAppointment,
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

test("Beauty cancellation uses Profissional and contains no Barber terminology", async ({ page }) => {
  const token = "b5a-cancel-beauty";
  await useBeautyConfig(page);
  await mockAppointment(page, token);

  await page.goto(`/cancel/${token}`);
  await expect(page.getByText("Profissional", { exact: true })).toBeVisible();
  const text = await page.locator("main").innerText();
  expect(text).not.toMatch(/Baptista|Powerhouse|barbeiro|barbeiros|barbearia/i);
});

test("Barber and Beauty assisted reschedule use their resolved establishment wording", async ({ browser }, testInfo) => {
  const baseURL = String(testInfo.project.use.baseURL);
  const barberContext = await browser.newContext({ baseURL });
  const barberPage = await barberContext.newPage();
  await mockAppointment(barberPage, "b5a-reschedule-barber", { manualOutsideHours: true });
  await barberPage.goto("/reschedule/b5a-reschedule-barber");
  await expect(barberPage.getByText("Para reagendar esta marcação, contacte a barbearia.")).toBeVisible();
  await barberContext.close();

  const beautyContext = await browser.newContext({ baseURL });
  const beautyPage = await beautyContext.newPage();
  await useBeautyConfig(beautyPage);
  let beautyRescheduleMutations = 0;
  await beautyPage.route("**/api/appointments/reschedule/b5a-reschedule-beauty", async (route) => {
    beautyRescheduleMutations += 1;
    await route.fulfill({ status: 500, json: { message: "unexpected mutation" } });
  });
  await mockAppointment(beautyPage, "b5a-reschedule-beauty", {
    manualOutsideHours: false,
    requiresAssistedReschedule: true,
  });
  await beautyPage.goto("/reschedule/b5a-reschedule-beauty");
  await expect(beautyPage.getByText("Para reagendar esta marcação, contacte o estabelecimento.")).toBeVisible();
  await expect(beautyPage.getByRole("button", { name: "Cancelar marcação" })).toBeVisible();
  await expect(beautyPage.getByRole("button", { name: /Confirmar novo horário/i })).toHaveCount(0);
  expect(beautyRescheduleMutations).toBe(0);
  expect(await beautyPage.locator("body").innerText()).not.toMatch(/Baptista|Powerhouse|barbeiro|barbeiros|barbearia/i);
  await beautyContext.close();
});

test("public invite keeps Barber wording and accessible password labels", async ({ page }) => {
  await page.route("**/api/barber-invites/b5a-invite-barber", (route) => route.fulfill({
    json: { barberName: "João", barberEmail: "joao@example.test", expiresAt: "2026-12-31T00:00:00.000Z" },
  }));
  await page.goto("/barber-invite/b5a-invite-barber");

  await expect(page.getByLabel("Nova palavra-passe")).toBeVisible();
  await expect(page.getByLabel("Confirmar palavra-passe")).toBeVisible();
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
