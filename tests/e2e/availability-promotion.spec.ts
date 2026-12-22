import { expect, test, type Locator, type Page } from "@playwright/test";
import { createHash } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";

const backgroundFixtureName = "luis-carvalho.jpg";
const backgroundFixture = join(process.cwd(), "client/public/images/demo-barbers", backgroundFixtureName);

function addDaysToDateKey(value: string, days: number) {
  const [year, month, day] = value.split("-").map(Number);
  const date = new Date(year, month - 1, day, 12, 0, 0, 0);
  date.setDate(date.getDate() + days);
  return [date.getFullYear(), String(date.getMonth() + 1).padStart(2, "0"), String(date.getDate()).padStart(2, "0")].join("-");
}

function nextDateMatching(value: string, predicate: (date: Date) => boolean) {
  for (let offset = 1; offset <= 12; offset += 1) {
    const candidate = addDaysToDateKey(value, offset);
    const [year, month, day] = candidate.split("-").map(Number);
    if (predicate(new Date(year, month - 1, day, 12, 0, 0, 0))) return candidate;
  }
  throw new Error("No matching date in test range");
}

function calendarDate(value: string) {
  const [year, month, day] = value.split("-").map(Number);
  return new Date(year, month - 1, day, 12, 0, 0, 0);
}

function formatCalendarMonth(value: string) {
  return new Intl.DateTimeFormat("pt-PT", { month: "long", year: "numeric" })
    .format(calendarDate(value))
    .replace(" de ", " ");
}

function calendarDay(calendar: Locator, value: string, enabled = true) {
  const dayNumber = String(Number(value.slice(-2)));
  return calendar
    .locator(`button[role="gridcell"]:not(.day-outside)${enabled ? ":not([disabled])" : "[disabled]"}`)
    .filter({ hasText: new RegExp(`^${dayNumber}$`) });
}

async function showCalendarMonth(calendar: Locator, value: string) {
  const targetDate = calendarDate(value);
  const targetIndex = targetDate.getFullYear() * 12 + targetDate.getMonth();
  const monthNames = Array.from({ length: 12 }, (_, month) =>
    new Intl.DateTimeFormat("pt-PT", { month: "long" }).format(new Date(2026, month, 1)),
  );
  for (let attempts = 0; attempts < 24; attempts += 1) {
    const label = (await calendar.locator('[role="presentation"]').first().textContent())?.trim().toLocaleLowerCase("pt-PT") ?? "";
    const year = Number(label.match(/\d{4}/)?.[0]);
    const month = monthNames.findIndex((name) => label.startsWith(name));
    if (!Number.isFinite(year) || month < 0) throw new Error(`Unrecognized calendar month: ${label}`);
    const currentIndex = year * 12 + month;
    if (currentIndex === targetIndex) return;
    const navigation = calendar.getByRole("button", { name: currentIndex < targetIndex ? /next month/i : /previous month/i });
    if (await navigation.isDisabled()) {
      throw new Error(`Calendar navigation is disabled: ${label} -> ${value} (${currentIndex} -> ${targetIndex})`);
    }
    await navigation.click();
  }
  throw new Error(`Could not navigate the calendar to ${value}`);
}

async function selectPromotionDate(page: Page, value: string) {
  await page.getByRole("button", { name: "Escolher data" }).click();
  const calendar = page.locator(".rdp").last();
  await expect(calendar).toBeVisible();
  await showCalendarMonth(calendar, value);
  const day = calendarDay(calendar, value);
  await expect(day).toBeVisible();
  await day.click();
  await expect(calendar).toBeHidden();
  await expect(page.getByTestId("promotion-selected-date")).toContainText(
    new Intl.DateTimeFormat("pt-PT", { day: "numeric", month: "long", year: "numeric" }).format(calendarDate(value)),
  );
}

async function selectFirstSlots(slotCheckboxes: Locator, count: number) {
  const total = await slotCheckboxes.count();
  for (let index = count; index < total; index += 1) {
    if (await slotCheckboxes.nth(index).isChecked()) await slotCheckboxes.nth(index).click();
  }
  for (let index = 0; index < Math.min(count, total); index += 1) {
    if (!(await slotCheckboxes.nth(index).isChecked())) await slotCheckboxes.nth(index).click();
  }
}

async function selectedSlotLabels(slotCheckboxes: Locator) {
  const selected: string[] = [];
  for (let index = 0; index < await slotCheckboxes.count(); index += 1) {
    const checkbox = slotCheckboxes.nth(index);
    if (await checkbox.isChecked()) selected.push((await checkbox.getAttribute("aria-label")) ?? "");
  }
  return selected;
}

async function loginAdmin(page: Page) {
  await page.goto("/admin");
  await page.getByPlaceholder("Introduza o email ou nome de utilizador").fill("admin");
  await page.locator('input[type="password"]').fill("Playwright-Test-Admin-2026!");
  await page.getByRole("button", { name: "Entrar" }).click();
  await expect(page.getByRole("tab", { name: "Agenda" })).toBeVisible();
}

async function openPromotionTab(page: Page) {
  const tab = page.getByRole("tab", { name: "Divulgar vagas" });
  if ((page.viewportSize()?.width ?? 1280) < 768 && !await tab.isVisible()) {
    await page.getByRole("button", { name: "Menu", exact: true }).click();
  }
  await tab.click();
}

async function pngDimensions(path: string) {
  const data = await readFile(path);
  expect(data.subarray(1, 4).toString("ascii")).toBe("PNG");
  return { width: data.readUInt32BE(16), height: data.readUInt32BE(20) };
}

