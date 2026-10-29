import { expect, test, type Page, type Locator } from "@playwright/test";
import { resolveBusinessRuntimeConfig } from "../../server/business-runtime-config";

const serviceNames = ["Cuidado de rosto", "Tratamento de cabelo"];

async function mockChoices(page: Page, vertical: "beauty" | "barber", theme: string) {
  const [barberResponse, serviceResponse, windowResponse] = await Promise.all([
    page.request.get("/api/barbers"), page.request.get("/api/services"), page.request.get("/api/public-booking-window"),
  ]);
  expect(barberResponse.ok() && serviceResponse.ok() && windowResponse.ok()).toBe(true);
  const barber = (await barberResponse.json())[0];
  const service = (await serviceResponse.json())[0];
  const bookingWindow = await windowResponse.json();
  const runtime = resolveBusinessRuntimeConfig({ BUSINESS_VERTICAL: vertical, BUSINESS_THEME: theme, MULTI_LOCATION_ENABLED: "false" }, { productionDeployment: false }).config;
  await page.route("**/api/runtime-config", route => route.fulfill({ json: runtime }));
  await page.route(url => url.pathname === "/api/services", route => route.fulfill({ json: [
    ...serviceNames.map((name, index) => ({ ...service, id: 901 + index, name, description: `Descrição de ${name}`, duration: 30, price: 1234,
      isVisible: true, category: { id: index + 1, name: index ? "Cabelo" : "Rosto", sortOrder: index } })),
    { ...service, id: 903, name: "Serviço oculto", isVisible: false },
  ] }));
  await page.route(url => url.pathname === "/api/barbers", route => route.fulfill({ json: [
    { ...barber, id: 701, name: "Ana Teste", specialty: "Rosto", serviceIds: [901], isVisible: true, avatar: "/missing-choice-avatar.png" },
    { ...barber, id: 702, name: "Bruno Teste", specialty: "Cabelo", serviceIds: [902], isVisible: true, avatar: null },
    { ...barber, id: 703, name: "Profissional oculto", serviceIds: [901, 902, 903], isVisible: false },
  ] }));
  const days = Array.from({ length: 7 }, (_, dayOfWeek) => ({ dayOfWeek, startTime: "09:00", endTime: "18:00" }));
  await page.route("**/api/barbers/availability", route => route.fulfill({ json: [701, 702].flatMap(barberId => days.map(day => ({ ...day, barberId, isWorking: true }))) }));
  await page.route("**/api/shop/availability", route => route.fulfill({ json: days.map(day => ({ ...day, isOpen: true })) }));
  await page.route(url => url.pathname === "/api/appointments/public", route => route.fulfill({ json: [] }));
  const tomorrow = new Date();
  tomorrow.setDate(tomorrow.getDate() + 1);
  const lastDay = new Date(tomorrow);
  lastDay.setDate(lastDay.getDate() + 7);
  await page.route("**/api/public-booking-window", route => route.fulfill({ json: { ...bookingWindow, today: tomorrow.toISOString().slice(0, 10), maxDate: lastDay.toISOString().slice(0, 10) } }));
}

async function arrow(page: Page, key: string, target: Locator) {
  // Radix moves focus asynchronously, then selects the focused option.
  await page.keyboard.down(key);
  await expect(target).toBeChecked();
  await page.keyboard.up(key);
  await expect(target).toBeFocused();
}

async function expectChoices(group: Locator, count: number) {
  await expect(group.getByRole("radio")).toHaveCount(count);
  // Native radio buttons must not contain block headings or nested controls.
  await expect(group.locator('[role="radio"] :is(button, a, input, h3, div)')).toHaveCount(0);
}

test("Beauty choices support keyboard selection, category traversal and dependent resets", async ({ page }, testInfo) => {
  await mockChoices(page, "beauty", "beauty-clean");
  await page.goto("/booking");
  const services = page.getByRole("radiogroup", { name: "Selecione o Serviço" });
  const next = page.getByRole("button", { name: "Seguinte", exact: true });
  const back = page.getByTestId("public-booking-header").getByRole("button").first();
  await expectChoices(services, 2);
  await expect(next).toBeDisabled();
  const face = services.getByRole("radio", { name: serviceNames[0], exact: true });
  const hair = services.getByRole("radio", { name: serviceNames[1], exact: true });
  await back.focus();
  await page.keyboard.press("Tab");
  await expect(face).toBeFocused();
  await expect(services.locator('[role="radio"][tabindex="0"]')).toHaveCount(1);
  await face.press("Space");
  await expect(face).toBeChecked();
  await expect(face).toHaveAccessibleDescription(/Descrição.*30 min.*12.34€/);
  await expect(face).toHaveCSS("outline-style", "solid");
  await arrow(page, "ArrowRight", hair);
  await arrow(page, "ArrowLeft", face);
  await page.keyboard.press("Tab");
  await expect(next).toBeFocused();
  for (const width of [1440, 390, 320]) {
    await page.setViewportSize({ width, height: 900 });
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
    await page.screenshot({ path: testInfo.outputPath(`beauty-services-${width}.png`), fullPage: true, animations: "disabled" });
  }
  await next.press("Enter");
  const professionals = page.getByRole("radiogroup", { name: "Selecione o profissional" });
  await expectChoices(professionals, 2);
  await expect(professionals.getByRole("radio", { name: "Bruno Teste" })).toHaveCount(0);
  const any = professionals.getByRole("radio").first();
  const ana = professionals.getByRole("radio", { name: "Ana Teste", exact: true });
  await any.focus();
  await any.press("Space");
  await expect(any).toBeChecked();
  await arrow(page, "ArrowRight", ana);
  await expect(ana.locator("img")).not.toHaveAttribute("src", "/missing-choice-avatar.png");
  await expect.poll(() => ana.locator("img").evaluate((image: HTMLImageElement) => image.naturalWidth)).toBeGreaterThan(0);
  for (const width of [1440, 390, 320]) {
    await page.setViewportSize({ width, height: 900 });
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
    await page.screenshot({ path: testInfo.outputPath(`beauty-professionals-${width}.png`), fullPage: true, animations: "disabled" });
  }
  await ana.focus();
  await arrow(page, "ArrowLeft", any);
  await next.click();
  await page.locator('.booking-time-slot[data-slot-state="available"]').first().click();
  await expect(next).toBeEnabled();
  await back.click();
  await expect(any).toBeChecked();
  await back.click();
  await expect(face).toBeChecked();
  await face.click(); // Re-selecting the same service still resets professional/time.
  await next.click();
  await expect(professionals.locator('[aria-checked="true"]')).toHaveCount(0);
  await expect(next).toBeDisabled();
  await any.click();
  await next.click();
  await expect(page.locator(".booking-calendar-card")).toBeVisible();
  await expect(page.locator('.booking-time-slot[aria-pressed="true"]')).toHaveCount(0);
  await expect(next).toBeDisabled();
  await back.click();
  await back.click();
  await hair.click();
  await next.click();
  await expect(professionals.getByRole("radio", { name: "Bruno Teste" })).toBeVisible();
  await expect(professionals.getByRole("radio", { name: "Ana Teste" })).toHaveCount(0);
  await expect(next).toBeDisabled();
});

test("Barber choices preserve professional-first filtering", async ({ page }, testInfo) => {
  const theme = "classic-gold";
  await mockChoices(page, "barber", theme);
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.goto("/booking");
  const professionals = page.getByRole("radiogroup").first();
  const next = page.getByRole("button", { name: "Seguinte", exact: true });
  const back = page.getByTestId("public-booking-header").getByRole("button").first();
  await expectChoices(professionals, 3);
  const ana = page.getByRole("radio", { name: "Ana Teste", exact: true });
  const bruno = page.getByRole("radio", { name: "Bruno Teste", exact: true });
  await back.focus();
  await page.keyboard.press("Tab");
  await expect(page.getByRole("radio").first()).toBeFocused();
  await arrow(page, "ArrowRight", ana);
  await ana.press("Space");
  await arrow(page, "ArrowRight", bruno);
  await bruno.hover();
  await expect(bruno).toHaveCSS("transform", "none");
  await expect(bruno).toHaveCSS("transition-duration", "0s");
  await page.screenshot({ path: testInfo.outputPath(`${theme}-professionals.png`), fullPage: true, animations: "disabled" });
  await next.click();
  const hair = page.getByRole("radio", { name: serviceNames[1], exact: true });
  await expect(hair).toBeVisible();
  await expect(page.getByRole("radio")).toHaveCount(1);
  await hair.click();
  await next.click();
  await expect(page.locator(".booking-calendar-card")).toBeVisible();
  await back.click();
  await back.click();
  // The chosen service continues to filter professionals when navigating back.
  await expect(ana).toHaveCount(0);
  await expect(bruno).toBeChecked();
  await page.getByRole("radio").first().click(); // No preference exposes all eligible services.
  await next.click();
  await expect(page.getByRole("radio")).toHaveCount(2);
  await expect(hair).toBeChecked();
  const face = page.getByRole("radio", { name: serviceNames[0], exact: true });
  await face.click();
  await next.click();
  await expect(page.locator(".booking-calendar-card")).toBeVisible();
  await expect(next).toBeDisabled();
  await back.click();
  await back.click();
  await expect(bruno).toHaveCount(0);
  await ana.click();
  await next.click();
  await expect(face).toBeChecked();
  await expect(page.getByRole("radio")).toHaveCount(1);
});