test("admin creates branded story and square PNGs from authoritative availability", async ({ page }) => {
  await loginAdmin(page);
  await openPromotionTab(page);
  await expect(page.getByRole("heading", { name: "Divulgar vagas" })).toBeVisible();

  const bookingWindow = await (await page.request.get("/api/public-booking-window")).json();
  const futureOpenDate = nextDateMatching(bookingWindow.today, (date) => date.getDay() >= 2 && date.getDay() <= 5);
  await selectPromotionDate(page, futureOpenDate);

  const serviceTrigger = page.locator("#promotion-service");
  await expect(serviceTrigger).toHaveText("Sem serviço específico");
  await serviceTrigger.click();
  const firstService = page.getByRole("option").filter({ hasText: /· \d+ min/ }).first();
  const serviceName = (await firstService.textContent())?.split(" · ")[0] ?? "";
  await firstService.click();
  await expect(serviceTrigger).toContainText(serviceName);
  await expect(page.getByText(/Com serviço, mostramos só as vagas compatíveis/)).toBeVisible();

  const barberTrigger = page.locator("#promotion-barber");
  await expect(barberTrigger).toContainText("Todos os barbeiros");
  await expect(page.getByLabel("Vagas disponíveis").locator("label").first()).toBeVisible();
  const imageDescription = page.locator('[aria-live="polite"].sr-only');
  await expect(imageDescription).not.toContainText("Todos os profissionais");
  await expect(imageDescription).not.toContainText("· .");

  const canvas = page.getByLabel("Pré-visualização Story vertical");
  await expect(canvas).toHaveAttribute("width", "1080");
  await expect(canvas).toHaveAttribute("height", "1920");
  await expect(canvas).toHaveAttribute("data-template", "classic");
  await expect(page.getByLabel("Vagas disponíveis").getByRole("checkbox").first()).toBeVisible();

  const slotCheckboxes = page.getByLabel("Vagas disponíveis").getByRole("checkbox");
  expect(await slotCheckboxes.count()).toBeGreaterThanOrEqual(8);
  await selectFirstSlots(slotCheckboxes, 8);
  await expect(canvas).toHaveAttribute("data-slot-count", "8");
  await selectFirstSlots(slotCheckboxes, 1);
  await expect(canvas).toHaveAttribute("data-slot-count", "1");

  const classicImage = await canvas.evaluate((element: HTMLCanvasElement) => element.toDataURL("image/png"));
  await page.getByRole("button", { name: /Moderno/ }).click();
  await expect(canvas).toHaveAttribute("data-template", "modern");
  await expect.poll(() => canvas.evaluate((element: HTMLCanvasElement) => element.toDataURL("image/png"))).not.toBe(classicImage);
  const modernImage = await canvas.evaluate((element: HTMLCanvasElement) => element.toDataURL("image/png"));
  await page.getByRole("button", { name: /Premium/ }).click();
  await expect(canvas).toHaveAttribute("data-template", "premium");
  await expect.poll(() => canvas.evaluate((element: HTMLCanvasElement) => element.toDataURL("image/png"))).not.toBe(modernImage);

  const longTitle = "Ainda temos horários disponíveis para cuidares do teu estilo";
  await page.getByLabel("Título").fill(longTitle);
  await expect(page.getByText(`${longTitle.length}/70`)).toBeVisible();

  const storyDownloadPromise = page.waitForEvent("download");
  await page.getByRole("button", { name: "Descarregar PNG" }).click();
  const storyDownload = await storyDownloadPromise;
  expect(storyDownload.suggestedFilename()).toMatch(/^[a-z0-9-]+-vagas-.*-story\.png$/);
  const storyPath = await storyDownload.path();
  expect(storyPath).not.toBeNull();
  expect(await pngDimensions(storyPath!)).toEqual({ width: 1080, height: 1920 });
  const previewStory = await canvas.evaluate((element: HTMLCanvasElement) => element.toDataURL("image/png").split(",")[1]);
  expect((await readFile(storyPath!)).toString("base64")).toBe(previewStory);

  await page.getByRole("button", { name: /Publicação quadrada/ }).click();
  const squareCanvas = page.getByLabel("Pré-visualização Publicação quadrada");
  await expect(squareCanvas).toHaveAttribute("width", "1080");
  await expect(squareCanvas).toHaveAttribute("height", "1080");
  const squareDownloadPromise = page.waitForEvent("download");
  await page.getByRole("button", { name: "Descarregar PNG" }).click();
  const squareDownload = await squareDownloadPromise;
  const squarePath = await squareDownload.path();
  expect(squarePath).not.toBeNull();
  expect(await pngDimensions(squarePath!)).toEqual({ width: 1080, height: 1080 });

  await barberTrigger.click();
  const individualOption = page.getByRole("option").filter({ hasNotText: "Todos os barbeiros" }).first();
  const individualName = (await individualOption.textContent())?.trim();
  await individualOption.click();
  await expect(barberTrigger).toContainText(individualName || "");
  await expect(imageDescription).toContainText(individualName || "");
  await expect(page.getByLabel("Vagas disponíveis").locator("label").first()).toBeVisible();

  await page.getByRole("button", { name: "Atualizar vagas" }).click();
  await expect(page.getByText("Vagas atualizadas", { exact: true }).first()).toBeVisible();
});

test("all visual models render atomically across both formats and representative slot counts", async ({ page }) => {
  await page.addInitScript(() => {
    const originalFillText = CanvasRenderingContext2D.prototype.fillText;
    const renderedText: string[] = [];
    Object.defineProperty(window, "__availabilitySocialCanvasText", { configurable: true, value: renderedText });
    CanvasRenderingContext2D.prototype.fillText = function fillText(text, x, y, maxWidth) {
      renderedText.push(String(text));
      return maxWidth === undefined
        ? originalFillText.call(this, text, x, y)
        : originalFillText.call(this, text, x, y, maxWidth);
    };
  });
  let delayedLogoRequests = 0;
  await page.route(/\/images\/logo\.jpg$/, async (route) => {
    delayedLogoRequests += 1;
    await new Promise((resolve) => setTimeout(resolve, delayedLogoRequests === 1 ? 350 : 40));
    await route.continue();
  });
  await loginAdmin(page);
  await openPromotionTab(page);
  const bookingWindow = await (await page.request.get("/api/public-booking-window")).json();
  const futureOpenDate = nextDateMatching(bookingWindow.today, (date) => date.getDay() >= 2 && date.getDay() <= 5);
  await selectPromotionDate(page, futureOpenDate);
  const slotCheckboxes = page.getByLabel("Vagas disponíveis").getByRole("checkbox");
  await expect(slotCheckboxes.nth(7)).toBeVisible();

  await page.getByRole("button", { name: /Moderno/ }).click();
  await page.getByRole("button", { name: /Premium/ }).click();
  const canvas = page.locator("canvas[aria-label^='Pré-visualização']");
  await expect(canvas).toHaveAttribute("data-business-name", "Baptista Barber Shop");
  await expect(canvas).toHaveAttribute("data-location-logo-url", "/images/logo.jpg");
  await expect(canvas).toHaveAttribute("data-template", "premium");
  await expect(page.getByRole("button", { name: "Descarregar PNG" })).toBeEnabled();
  const rapidPremium = await canvas.evaluate((element: HTMLCanvasElement) => element.toDataURL("image/png"));
  await page.getByRole("button", { name: /Clássico/ }).click();
  await expect(canvas).toHaveAttribute("data-template", "classic");
  await expect(page.getByRole("button", { name: "Descarregar PNG" })).toBeEnabled();
  await page.getByRole("button", { name: /Premium/ }).click();
  await expect(canvas).toHaveAttribute("data-template", "premium");
  await expect(page.getByRole("button", { name: "Descarregar PNG" })).toBeEnabled();
  const stablePremium = await canvas.evaluate((element: HTMLCanvasElement) => element.toDataURL("image/png"));
  expect(rapidPremium).toBe(stablePremium);

  await page.getByTestId("availability-social-customizer").locator("summary").click();
  await page.getByLabel("Importar imagem de fundo").setInputFiles(backgroundFixture);
  await expect(canvas).toHaveAttribute("data-custom-background", "true");
  await page.getByLabel("Cor de destaque").fill("#E5C15A");
  await page.getByLabel("Cor secundária").fill("#7A2030");

  const samples = [
    { template: "Clássico", templateKey: "classic", layout: "Equilibrado", layoutKey: "balanced", format: "Story vertical", formatKey: "story", count: 8, file: "classic-custom-story-8.png" },
    { template: "Moderno", templateKey: "modern", layout: "Compacto", layoutKey: "compact", format: "Story vertical", formatKey: "story", count: 3, file: "modern-custom-story-3.png" },
    { template: "Premium", templateKey: "premium", layout: "Em lista", layoutKey: "stacked", format: "Story vertical", formatKey: "story", count: 1, file: "premium-custom-story-1.png" },
    { template: "Premium", templateKey: "premium", layout: "Em lista", layoutKey: "stacked", format: "Publicação quadrada", formatKey: "square", count: 1, file: "premium-custom-square-1.png" },
    { template: "Clássico", templateKey: "classic", layout: "Em lista", layoutKey: "stacked", format: "Publicação quadrada", formatKey: "square", count: 4, file: "classic-custom-square-4.png" },
    { template: "Moderno", templateKey: "modern", layout: "Compacto", layoutKey: "compact", format: "Publicação quadrada", formatKey: "square", count: 2, file: "modern-custom-square-2.png" },
    { template: "Premium", templateKey: "premium", layout: "Equilibrado", layoutKey: "balanced", format: "Publicação quadrada", formatKey: "square", count: 8, file: "premium-custom-square-8.png" },
  ] as const;
  const artifactDir = process.env.AVAILABILITY_SOCIAL_ARTIFACT_DIR;
  if (artifactDir) await mkdir(artifactDir, { recursive: true });

  for (const sample of samples) {
    await selectFirstSlots(slotCheckboxes, sample.count);
    await page.getByRole("button", { name: new RegExp(sample.template) }).click();
    await page.getByRole("button", { name: new RegExp(sample.layout) }).click();
    await page.getByRole("button", { name: new RegExp(sample.format) }).click();
    await expect(canvas).toHaveAttribute("data-template", sample.templateKey);
    await expect(canvas).toHaveAttribute("data-format", sample.formatKey);
    await expect(canvas).toHaveAttribute("data-schedule-layout", sample.layoutKey);
    await expect(canvas).toHaveAttribute("data-slot-count", String(sample.count));
    await expect(page.getByRole("button", { name: "Descarregar PNG" })).toBeEnabled();
    const preview = await canvas.evaluate((element: HTMLCanvasElement) => element.toDataURL("image/png").split(",")[1]);
    const downloadPromise = page.waitForEvent("download");
    await page.getByRole("button", { name: "Descarregar PNG" }).click();
    const download = await downloadPromise;
    const path = await download.path();
    expect(path).not.toBeNull();
    expect((await readFile(path!)).toString("base64")).toBe(preview);
    expect(await pngDimensions(path!)).toEqual(sample.formatKey === "story" ? { width: 1080, height: 1920 } : { width: 1080, height: 1080 });
    if (artifactDir) await download.saveAs(join(artifactDir, sample.file));
  }

  const renderedText = await page.evaluate(
    () => (window as Window & { __availabilitySocialCanvasText: string[] }).__availabilitySocialCanvasText,
  );
  expect(renderedText.some((value) => value.includes("MARCA JÁ"))).toBe(false);
  expect(renderedText.some((value) => value.toUpperCase().includes("STICKER"))).toBe(false);
  expect(renderedText.some((value) => value.includes("/booking"))).toBe(false);
});

test("empty dates, mobile preview and download fallback remain safe", async ({ page }) => {
  await loginAdmin(page);
  await openPromotionTab(page);
  const customizer = page.getByTestId("availability-social-customizer");
  await expect(customizer).not.toHaveAttribute("open", "");
  const bookingWindow = await (await page.request.get("/api/public-booking-window")).json();
  const futureOpenDate = nextDateMatching(bookingWindow.today, (date) => date.getDay() >= 2 && date.getDay() <= 5);
  const futureSunday = nextDateMatching(bookingWindow.today, (date) => date.getDay() === 0);

  await page.setViewportSize({ width: 390, height: 844 });
  await selectPromotionDate(page, futureOpenDate);
  await expect(page.getByLabel("Vagas disponíveis").locator("label").first()).toBeVisible();
  await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth + 1)).toBe(true);

  const shareDownloadPromise = page.waitForEvent("download");
  await page.getByRole("button", { name: "Partilhar" }).click();
  const shareDownload = await shareDownloadPromise;
  expect(shareDownload.suggestedFilename()).toContain("-story.png");

  await selectPromotionDate(page, futureSunday);
  await expect(page.getByText("Não existem vagas para os serviços reserváveis nesta data e para a seleção de profissionais.")).toBeVisible();
  await expect(page.getByRole("button", { name: "Descarregar PNG" })).toBeDisabled();
  await expect(page.getByRole("button", { name: "Partilhar" })).toBeDisabled();
});

test("visual date picker is localized, mobile safe and preserves only valid selected slots", async ({ page }) => {
  const appointmentRequests = new Map<string, number>();
  page.on("request", (request) => {
    const url = new URL(request.url());
    if (url.pathname !== "/api/appointments/public") return;
    const startDate = url.searchParams.get("startDate");
    const date = startDate && addDaysToDateKey(startDate, 1);
    if (date) appointmentRequests.set(date, (appointmentRequests.get(date) ?? 0) + 1);
  });

  await page.setViewportSize({ width: 390, height: 844 });
  await loginAdmin(page);
  await openPromotionTab(page);

  const bookingWindow = await (await page.request.get("/api/public-booking-window")).json();
  const yesterday = addDaysToDateKey(bookingWindow.today, -1);
  const firstOpenDate = nextDateMatching(bookingWindow.today, (date) => date.getDay() >= 2 && date.getDay() <= 5);
  const firstOpenWeekday = calendarDate(firstOpenDate).getDay();
  const secondOpenDate = nextDateMatching(firstOpenDate, (date) => date.getDay() === firstOpenWeekday);
  const futureSunday = nextDateMatching(secondOpenDate, (date) => date.getDay() === 0);

  await expect(page.getByRole("button", { name: "Hoje", exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: "Amanhã", exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Escolher data" }).click();
  const calendar = page.locator(".rdp").last();
  await expect(calendar).toBeVisible();
  await expect(calendar.getByText(formatCalendarMonth(bookingWindow.today), { exact: true })).toBeVisible();
  if (yesterday.slice(0, 7) === bookingWindow.today.slice(0, 7)) {
    await expect(calendarDay(calendar, yesterday, false)).toBeDisabled();
  } else {
    await expect(calendar.getByRole("button", { name: /previous month/i })).toBeDisabled();
  }
  const calendarBox = await calendar.boundingBox();
  expect(calendarBox).not.toBeNull();
  expect(calendarBox!.x).toBeGreaterThanOrEqual(0);
  expect(calendarBox!.x + calendarBox!.width).toBeLessThanOrEqual(390);

  await showCalendarMonth(calendar, firstOpenDate);
  await calendarDay(calendar, firstOpenDate).click();
  await expect(calendar).toBeHidden();
  await expect(page.getByTestId("promotion-selected-date")).toContainText(
    new Intl.DateTimeFormat("pt-PT", { day: "numeric", month: "long", year: "numeric" }).format(calendarDate(firstOpenDate)),
  );
  const slotCheckboxes = page.getByLabel("Vagas disponíveis").getByRole("checkbox");
  await expect(slotCheckboxes.nth(1)).toBeVisible();
  await selectFirstSlots(slotCheckboxes, 2);
  const firstSelection = await selectedSlotLabels(slotCheckboxes);
  expect(firstSelection).toHaveLength(2);

  await page.getByRole("button", { name: "Escolher data" }).click();
  await expect(calendarDay(calendar, firstOpenDate)).toHaveAttribute("aria-selected", "true");
  await showCalendarMonth(calendar, secondOpenDate);
  await calendarDay(calendar, secondOpenDate).click();
  await expect(slotCheckboxes.nth(1)).toBeVisible();
  await expect.poll(() => selectedSlotLabels(slotCheckboxes)).toEqual(firstSelection);

  await selectPromotionDate(page, futureSunday);
  await expect(page.getByText("Não existem vagas para os serviços reserváveis nesta data e para a seleção de profissionais.")).toBeVisible();
  await expect.poll(() => selectedSlotLabels(slotCheckboxes)).toEqual([]);

  await selectPromotionDate(page, firstOpenDate);
  await expect(slotCheckboxes.first()).toBeVisible();
  await expect.poll(() => appointmentRequests.get(firstOpenDate) ?? 0).toBe(1);
  await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth + 1)).toBe(true);
});

test("visual customization imports an optimized background and reuses a named local preset", async ({ page }) => {
  await loginAdmin(page);
  const unexpectedWrites: string[] = [];
  page.on("request", (request) => {
    if (request.method() !== "GET" && request.url().includes("/api/")) unexpectedWrites.push(`${request.method()} ${request.url()}`);
  });
  await openPromotionTab(page);
  const customizer = page.getByTestId("availability-social-customizer");
  await expect(customizer).not.toHaveAttribute("open", "");
  const bookingWindow = await (await page.request.get("/api/public-booking-window")).json();
  const futureOpenDate = nextDateMatching(bookingWindow.today, (date) => date.getDay() >= 2 && date.getDay() <= 5);
  await selectPromotionDate(page, futureOpenDate);
  await expect(page.getByLabel("Vagas disponíveis").getByRole("checkbox").first()).toBeVisible();

  const canvas = page.locator("canvas[aria-label^='Pré-visualização']");
  const originalPreview = await canvas.evaluate((element: HTMLCanvasElement) => element.toDataURL("image/png"));
  await customizer.locator("summary").click();
  const backgroundInput = page.getByLabel("Importar imagem de fundo");
  await backgroundInput.setInputFiles({
    name: "unsafe.svg",
    mimeType: "image/svg+xml",
    buffer: Buffer.from("<svg xmlns='http://www.w3.org/2000/svg'><script>alert(1)</script></svg>"),
  });
  await expect(page.getByText("Escolha uma imagem JPG, PNG ou WebP.", { exact: true })).toBeVisible();

  await backgroundInput.setInputFiles(backgroundFixture);
  await expect(page.getByText(backgroundFixtureName, { exact: true })).toBeVisible();
  await expect(canvas).toHaveAttribute("data-custom-background", "true");
  await expect.poll(() => canvas.evaluate((element: HTMLCanvasElement) => element.toDataURL("image/png"))).not.toBe(originalPreview);

  await page.getByRole("button", { name: /Compacto/ }).click();
  await expect(canvas).toHaveAttribute("data-schedule-layout", "compact");
  await page.getByLabel("Cor de destaque").fill("#6ED5C2");
  await page.getByLabel("Escurecimento").press("ArrowRight");
  await page.setViewportSize({ width: 390, height: 844 });
  await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth + 1)).toBe(true);
  await page.getByLabel("Nome do modelo").fill("Modelo QA personalizado");
  await page.getByRole("button", { name: "Guardar novo" }).click();
  await expect(page.getByText("Modelo QA personalizado", { exact: true })).toBeVisible();
  await expect(page.getByText(/Predefinido/)).toBeVisible();

  await page.getByLabel("Cor secundária").fill("#315A7D");
  await page.getByLabel("Nome do modelo").fill("Modelo QA atualizado");
  await page.getByRole("button", { name: "Atualizar selecionado" }).click();
  await expect(page.getByText("Modelo QA atualizado", { exact: true })).toBeVisible();
  const [activeLocation] = await (await page.request.get("/api/account/locations")).json();
  const presetStorageKeys = await page.evaluate(() => Object.keys(localStorage)
    .filter((key) => key.startsWith("barberbookings:availability-social-presets:")));
  expect(presetStorageKeys).toEqual([`barberbookings:availability-social-presets:v2:location-${activeLocation.id}`]);

  const downloadPromise = page.waitForEvent("download");
  await page.getByRole("button", { name: "Descarregar PNG" }).click();
  const download = await downloadPromise;
  const path = await download.path();
  expect(path).not.toBeNull();
  const preview = await canvas.evaluate((element: HTMLCanvasElement) => element.toDataURL("image/png").split(",")[1]);
  expect((await readFile(path!)).toString("base64")).toBe(preview);

  await page.reload();
  await expect(page.getByRole("tab", { name: "Agenda" })).toBeVisible();
  await openPromotionTab(page);
  await expect(page.getByText("Modelo QA atualizado", { exact: true })).toBeVisible();
  await expect(customizer).not.toHaveAttribute("open", "");
  await customizer.locator("summary").click();
  await expect(page.getByText(backgroundFixtureName, { exact: true })).toBeVisible();
  await expect(page.locator("canvas[aria-label^='Pré-visualização']")).toHaveAttribute("data-custom-background", "true");
  await expect(page.locator("canvas[aria-label^='Pré-visualização']")).toHaveAttribute("data-schedule-layout", "compact");

  await page.getByRole("button", { name: "Repor modelo original" }).click();
  await expect(page.locator("canvas[aria-label^='Pré-visualização']")).toHaveAttribute("data-custom-background", "false");
  await page.getByLabel("Eliminar modelo Modelo QA atualizado").click();
  await expect(page.getByRole("alertdialog")).toContainText("Modelo QA atualizado");
  await page.getByRole("button", { name: "Eliminar modelo", exact: true }).click();
  await expect(page.getByText("Modelo QA atualizado", { exact: true })).toHaveCount(0);
  expect(unexpectedWrites).toEqual([]);
});

test("visual presets fail closed when browser image or settings storage is unavailable", async ({ page }) => {
  await loginAdmin(page);
  await openPromotionTab(page);
  await page.getByTestId("availability-social-customizer").locator("summary").click();

  await page.evaluate(() => {
    Object.defineProperty(window, "indexedDB", { configurable: true, value: undefined });
  });
  await page.getByLabel("Importar imagem de fundo").setInputFiles(backgroundFixture);
  await expect(page.getByText("Não foi possível importar a imagem", { exact: true })).toBeVisible();
  await expect(page.getByText("Não foi possível guardar a imagem neste navegador. Verifique o espaço e as permissões de armazenamento.", { exact: true })).toBeVisible();
  await expect(page.locator("canvas[aria-label^='Pré-visualização']")).toHaveAttribute("data-custom-background", "false");

  await page.evaluate(() => {
    const originalSetItem = Storage.prototype.setItem;
    Object.defineProperty(Storage.prototype, "setItem", {
      configurable: true,
      value(key: string, value: string) {
        if (key.startsWith("barberbookings:availability-social-presets:")) {
          throw new DOMException("Storage unavailable", "QuotaExceededError");
        }
        return originalSetItem.call(this, key, value);
      },
    });
  });
  await page.getByLabel("Nome do modelo").fill("Modelo sem armazenamento");
  await page.getByRole("button", { name: "Guardar novo" }).click();
  await expect(page.getByText("Não foi possível guardar", { exact: true })).toBeVisible();
  await expect(page.getByText("Não foi possível guardar o modelo neste navegador. Verifique o espaço e as permissões de armazenamento.", { exact: true })).toBeVisible();
  await expect(page.getByText("Modelo sem armazenamento", { exact: true })).toHaveCount(0);
});

test("Instagram preparation keeps download and canonical booking-link copy as separate mobile-safe actions", async ({ page, context }) => {
  await page.setViewportSize({ width: 412, height: 915 });
  await loginAdmin(page);
  await context.grantPermissions(["clipboard-read", "clipboard-write"], { origin: new URL(page.url()).origin });
  await openPromotionTab(page);
  const bookingWindow = await (await page.request.get("/api/public-booking-window")).json();
  const futureOpenDate = nextDateMatching(bookingWindow.today, (date) => date.getDay() >= 2 && date.getDay() <= 5);
  await selectPromotionDate(page, futureOpenDate);
  await expect(page.getByLabel("Vagas disponíveis").getByRole("checkbox").first()).toBeVisible();

  await page.getByRole("button", { name: /Publicação quadrada/ }).click();
  await page.getByRole("button", { name: "Preparar Story para Instagram" }).click();
  const dialog = page.getByRole("dialog", { name: "Preparar Story para Instagram" });
  await expect(dialog).toBeVisible();
  await expect(dialog).toContainText("está pronto para personalizar no Instagram");
  await expect(dialog).toContainText("Posicione o sticker onde preferir");
  await expect(dialog).not.toContainText("zona marcada");
  await expect(page.locator("canvas[aria-label='Pré-visualização Story vertical']")).toHaveAttribute("data-format", "story");

  const [location] = await (await page.request.get("/api/account/locations")).json();
  const expectedBookingUrl = `https://bookings.example.test/booking?location=${location.slug}`;
  await expect(dialog.getByLabel("Link público de marcação")).toHaveValue(expectedBookingUrl);
  await dialog.getByRole("button", { name: "Copiar link de marcação" }).click();
  await expect(dialog.getByRole("button", { name: "Link copiado" })).toBeVisible();
  await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toBe(expectedBookingUrl);

  const publicBookingPage = await context.newPage();
  const localBookingUrl = new URL(expectedBookingUrl);
  await publicBookingPage.goto(localBookingUrl.pathname + localBookingUrl.search);
  expect(new URL(publicBookingPage.url()).searchParams.get("location")).toBe(location.slug);
  await expect(publicBookingPage.getByRole("heading", { name: "Seleciona o barbeiro" })).toBeVisible();
  await publicBookingPage.close();

  const downloadPromise = page.waitForEvent("download");
  await dialog.getByRole("button", { name: "Descarregar Story PNG" }).click();
  const download = await downloadPromise;
  expect(download.suggestedFilename()).toContain("-story.png");
  const path = await download.path();
  expect(path).not.toBeNull();
  expect(await pngDimensions(path!)).toEqual({ width: 1080, height: 1920 });
  await expect(dialog.getByRole("button", { name: "Story descarregado" })).toBeVisible();
  await expect(dialog.getByRole("link", { name: "Abrir Instagram" })).toHaveAttribute("href", "https://www.instagram.com/");
});

test("Instagram preparation exposes a manual copy fallback without mobile overflow", async ({ page }) => {
  await page.addInitScript(() => {
    Object.defineProperty(navigator, "clipboard", { configurable: true, value: undefined });
    Document.prototype.execCommand = () => false;
  });
  await page.setViewportSize({ width: 390, height: 844 });
  await loginAdmin(page);
  await openPromotionTab(page);
  const bookingWindow = await (await page.request.get("/api/public-booking-window")).json();
  const futureOpenDate = nextDateMatching(bookingWindow.today, (date) => date.getDay() >= 2 && date.getDay() <= 5);
  await selectPromotionDate(page, futureOpenDate);
  await expect(page.getByLabel("Vagas disponíveis").getByRole("checkbox").first()).toBeVisible();
  await page.getByRole("button", { name: "Preparar Story para Instagram" }).click();
  const dialog = page.getByRole("dialog", { name: "Preparar Story para Instagram" });
  const bookingLink = dialog.getByLabel("Link público de marcação");
  const [location] = await (await page.request.get("/api/account/locations")).json();
  await expect(bookingLink).toHaveValue(`https://bookings.example.test/booking?location=${location.slug}`);
  await dialog.getByRole("button", { name: "Copiar link de marcação" }).click();
  await expect(page.getByText("Copie o link manualmente", { exact: true })).toBeVisible();
  await expect(bookingLink).toBeFocused();
  await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth + 1)).toBe(true);
});

test("the availability promotion tab requires a real administrator session", async ({ page, browser, baseURL, extraHTTPHeaders }) => {
  const guest = await browser.newContext({ baseURL, extraHTTPHeaders });
  try {
    expect((await guest.request.get("/api/account/locations")).status()).toBe(401);
    const guestPage = await guest.newPage();
    await guestPage.goto("/admin");
    await expect(guestPage.getByRole("button", { name: "Entrar" })).toBeVisible();
    await expect(guestPage.getByRole("tab", { name: "Divulgar vagas" })).toHaveCount(0);

    await loginAdmin(page);
    await expect(page.getByRole("tab", { name: "Divulgar vagas" })).toBeVisible();
    const email = "barber-story-qa@example.test";
    const password = "Playwright-Story-Professional-QA!23";
    const create = await page.request.post("/api/barbers", {
      data: { name: "Barbeiro de Teste Story", email, specialty: "QA", bio: "QA", isVisible: true },
    });
    expect(create.status(), await create.text()).toBe(201);
    const professional = await create.json();
    try {
      const invite = await page.request.post("/api/barbers/" + professional.id + "/invite", { data: {} });
      expect(invite.status(), await invite.text()).toBe(201);
      const token = new URL((await invite.json()).inviteUrl).pathname.split("/").pop();
      const accept = await guest.request.post("/api/barber-invites/" + token + "/accept", { data: { password } });
      expect(accept.ok()).toBe(true);
      await guest.request.post("/api/admin/logout");
      const login = await guest.request.post("/api/admin/login", { data: { username: email, password } });
      expect(login.ok(), await login.text()).toBe(true);
      expect((await guest.request.get("/api/admin/me").then((response) => response.json())).role).toBe("barber");
      await guestPage.reload();
      await expect(guestPage.getByRole("tab", { name: "Agenda" })).toBeVisible();
      await expect(guestPage.getByRole("tab", { name: "Divulgar vagas" })).toHaveCount(0);
    } finally {
      await page.request.delete("/api/barbers/" + professional.id);
    }
  } finally {
    await guest.close();
  }
});

test("the generator is scoped to the default shop and respects the production catalogue", async ({ page }) => {
  const services = [
    { id: 30, name: "Corte QA", duration: 30, isVisible: true },
    { id: 60, name: "Corte e barba QA", duration: 60, isVisible: true },
    { id: 31, name: "Barba QA", duration: 30, isVisible: true },
    { id: 32, name: "Oculto QA", duration: 15, isVisible: false },
  ];
  const defaultId = 902;
  await page.route((url) => url.pathname === "/api/multi-location/config", async (route) => {
    const response = await route.fetch();
    await route.fulfill({ json: { ...await response.json(), bookingSlotIntervalMinutes: 60 } });
  });
  await page.route((url) => url.pathname === "/api/account/locations", async (route) => {
    const response = await route.fetch();
    const [first] = await response.json();
    await route.fulfill({ json: [
      { ...first, id: 901, name: "Outra loja QA", isDefault: false },
      { ...first, id: defaultId, name: "Loja predefinida QA", isDefault: true, isActive: true },
    ] });
  });
  await page.route((url) => url.pathname === "/api/services", (route) => route.fulfill({ json: services }));
  await page.route((url) => url.pathname === "/api/barbers", (route) => route.fulfill({
    json: [
      { id: 11, name: "Rui QA", isVisible: true, serviceIds: [], allServicesAllowed: true },
      { id: 12, name: "Paulo QA", isVisible: true, serviceIds: [60], allServicesAllowed: false },
      { id: 13, name: "Barbeiro oculto QA", isVisible: false, serviceIds: [], allServicesAllowed: true },
    ],
  }));
  await page.route((url) => url.pathname === "/api/shop/availability", (route) => route.fulfill({
    json: Array.from({ length: 7 }, (_, dayOfWeek) => ({
      dayOfWeek, startTime: "09:00", endTime: "09:40", isOpen: true,
    })),
  }));
  await page.route((url) => url.pathname === "/api/barbers/availability", (route) => route.fulfill({ json: [] }));
  const busyScopes: string[] = [];
  await page.route((url) => url.pathname === "/api/appointments/public", (route) => {
    busyScopes.push(route.request().headers()["x-location-id"]);
    return route.fulfill({ json: [] });
  });

  await page.setViewportSize({ width: 390, height: 844 });
  await loginAdmin(page);
  await openPromotionTab(page);
  const { today } = await (await page.request.get("/api/public-booking-window")).json();
  await selectPromotionDate(page, addDaysToDateKey(today, 1));
  const slots = page.getByLabel("Vagas disponíveis").getByRole("checkbox");
  const download = page.getByRole("button", { name: "Descarregar PNG" });
  await expect(slots).toHaveCount(1);
  await expect(slots.first()).toHaveAccessibleName("Selecionar 09:00");
  await expect(download).toBeEnabled();
  await expect(page.locator("canvas[data-format]")).toHaveAttribute("data-business-name", "Loja predefinida QA");
  expect(busyScopes.length).toBeGreaterThan(0);
  expect(busyScopes.every((scope) => scope === String(defaultId))).toBe(true);

  await page.locator("#promotion-service").click();
  await expect(page.getByRole("option", { name: /Oculto QA/ })).toHaveCount(0);
  await page.getByRole("option", { name: "Corte e barba QA · 60 min" }).click();
  await expect(slots).toHaveCount(0);
  await expect(download).toBeDisabled();
  await page.locator("#promotion-service").click();
  await page.getByRole("option", { name: "Corte QA · 30 min" }).click();
  await expect(slots).toHaveCount(1);

  await page.locator("#promotion-barber").click();
  await expect(page.getByRole("option", { name: "Barbeiro oculto QA" })).toHaveCount(0);
  await page.getByRole("option", { name: "Paulo QA" }).click();
  await expect(slots).toHaveCount(0);
  await expect(download).toBeDisabled();
});

test("generic story slots agree with public booking for a free gap, an absence and the shop pause", async ({ page, playwright, baseURL }) => {
  const anonymous = await playwright.request.newContext({ baseURL });
  const createdIds: number[] = [];
  try {
    const responses = await Promise.all([
      anonymous.get("/api/barbers"),
      anonymous.get("/api/services"),
      anonymous.get("/api/public-booking-window"),
    ]);
    for (const response of responses) expect(response.ok(), await response.text()).toBe(true);
    const [barbers, services, bookingWindow] = await Promise.all(responses.map((response) => response.json())) as [
      Array<{ id: number; name: string; serviceIds: number[] }>,
      Array<{ id: number; name: string; duration: number }>,
      { today: string },
    ];
    const barber = barbers.find((entry) => entry.serviceIds.length === 0)!;
    expect(barber).toBeDefined();
    const shortService = services.find((service) => service.duration === 30)!;
    const longService = services.find((service) => service.duration === 60)!;
    const date = nextDateMatching(addDaysToDateKey(bookingWindow.today, 14), (day) => day.getDay() === 4);
    const startTime = (time: string) => page.evaluate(
      ({ date, time }) => new Date(`${date}T${time}:00`).toISOString(),
      { date, time },
    );
    const book = async (serviceId: number, time: string) => {
      const response = await anonymous.post("/api/appointments", {
        data: {
          barberId: barber.id, serviceId, startTime: await startTime(time),
          customerName: "Cliente QA Story", customerPhone: "+351911000015", customerEmail: null,
        },
      });
      if (response.status() === 201) createdIds.push((await response.json()).id);
      return response.status();
    };

    await loginAdmin(page);
    const block = await page.request.post("/api/appointments/block", {
      data: { barberId: barber.id, startTime: await startTime("10:30"), name: "AUSENCIA", isManualBooking: false },
    });
    expect(block.status(), await block.text()).toBe(201);
    createdIds.push(...(await block.json()).appointments.map((appointment: { id: number }) => appointment.id));
    await openPromotionTab(page);
    await selectPromotionDate(page, date);
    await page.locator("#promotion-barber").click();
    await page.getByRole("option", { name: barber.name, exact: true }).click();
    const slots = page.getByLabel("Vagas disponíveis");
    const slot = (time: string) => slots.getByRole("checkbox", { name: `Selecionar ${time}` });
    await expect(slot("10:00")).toBeVisible();
    await expect(slot("10:30")).toHaveCount(0);
    await expect(slot("12:30")).toBeVisible();
    await expect(slot("13:00")).toHaveCount(0);

    await page.locator("#promotion-service").click();
    await page.getByRole("option", { name: `${longService.name} · 60 min`, exact: true }).click();
    await expect(slot("09:00")).toBeVisible();
    await expect(slot("10:00")).toHaveCount(0);
    await expect(slot("12:30")).toHaveCount(0);

    expect(await book(shortService.id, "10:30")).toBe(409);
    expect(await book(longService.id, "10:00")).toBe(409);
    expect(await book(longService.id, "12:30")).toBe(400);
    expect(await book(shortService.id, "13:00")).toBe(400);
    expect(await book(shortService.id, "10:00")).toBe(201);
    expect(await book(shortService.id, "12:30")).toBe(201);
  } finally {
    for (const id of createdIds) {
      const response = await page.request.patch(`/api/appointments/${id}/status`, { data: { status: "cancelled" } });
      expect(response.ok(), await response.text()).toBe(true);
    }
    await anonymous.dispose();
  }
});

test("today's slots disappear as their start passes even when the booking response stays the same", async ({ page }) => {
  const bookingWindow = await (await page.request.get("/api/public-booking-window")).json();
  const date = bookingWindow.today as string;
  const beforeFirstSlot = await page.evaluate((day) => new Date(`${day}T08:58:50`).getTime(), date);
  await page.clock.install();
  await page.clock.setSystemTime(beforeFirstSlot);
  await page.route((url) => url.pathname === "/api/shop/availability", (route) =>
    route.fulfill({ json: [{ dayOfWeek: calendarDate(date).getDay(), startTime: "09:00", endTime: "13:00", isOpen: true }] }),
  );
  await page.route((url) => url.pathname === "/api/barbers/availability", (route) => route.fulfill({ json: [] }));
  await page.route((url) => url.pathname === "/api/appointments/public", (route) => route.fulfill({ json: [] }));

  await loginAdmin(page);
  await openPromotionTab(page);
  await page.getByRole("button", { name: "Hoje", exact: true }).click();
  const slots = page.getByLabel("Vagas disponíveis");
  const firstSlot = slots.getByRole("checkbox", { name: "Selecionar 09:00" });
  const nextSlot = slots.getByRole("checkbox", { name: "Selecionar 09:30" });
  const download = page.getByRole("button", { name: "Descarregar PNG" });
  await expect(firstSlot).toBeChecked();
  await expect(nextSlot).toBeVisible();
  await selectFirstSlots(slots.getByRole("checkbox"), 1);
  await expect(download).toBeEnabled();

  await page.clock.fastForward(70_000);
  await expect(firstSlot).toHaveCount(0);
  await expect(nextSlot).toBeVisible();
  await expect(nextSlot).not.toBeChecked();
  await expect(download).toBeDisabled();
});

test("service and generic stories download the same pixels as their previews", async ({ page }) => {
  test.setTimeout(90000);
  const note = "Nem todos os horários estão disponíveis para todos os serviços.";
  type DrawnText = {
    text: string; x: number; y: number; width: number; align: CanvasTextAlign;
    top: number; bottom: number; contrast: number | null;
  };
  const getCanvasText = () => page.evaluate(() => (window as Window & {
    promotionDrawnText: DrawnText[];
  }).promotionDrawnText);
  const getEncodedSurfaces = () => page.evaluate(() => (window as Window & {
    promotionEncodedSurfaces: boolean[];
  }).promotionEncodedSurfaces);
  await page.addInitScript(() => {
    const nativeText = CanvasRenderingContext2D.prototype.fillText;
    const nativeDrawImage = CanvasRenderingContext2D.prototype.drawImage;
    const nativeToBlob = HTMLCanvasElement.prototype.toBlob;
    const surfaceText = new WeakMap<HTMLCanvasElement, DrawnText[]>();
    const displayedText: DrawnText[] = [];
    const encodedSurfaces: boolean[] = [];
    Object.defineProperty(window, "promotionDrawnText", { value: displayedText });
    Object.defineProperty(window, "promotionEncodedSurfaces", { value: encodedSurfaces });
    HTMLCanvasElement.prototype.toBlob = function (...args) {
      encodedSurfaces.push(this.hasAttribute("data-format"));
      return Reflect.apply(nativeToBlob, this, args);
    };
    CanvasRenderingContext2D.prototype.fillText = function (text, x, y, maxWidth) {
      if (this.canvas.width === 1080 && [1920, 1080].includes(this.canvas.height)) {
        const draws = surfaceText.get(this.canvas) ?? [];
        const metrics = this.measureText(text);
        const top = y - metrics.actualBoundingBoxAscent;
        const bottom = y + metrics.actualBoundingBoxDescent;
        let contrast = null;
        if (text.trim() && typeof this.fillStyle === "string" && /^#[\da-f]{6}$/i.test(this.fillStyle)) {
          const luminance = (r: number, g: number, b: number) => {
            const linear = (value: number) => {
              const normalized = value / 255;
              return normalized <= 0.04045 ? normalized / 12.92 : ((normalized + 0.055) / 1.055) ** 2.4;
            };
            return linear(r) * 0.2126 + linear(g) * 0.7152 + linear(b) * 0.0722;
          };
          const left = Math.max(0, Math.floor(x - metrics.actualBoundingBoxLeft));
          const right = Math.min(this.canvas.width, Math.ceil(x + metrics.actualBoundingBoxRight));
          const yMin = Math.max(0, Math.floor(top));
          const yMax = Math.min(this.canvas.height, Math.ceil(bottom));
          if (left < right && yMin < yMax) {
            const pixels = this.getImageData(left, yMin, right - left, yMax - yMin).data;
            const [red, green, blue] = [1, 3, 5].map((offset) => Number.parseInt((this.fillStyle as string).slice(offset, offset + 2), 16));
            const alpha = this.globalAlpha;
            contrast = Number.POSITIVE_INFINITY;
            for (let i = 0; i < pixels.length; i += 4) {
              const background = luminance(pixels[i], pixels[i + 1], pixels[i + 2]);
              const foreground = luminance(
                red * alpha + pixels[i] * (1 - alpha),
                green * alpha + pixels[i + 1] * (1 - alpha),
                blue * alpha + pixels[i + 2] * (1 - alpha),
              );
              contrast = Math.min(contrast, (Math.max(foreground, background) + 0.05) / (Math.min(foreground, background) + 0.05));
            }
          }
        }
        draws.push({ text, x, y, width: metrics.width, align: this.textAlign, top, bottom, contrast });
        surfaceText.set(this.canvas, draws);
      }
      if (maxWidth === undefined) nativeText.call(this, text, x, y);
      else nativeText.call(this, text, x, y, maxWidth);
    };
    CanvasRenderingContext2D.prototype.drawImage = function (source, ...coordinates: number[]) {
      Reflect.apply(nativeDrawImage, this, [source, ...coordinates]);
      if (source instanceof HTMLCanvasElement && this.canvas.hasAttribute("data-format")) {
        displayedText.splice(0, displayedText.length, ...(surfaceText.get(source) ?? []));
      }
    };
  });

  await page.setViewportSize({ width: 1440, height: 1000 });
  await loginAdmin(page);
  await openPromotionTab(page);
  const bookingWindow = await (await page.request.get("/api/public-booking-window")).json();
  await selectPromotionDate(page, nextDateMatching(bookingWindow.today, (date) => date.getDay() >= 2 && date.getDay() <= 5));
  const service = page.locator("#promotion-service");
  await service.click();
  const specific = page.getByRole("option").filter({ hasText: /· \d+ min/ }).first();
  const serviceName = (await specific.textContent())?.split(" · ")[0] ?? "";
  expect(serviceName).not.toBe("");
  await specific.click();

  const canvas = page.locator("canvas[data-format]");
  const download = page.getByRole("button", { name: "Descarregar PNG" });
  const slots = page.getByLabel("Vagas disponíveis").getByRole("checkbox");
  const artifactDir = process.env.AVAILABILITY_SOCIAL_ARTIFACT_DIR;
  if (artifactDir) await mkdir(artifactDir, { recursive: true });

  const verifyExport = async (label: string, generic: boolean, count: number, format: "story" | "square" = "story") => {
    const height = format === "story" ? 1920 : 1080;
    const chosenTimes = (await selectedSlotLabels(slots)).map((slot) => slot.replace("Selecionar ", "").replace(":", "h"));
    expect(chosenTimes).toHaveLength(count);
    await expect(canvas).toHaveAttribute("data-format", format);
    await expect(download).toBeEnabled();
    const viewport = page.viewportSize()!;
    const bounds = await canvas.boundingBox();
    expect(bounds).not.toBeNull();
    expect(bounds!.x).toBeGreaterThanOrEqual(0);
    expect(bounds!.x + bounds!.width).toBeLessThanOrEqual(viewport.width);
    const prepareStory = page.getByRole("button", { name: "Preparar Story para Instagram" });
    expect(await prepareStory.evaluate((button) => button.scrollWidth <= button.clientWidth + 1)).toBe(true);
    const isTime = ({ text }: DrawnText) => /^\d{2}h\d{2}$/.test(text);
    await expect.poll(async () => {
      const entries = await getCanvasText();
      return {
        hasService: entries.some((entry) => entry.text.includes(serviceName)),
        times: entries.filter(isTime).map(({ text }) => text),
      };
    }).toEqual({ hasService: !generic, times: chosenTimes });
    const recorded = await getCanvasText();
    const drawnTimes = recorded.filter(isTime);
    const noteLines = recorded.filter(({ text }) => text.length > 10 && note.includes(text));
    const dateLine = recorded.find(({ text }) => /, \d{1,2} DE /u.test(text));
    const copy = recorded.filter(({ text }) => text.trim() && !noteLines.some((line) => line.text === text));
    for (const line of copy) {
      expect(line.contrast, `${label}: contraste de "${line.text}"`).toBeGreaterThanOrEqual(4.5);
    }
    expect(noteLines.map(({ text }) => text).join(" ")).toBe(generic ? note : "");
    const action = recorded.find(({ text }) => text === "MARCA ONLINE");
    expect(Boolean(action)).toBe(generic);
    if (action) {
      expect(Math.min(...noteLines.map(({ top }) => top))).toBeGreaterThan(Math.max(...drawnTimes.map(({ bottom }) => bottom)));
      expect(Math.max(...noteLines.map(({ bottom }) => bottom))).toBeLessThan(action.top);
      for (const { x, top, bottom, width, align } of [...noteLines, action]) {
        const safe = format === "story" ? { left: 65, right: 1015, top: 269, bottom: 1248 } : { left: 50, right: 1030, top: 50, bottom: 1030 };
        expect(align).toBe("center");
        expect(x - width / 2).toBeGreaterThanOrEqual(safe.left);
        expect(x + width / 2).toBeLessThanOrEqual(safe.right);
        expect(top).toBeGreaterThanOrEqual(safe.top);
        expect(bottom).toBeLessThanOrEqual(safe.bottom);
      }
      for (const line of noteLines) {
        expect(line.contrast, `${label}: ${line.text}`).toBeGreaterThanOrEqual(4.5);
      }
    }
    const preview = await canvas.evaluate((element: HTMLCanvasElement) => element.toDataURL("image/png").split(",")[1]);
    const previousEncodings = (await getEncodedSurfaces()).length;
    const [png] = await Promise.all([page.waitForEvent("download"), download.click()]);
    expect(await png.failure(), label).toBeNull();
    expect((await getEncodedSurfaces()).slice(previousEncodings), label).toEqual([true]);
    const pngPath = await png.path();
    expect(pngPath).not.toBeNull();
    const dimensions = await pngDimensions(pngPath!);
    const downloadedBytes = await readFile(pngPath!);
    const previewBytes = Buffer.from(preview, "base64");
    expect(dimensions).toEqual({ width: 1080, height });
    expect(downloadedBytes.equals(previewBytes)).toBe(true);
    if (artifactDir) {
      await png.saveAs(join(artifactDir, label + ".png"));
      await writeFile(join(artifactDir, label + "-canvas.png"), previewBytes);
      const hideToast = await page.addStyleTag({ content: '[role="region"][aria-label^="Notifications"] { display: none !important; }' });
      try {
        await canvas.screenshot({ path: join(artifactDir, label + "-preview.png") });
      } finally {
        await hideToast.evaluate((element) => element.remove());
      }
      await writeFile(join(artifactDir, label + "-evidence.json"), JSON.stringify({
        suggestedFilename: png.suggestedFilename(),
        dimensions,
        viewport,
        previewWidth: bounds!.width,
        downloadBytes: downloadedBytes.length,
        downloadSha256: createHash("sha256").update(downloadedBytes).digest("hex"),
        previewSha256: createHash("sha256").update(previewBytes).digest("hex"),
        identicalBytes: downloadedBytes.equals(previewBytes),
        service: generic ? null : serviceName,
        note: noteLines.map(({ text }) => text).join(" "),
        slots: drawnTimes.map(({ text, y }) => ({ text, y })),
        noteAndAction: [...noteLines, ...(action ? [action] : [])],
        date: dateLine,
        minimumCopyContrast: Math.min(...copy.map(({ contrast }) => contrast!)),
      }, null, 2) + "\n");
    }
  };

  await selectFirstSlots(slots, 4);
  await page.getByRole("button", { name: /Premium/ }).click();
  await page.getByTestId("availability-social-customizer").locator("summary").click();
  const importField = page.getByLabel("Importar imagem de fundo");
  await importField.setInputFiles(backgroundFixture);
  await expect(canvas).toHaveAttribute("data-custom-background", "true");
  await verifyExport("story-com-servico", false, 4);

  const releasePreview = await page.evaluateHandle(() => {
    const loadFonts = document.fonts.load;
    const pending = Promise.withResolvers<void>();
    document.fonts.load = async (...args) => {
      await pending.promise;
      return loadFonts.apply(document.fonts, args);
    };
    return () => {
      document.fonts.load = loadFonts;
      pending.resolve();
    };
  });
  try {
    await service.click();
    await page.getByRole("option", { name: "Sem serviço específico" }).click();
    await expect(download).toBeDisabled();
  } finally {
    await releasePreview.evaluate((release) => release());
    await releasePreview.dispose();
  }
  await page.setViewportSize({ width: 390, height: 844 });
  await selectFirstSlots(slots, 4);
  await verifyExport("story-sem-servico-quatro-fotografia", true, 4);
  await page.getByRole("button", { name: /Publicação quadrada/ }).click();
  await verifyExport("quadrado-sem-servico-quatro-fotografia", true, 4, "square");

  const lightPng = await page.evaluate(() => {
    const lightCanvas = document.createElement("canvas");
    lightCanvas.width = 1080;
    lightCanvas.height = 1920;
    const ctx = lightCanvas.getContext("2d")!;
    ctx.fillStyle = "#ffffff";
    ctx.fillRect(0, 0, 1080, 1920);
    return lightCanvas.toDataURL("image/png").split(",")[1];
  });
  await importField.setInputFiles({ name: "claro-qa.png", mimeType: "image/png", buffer: Buffer.from(lightPng, "base64") });
  await expect(page.getByText("claro-qa.png", { exact: true })).toBeVisible();
  const dimming = page.getByRole("slider").and(page.locator('[aria-valuemin="45"][aria-valuemax="85"]'));
  await dimming.press("Home");
  await expect(dimming).toHaveAttribute("aria-valuenow", "45");
  await selectFirstSlots(slots, 8);
  for (const model of ["Premium", "Clássico", "Moderno"]) {
    const label = model.toLowerCase();
    await page.getByRole("button", { name: new RegExp(model) }).click();
    await page.getByRole("button", { name: /Publicação quadrada/ }).click();
    await verifyExport(`quadrado-sem-servico-claro-${label}`, true, 8, "square");
    await page.getByRole("button", { name: /Story vertical/ }).click();
    await verifyExport(`story-sem-servico-claro-${label}`, true, 8);
  }

  await page.getByRole("button", { name: /Premium/ }).click();
  await service.click();
  await page.getByRole("option", { name: new RegExp(serviceName.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")) }).click();
  await selectFirstSlots(slots, 4);
  await verifyExport("story-com-servico-claro-premium", false, 4);
  await service.click();
  await page.getByRole("option", { name: "Sem serviço específico" }).click();

  const mixedPng = await page.evaluate(() => {
    const mixed = document.createElement("canvas");
    mixed.width = 1080;
    mixed.height = 1920;
    const ctx = mixed.getContext("2d")!;
    ctx.fillStyle = "#000";
    ctx.fillRect(0, 0, mixed.width, mixed.height);
    ctx.fillStyle = "#fff";
    for (let x = 0; x < mixed.width; x += 38) ctx.fillRect(x, 0, 16, mixed.height);
    return mixed.toDataURL("image/png").split(",")[1];
  });
  await importField.setInputFiles({ name: "alto-contraste-qa.png", mimeType: "image/png", buffer: Buffer.from(mixedPng, "base64") });
  await expect(page.getByText("alto-contraste-qa.png", { exact: true })).toBeVisible();
  await selectFirstSlots(slots, 4);
  await verifyExport("story-sem-servico-contraste-misto-premium", true, 4);

  await page.getByRole("button", { name: "Remover fundo" }).click();
  await expect(canvas).toHaveAttribute("data-custom-background", "false");
  await page.getByRole("button", { name: /Clássico/ }).click();
  await selectFirstSlots(slots, 1);
  await page.setViewportSize({ width: 320, height: 844 });
  await verifyExport("story-sem-servico-um-escuro", true, 1);
  await page.getByRole("button", { name: /Publicação quadrada/ }).click();
  await verifyExport("quadrado-sem-servico-um-escuro", true, 1, "square");
  await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth + 1)).toBe(true);
});


test("export refuses a slot occupied after the preview", async ({page}) => {
  await loginAdmin(page);
  await page.getByRole("tab", {name:"Divulgar vagas"}).click();
  const window=await (await page.request.get("/api/public-booking-window")).json();
  const future=nextDateMatching(window.today,date=>date.getDay()>=2&&date.getDay()<=5);
  await selectPromotionDate(page,future);
  const checkboxes=page.locator('[aria-label="Vagas disponíveis"]').getByRole("checkbox");
  await expect(checkboxes.first()).toBeVisible();
  await selectFirstSlots(checkboxes,1);
  const download=page.getByRole("button",{name:/Descarregar PNG/i}).first();
  await expect(download).toBeEnabled();
  const selected=(await selectedSlotLabels(checkboxes))[0].replace("Selecionar ","");
  const barbers=await (await page.request.get("/api/barbers")).json();
  await page.route(url=>url.pathname==="/api/appointments/public",async route=>{
    await route.fulfill({json:barbers.map((barber:any,index:number)=>({id:-100-index,barberId:barber.id,startTime:future+"T"+selected+":00.000Z",duration:720,serviceId:null}))});
  });
  let downloads=0;page.on("download",()=>downloads++);
  await download.click();
  await expect(page.getByRole("alert").filter({hasText:/Uma das vagas deixou de estar disponível/})).toBeVisible({timeout:10000});
  expect(downloads).toBe(0);
});
