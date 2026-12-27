import { notificationOperatorTestHeaders } from "../helpers/notification-operator";
import { expect, test, type APIRequestContext, type Locator, type Page } from "@playwright/test";
import ExcelJS from "exceljs";
import { calendarTimeInTimeZone, getAvailableTimeSlots } from "../../client/src/lib/availability";
import { formatAppointmentForEmail } from "../../server/email";
import { parseMultiLocationConfig } from "../../shared/multi-location-config";

test.describe("configuração multi-localização", () => {
  test("mantém uma única localização por omissão e valida os limites", async ({ request }) => {
    expect(parseMultiLocationConfig({})).toEqual({ enabled: false, maxLocations: 1 });
    expect(parseMultiLocationConfig({
      MULTI_LOCATION_ENABLED: "true",
      MAX_LOCATIONS: "3",
    })).toEqual({ enabled: true, maxLocations: 3 });
    expect(parseMultiLocationConfig({ MULTI_LOCATION_ENABLED: "false", MAX_LOCATIONS: "invalid" }))
      .toEqual({ enabled: false, maxLocations: 1 });
    expect(() => parseMultiLocationConfig({ MULTI_LOCATION_ENABLED: "true", MAX_LOCATIONS: "0" })).toThrow(/entre 1 e 50/);
    expect(() => parseMultiLocationConfig({ MULTI_LOCATION_ENABLED: "true", MAX_LOCATIONS: "3.5" })).toThrow(/entre 1 e 50/);

    const response = await request.get("/api/multi-location/config");
    expect(response.ok(), await response.text()).toBe(true);
    expect(await response.json()).toEqual({
      enabled: false,
      maxLocations: 1,
      publicUrl: new URL(response.url()).origin,
      bookingSlotIntervalMinutes: 30,
      recurringExpensesEnabled: false,
      singleLocationManagementEnabled: true,
      cancellationPolicyHours: 4,
      lateArrivalPolicy: null,
      privacyPolicyUrl: null,
    });
  });
});

async function expectNoHorizontalOverflow(page: Page) {
  try {
    await expect.poll(async () => page.evaluate(() =>
      document.documentElement.scrollWidth <= document.documentElement.clientWidth + 1,
    )).toBe(true);
  } catch (error) {
    const overflowReport = await page.evaluate(() => {
      const viewportWidth = document.documentElement.clientWidth;
      const offenders = Array.from(document.querySelectorAll("body *"))
        .map((element) => {
          const rect = element.getBoundingClientRect();
          const htmlElement = element as HTMLElement;
          return {
            tag: element.tagName.toLowerCase(),
            className: htmlElement.className?.toString().slice(0, 160) || "",
            text: (htmlElement.innerText || element.textContent || "").replace(/\s+/g, " ").trim().slice(0, 120),
            left: Math.round(rect.left),
            right: Math.round(rect.right),
            width: Math.round(rect.width),
          };
        })
        .filter((item) => item.right > viewportWidth + 1 || item.left < -1)
        .sort((a, b) => Math.max(b.right - viewportWidth, -b.left) - Math.max(a.right - viewportWidth, -a.left))
        .slice(0, 8);

      return {
        viewportWidth,
        scrollWidth: document.documentElement.scrollWidth,
        offenders,
      };
    });

    throw new Error(`${error instanceof Error ? error.message : String(error)}\nHorizontal overflow report:\n${JSON.stringify(overflowReport, null, 2)}`);
  }
}

async function expectNoBrokenImages(page: Page) {
  await page.waitForFunction(() => Array.from(document.images).every((image) => image.complete));
  const brokenImages = await page.evaluate(() =>
    Array.from(document.images)
      .filter((image) => image.naturalWidth === 0)
      .map((image) => image.alt || image.currentSrc || image.src),
  );

  expect(brokenImages).toEqual([]);
}

async function loginAdmin(page: Page) {
  await page.goto("/admin");
  await page.getByPlaceholder("Introduza o email ou nome de utilizador").fill("admin");
  await page.locator('input[type="password"]').fill("Playwright-Test-Admin-2026!");
  await page.getByRole("button", { name: "Entrar" }).click();
  await expect(page.getByRole("tab", { name: "Agenda" })).toBeVisible();
}

async function loginAdminRequest(request: APIRequestContext) {
  const loginResponse = await request.post("/api/admin/login", {
    data: { username: "admin", password: "Playwright-Test-Admin-2026!" },
  });
  expect(loginResponse.ok()).toBe(true);
}

async function selectPhoneCountry(
  page: Page,
  trigger: Locator,
  search: string,
  expectedDialCode: string,
) {
  await trigger.click();
  const searchInput = page.getByRole("combobox", { name: "Pesquisar país ou indicativo" });
  await expect(searchInput).toBeVisible();
  await searchInput.fill(search);
  const option = page.getByRole("option").filter({ hasText: expectedDialCode }).first();
  await expect(option).toBeVisible();
  await option.click();
  await expect(trigger).toContainText(expectedDialCode);
}

function currentWeekThursdayIso(hour = 10, minute = 0) {
  const now = new Date();
  const monday = new Date(now);
  const currentDay = now.getDay();
  const offsetToMonday = currentDay === 0 ? -6 : 1 - currentDay;
  monday.setDate(now.getDate() + offsetToMonday);

  const thursday = new Date(monday);
  thursday.setDate(monday.getDate() + 3);
  thursday.setHours(hour, minute, 0, 0);
  return thursday.toISOString();
}

function futureThursdayIso(weeksAhead = 3, hour = 10, minute = 0) {
  const date = new Date(currentWeekThursdayIso(hour, minute));
  date.setDate(date.getDate() + weeksAhead * 7);
  return date.toISOString();
}

function futureWeekdayIso(dayOffsetFromThursday: number, weeksAhead = 3, hour = 10, minute = 0) {
  const date = new Date(futureThursdayIso(weeksAhead, hour, minute));
  date.setDate(date.getDate() + dayOffsetFromThursday);
  return date.toISOString();
}

function dateKeyFromIso(isoDate: string) {
  return isoDate.slice(0, 10);
}

function localDateKey(date: Date) {
  return [
    String(date.getFullYear()),
    String(date.getMonth() + 1).padStart(2, "0"),
    String(date.getDate()).padStart(2, "0"),
  ].join("-");
}

function dateLabelFromIso(isoDate: string) {
  const date = new Date(isoDate);
  return [
    String(date.getDate()).padStart(2, "0"),
    String(date.getMonth() + 1).padStart(2, "0"),
    String(date.getFullYear()),
  ].join("/");
}

function dateLabelFromDateKey(dayKey: string) {
  const [year, month, day] = dayKey.split("-");
  return `${day}/${month}/${year}`;
}

function normalizedCellText(value: unknown) {
  return String(value ?? "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();
}

function getCellValueByFirstColumnLabel(sheet: ExcelJS.Worksheet, label: string, valueColumn = 2) {
  const expectedLabel = normalizedCellText(label);
  let foundValue: ExcelJS.CellValue | undefined;
  sheet.eachRow((row) => {
    if (foundValue !== undefined) return;
    const cellLabel = normalizedCellText(row.getCell(1).value);
    if (cellLabel === expectedLabel || cellLabel.startsWith(expectedLabel)) {
      foundValue = row.getCell(valueColumn).value;
    }
  });
  return foundValue;
}

function getHeaderRow(sheet: ExcelJS.Worksheet, firstHeader: string) {
  const expectedHeader = normalizedCellText(firstHeader);
  let headerRow: ExcelJS.Row | undefined;
  sheet.eachRow((row) => {
    if (!headerRow && normalizedCellText(row.getCell(1).value) === expectedHeader) {
      headerRow = row;
    }
  });
  if (!headerRow) throw new Error(`Header ${firstHeader} not found in ${sheet.name}`);
  return headerRow;
}

function getCompatibleBarberAndService(barbers: any[], services: any[]) {
  for (const barber of barbers) {
    const service = services.find((item: any) =>
      !Array.isArray(barber.serviceIds) ||
      barber.serviceIds.length === 0 ||
      barber.serviceIds.includes(item.id),
    );
    if (barber?.isVisible !== false && service?.isVisible !== false) {
      return { barber, service };
    }
  }

  throw new Error("Could not find a compatible visible barber and service");
}

async function selectAgendaDay(page: Page, isoDate = futureThursdayIso(1)) {
  const date = new Date(isoDate);
  const dayKey = localDateKey(date);
  await navigateAgendaToWeek(page, dayKey);
  const dayButtons = page.getByTestId(`weekly-agenda-day-${dayKey}`);
  const visibleDayButton = dayButtons.filter({ visible: true }).first();
  if (await visibleDayButton.count()) {
    await expect(visibleDayButton).toBeVisible();
    await visibleDayButton.click();
    return;
  }

  await expect(page.getByText(dateLabelFromIso(isoDate)).filter({ visible: true })).toBeVisible();
}

async function navigateAgendaToWeek(page: Page, dayKey: string) {
  const visibleDayButton = () => page.getByTestId(`weekly-agenda-day-${dayKey}`).filter({ visible: true });
  const visibleDayLabel = () => page.getByTestId("day-agenda-mobile").getByText(dateLabelFromDateKey(dayKey)).filter({ visible: true });
  const targetIsVisible = async () => (await visibleDayButton().count()) > 0 || (await visibleDayLabel().count()) > 0;

  if (await targetIsVisible()) {
    return;
  }

  await page.getByRole("button", { name: "Hoje" }).click();
  if (await targetIsVisible()) {
    return;
  }

  const targetDate = new Date(`${dayKey}T12:00:00`);
  const today = new Date();
  today.setHours(12, 0, 0, 0);
  const directionButton = targetDate >= today ? "Semana seguinte" : "Semana anterior";

  for (let attempt = 0; attempt < 80; attempt += 1) {
    // Wait for the loaded week, including the mobile layout which renders dates as text.
    const firstDay = page.locator('button[data-testid^="weekly-agenda-day-"]:visible')
      .or(page.getByTestId("day-agenda-mobile").getByText(/\d{2}\/\d{2}\/\d{4}$/).filter({ visible:true })).first();
    const previous = await firstDay.innerText();
    await page.getByRole("button", { name: directionButton }).click();
    await expect.poll(async () => (await firstDay.innerText()) !== previous).toBe(true);
    if (await targetIsVisible()) {
      return;
    }
  }

  throw new Error(`Could not navigate weekly agenda to ${dayKey}`);
}

async function advanceAgendaToNextOpenDay(page: Page, minimumDaysAhead = 1) {
  const today = new Date();
  today.setHours(0, 0, 0, 0);
  const target = new Date(today);
  target.setDate(target.getDate() + minimumDaysAhead);
  while (target.getDay() === 0) {
    target.setDate(target.getDate() + 1);
  }
  target.setHours(12, 0, 0, 0);

  await selectAgendaDay(page, target.toISOString());

  return target;
}

function lisbonDateTimeParts(isoDate: string) {
  return Object.fromEntries(
    new Intl.DateTimeFormat("en-GB", {
      timeZone: "Europe/Lisbon",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      hourCycle: "h23",
    }).formatToParts(new Date(isoDate)).map((part) => [part.type, part.value]),
  );
}

async function createManualAppointmentForCurrentWeek(
  request: APIRequestContext,
  options: { name?: string; phone?: string; email?: string; hour?: number; minute?: number; allowOutsideHours?: boolean; barberId?: number } = {},
) {
  await loginAdminRequest(request);

  const [barbersResponse, servicesResponse] = await Promise.all([
    request.get("/api/barbers?includeHidden=true"),
    request.get("/api/services?includeHidden=true"),
  ]);
  expect(barbersResponse.ok()).toBe(true);
  expect(servicesResponse.ok()).toBe(true);

  const [barber] = await barbersResponse.json();
  const [service] = await servicesResponse.json();

  const createResponse = await request.post("/api/appointments/block", {
    data: {
      barberId: options.barberId ?? barber.id,
      serviceId: service.id,
      startTime: futureThursdayIso(1, options.hour ?? 10, options.minute ?? 0),
      name: options.name || "Agenda Click QA",
      phone: options.phone ?? "912695705",
      customerEmail: options.email ?? "",
      isManualBooking: true,
      allowOutsideHours: options.allowOutsideHours,
    },
  });
  expect(createResponse.ok(), await createResponse.text()).toBe(true);
}

async function createExportAppointment(
  request: APIRequestContext,
  data: { name: string; phone: string; startTime: string },
) {
  const servicesResponse = await request.get("/api/services");
  expect(servicesResponse.ok()).toBe(true);

  const [service] = await servicesResponse.json();
  expect(service).toBeTruthy();

  const suffix = `${Date.now()}-${Math.floor(Math.random() * 1000)}`;
  const createBarberResponse = await request.post("/api/barbers", {
    data: {
      name: `Agenda Export ${suffix}`,
      specialty: "Agenda de testes",
      email: `agenda-export-${suffix}@example.com`,
      color: "#38BDF8",
      isVisible: true,
      serviceIds: [service.id],
    },
  });
  expect(createBarberResponse.ok(), await createBarberResponse.text()).toBe(true);
  const barber = await createBarberResponse.json();

  const createResponse = await request.post("/api/appointments/block", {
    data: {
      barberId: barber.id,
      serviceId: service.id,
      startTime: data.startTime,
      name: data.name,
      phone: data.phone,
      isManualBooking: true,
    },
  });
  expect(createResponse.ok(), await createResponse.text()).toBe(true);

  const appointmentsResponse = await request.get(`/api/appointments?date=${dateKeyFromIso(data.startTime)}`);
  expect(appointmentsResponse.ok()).toBe(true);
  const appointments = await appointmentsResponse.json();
  const appointment = appointments.find((item: any) => item.customerName === data.name);
  expect(appointment).toBeTruthy();

  return { appointment, barber, service };
}

async function createConcurrentManualAppointmentsForCurrentWeek(request: APIRequestContext) {
  await loginAdminRequest(request);
  const appointmentStart = futureThursdayIso(1, 11, 0);

  const [barbersResponse, servicesResponse] = await Promise.all([
    request.get("/api/barbers?includeHidden=true"),
    request.get("/api/services?includeHidden=true"),
  ]);
  expect(barbersResponse.ok()).toBe(true);
  expect(servicesResponse.ok()).toBe(true);

  const barbers = await barbersResponse.json();
  const services = await servicesResponse.json();
  const defaultService = services[0];
  expect(defaultService).toBeTruthy();

  const visibleBarbers = barbers.filter((barber: any) => barber.isVisible !== false);
  const testColors = ["#2DD4BF", "#F97316", "#A855F7"];
  while (visibleBarbers.length < 3) {
    const index = visibleBarbers.length;
    const createBarberResponse = await request.post("/api/barbers", {
      data: {
        name: `Barbeiro Grupo ${index + 1}`,
        specialty: "Teste de agenda",
        color: testColors[index] || "#D4AF37",
        isVisible: true,
        serviceIds: [defaultService.id],
      },
    });
    expect(createBarberResponse.ok()).toBe(true);
    visibleBarbers.push(await createBarberResponse.json());
  }

  visibleBarbers.splice(3);
  expect(visibleBarbers.length).toBeGreaterThanOrEqual(3);

  for (const [index, barber] of visibleBarbers.entries()) {
    const service = services.find((item: any) =>
      !Array.isArray(barber.serviceIds) ||
      barber.serviceIds.length === 0 ||
      barber.serviceIds.includes(item.id),
    ) || services[0];

    const createResponse = await request.post("/api/appointments/block", {
      data: {
        barberId: barber.id,
        serviceId: service.id,
        startTime: appointmentStart,
        name: `Grupo Agenda ${index + 1}`,
        phone: `91269572${index}`,
        isManualBooking: true,
      },
    });
    expect(createResponse.ok()).toBe(true);
  }

  return appointmentStart;
}

async function openManualBookingFromAgendaSlot(page: Page, isoDate: string, time: string) {
  await selectAgendaDay(page, isoDate);
  const dateLabel = dateLabelFromIso(isoDate);
  const slotButton = page.locator(
    `button[aria-label^="Criar marcação para"][aria-label*="${dateLabel}"][aria-label$="às ${time}"]`,
  ).first();
  await expect(slotButton).toBeVisible();
  await slotButton.click();

  const dialog = page.getByRole("dialog", { name: "Nova marcação" });
  await expect(dialog).toBeVisible();
  return dialog;
}

async function selectDialogOption(page: Page, dialog: Locator, index: number, optionName: string) {
  await dialog.getByRole("combobox").nth(index).click();
  await page.getByRole("option", { name: optionName }).click();
}

async function clickFirstEnabledManualTime(dialog: Locator, excludedTimes: string[] = []) {
  const timeButtons = dialog.locator("button").filter({ hasText: /^\d{2}:\d{2}$/ });
  const count = await timeButtons.count();
  for (let index = 0; index < count; index += 1) {
    const button = timeButtons.nth(index);
    const label = (await button.textContent())?.trim() ?? "";
    if (!excludedTimes.includes(label) && await button.isEnabled()) {
      await button.click();
      return label;
    }
  }

  throw new Error("Could not find an enabled manual booking time");
}

test.describe("public booking flow", () => {
  test("completes a real customer booking and cancellation through the UI", async ({ page, request }) => {
    const [barbersResponse, servicesResponse, locationsResponse] = await Promise.all([
      request.get("/api/barbers"),
      request.get("/api/services"),
      request.get("/api/locations?purpose=booking"),
    ]);
    expect(barbersResponse.ok()).toBe(true);
    expect(servicesResponse.ok()).toBe(true);
    expect(locationsResponse.ok()).toBe(true);

    const barbers = await barbersResponse.json();
    const services = await servicesResponse.json();
    const locations = await locationsResponse.json();
    expect(locations).toHaveLength(1);
    const barber = barbers.find((item: any) =>
      item.isVisible !== false && services.some((service: any) =>
        !Array.isArray(item.serviceIds) || item.serviceIds.length === 0 || item.serviceIds.includes(service.id),
      ),
    );
    const service = services.find((item: any) =>
      !Array.isArray(barber?.serviceIds) || barber.serviceIds.length === 0 || barber.serviceIds.includes(item.id),
    );
    expect(barber).toBeTruthy();
    expect(service).toBeTruthy();

    const startTime = futureThursdayIso(38, 16, 0);
    const createResponsePromise = page.waitForResponse((response) =>
      response.url().endsWith("/api/appointments") && response.request().method() === "POST",
    );
    await page.goto(
      `/book?barberId=${barber.id}&serviceId=${service.id}&date=${dateKeyFromIso(startTime)}&time=16:00`,
    );
    await expect(page.getByText("Resumo da Marcação")).toBeVisible();
    await page.getByPlaceholder("O seu nome").fill("Fluxo UI QA");
    await page.getByPlaceholder("912 345 678").fill("912695760");
    await page.getByPlaceholder("exemplo@email.com").fill("fluxo-ui@example.com");
    await expect(page.getByText(
      "Pretende receber confirmações e lembretes por WhatsApp ou SMS?",
    )).toBeVisible();
    await expect(page.getByText(/O indicativo é adicionado automaticamente/)).toHaveCount(0);
    await expect(page.getByRole("checkbox", { name: /WhatsApp/i })).toHaveCount(0);
    await expect(page.getByText("A sua marcação está garantida. Se precisar de ajuda, contacte a barbearia.", { exact: true })).toHaveCount(0);
    const policies = page.getByRole("region", { name: "Condições da marcação" });
    const details = page.locator(".booking-channel-actions details");
    for (const section of [policies.locator("details"), details]) {
      await expect(section).toHaveJSProperty("open", false);
      await section.locator("summary").press("Enter");
      await expect(section).toHaveJSProperty("open", true);
    }
    await expect(details).toContainText("alterações à marcação");
    await expect(details.locator("strong")).toBeVisible();
    await expect(policies.getByText(/dados de contacto/)).toBeVisible();
    await details.locator("summary").press("Space");
    await expect(details).toHaveJSProperty("open", false);
    await expect(page.getByPlaceholder("O seu nome")).toHaveValue("Fluxo UI QA");
    await page.getByRole("button", { name: "Confirmar e receber notificações" }).click();

    const createResponse = await createResponsePromise;
    expect(createResponse.status(), await createResponse.text()).toBe(201);
    const appointment = await createResponse.json();
    expect(appointment.locationId).toBe(locations[0].id);
    expect(appointment.whatsappOptIn).toBe(true);
    expect(appointment.whatsappOptInAt).toBeTruthy();
    await expect(page.getByRole("heading", { name: "Marcação confirmada!", exact: true })).toBeVisible();
    await expect(page.getByText("A marcação foi registada. Se indicou um canal de comunicação, poderá receber a confirmação por esse canal.")).toBeVisible();
    await expect(page.getByText("A sua marcação está garantida. Se precisar de ajuda, contacte a barbearia.", { exact: true })).toBeVisible();

    await page.goto(`/reschedule/${appointment.cancelToken}`);
    await expect(page.getByText(/Atual: .*16:00h/)).toBeVisible();
    await expect(page.getByRole("button", { name: "Cancelar marcação" })).toBeVisible();
    await page.getByRole("button", { name: "Cancelar marcação" }).click();
    await expect(page.getByRole("heading", { name: "Cancelar marcação" })).toBeVisible();
    await expect(page.getByText("Confirme os dados da marcação antes de cancelar.")).toBeVisible();
    await expect(page.getByText(/16:00h/)).toBeVisible();
    await expect(page.getByText(barber.name)).toBeVisible();
    await expect(page.getByText(service.name)).toBeVisible();
    await expect(page.getByRole("button", { name: "Reagendar" })).toHaveCount(0);
    await expect(page.getByRole("button", { name: "Manter marcação" })).toBeVisible();
    await page.getByRole("button", { name: "Cancelar marcação" }).click();
    await expect(page.getByRole("heading", { name: "Marcação Cancelada" })).toBeVisible();

    await page.reload();
    await expect(page.getByRole("heading", { name: "Marcação Cancelada" })).toBeVisible();
    await expect(page.getByText(/já se encontra cancelada/i)).toBeVisible();
  });

  test("offers optional WhatsApp consent and keeps email optional", async ({ page }) => {
    const bookingDate = dateKeyFromIso(futureThursdayIso(39, 15, 30));
    await page.goto(`/book?barberId=1&serviceId=1&date=${bookingDate}&time=15:30`);

    await expect(page.getByText(
      "Notificações opcionais e sem publicidade. Se indicar email, poderá também receber informações por esse canal.",
    )).toBeVisible();
    await expect(page.getByText(
      "Pretende receber confirmações e lembretes por WhatsApp ou SMS?",
    )).toBeVisible();
    await expect(page.getByText(/O indicativo é adicionado automaticamente/)).toHaveCount(0);
    await expect(page.getByRole("checkbox", { name: /WhatsApp/i })).toHaveCount(0);

    let submittedBooking: Record<string, unknown> | undefined;
    await page.route("**/api/appointments", async (route) => {
      if (route.request().method() !== "POST") return route.continue();
      submittedBooking = route.request().postDataJSON();
      await route.fulfill({
        status: 201,
        contentType: "application/json",
        body: JSON.stringify({ id: 999999, cancelToken: "email-optional-test" }),
      });
    });

    await page.getByPlaceholder("O seu nome").fill("Cliente Sem Email");
    await page.getByPlaceholder("912 345 678").fill("912695761");
    await expect(page.getByText("A sua marcação está garantida. Se precisar de ajuda, contacte a barbearia.", { exact: true })).toHaveCount(0);
    await page.getByRole("button", { name: "Confirmar sem WhatsApp/SMS" }).click();

    await expect(page.getByRole("heading", { name: "Marcação confirmada!", exact: true })).toBeVisible();
    expect(submittedBooking).toMatchObject({ notificationChoice:"silent", smsOptIn:false, whatsappOptIn: false, customerPhone: "+351912695761" });
    expect(submittedBooking).not.toHaveProperty("customerEmail");
    await expect(page.getByText("A marcação foi registada. Se indicou um canal de comunicação, poderá receber a confirmação por esse canal.")).toBeVisible();
    await expect(page.getByText("A sua marcação está garantida. Se precisar de ajuda, contacte a barbearia.", { exact: true })).toBeVisible();
  });

  test("persists a public booking without WhatsApp opt-in or email", async ({ request }) => {
    const [barbersResponse, servicesResponse] = await Promise.all([
      request.get("/api/barbers"),
      request.get("/api/services"),
    ]);
    const { barber, service } = getCompatibleBarberAndService(
      await barbersResponse.json(),
      await servicesResponse.json(),
    );
    const missingPhoneResponse = await request.post("/api/appointments", {
      data: {
        barberId: barber.id,
        serviceId: service.id,
        startTime: futureThursdayIso(40, 15, 0),
        customerName: "Sem Telemóvel QA",
        customerPhone: "",
        customerEmail: "sem-telemovel@example.com",
      },
    });
    expect(missingPhoneResponse.status()).toBe(400);
    expect(await missingPhoneResponse.json()).toMatchObject({ field: "customerPhone" });

    const createResponse = await request.post("/api/appointments", {
      data: {
        barberId: barber.id,
        serviceId: service.id,
        startTime: futureThursdayIso(40, 15, 30),
        customerName: "WhatsApp Sem Email QA",
        customerPhone: "+351912695762",
        whatsappOptIn: false,
      },
    });
    expect(createResponse.status(), await createResponse.text()).toBe(201);
    const appointment = await createResponse.json();
    expect(appointment.whatsappOptIn).toBe(false);
    expect(appointment.whatsappOptInAt).toBeNull();
    expect(appointment.customerEmail).toBeNull();
    expect(appointment.status).toBe("booked");

    await loginAdminRequest(request);
    await expect.poll(async () => {
      const response = await request.get("/api/admin/audit-logs?limit=100");
      const entry = (await response.json()).find((log: any) =>
        log.action === "appointment.created_online" && log.entityId === appointment.id,
      );
      return entry ? JSON.parse(entry.metadata || "{}").whatsappOptInSource : undefined;
    }).toBeNull();

    const cleanupResponse = await request.post(`/api/appointments/cancel/${appointment.cancelToken}`);
    expect(cleanupResponse.ok(), await cleanupResponse.text()).toBe(true);
  });

  test("refuses a blacklisted contact in the real public booking UI without occupying the slot", async ({ page, request }) => {
    await loginAdminRequest(request);
    const phone = "912695759";
    const email = "blacklist-ui@example.com";
    const blockResponse = await request.post("/api/admin/blacklist", {
      data: {
        phone,
        email,
        reason: "Teste público pela interface",
        cancelFutureAppointments: false,
      },
    });
    expect(blockResponse.status(), await blockResponse.text()).toBe(201);
    const blacklistEntry = await blockResponse.json();

    const [barbersResponse, servicesResponse] = await Promise.all([
      request.get("/api/barbers"),
      request.get("/api/services"),
    ]);
    const [barber] = await barbersResponse.json();
    const services = await servicesResponse.json();
    const service = services.find((item: any) =>
      !Array.isArray(barber.serviceIds) || barber.serviceIds.length === 0 || barber.serviceIds.includes(item.id),
    );
    const startTime = futureThursdayIso(37, 15, 0);

    await page.goto(
      `/book?barberId=${barber.id}&serviceId=${service.id}&date=${dateKeyFromIso(startTime)}&time=15:00`,
    );
    await page.getByPlaceholder("O seu nome").fill("Bloqueado UI QA");
    await page.getByPlaceholder("912 345 678").fill(phone);
    await page.getByPlaceholder("exemplo@email.com").fill(email.toUpperCase());
    const rejectedResponsePromise = page.waitForResponse((response) =>
      response.url().endsWith("/api/appointments") && response.request().method() === "POST",
    );
    await page.getByRole("button", { name: "Confirmar sem WhatsApp/SMS" }).click();
    const rejectedResponse = await rejectedResponsePromise;
    expect(rejectedResponse.status()).toBe(403);
    await expect(page.getByText("Erro na marcação", { exact: true })).toBeVisible();
    await expect(page.getByLabel("Notificações (F8)").getByText(
      "Não é possível realizar a marcação online. Contacte a barbearia.",
      { exact: true },
    )).toBeVisible();
    await expect(page.getByText("Resumo da Marcação")).toBeVisible();

    const appointmentsResponse = await request.get(`/api/appointments?date=${dateKeyFromIso(startTime)}`);
    expect(appointmentsResponse.ok()).toBe(true);
    expect((await appointmentsResponse.json()).some((item: any) => item.customerName === "Bloqueado UI QA")).toBe(false);

    const cleanupResponse = await request.delete(`/api/admin/blacklist/${blacklistEntry.id}`);
    expect(cleanupResponse.ok()).toBe(true);
  });

  test("opens /booking and stays responsive on desktop and mobile", async ({ page }, testInfo) => {
    const viewports = [
      { width: 390, height: 844 },
      { width: 768, height: 1024 },
      { width: 820, height: 1180 },
      { width: 1024, height: 900 },
      { width: 1440, height: 900 },
      { width: 1920, height: 1080 },
    ];

    for (const viewport of viewports) {
      await page.setViewportSize(viewport);
      await page.goto("/booking");

      await expect(page.getByRole("heading", { name: "Selecione o barbeiro" })).toBeVisible();
      await expect(page.getByRole("heading", { name: "Onde quer marcar?" })).toHaveCount(0);
      await expect(page.getByRole("button", { name: "Mudar loja" })).toHaveCount(0);
      await expect(page.getByTestId("public-booking-header")).toBeVisible();
      await expect(page.getByTestId("booking-stepper")).toBeVisible();
      await expect(page.getByTestId("booking-step-content")).toBeVisible();
      await expect(page.getByTestId("booking-actions").getByRole("button", { name: "Seguinte" })).toBeDisabled();
      await expectNoHorizontalOverflow(page);
      await expectNoBrokenImages(page);

      const contentBounds = await page.getByTestId("booking-step-content").boundingBox();
      expect(contentBounds).not.toBeNull();
      expect(contentBounds!.x).toBeGreaterThanOrEqual(0);
      expect(contentBounds!.x + contentBounds!.width).toBeLessThanOrEqual(viewport.width + 1);
      expect(contentBounds!.width).toBeLessThanOrEqual(1026);

      if ([390, 820, 1920].includes(viewport.width)) {
        await page.screenshot({
          path: testInfo.outputPath(`single-location-${viewport.width}.png`),
          fullPage: true,
          animations: "disabled",
        });
      }
    }
  });

  test("reuses the booking window for date changes, month changes and revisited dates", async ({ page }) => {
    const appointmentRequests: string[] = [];
    page.on("request", (request) => {
      if (new URL(request.url()).pathname === "/api/appointments/public") {
        appointmentRequests.push(request.url());
      }
    });

    await page.goto("/booking");
    await expect(page.getByRole("heading", { name: "Selecione o barbeiro" })).toBeVisible();
    await page.waitForLoadState("networkidle");
    expect(appointmentRequests).toEqual([]);

    await page.goto("/book?barberId=1&serviceId=1");
    await expect(page.getByRole("heading", { name: "Selecione a Data" })).toBeVisible();
    await expect(page.getByRole("button", { name: /^\d{2}h\d{2}$/ }).first()).toBeVisible();
    await page.waitForLoadState("networkidle");

    const requestsOnEntry = appointmentRequests.map((requestUrl) => new URL(requestUrl));
    expect(requestsOnEntry).toHaveLength(2);
    expect(requestsOnEntry.filter((url) => url.searchParams.has("date"))).toHaveLength(1);
    expect(requestsOnEntry.filter((url) => url.searchParams.has("startDate"))).toHaveLength(1);

    const selectedDay = page.locator("button[aria-selected='true']");
    const initiallySelectedLabel = (await selectedDay.textContent())?.trim();
    const otherAvailableDay = page.locator("button.booking-day-available:not([aria-selected='true'])").first();
    await expect(otherAvailableDay).toBeVisible();
    await otherAvailableDay.click();
    await expect(page.getByRole("button", { name: /^\d{2}h\d{2}$/ }).first()).toBeVisible();
    expect(appointmentRequests).toHaveLength(2);

    const nextMonth = page.getByRole("button", { name: "Mês seguinte" });
    if (await nextMonth.isEnabled()) {
      await nextMonth.click();
      expect(appointmentRequests).toHaveLength(2);
      await page.getByRole("button", { name: "Mês anterior" }).click();
    }

    if (initiallySelectedLabel) {
      await page.getByRole("gridcell", { name: initiallySelectedLabel, exact: true }).click();
      await expect(selectedDay).toHaveText(initiallySelectedLabel);
      expect(appointmentRequests).toHaveLength(2);
    }
  });

  test("shows selected-day slots without waiting for range requests", async ({ page }) => {
    const selectedDate = dateKeyFromIso(futureThursdayIso(3, 15, 0));
    let releaseRangeRequests!: () => void;
    const rangeRequestGate = new Promise<void>((resolve) => {
      releaseRangeRequests = resolve;
    });
    let rangeRequestCount = 0;

    await page.route("**/api/appointments/public?*", async (route) => {
      const url = new URL(route.request().url());
      if (url.searchParams.has("startDate")) {
        rangeRequestCount += 1;
        await rangeRequestGate;
      }
      await route.continue();
    });

    try {
      await page.goto(`/book?barberId=1&serviceId=1&date=${selectedDate}`);
      await expect.poll(() => rangeRequestCount).toBeGreaterThan(0);
      await expect(page.getByRole("button", { name: /^\d{2}h\d{2}$/ }).first()).toBeVisible();
    } finally {
      releaseRangeRequests();
    }
  });

  test("keeps an explicit date selected during the first range request and submits that date", async ({ page, request }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    const targetDate = dateKeyFromIso(futureThursdayIso(2, 15, 0));
    let releaseRange!: () => void;
    const gate = new Promise<void>(resolve => { releaseRange = resolve; });
    let started = false;
    await page.route("**/api/appointments/public?*", async route => {
      if (!new URL(route.request().url()).searchParams.has("startDate")) return route.continue();
      const upstream = await route.fetch();
      started = true;
      await gate;
      await route.fulfill({ response: upstream });
    });
    try {
      await page.goto("/book?barberId=1");
      const serviceCard = page.getByRole("button", { name: /min.*€/ }).first();
      await serviceCard.focus();
      await expect(serviceCard).toBeFocused();
      await expect(serviceCard).toHaveCSS("outline-style", "solid");
      await page.keyboard.press("Enter");
      await expect(serviceCard).toHaveAttribute("aria-pressed", "true");
      await page.getByRole("button", { name: "Seguinte", exact: true }).click();
      await expect.poll(() => started).toBe(true);
      const target = new Date(targetDate + "T12:00:00");
      const initialMonth = new Date();
      while (initialMonth.getFullYear() * 12 + initialMonth.getMonth() < target.getFullYear() * 12 + target.getMonth()) {
        await page.getByRole("button", { name: "Mês seguinte" }).click();
        initialMonth.setDate(1);
        initialMonth.setMonth(initialMonth.getMonth() + 1);
      }
      const day = page.locator("button[role=gridcell]:not(.day-outside):not([disabled])").filter({hasText:new RegExp("^"+target.getDate()+"$")});
      await day.click();
      const selected = page.locator("button[aria-selected=true]");
      await expect(selected).toHaveText(String(target.getDate()));
      const range = page.waitForResponse(response => new URL(response.url()).searchParams.has("startDate"));
      releaseRange();
      await range;
      const available = page.getByRole("button", {name:/^\d{2}h\d{2}$/}).and(page.locator(":enabled")).first();
      await expect(available).toBeVisible();
      await expect(selected).toHaveText(String(target.getDate()));
      const selectedClock = (await available.innerText()).replace("h", ":");
      await available.click();
      await page.getByRole("button", { name: "Seguinte", exact: true }).click();
      await expect(page.getByText(targetDate.split("-").reverse().join("/") + " ·", { exact: false })).toContainText(selectedClock.replace(":", "h"));
      await page.getByPlaceholder("O seu nome").fill("QA Date selection");
      await page.getByPlaceholder("912 345 678").fill("912345678");
      const commit = page.waitForResponse(response => response.url().endsWith("/api/appointments") && response.request().method()==="POST");
      await page.getByRole("button", {name: "Confirmar sem WhatsApp/SMS",exact:true}).click();
      const response = await commit;
      expect(response.status(), await response.text()).toBe(201);
      const appointment = await response.json();
      expect(dateKeyFromIso(appointment.startTime)).toBe(targetDate);
      expect(new Intl.DateTimeFormat("en-GB",{timeZone:"Europe/Lisbon",hour:"2-digit",minute:"2-digit",hourCycle:"h23"}).format(new Date(appointment.startTime))).toBe(selectedClock);
    } finally { releaseRange(); }
  });

  test("keeps the latest date when daily appointment responses finish out of order", async ({ page }) => {
    const initialDate = dateKeyFromIso(futureThursdayIso(3, 15, 0));
    let releaseRangeRequest!: () => void;
    const rangeRequestGate = new Promise<void>((resolve) => {
      releaseRangeRequest = resolve;
    });
    let releaseFirstRequest!: () => void;
    const firstRequestGate = new Promise<void>((resolve) => {
      releaseFirstRequest = resolve;
    });
    let blockedDate = "";
    let latestDate = "";

    await page.route("**/api/appointments/public?*", async (route) => {
      const url = new URL(route.request().url());
      if (url.searchParams.has("startDate")) {
        await rangeRequestGate;
        await route.continue().catch(() => undefined);
        return;
      }
      const date = url.searchParams.get("date");
      if (!date || date === initialDate) return route.continue();
      if (!blockedDate) {
        blockedDate = date;
        await firstRequestGate;
        await route.continue().catch(() => undefined);
        return;
      }
      latestDate = date;
      await route.continue();
    });

    await page.goto(`/book?barberId=1&serviceId=1&date=${initialDate}`);
    await expect(page.getByRole("button", { name: /^\d{2}h\d{2}$/ }).first()).toBeVisible();

    const candidateDays = page.locator("[role='gridcell']:not([disabled]):not([aria-selected='true']):not(.day-outside)");
    await expect.poll(() => candidateDays.count()).toBeGreaterThanOrEqual(2);
    const dayLabels = (await candidateDays.allTextContents()).map((label) => label.trim());
    const firstLabel = dayLabels[0];
    const secondLabel = dayLabels.find((label) => label !== firstLabel);
    expect(secondLabel).toBeTruthy();

    try {
      await candidateDays.filter({ hasText: new RegExp(`^${firstLabel}$`) }).first().click();
      await expect.poll(() => blockedDate).not.toBe("");
      await page.locator("[role='gridcell']:not([disabled]):not(.day-outside)", {
        hasText: new RegExp(`^${secondLabel}$`),
      }).first().click();
      await expect.poll(() => latestDate).not.toBe("");
      await expect(page.locator("button[aria-selected='true']")).toHaveText(secondLabel!);
    } finally {
      releaseFirstRequest();
      releaseRangeRequest();
    }

    await page.waitForLoadState("networkidle");
    await expect(page.locator("button[aria-selected='true']")).toHaveText(secondLabel!);
  });

  test("changing a service clears the chosen time and retains the explicit day", async ({ page }) => {
    await page.goto("/book?barberId=1&serviceId=1");
    const slots=page.getByRole("button",{name:/^\d{2}h\d{2}$/}).and(page.locator(":enabled"));
    await expect(slots.first()).toBeVisible();
    const day=page.locator("button.booking-day-available:not([aria-selected=true]):not(.day-outside)").first();
    const date=await day.innerText();
    await day.click();
    await slots.first().click();
    await page.locator("nav button").first().click();
    const alternative=page.locator("button[aria-pressed=false]").filter({hasText:/min.*€/}).first();
    await expect(alternative).toBeVisible();
    await alternative.click();
    await page.getByRole("button",{ name: "Seguinte", exact: true }).click();
    await expect(page.locator("button[aria-selected=true]")).toHaveText(date);
    await expect(page.getByRole("button",{ name: "Seguinte", exact: true })).toBeDisabled();
  });

  test("discards an obsolete range request after rapidly changing the barber", async ({ page }) => {
    await page.goto("/book?barberId=1&serviceId=1");
    await expect(page.getByRole("button", { name: /^\d{2}h\d{2}$/ }).first()).toBeVisible();

    const barbersResponse = await page.request.get("/api/barbers");
    const alternativeBarber = (await barbersResponse.json()).find((barber: any) => barber.id !== 1 && barber.isVisible);
    expect(alternativeBarber).toBeTruthy();
    let releaseObsoleteRequest!: () => void;
    const obsoleteRequestGate = new Promise<void>((resolve) => {
      releaseObsoleteRequest = resolve;
    });
    let blockedBarber: string | null | undefined;
    let latestBarber: string | null | undefined;

    await page.route("**/api/appointments/public?*", async (route) => {
      const url = new URL(route.request().url());
      if (!url.searchParams.has("startDate")) return route.continue();
      if (blockedBarber === undefined) {
        blockedBarber = url.searchParams.get("barberId");
        await obsoleteRequestGate;
        await route.continue().catch(() => undefined);
        return;
      }
      latestBarber = url.searchParams.get("barberId");
      await route.continue();
    });

    try {
      await page.locator("nav button").first().click();
      await expect(page.getByRole("heading", { name: "Selecione o Serviço" })).toBeVisible();
      await page.locator("nav button").first().click();
      await expect(page.getByRole("heading", { name: "Selecione o barbeiro" })).toBeVisible();
      await page.getByText("Sem preferência", { exact: true }).click();
      await page.getByRole("button", { name: "Seguinte" }).click();
      await page.getByRole("button", { name: "Seguinte" }).click();
      await expect(page.getByRole("heading", { name: "Selecione a Data" })).toBeVisible();
      await expect.poll(() => blockedBarber).toBeNull();

      await page.locator("nav button").first().click();
      await page.locator("nav button").first().click();
      await page.getByText(alternativeBarber.name, { exact: true }).click();
      await page.getByRole("button", { name: "Seguinte" }).click();
      await page.getByRole("button", { name: "Seguinte" }).click();
      await expect.poll(() => latestBarber).toBe(String(alternativeBarber.id));
      await expect(page.getByRole("button", { name: /^\d{2}h\d{2}$/ }).first()).toBeVisible();
    } finally {
      releaseObsoleteRequest();
    }
  });

  test("automatically selects a date whose displayed slots are really available", async ({ page, request }) => {
    const [barbersResponse, servicesResponse] = await Promise.all([
      request.get("/api/barbers"),
      request.get("/api/services"),
    ]);
    const { barber, service } = getCompatibleBarberAndService(
      await barbersResponse.json(),
      await servicesResponse.json(),
    );

    await page.goto(`/book?barberId=${barber.id}&serviceId=${service.id}`);
    await expect(page.getByRole("heading", { name: "Selecione a Data" })).toBeVisible();
    const selectedDay = page.locator('button[aria-selected="true"]');
    await expect(selectedDay).toHaveCount(1);
    await expect(selectedDay).toHaveClass(/booking-day-available/);
    await expect(page.getByRole("button", { name: /^\d{2}h\d{2}$/ }).first()).toBeVisible();
  });

  test("summary uses the stepper and preserves details on a return to the calendar", async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    const date = dateKeyFromIso(futureThursdayIso(8, 15, 30));
    await page.goto(`/book?barberId=1&serviceId=1&date=${date}&time=15:30`);
    await page.getByPlaceholder("O seu nome").fill("Cliente QA");
    await expect(page.getByTestId("booking-stepper").locator("button:enabled")).toHaveCount(3);
    await expect(page.getByRole("button", { name: /^Alterar (profissional|serviço|data)/i })).toHaveCount(0);
    await page.getByRole("button", { name: "Voltar ao passo Data e hora" }).click();
    await page.getByRole("button", { name: "Seguinte", exact: true }).click();
    await expect(page.getByPlaceholder("O seu nome")).toHaveValue("Cliente QA");
    await expectNoHorizontalOverflow(page);
  });

  test("keeps the details step usable on mobile", async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    const bookingDate = dateKeyFromIso(futureThursdayIso(8, 15, 30));
    await page.goto(`/book?barberId=1&serviceId=1&date=${bookingDate}&time=15:30`);

    await expect(page.getByText("Total:")).toBeVisible();
    await expect(page.getByPlaceholder("O seu nome")).toBeVisible();
    await expect(page.getByPlaceholder("912 345 678")).toBeVisible();
    const countrySelect = page.getByLabel("País do telemóvel");
    const phoneInput = page.locator("#phone");
    await phoneInput.fill("912345678");
    await countrySelect.click();
    await expect(page.getByRole("option")).toHaveCount(245);
    await page.keyboard.press("Escape");
    await selectPhoneCountry(page, countrySelect, "Espanha", "+34");
    expect((await phoneInput.inputValue()).replace(/\D/g, "")).toBe("912345678");
    await expect(page.getByPlaceholder("612 34 56 78")).toBeVisible();
    await expect(page.getByRole("button", { name: "Confirmar sem WhatsApp/SMS" })).toHaveCount(1);
    await expectNoHorizontalOverflow(page);
  });

  test("does not show availability dots on past calendar days", async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto("/book?barberId=1&serviceId=1");

    await expect(page.getByText("Dias com horários disponíveis")).toBeVisible();

    const todayDayOfMonth = new Date().getDate();
    const markedPastDays = await page.evaluate((todayDay) => {
      return Array.from(document.querySelectorAll<HTMLElement>(".booking-day-available:not(.day-outside)"))
        .map((element) => Number(element.textContent?.trim()))
        .filter((day) => Number.isFinite(day) && day < todayDay);
    }, todayDayOfMonth);

    expect(markedPastDays).toEqual([]);
  });

  test("shows availability dots on next-month days visible in the calendar grid", async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    const now = new Date();
    let monthEnd = new Date(now.getFullYear(), now.getMonth() + 1, 0);
    while (new Date(monthEnd.getFullYear(), monthEnd.getMonth() + 1, 1).getDay() === 0) {
      monthEnd = new Date(monthEnd.getFullYear(), monthEnd.getMonth() + 2, 0);
    }
    const selectedDate = [
      monthEnd.getFullYear(),
      String(monthEnd.getMonth() + 1).padStart(2, "0"),
      String(monthEnd.getDate()).padStart(2, "0"),
    ].join("-");
    const monthName = new Intl.DateTimeFormat("pt-PT", { month: "long" }).format(monthEnd);
    await page.goto(`/book?barberId=1&serviceId=1&date=${selectedDate}`);

    await expect(page.getByText(new RegExp(`${monthName}.*${monthEnd.getFullYear()}`, "i"))).toBeVisible();

    await expect.poll(async () => page.evaluate(() => {
      return Array.from(document.querySelectorAll<HTMLElement>(".booking-day-available.day-outside"))
        .map((element) => Number(element.textContent?.trim()))
        .filter((day) => Number.isFinite(day));
    })).toEqual(expect.arrayContaining([1]));
  });

  test("shows inline validation in the customer details step", async ({ page }) => {
    const bookingDate = dateKeyFromIso(futureThursdayIso(9, 15, 30));
    await page.goto(`/book?barberId=1&serviceId=1&date=${bookingDate}&time=15:30`);

    await page.getByRole("button", { name: "Confirmar sem WhatsApp/SMS" }).click();
    await expect(page.getByText("Indique o nome para a marcação.")).toBeVisible();
    await expect(page.getByText("Indique o telemóvel para confirmarmos a marcação.")).toBeVisible();

    const phoneInput = page.getByPlaceholder("912 345 678");
    await phoneInput.fill("91--0000000");
    await expect(phoneInput).toHaveValue("910 000 000");
    await phoneInput.fill("");
    await phoneInput.pressSequentially("91-.2345");
    await expect(phoneInput).toHaveValue("912 345");
    await phoneInput.fill("9126957000000000");
    await expect(phoneInput).toHaveValue("9126957000000000");
    await expect(page.getByText("Introduza um número de telemóvel válido para Portugal.")).toBeVisible();

    await page.getByPlaceholder("O seu nome").fill("Pedro Faria");
    await phoneInput.fill("123");
    await page.getByPlaceholder("exemplo@email.com").fill("email-invalido");

    await expect(page.getByText("Indique o nome para a marcação.")).not.toBeVisible();
    await expect(page.getByText("Introduza um número de telemóvel válido para Portugal.")).toBeVisible();
    await expect(page.getByText("Indique um email válido ou deixe o campo vazio.")).toBeVisible();

    await phoneInput.fill("912695704");
    await page.getByPlaceholder("exemplo@email.com").fill("");

    await expect(page.getByText("Introduza um número de telemóvel válido para Portugal.")).not.toBeVisible();
    await expect(page.getByText("Indique um email válido ou deixe o campo vazio.")).not.toBeVisible();
    await expectNoHorizontalOverflow(page);
  });
});

test.describe("admin navigation", () => {
  test("advances to the admin panel from the login response", async ({ page }) => {
    const perBarberScheduleRequests: string[] = [];
    page.on("request", (request) => {
      if (/\/api\/barbers\/\d+\/availability$/.test(new URL(request.url()).pathname)) perBarberScheduleRequests.push(request.url());
    });
    await page.route("**/api/admin/me", async (route) => {
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({ authorized: false, role: "" }),
      });
    });

    await page.goto("/admin");
    await page.getByPlaceholder("Introduza o email ou nome de utilizador").fill("admin");
    await page.locator('input[type="password"]').fill("Playwright-Test-Admin-2026!");
    await page.getByRole("button", { name: "Entrar" }).click();

    await expect(page.getByText("Sessão iniciada com sucesso", { exact: true })).toBeVisible();
    await expect(page.getByRole("tab", { name: "Agenda" })).toBeVisible();
    await expect(page.getByText("Acesso para Administradores e Barbeiros")).not.toBeVisible();
    await expect(page.getByLabel("Loja em gestão")).toHaveCount(0);
    await expect(page.getByRole("tab", { name: "Localizações", exact: true })).toHaveCount(0);
    await page.getByRole("tab", { name: "Equipa", exact: true }).click();
    await expect(page.getByRole("button", { name: /Horário de .* nesta loja/ })).toHaveCount(0);
    expect(perBarberScheduleRequests).toEqual([]);
  });

  test("returns to login when the active admin session expires", async ({ page }) => {
    await loginAdmin(page);

    const logoutStatus = await page.evaluate(async () => {
      const response = await fetch("/api/admin/logout", {
        method: "POST",
        credentials: "include",
      });
      return response.status;
    });
    expect(logoutStatus).toBe(200);

    const appointmentsStatus = await page.evaluate(async () => {
      const path = "/api/appointments?date=2099-01-01";
      const response = await fetch(path, { credentials: "include" });
      if (response.status === 401) {
        window.dispatchEvent(new CustomEvent("barberbookings:unauthorized", {
          detail: { path: "/api/appointments" },
        }));
      }
      return response.status;
    });
    expect(appointmentsStatus).toBe(401);

    const loginHeading = page.getByText("Acesso para Administradores e Barbeiros");
    await expect(loginHeading).toBeVisible();
    await expect(page.getByText("Sessão terminada", { exact: true })).toBeVisible();
    await expect(page.getByRole("tab", { name: "Agenda" })).not.toBeVisible();
  });

  test("selects an international dial code when blocking a customer", async ({ page, request }) => {
    const localPhone = "612698764";
    const storedPhone = "+34612698764";

    await loginAdminRequest(request);
    const existingBlacklistResponse = await request.get("/api/admin/blacklist");
    expect(existingBlacklistResponse.ok()).toBe(true);
    const existingBlacklist = await existingBlacklistResponse.json();
    for (const entry of existingBlacklist.filter((item: any) => item.phone === storedPhone)) {
      const cleanupResponse = await request.delete(`/api/admin/blacklist/${entry.id}`);
      expect(cleanupResponse.ok()).toBe(true);
    }

    await page.setViewportSize({ width: 1440, height: 900 });
    await loginAdmin(page);
    await page.getByRole("tab", { name: "Bloqueados" }).click();

    const countrySelect = page.getByLabel("País do número a bloquear");
    const phoneInput = page.locator("#bl-phone");
    await selectPhoneCountry(page, countrySelect, "+34", "+34");
    await expect(phoneInput).toHaveAttribute("placeholder", "612 34 56 78");

    await phoneInput.fill(localPhone);
    expect((await phoneInput.inputValue()).replace(/\D/g, "")).toBe(localPhone);
    await page.getByRole("button", { name: "Bloquear cliente" }).click();

    await expect(page.getByText("Cliente bloqueado", { exact: true })).toBeVisible();
    await expect(page.getByRole("cell", { name: "+34 612 69 87 64" })).toBeVisible();
    await expect(phoneInput).toHaveValue("");
    await expect(countrySelect).toContainText("+351");

    await selectPhoneCountry(page, countrySelect, "Espanha", "+34");
    await phoneInput.fill(localPhone);
    await page.getByRole("button", { name: "Bloquear cliente" }).click();
    await expect(page.getByText("Cliente já bloqueado", { exact: true })).toBeVisible();
    await expect(page.getByLabel("Notificações (F8)").getByText(
      "Este contacto já se encontrava na lista de bloqueio. Não foi criado um duplicado.",
      { exact: true },
    )).toBeVisible();
    await expect(page.getByRole("cell", { name: "+34 612 69 87 64" })).toHaveCount(1);
    await expectNoHorizontalOverflow(page);

    if (process.env.VISUAL_QA === "true") {
      await page.getByText("Clientes bloqueados").locator("..").locator("..").screenshot({
        path: "test-results/blacklist-country-select-desktop.png",
      });
    }

    await page.setViewportSize({ width: 390, height: 844 });
    await expect(countrySelect).toBeVisible();
    await expect(phoneInput).toBeVisible();
    await expect(page.getByRole("button", { name: "Bloquear cliente" })).toBeVisible();
    const unblock = page.getByRole("row").filter({ hasText: "+34 612 69 87 64" }).getByRole("button", { name: "Desbloquear" });
    await expect(unblock).toBeVisible();
    expect(await unblock.evaluate((el) => el.getBoundingClientRect().right <= innerWidth)).toBe(true);
    await expectNoHorizontalOverflow(page);

    if (process.env.VISUAL_QA === "true") {
      await page.screenshot({ path: "test-results/blacklist-country-select-mobile.png", fullPage: true });
    }

    const blacklistResponse = await request.get("/api/admin/blacklist");
    expect(blacklistResponse.ok()).toBe(true);
    const blacklist = await blacklistResponse.json();
    const entry = blacklist.find((item: any) => item.phone === storedPhone);
    expect(entry).toBeTruthy();

    const deleteResponse = await request.delete(`/api/admin/blacklist/${entry.id}`);
    expect(deleteResponse.ok()).toBe(true);
  });

  test("shows agenda only in Agenda and appointment list only in Marcações", async ({ page, request }) => {
    await createManualAppointmentForCurrentWeek(request);

    await page.setViewportSize({ width: 1440, height: 900 });
    await loginAdmin(page);

    await page.getByRole("tab", { name: "Agenda" }).click();
    await expect(page.getByText("Agenda semanal")).toBeVisible();
    await expect(page.getByText("Agenda do dia")).not.toBeVisible();
    await expect(page.getByText("Lista de marcações")).not.toBeVisible();
    await page.getByRole("button", { name: "Nova marcação" }).click();
    const manualDialog = page.getByRole("dialog", { name: "Nova marcação" });
    await expect(manualDialog).toBeVisible();
    await expect(manualDialog.getByTestId("manual-booking-location")).toHaveCount(0);
    const todayParts = lisbonDateTimeParts(new Date().toISOString());
    const todayLabel = `${todayParts.day}/${todayParts.month}/${todayParts.year}`;
    await expect(manualDialog.getByRole("button", { name: todayLabel, exact: true })).toBeVisible();
    await expect(manualDialog.getByLabel("Nome do cliente", { exact: true })).toHaveAttribute("placeholder", "Ex.: João Silva");
    await expect(manualDialog.getByText("Nome do cliente / nota", { exact: true })).toHaveCount(0);
    await expect(manualDialog.getByText("Hora da marcação")).toBeVisible();
    await expect(manualDialog.getByText("Escolha a hora de início.")).toBeVisible();
    await expect(manualDialog.getByRole("button", { name: "Manhã" })).toHaveCount(0);
    await expect(manualDialog.getByRole("button", { name: "Tarde" })).toHaveCount(0);
    await expect(manualDialog.getByRole("button", { name: "Dia inteiro" })).toHaveCount(0);
    await page.keyboard.press("Escape");
    await expect(manualDialog).not.toBeVisible();
    await page.getByRole("button", { name: "Bloquear período" }).click();
    const absenceDialog = page.getByRole("dialog", { name: "Bloquear período" });
    await expect(absenceDialog).toBeVisible();
    await expect(absenceDialog.getByLabel("Motivo", { exact: true })).toBeVisible();
    await expect(absenceDialog.getByLabel("Data de início")).toBeVisible();
    await expect(absenceDialog.getByLabel("Hora de fim")).toBeVisible();
    await expect(absenceDialog.getByRole("button", { name: "Dia inteiro" })).toBeVisible();
    await page.keyboard.press("Escape");
    await selectAgendaDay(page);
    const weeklyAppointment = page.getByRole("button", {
      name: /Abrir detalhes da marcação de Agenda Click QA/,
    }).first();
    await expect(weeklyAppointment).toBeVisible();
    await weeklyAppointment.press("Enter");
    const appointmentDialog = page.getByRole("dialog");
    await expect(appointmentDialog).toContainText("Detalhes da marcação");
    await expect(appointmentDialog.getByRole("heading", { name: "Agenda Click QA" })).toBeVisible();
    await expect(appointmentDialog.getByText("+351912695705")).toBeVisible();
    await expect(appointmentDialog.getByRole("link", { name: /Ligar/ })).toHaveAttribute("href", "tel:+351912695705");
    await page.keyboard.press("Escape");

    await expect(page.getByRole("button", { name: "Mostrar atividade recente" })).toBeVisible();
    await expect(page.getByText("appointment.created_manual")).not.toBeVisible();
    await page.getByRole("button", { name: "Mostrar atividade recente" }).click();
    await expect(page.getByText("Marcação manual criada").first()).toBeVisible();
    await expect(page.getByText("appointment.created_manual")).not.toBeVisible();

    await expectNoHorizontalOverflow(page);

    await page.getByRole("tab", { name: "Marcações" }).click();
    await expect(page.getByText("Lista de marcações")).toBeVisible();
    await expect(page.getByText("Agenda semanal")).not.toBeVisible();
    await expect(page.getByText("Agenda do dia")).not.toBeVisible();
    await expect(page.getByRole("button", { name: "Bloquear período" })).toHaveCount(0);
    await expectNoHorizontalOverflow(page);

    const adminTabs = [
      { name: "Equipa", visibleText: "Equipa de Barbeiros" },
      { name: "Serviços", visibleText: "Serviços Disponíveis" },
      { name: "Horário", visibleText: "Horário base da barbearia" },
      { name: "Bloqueados", visibleText: "Clientes bloqueados" },
      { name: "Relatórios", visibleText: "Exportar Relatório Excel" },
    ];

    for (const adminTab of adminTabs) {
      await page.getByRole("tab", { name: adminTab.name }).click();
      await expect(page.getByText(adminTab.visibleText)).toBeVisible();
      await expect(page.getByText("Agenda semanal")).not.toBeVisible();
      await expect(page.getByText("Agenda do dia")).not.toBeVisible();
      await expect(page.getByText("Lista de marcações")).not.toBeVisible();
      if (adminTab.name === "Equipa") {
        await expect(page.getByRole("button", { name: "Ausências" })).toHaveCount(0);
      }
      if (adminTab.name === "Horário") {
        await expect(page.getByRole("button", { name: "Criar ausência" })).toHaveCount(0);
      }
      await expectNoHorizontalOverflow(page);
    }
  });

  test("opens failed communication from the Admin alert and keeps confirmations in details", async ({ page, request }, testInfo) => {
    test.setTimeout(60_000);
    await loginAdminRequest(request);
    const [service] = await (await request.get("/api/services")).json();
    const barberResponse = await request.post("/api/barbers", {
      data: { name: "Barbeiro de teste", specialty: "Fixture", color: "#0EA5E9", serviceIds: [service.id] },
    });
    expect(barberResponse.ok(), await barberResponse.text()).toBe(true);
    const { id: barberId } = await barberResponse.json();
    await createManualAppointmentForCurrentWeek(request, { name: "Comunicação QA", phone: "+447700900123", hour: 17, barberId });
    await createManualAppointmentForCurrentWeek(request, { name: "Email alternativo QA", phone: "+447700900124", hour: 18, barberId });
    const data = await (await request.get("/api/appointments")).json();
    const first = data.find((appointment: { customerName: string }) => appointment.customerName === "Comunicação QA");
    const second = data.find((appointment: { customerName: string }) => appointment.customerName === "Email alternativo QA");
    await page.clock.install();
    let laterDelivery = false;
    let detailDelivery = false;
    let alertRequests = 0;
    let contacted = false;
    let resolvedSecond = false;
    const serializeAlert = (appointment: typeof first, notifications: object[]) => ({
      appointmentId: appointment.id, barberId: appointment.barberId, customerName: appointment.customerName, startTime: appointment.startTime, notifications,
    });
    const scriptErrors: string[] = [];
    page.on("pageerror", (error) => scriptErrors.push(error.message));
    await page.route("**/api/admin/appointment-communication/alerts", (route) => {
      alertRequests += 1;
      return route.fulfill({ json: laterDelivery ? [] : [
        serializeAlert(first, [
          ...(!contacted ? [{ eventId: 11, kind: "confirmation", email: "missing", snapshot: "b".repeat(64) }] : []),
          { eventId: 12, kind: "reminder", email: "failed", snapshot: "c".repeat(64) },
        ]),
        ...(!resolvedSecond ? [serializeAlert(second, [{ eventId: 13, kind: "cancellation", email: "sent", snapshot: "d".repeat(64) }])] : []),
      ] });
    });
    const suggested = "Olá, Comunicação QA! Confirmamos a sua marcação às 09h00 com Barbeiro de teste.";
    const manualActions: string[] = [];
    let opened = false;
    let openFailure: "network" | "stale" | null = null;
    let reminderIsScheduled = false;
    await page.addInitScript(() => { window.open = () => { throw new Error("Popup forbidden in contact flow"); }; });
    await page.context().route("https://wa.me/**", (route) => route.fulfill({ contentType: "text/html", body: "<title>WhatsApp simulado</title>" }));
    await page.context().route("https://web.whatsapp.com/**", (route) => route.fulfill({ contentType: "text/html", body: "<title>WhatsApp Web simulado</title>" }));
    await page.route("**/api/appointments/*/communication/manual-whatsapp", (route) => {
      const input = route.request().postDataJSON();
      if (input.eventId === 13) {
        expect(input).toEqual({ eventId: 13, snapshot: "d".repeat(64), action: "contacted" });
        resolvedSecond = true;
        return route.fulfill({ json: { recorded: true } });
      }
      expect(input.eventId).toBe(11);
      expect(input.snapshot).toBe((input.action === "contacted" ? "b" : "a").repeat(64));
      if (input.action === "open" && openFailure === "network") return route.abort("internetdisconnected");
      if (input.action === "open" && openFailure === "stale") return route.fulfill({ status: 409, json: { message: "Atualizada" } });
      manualActions.push(input.action);
      if (input.action === "open") {
        opened = true;
        return route.fulfill({ json: { url: "https://wa.me/447700900123?text=" + encodeURIComponent(suggested) } });
      }
      if (input.action === "copy") return route.fulfill({ json: { message: suggested } });
      contacted = true;
      return route.fulfill({ json: { recorded: true } });
    });
    const recordedAt = (offset: number) => new Date(new Date(first.startTime).getTime() - offset * 3_600_000).toISOString();
    await page.route("**/api/appointments/*/communication", (route) => route.fulfill({
      json: {
        current: [
          { eventId: 11, kind: "confirmation", whatsapp: laterDelivery || detailDelivery ? "delivered" : "failed", email: "missing", needsAttention: !laterDelivery && !contacted },
          reminderIsScheduled
            ? { eventId: 12, kind: "reminder", whatsapp: "pending", email: null, needsAttention: false,
              scheduledWhatsApp: { at: "2031-06-18T09:00:00.000Z", timeZone: "Europe/Lisbon" } }
            : { eventId: 12, kind: "reminder", whatsapp: "read", email: null, needsAttention: false },
        ],
        contacts: laterDelivery || contacted ? [] : [{ kind: "confirmation", eventId: 11, snapshot: "b".repeat(64) }],
        history: [
          { kind: "reschedule", whatsapp: "read", email: null, startTime: first.startTime, activity: { kind: "whatsapp_read", at: recordedAt(2) } },
          { kind: "reminder", whatsapp: "sent", email: null, startTime: first.startTime },
          { kind: "update", whatsapp: "accepted", email: null, startTime: first.startTime },
          { kind: "cancellation", whatsapp: "delivered", email: "sent", startTime: first.startTime },
        ],
        manualWhatsApp: {
          drafts: laterDelivery ? [] : [{ kind: "confirmation", eventId: 11, snapshot: "a".repeat(64), message: suggested, unavailable: null }],
          history: [
            ...(contacted ? [{ id: 2, kind: "confirmation", eventId: 11, action: "contacted", actor: "Administrador", at: recordedAt(1) }] : []),
            ...(opened ? [{ id: 1, kind: "confirmation", eventId: 11, action: "opened", actor: "Administrador", at: recordedAt(3) }] : []),
            { id: 3, kind: "reschedule", eventId: 15, action: "contacted", actor: "Administrador", at: recordedAt(4) },
          ],
        },
      },
    }));

    await page.setViewportSize({ width: 1440, height: 900 });
    await loginAdmin(page);
    const alerts = page.getByRole("region", { name: "Comunicações a resolver" });
    await expect(alerts.getByRole("status")).toHaveText("Comunicações a resolver");
    await expect(alerts.getByText("2 marcações precisam de atenção")).toBeVisible();
    await alerts.getByRole("button", { name: /Ver marcações/ }).click();
    await expect(alerts.getByText("O email alternativo também falhou.", { exact: false })).toBeVisible();
    await expect(alerts.getByText("Email aceite pelo fornecedor. Entrega por confirmar.", { exact: false })).toBeVisible();

    for (const width of [1440, 768, 390, 320]) {
      await page.setViewportSize({ width, height: 900 });
      await expectNoHorizontalOverflow(page);
      expect(await alerts.evaluate((element) => element.scrollWidth - element.clientWidth)).toBeLessThanOrEqual(1);
      await alerts.screenshot({ path: testInfo.outputPath(`alertas-${width}.png`), animations: "disabled" });
    }

    const markSecond = alerts.getByRole("button", { name: /Marcar como contactado.*Cancelamento de Email alternativo QA/ });
    const confirmationDialog = page.getByRole("alertdialog", { name: "Confirmar contacto manual" });
    for (const width of [1440, 320]) {
      await page.setViewportSize({ width, height: 900 });
      await markSecond.click();
      await expect(confirmationDialog.getByText("Email alternativo QA")).toBeVisible();
      await expect(confirmationDialog.getByText(/Cancelamento · .+\d{2}:\d{2}/)).toBeVisible();
      await confirmationDialog.screenshot({ path: testInfo.outputPath("confirmar-contacto-" + width + ".png"), animations: "disabled" });
      await confirmationDialog.getByRole("button", { name: "Cancelar", exact: true }).click();
      await expect(confirmationDialog).toBeHidden();
      expect(resolvedSecond).toBe(false);
    }
    await markSecond.click();
    await confirmationDialog.getByRole("button", { name: "Confirmar contacto", exact: true }).click();
    await expect(confirmationDialog).toBeHidden();
    await expect(alerts.getByText("1 marcação precisa de atenção")).toBeVisible();
    expect(resolvedSecond).toBe(true);
    // Browsing another week must leave the actionable alert accessible by id.
    const weekResponse = page.waitForResponse(response => {
      const url = new URL(response.url());
      return url.pathname === "/api/appointments" && url.searchParams.has("startDate")
        && url.searchParams.has("endDate") && response.ok();
    });
    await page.getByTestId("weekly-agenda").getByRole("button", { name: "Semana anterior" }).click();
    await weekResponse;
    await expect(alerts.getByText("Barbeiro de teste", { exact: false })).toBeVisible();
    const targetedAppointment = page.waitForRequest(request => {
      const url = new URL(request.url());
      return url.pathname === "/api/appointments" && url.searchParams.get("appointmentId") === String(first.id);
    });
    await alerts.getByRole("button", { name: "Abrir detalhes de Comunicação QA" }).click();
    await targetedAppointment;
    const modal = page.getByRole("dialog", { name: "Detalhes da marcação" });
    const communication = modal.getByRole("region", { name: "Comunicação com o cliente" });
    await expect(communication.getByRole("heading", { name: "Confirmação da marcação", exact: true })).toBeVisible();
    await expect(modal.getByText("Marcada", { exact: true })).toBeVisible();
    await expect(communication.getByTestId("communication-outcome").filter({ hasText: /^Não entregue$/ })).toBeVisible();
    const current = communication.getByRole("list", { name: "Comunicação atual" });
    for (const summary of await current.getByText("Ver canais e tentativas").all()) await summary.click();
    await expect(communication.getByText("Sem email associado à marcação.", { exact: true })).toBeVisible();
    await expect(current.getByTestId("communication-outcome").filter({ hasText: /^Lido$/ })).toBeVisible();
    await communication.getByText("Preparar contacto manual").click();
    for (const width of [1440, 390, 320]) {
      await page.setViewportSize({ width, height: 900 });
      await expectNoHorizontalOverflow(page);
      await expect.poll(async () => {
        const bounds = await communication.boundingBox();
        return bounds && bounds.x >= 0 && bounds.x + bounds.width <= width + 1;
      }).toBe(true);
      await expect(communication.getByRole("textbox", { name: "Mensagem sugerida" })).toHaveValue(suggested);
      await expect(communication.getByRole("button", { name: "Contactar por WhatsApp" })).toBeVisible();
      await communication.screenshot({ path: testInfo.outputPath(`contacto-whatsapp-${width}.png`), animations: "disabled" });
    }
    await communication.getByRole("button", { name: "Copiar mensagem" }).click();
    await expect(communication.getByRole("status")).toHaveText(/Mensagem copiada|mensagem está selecionada/);
    const adminUrl = page.url();
    const open = communication.getByRole("button", { name: "Contactar por WhatsApp", exact: true });
    openFailure = "network";
    await open.click();
    await expect(communication.getByRole("status")).toHaveText("Não foi possível preparar o contacto. Tente novamente.");
    openFailure = "stale";
    await open.click();
    await expect(communication.getByRole("status")).toHaveText(/informação mudou/);
    expect(page.url()).toBe(adminUrl);
    openFailure = null;
    const tabCount = page.context().pages().length;
    for (const [label, address] of [["Contactar por WhatsApp", "https://wa.me/447700900123"], ["Abrir no WhatsApp Web", "https://web.whatsapp.com/send"]]) {
      await Promise.all([page.waitForURL(address + "?**"), communication.getByRole("button", { name: label, exact: true }).click()]);
      const link = new URL(page.url());
      expect(link.searchParams.get("text")).toBe(suggested);
      if (label === "Abrir no WhatsApp Web") expect(link.searchParams.get("phone")).toBe("447700900123");
      expect(page.context().pages().length).toBe(tabCount);
      reminderIsScheduled = true;
      await page.goto(adminUrl);
      await alerts.getByRole("button", { name: /Ver marcações/ }).click();
      await alerts.getByRole("button", { name: "Abrir detalhes de Comunicação QA" }).click();
      await communication.getByText("Preparar contacto manual").click();
    }
    await expect(current.getByText("Agendado", {exact:true})).toBeVisible();
    await expect(current.getByText("18/06/2031 às 10h00", {exact:true})).toHaveCount(1);
    await expect(communication.getByTestId("communication-outcome").filter({ hasText: /^Não entregue$/ })).toBeVisible();
    await expect(current.getByText("Contacto manual registado", { exact: true })).toHaveCount(0);
    page.once("dialog", dialog => dialog.accept());
    await communication.getByRole("button", { name: "Marcar como contactado" }).click();
    await expect(current.getByText("Contacto manual registado", { exact: true })).toBeVisible();
    expect(manualActions).toEqual(["copy", "open", "open", "contacted"]);
    await expect(current.getByText("Contactar novamente", { exact: true })).toBeVisible();
    await expect(current.getByText("Sem entrega confirmada.", { exact: false })).toHaveCount(0);
    const historyToggle = communication.getByText("Histórico de comunicação", { exact: true });
    const history = communication.locator("details").filter({ has: page.getByText("Histórico de comunicação", { exact: true }) });
    await expect(history).not.toHaveAttribute("open", "");
    await historyToggle.click();
    await expect(history.getByRole("heading").first()).toHaveText("Reagendamento da marcação");
    const readHistory = history.getByRole("listitem").filter({ has: page.getByRole("heading", { name: "Reagendamento da marcação", exact: true }) });
    for (const summary of await history.getByText("Ver canais e tentativas").all()) await summary.click();
    await expect(readHistory.locator("time")).toHaveCount(2);
    await expect(readHistory.locator("time").first()).toHaveAttribute("datetime", first.startTime);
    await expect(readHistory.locator("time").last()).toHaveAttribute("datetime", recordedAt(2));
    await expect(history.getByRole("heading").nth(1)).toHaveText("Contacto manual registado");
    await expect(history.getByRole("heading", { name: "Contacto manual registado", exact: true })).toHaveCount(1);
    await expect(history.getByText("WhatsApp aberto", { exact: true })).toHaveCount(0);
    for (const kind of ["Reagendamento", "Lembrete", "Atualização", "Cancelamento"]) {
      await expect(history.getByRole("heading", { name: kind + " da marcação", exact: true })).toBeVisible();
    }
    await expect(history.getByText("Aceite para envio", { exact: true })).toHaveCount(2);
    expect(await communication.evaluate((element) => element.scrollWidth - element.clientWidth)).toBeLessThanOrEqual(1);
    await communication.screenshot({ path: testInfo.outputPath("detalhes-comunicacao-320.png"), animations: "disabled" });
    const confirmedRow = current.getByRole("listitem").filter({ has: page.getByRole("heading", { name: "Confirmação da marcação", exact: true }) });
    detailDelivery = true;
    await page.clock.fastForward(31_000);
    await expect(confirmedRow.getByTestId("communication-outcome").filter({ hasText: /^Entregue$/ })).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(modal).not.toBeVisible();
    await page.getByRole("tab", { name: "Marcações", exact: true }).click();
    await page.getByRole("button", { name: "Próximas", exact: true }).click();
    await expect(page.getByRole("button", { name: /Abrir detalhes da marcação de Comunicação QA.*Comunicação a resolver/ })).toBeVisible();
    await page.getByRole("button", { name: "Menu", exact: true }).click();
    await page.getByRole("tab", { name: "Divulgar vagas" }).click();
    await expect(page.getByRole("tabpanel", { name: "Divulgar vagas" })).toBeVisible();
    await expect(alerts).toHaveCount(0);
    await page.getByRole("tab", { name: "Agenda", exact: true }).click();
    await expect(page.getByText("Agenda semanal", { exact: true })).toBeVisible();
    await expect(alerts).toBeVisible();
    await expect(alerts.getByText("1 marcação precisa de atenção")).toBeVisible();
    const requestsBeforeRefresh = alertRequests;
    laterDelivery = true;
    await page.clock.fastForward(61_000);
    await expect.poll(() => alertRequests).toBeGreaterThan(requestsBeforeRefresh);
    await expect(alerts).toHaveCount(0);
    expect(scriptErrors).toEqual([]);
  });

  test("switches between day, week and month agenda views", async ({ page, request }) => {
    if (process.env.VISUAL_QA === "true") {
      await createConcurrentManualAppointmentsForCurrentWeek(request);
    }
    await page.setViewportSize({ width: 1440, height: 900 });
    await loginAdmin(page);
    await selectAgendaDay(page);

    await expect(page.getByTestId("day-agenda-grid")).toBeVisible();
    await expect(page.getByText("Agenda semanal")).toBeVisible();

    if (process.env.VISUAL_QA === "true") {
      await page.waitForTimeout(250);
      await page.getByTestId("agenda-calendar").screenshot({ path: "test-results/agenda-day-desktop.png" });
      await page.setViewportSize({ width: 390, height: 844 });
      await expect(page.getByTestId("day-agenda-mobile")).toBeVisible();
      await page.getByTestId("agenda-calendar").screenshot({ path: "test-results/agenda-day-mobile.png" });
      await page.setViewportSize({ width: 1440, height: 900 });
    }

    await page.getByRole("button", { name: "Semana seguinte" }).click();
    await expect(page.getByText("Agenda semanal")).toBeVisible();
    await expect(page.getByTestId("day-agenda-grid")).toBeVisible();

    if (process.env.VISUAL_QA === "true") {
      await page.getByTestId("agenda-calendar").screenshot({ path: "test-results/agenda-month-desktop.png" });
    }

    await page.getByRole("button", { name: "Hoje" }).click();
    await expect(page.getByText("Agenda semanal")).toBeVisible();
    await expect(page.getByTestId("day-agenda-grid")).toBeVisible();
    await expectNoHorizontalOverflow(page);
  });

  test("preselects the barber when creating from a daily column", async ({ page, request }) => {
    const barbersResponse = await request.get("/api/barbers");
    expect(barbersResponse.ok()).toBe(true);
    const [barber] = await barbersResponse.json();
    expect(barber).toBeTruthy();

    await page.setViewportSize({ width: 1440, height: 900 });
    await loginAdmin(page);

    const slot = page.getByRole("button", {
      name: new RegExp(`Criar marcação para ${barber.name} .* às 13:00`),
    });
    await expect(slot).toBeVisible();
    await slot.click();

    const dialog = page.getByRole("dialog", { name: "Nova marcação" });
    await expect(dialog).toBeVisible();
    await expect(dialog.getByRole("combobox").first()).toContainText(barber.name);
  });

  test("keeps a filtered barber agenda compact and shows the time range only once", async ({ page, request }) => {
    const appointmentStart = futureThursdayIso(1, 14, 0);
    const [barbersResponse, servicesResponse] = await Promise.all([
      request.get("/api/barbers"),
      request.get("/api/services"),
    ]);
    expect(barbersResponse.ok(), await barbersResponse.text()).toBe(true);
    expect(servicesResponse.ok(), await servicesResponse.text()).toBe(true);
    const [barber] = await barbersResponse.json();
    const services = await servicesResponse.json();
    const service = services.find((item: any) =>
      !Array.isArray(barber.serviceIds) || barber.serviceIds.length === 0 || barber.serviceIds.includes(item.id),
    );
    expect(service).toBeTruthy();
    expect(barber).toBeTruthy();
    expect(service).toBeTruthy();

    await page.route(/\/api\/appointments(?:\?.*)?$/, async (route) => {
      const response = await route.fetch();
      const appointments = await response.json();
      await route.fulfill({
        response,
        json: [
          ...appointments,
          {
            id: 999_991,
            barberId: barber.id,
            serviceId: service.id,
            startTime: appointmentStart,
            durationMinutes: 110,
            status: "booked",
            customerName: "Agenda Filtered Card QA",
            customerPhone: "+351912695798",
            customerEmail: null,
            depositRequired: false,
            depositReason: null,
          },
        ],
      });
    });

    await page.setViewportSize({ width: 1440, height: 900 });
    await loginAdmin(page);
    await selectAgendaDay(page, appointmentStart);

    await page.getByRole("combobox").first().click();
    await page.getByRole("option", { name: barber.name, exact: true }).click();

    const desktopAgenda = page.getByTestId("day-agenda-grid");
    const focusedAgenda = desktopAgenda.locator(":scope > div");
    const barberHeaders = page.getByTestId("day-agenda-barber-header");
    await expect(barberHeaders).toHaveCount(1);
    const [agendaBox, focusedAgendaBox, headerBox] = await Promise.all([
      desktopAgenda.boundingBox(),
      focusedAgenda.boundingBox(),
      barberHeaders.boundingBox(),
    ]);
    expect(agendaBox).toBeTruthy();
    expect(focusedAgendaBox).toBeTruthy();
    expect(headerBox).toBeTruthy();
    expect(focusedAgendaBox!.width).toBeGreaterThan(900);
    expect(headerBox!.width).toBeGreaterThan(220);
    const leftGap = focusedAgendaBox!.x - agendaBox!.x;
    const rightGap = agendaBox!.x + agendaBox!.width - focusedAgendaBox!.x - focusedAgendaBox!.width;
    expect(Math.abs(leftGap - rightGap)).toBeLessThanOrEqual(10);

    const timelineGrid = focusedAgenda.locator(":scope > .grid").nth(1);
    const firstTimeLabel = timelineGrid.getByText("09:00", { exact: true });
    const [timelineGridBox, firstTimeLabelBox] = await Promise.all([
      timelineGrid.boundingBox(),
      firstTimeLabel.boundingBox(),
    ]);
    expect(timelineGridBox).toBeTruthy();
    expect(firstTimeLabelBox).toBeTruthy();
    expect(firstTimeLabelBox!.y).toBeGreaterThanOrEqual(timelineGridBox!.y - 10);

    const appointment = page.getByRole("button", { name: /Agenda Filtered Card QA/ }).first();
    await expect(appointment).toBeVisible();
    await expect(appointment).toHaveAttribute("aria-label", /14:00 a 15:50/);
    const startTimeOccurrences = await appointment.evaluate((element) =>
      (element.textContent?.match(/14:00/g) || []).length,
    );
    expect(startTimeOccurrences).toBe(1);

    if (process.env.VISUAL_QA === "true") {
      await page.getByTestId("agenda-calendar").screenshot({ path: "test-results/agenda-filtered-barber-desktop.png" });
    }

    await page.setViewportSize({ width: 768, height: 1024 });
    const tabletMetrics = await desktopAgenda.evaluate((element) => ({
      clientWidth: element.clientWidth,
      scrollWidth: element.scrollWidth,
    }));
    expect(tabletMetrics.scrollWidth).toBe(tabletMetrics.clientWidth);
    await expectNoHorizontalOverflow(page);
  });

  test("adds and removes barber columns responsively across desktop, tablet and mobile", async ({ page, request }) => {
    await loginAdminRequest(request);
    const initialBarbersResponse = await request.get("/api/barbers");
    expect(initialBarbersResponse.ok(), await initialBarbersResponse.text()).toBe(true);
    const initialBarbers = await initialBarbersResponse.json();
    const initialBarberCount = initialBarbers.length;
    const barberName = `Agenda Responsiva ${Date.now()}`;

    await page.setViewportSize({ width: 1440, height: 900 });
    await loginAdmin(page);
    await page.getByRole("tab", { name: "Equipa" }).click();
    await page.getByRole("button", { name: "Adicionar Barbeiro" }).click();

    const addDialog = page.getByRole("dialog", { name: "Adicionar Membro à Equipa" });
    await expect(addDialog).toBeVisible();
    const addInputs = addDialog.locator("input");
    await addInputs.nth(0).fill(barberName);
    await addInputs.nth(1).fill("Teste de agenda responsiva");
    await addDialog.getByRole("button", { name: "Criar Barbeiro" }).click();
    await expect(addDialog).not.toBeVisible();

    const addedTeamCard = page.getByTestId("team-barber-card").filter({ hasText: barberName });
    await expect(addedTeamCard).toBeVisible();

    const [createdBarbersResponse, servicesResponse] = await Promise.all([
      request.get("/api/barbers?includeHidden=true"),
      request.get("/api/services?includeHidden=true"),
    ]);
    expect(createdBarbersResponse.ok(), await createdBarbersResponse.text()).toBe(true);
    expect(servicesResponse.ok(), await servicesResponse.text()).toBe(true);
    const createdBarber = (await createdBarbersResponse.json()).find((barber: any) => barber.name === barberName);
    const [service] = await servicesResponse.json();
    expect(createdBarber).toBeTruthy();
    expect(service).toBeTruthy();

    const historyAppointmentStart = futureThursdayIso(-1, 18, 0);
    const historyAppointmentResponse = await request.post("/api/appointments/block", {
      data: {
        barberId: createdBarber.id,
        serviceId: service.id,
        startTime: historyAppointmentStart,
        name: "Agenda Responsiva Historico QA",
        phone: "912695799",
        isManualBooking: true,
      },
    });
    expect(historyAppointmentResponse.ok(), await historyAppointmentResponse.text()).toBe(true);
    const createdAppointmentsResponse = await request.get(
      `/api/appointments?barberId=${createdBarber.id}&date=${dateKeyFromIso(historyAppointmentStart)}`,
    );
    expect(createdAppointmentsResponse.ok(), await createdAppointmentsResponse.text()).toBe(true);
    const historyAppointment = (await createdAppointmentsResponse.json()).find((appointment: any) =>
      appointment.customerName === "Agenda Responsiva Historico QA"
    );
    expect(historyAppointment).toBeTruthy();
    const completeAppointmentResponse = await request.patch(`/api/appointments/${historyAppointment.id}/status`, {
      data: { status: "completed", paymentMethod: "cash" },
    });
    expect(completeAppointmentResponse.ok(), await completeAppointmentResponse.text()).toBe(true);

    await page.getByRole("tab", { name: "Agenda" }).click();
    const desktopAgenda = page.getByTestId("day-agenda-grid");
    const desktopHeaders = page.getByTestId("day-agenda-barber-header");
    await expect(desktopAgenda).toBeVisible();
    await expect(desktopHeaders).toHaveCount(initialBarberCount + 1);
    await expect(desktopHeaders.filter({ hasText: barberName })).toBeVisible();

    const desktopColumnWidths = await desktopHeaders.evaluateAll((elements) =>
      elements.map((element) => element.getBoundingClientRect().width),
    );
    expect(desktopColumnWidths.every((width) => width >= 229)).toBe(true);
    await expectNoHorizontalOverflow(page);

    if (process.env.VISUAL_QA === "true") {
      await page.getByTestId("agenda-calendar").screenshot({ path: "test-results/agenda-dynamic-barbers-desktop.png" });
    }

    await page.setViewportSize({ width: 768, height: 1024 });
    await expect(page.getByTestId("day-agenda-mobile")).toBeVisible();
    await expect(desktopAgenda).not.toBeVisible();
    await expectNoHorizontalOverflow(page);

    if (process.env.VISUAL_QA === "true") {
      await page.getByTestId("agenda-calendar").screenshot({ path: "test-results/agenda-dynamic-barbers-tablet.png" });
    }

    await page.setViewportSize({ width: 390, height: 844 });
    const mobileAgenda = page.getByTestId("day-agenda-mobile");
    const mobileBarbers = page.getByTestId("day-agenda-mobile-barber");
    await expect(mobileAgenda).toBeVisible();
    await expect(desktopAgenda).not.toBeVisible();
    await expect(mobileBarbers).toHaveCount(7);
    await expectNoHorizontalOverflow(page);

    if (process.env.VISUAL_QA === "true") {
      await page.getByTestId("agenda-calendar").screenshot({ path: "test-results/agenda-dynamic-barbers-mobile.png" });
    }

    await page.getByRole("tab", { name: "Equipa" }).click();
    await page.getByRole("button", { name: `Remover ${barberName}` }).click();
    const removeDialog = page.getByRole("alertdialog", { name: `Remover ${barberName}?` });
    await expect(removeDialog).toBeVisible();
    await removeDialog.getByRole("button", { name: "Remover", exact: true }).click();
    await expect(addedTeamCard).not.toBeVisible();

    await page.getByRole("tab", { name: "Agenda" }).click();
    await expect(mobileBarbers).toHaveCount(7);
    await expectNoHorizontalOverflow(page);

    await page.setViewportSize({ width: 768, height: 1024 });
    await expect(page.getByTestId("day-agenda-mobile")).toBeVisible();
    await expect(desktopAgenda).not.toBeVisible();
    await expectNoHorizontalOverflow(page);

    await page.setViewportSize({ width: 1440, height: 900 });
    await expect(desktopHeaders).toHaveCount(initialBarberCount);
    const desktopColumnWidthsAfterRemoval = await desktopHeaders.evaluateAll((elements) =>
      elements.map((element) => element.getBoundingClientRect().width),
    );
    expect(desktopColumnWidthsAfterRemoval.every((width) => width > desktopColumnWidths[0])).toBe(true);
    await expectNoHorizontalOverflow(page);

    const finalBarbersResponse = await request.get("/api/barbers?includeHidden=true");
    expect(finalBarbersResponse.ok(), await finalBarbersResponse.text()).toBe(true);
    const finalBarbers = await finalBarbersResponse.json();
    expect(finalBarbers.find((barber: any) => barber.name === barberName)?.isVisible).toBe(false);
  });

  test("reassigns future barber appointments only to available replacement barbers", async ({ page, request }) => {
    await loginAdminRequest(request);

    const timestamp = Date.now();
    const appointmentStart = futureThursdayIso(4, 9, 30);
    const appointmentDateKey = dateKeyFromIso(appointmentStart);

    const createServiceResponse = await request.post("/api/services", {
      data: {
        name: `Reatribuir Corte QA ${timestamp}`,
        description: "Teste de reatribuição de barbeiro",
        price: 1200,
        duration: 60,
      },
    });
    expect(createServiceResponse.ok(), await createServiceResponse.text()).toBe(true);
    const service = await createServiceResponse.json();

    const createBarber = async (name: string, color: string) => {
      const response = await request.post("/api/barbers", {
        data: {
          name,
          specialty: "Teste de reatribuição",
          color,
          isVisible: true,
          serviceIds: [service.id],
        },
      });
      expect(response.ok(), await response.text()).toBe(true);
      return response.json();
    };

    const sourceBarber = await createBarber(`Reatribuir Origem ${timestamp}`, "#38BDF8");
    const availableBarber = await createBarber(`Reatribuir Livre ${timestamp}`, "#22C55E");
    const busyBarber = await createBarber(`Reatribuir Ocupado ${timestamp}`, "#F97316");

    const sourceAppointmentResponse = await request.post("/api/appointments/block", {
      data: {
        barberId: sourceBarber.id,
        serviceId: service.id,
        startTime: appointmentStart,
        name: `Cliente Reatribuir ${timestamp}`,
        phone: "+351912697101",
        isManualBooking: true,
      },
    });
    expect(sourceAppointmentResponse.ok(), await sourceAppointmentResponse.text()).toBe(true);
    const sourceAppointmentsBeforeResponse = await request.get(
      `/api/appointments?barberId=${sourceBarber.id}&date=${appointmentDateKey}`,
    );
    expect(sourceAppointmentsBeforeResponse.ok(), await sourceAppointmentsBeforeResponse.text()).toBe(true);
    const sourceAppointment = (await sourceAppointmentsBeforeResponse.json()).find((appointment: any) =>
      appointment.customerName === `Cliente Reatribuir ${timestamp}`,
    );
    expect(sourceAppointment).toBeTruthy();

    const busyAppointmentResponse = await request.post("/api/appointments/block", {
      data: {
        barberId: busyBarber.id,
        serviceId: service.id,
        startTime: appointmentStart,
        name: `Cliente Ocupado ${timestamp}`,
        phone: "+351912697102",
        isManualBooking: true,
      },
    });
    expect(busyAppointmentResponse.ok(), await busyAppointmentResponse.text()).toBe(true);

    await page.setViewportSize({ width: 1440, height: 900 });
    await loginAdmin(page);
    await page.getByRole("tab", { name: "Equipa" }).click();

    await page.getByRole("button", { name: `Remover ${sourceBarber.name}` }).click();
    const removeDialog = page.getByRole("alertdialog", { name: `Remover ${sourceBarber.name}?` });
    await expect(removeDialog).toBeVisible();
    await removeDialog.getByRole("button", { name: "Remover", exact: true }).click();

    const reassignDialog = page.getByRole("dialog", { name: `Reatribuir marcações de ${sourceBarber.name}` });
    await expect(reassignDialog).toBeVisible();
    await expect(reassignDialog).toContainText(`Cliente Reatribuir ${timestamp}`);

    await reassignDialog.getByRole("combobox").nth(1).click();
    await expect(page.getByRole("option", { name: availableBarber.name })).toBeVisible();
    await expect(page.getByRole("option", { name: busyBarber.name })).toHaveCount(0);
    await page.getByRole("option", { name: availableBarber.name }).click();

    await reassignDialog.getByRole("button", { name: "Reatribuir e remover" }).click();
    await expect(reassignDialog).not.toBeVisible();

    const reassignedAppointmentsResponse = await request.get(
      `/api/appointments?barberId=${availableBarber.id}&date=${appointmentDateKey}`,
    );
    expect(reassignedAppointmentsResponse.ok(), await reassignedAppointmentsResponse.text()).toBe(true);
    const reassignedAppointments = await reassignedAppointmentsResponse.json();
    expect(reassignedAppointments).toEqual(expect.arrayContaining([
      expect.objectContaining({
        id: sourceAppointment.id,
        barberId: availableBarber.id,
        customerName: `Cliente Reatribuir ${timestamp}`,
        status: "booked",
      }),
    ]));

    const publicAppointmentsResponse = await request.get(
      `/api/appointments/public?barberId=${availableBarber.id}&date=${appointmentDateKey}`,
    );
    expect(publicAppointmentsResponse.ok(), await publicAppointmentsResponse.text()).toBe(true);
    const publicAppointments = await publicAppointmentsResponse.json();
    expect(publicAppointments).toEqual(expect.arrayContaining([
      expect.objectContaining({
        id: sourceAppointment.id,
        barberId: availableBarber.id,
      }),
    ]));

    const overlappingAppointmentResponse = await request.post("/api/appointments/block", {
      data: {
        barberId: availableBarber.id,
        serviceId: service.id,
        startTime: appointmentStart,
        name: `Cliente Sobreposto ${timestamp}`,
        phone: "+351912697103",
        isManualBooking: true,
      },
    });
    expect([400, 409]).toContain(overlappingAppointmentResponse.status());
    const overlapError = await overlappingAppointmentResponse.json();
    expect(overlapError.message).toMatch(/horário|marcação/i);

    const sourceAppointmentsResponse = await request.get(
      `/api/appointments?barberId=${sourceBarber.id}&date=${appointmentDateKey}`,
    );
    expect(sourceAppointmentsResponse.ok(), await sourceAppointmentsResponse.text()).toBe(true);
    expect(await sourceAppointmentsResponse.json()).toEqual([]);

    const finalBarbersResponse = await request.get("/api/barbers?includeHidden=true");
    expect(finalBarbersResponse.ok(), await finalBarbersResponse.text()).toBe(true);
    const finalBarbers = await finalBarbersResponse.json();
    const removedSource = finalBarbers.find((barber: any) => barber.id === sourceBarber.id);
    expect(removedSource === undefined || removedSource.isVisible === false).toBe(true);
  });

  test("shows only available barbers when editing an appointment", async ({ page, request }) => {
    await loginAdminRequest(request);

    const timestamp = Date.now();
    const appointmentStart = futureThursdayIso(5, 16, 0);
    const appointmentDateKey = dateKeyFromIso(appointmentStart);
    const createServiceResponse = await request.post("/api/services", {
      data: {
        name: `Editar Corte QA ${timestamp}`,
        description: "Teste de disponibilidade no editor",
        price: 1300,
        duration: 60,
      },
    });
    expect(createServiceResponse.ok(), await createServiceResponse.text()).toBe(true);
    const service = await createServiceResponse.json();

    const createBarber = async (name: string, color: string) => {
      const response = await request.post("/api/barbers", {
        data: {
          name,
          specialty: "Teste editor",
          color,
          isVisible: true,
          serviceIds: [service.id],
        },
      });
      expect(response.ok(), await response.text()).toBe(true);
      return response.json();
    };

    const sourceBarber = await createBarber(`Editar Origem ${timestamp}`, "#38BDF8");
    const availableBarber = await createBarber(`Editar Livre ${timestamp}`, "#22C55E");
    const busyBarber = await createBarber(`Editar Ocupado ${timestamp}`, "#F97316");
    const customerName = `Cliente Editar ${timestamp}`;
    const busyCustomerName = `Cliente Editar Ocupado ${timestamp}`;
    let sourceAppointmentId: number | undefined;
    let busyAppointmentId: number | undefined;

    try {
      const sourceAppointmentResponse = await request.post("/api/appointments/block", {
        data: {
          barberId: sourceBarber.id,
          serviceId: service.id,
          startTime: appointmentStart,
          name: customerName,
          phone: "+351912697104",
          isManualBooking: true,
        },
      });
      expect(sourceAppointmentResponse.status(), await sourceAppointmentResponse.text()).toBe(201);

      const busyAppointmentResponse = await request.post("/api/appointments/block", {
        data: {
          barberId: busyBarber.id,
          serviceId: service.id,
          startTime: appointmentStart,
          name: busyCustomerName,
          phone: "+351912697105",
          isManualBooking: true,
        },
      });
      expect(busyAppointmentResponse.status(), await busyAppointmentResponse.text()).toBe(201);

      const appointmentsResponse = await request.get(`/api/appointments?date=${appointmentDateKey}`);
      expect(appointmentsResponse.ok(), await appointmentsResponse.text()).toBe(true);
      const createdAppointments = await appointmentsResponse.json();
      sourceAppointmentId = createdAppointments.find((appointment: any) => appointment.customerName === customerName)?.id;
      busyAppointmentId = createdAppointments.find((appointment: any) => appointment.customerName === busyCustomerName)?.id;
      expect(sourceAppointmentId).toBeTruthy();
      expect(busyAppointmentId).toBeTruthy();

      await page.setViewportSize({ width: 1440, height: 900 });
      await loginAdmin(page);
      await page.getByRole("tab", { name: /Marca/ }).click();
      await page.getByRole("button", { name: /Pr.ximas/ }).click();
      await page.getByRole("button", { name: new RegExp(`Abrir detalhes da marca..o de ${customerName}`) }).click();

      const detailsDialog = page.getByRole("dialog", { name: /Detalhes da marca/ });
      await expect(detailsDialog).toBeVisible();
      await detailsDialog.getByRole("button", { name: "Editar", exact: true }).click();

      const editDialog = page.getByRole("dialog", { name: /Editar marca/ });
      await expect(editDialog).toBeVisible();
      await editDialog.getByRole("combobox", { name: "Barbeiro" }).click();
      await expect(page.getByRole("option", { name: sourceBarber.name })).toBeVisible();
      await expect(page.getByRole("option", { name: availableBarber.name })).toBeVisible();
      await expect(page.getByRole("option", { name: busyBarber.name })).toHaveCount(0);
    } finally {
      await Promise.all([
        sourceAppointmentId
          ? request.patch(`/api/appointments/${sourceAppointmentId}/status`, { data: { status: "cancelled" } })
          : Promise.resolve(),
        busyAppointmentId
          ? request.patch(`/api/appointments/${busyAppointmentId}/status`, { data: { status: "cancelled" } })
          : Promise.resolve(),
      ]);
    }
  });

  test("waits for barber and service names before showing appointment rows", async ({ page, request }) => {
    await loginAdminRequest(request);
    const createServiceResponse = await request.post("/api/services", {
      data: {
        name: `Agenda Resumo Longo ${Date.now()}`,
        description: "Teste de altura do resumo",
        price: 1200,
        duration: 60,
      },
    });
    expect(createServiceResponse.ok(), await createServiceResponse.text()).toBe(true);
    const service = await createServiceResponse.json();

    const createBarberResponse = await request.post("/api/barbers", {
      data: {
        name: "Slow Reference Barber",
        specialty: "Teste de carregamento",
        color: "#38BDF8",
        isVisible: true,
        serviceIds: [service.id],
      },
    });
    expect(createBarberResponse.ok()).toBe(true);
    const barber = await createBarberResponse.json();

    const createAppointmentResponse = await request.post("/api/appointments/block", {
      data: {
        barberId: barber.id,
        serviceId: service.id,
        startTime: futureThursdayIso(1, 17, 0),
        name: "Slow Reference QA",
        phone: "912695706",
        isManualBooking: true,
      },
    });
    expect(createAppointmentResponse.ok(), await createAppointmentResponse.text()).toBe(true);

    await page.route((url) => url.pathname === "/api/barbers" && url.searchParams.get("includeHidden") === "true", async (route) => {
      await new Promise((resolve) => setTimeout(resolve, 800));
      await route.continue();
    });
    await page.route("**/api/services?includeHidden=true", async (route) => {
      await new Promise((resolve) => setTimeout(resolve, 800));
      await route.continue();
    });

    await loginAdmin(page);
    await page.getByRole("tab", { name: "Marcações" }).click();
    await page.getByRole("button", { name: "Próximas" }).click();

    await expect(page.getByText("Lista de marcações")).not.toBeVisible();
    await expect(page.getByText("Desconhecido")).not.toBeVisible();
    await expect(page.getByText("Serviço indisponível")).not.toBeVisible();

    await expect(page.getByText("Lista de marcações")).toBeVisible();
    await expect(page.getByText("Slow Reference QA")).toBeVisible();
    await expect(page.getByText("Desconhecido")).not.toBeVisible();
    await expect(page.getByText("Serviço indisponível")).not.toBeVisible();
  });

  test("keeps recurring manual bookings to a single selected time", async ({ page, request }) => {
    const [barbersResponse, servicesResponse] = await Promise.all([
      request.get("/api/barbers"),
      request.get("/api/services"),
    ]);
    expect(barbersResponse.ok()).toBe(true);
    expect(servicesResponse.ok()).toBe(true);

    const [barber] = await barbersResponse.json();
    const [service] = await servicesResponse.json();

    await page.setViewportSize({ width: 1440, height: 900 });
    await loginAdmin(page);
    await advanceAgendaToNextOpenDay(page);
    await page.getByRole("button", { name: "Nova marcação" }).click();

    const dialog = page.getByRole("dialog", { name: "Nova marcação" });
    await expect(dialog).toBeVisible();
    const manualCountrySelect = dialog.getByLabel("País do telemóvel da marcação manual");
    await expect(manualCountrySelect).toContainText("+351");
    await dialog.locator("#manual-booking-phone").fill("912695703");
    expect((await dialog.locator("#manual-booking-phone").inputValue()).replace(/\D/g, "")).toBe("912695703");
    await selectDialogOption(page, dialog, 0, barber.name);
    await selectDialogOption(page, dialog, 1, service.name);
    await dialog.getByLabel("Repetir marcação").click();

    await expect(dialog.getByRole("button", { name: "Manhã" })).toHaveCount(0);
    await expect(dialog.getByRole("button", { name: "Tarde" })).toHaveCount(0);
    await expect(dialog.getByText("Hora da marcação")).toBeVisible();

    const firstSelectedTime = await clickFirstEnabledManualTime(dialog);
    await expect(dialog.getByText("1 horário selecionado")).toBeVisible();
    await clickFirstEnabledManualTime(dialog, [firstSelectedTime]);
    await expect(dialog.getByText("1 horário selecionado")).toBeVisible();
    await expectNoHorizontalOverflow(page);

    const manualPhoneInput = dialog.locator("#manual-booking-phone");
    await manualPhoneInput.scrollIntoViewIfNeeded();

    if (process.env.VISUAL_QA === "true") {
      await dialog.screenshot({ path: "test-results/manual-booking-country-select-desktop.png" });
    }

    await page.setViewportSize({ width: 390, height: 844 });
    await expect(manualCountrySelect).toBeVisible();
    await manualPhoneInput.scrollIntoViewIfNeeded();
    await expect(manualPhoneInput).toBeVisible();
    await expectNoHorizontalOverflow(page);

    if (process.env.VISUAL_QA === "true") {
      await dialog.screenshot({ path: "test-results/manual-booking-country-select-mobile.png" });
    }
  });

  test("creates a completed retroactive manual booking with payment through the admin UI", async ({ page, request }) => {
    await loginAdminRequest(request);

    const [barbersResponse, servicesResponse] = await Promise.all([
      request.get("/api/barbers"),
      request.get("/api/services"),
    ]);
    expect(barbersResponse.ok()).toBe(true);
    expect(servicesResponse.ok()).toBe(true);

    const [barber] = await barbersResponse.json();
    const [service] = await servicesResponse.json();
    const pastThursday = new Date();
    const daysBackToPreviousThursday = ((pastThursday.getDay() - 4 + 7) % 7) || 7;
    pastThursday.setDate(pastThursday.getDate() - daysBackToPreviousThursday);
    pastThursday.setHours(18, 30, 0, 0);
    const pastDateKey = dateKeyFromIso(pastThursday.toISOString());
    const customerName = `Histórico manual UI ${Date.now()}`;
    let appointmentId: number | undefined;

    try {
      await page.setViewportSize({ width: 1440, height: 900 });
      await loginAdmin(page);
      await selectAgendaDay(page, pastThursday.toISOString());

      await page.getByRole("button", { name: new RegExp(`Criar marcação para ${barber.name}.*18:30`, "i") }).click();
      const dialog = page.getByRole("dialog", { name: "Nova marcação" });
      await expect(dialog).toBeVisible();

      await selectDialogOption(page, dialog, 0, barber.name);
      await selectDialogOption(page, dialog, 1, service.name);
      await dialog.getByPlaceholder("João").fill(customerName);
      await dialog.locator("#manual-booking-phone").fill("912695743");
      const timeButton = dialog.getByRole("button", { name: "18:30", exact: true });
      await expect(timeButton).toBeEnabled();
      if (await timeButton.getAttribute("aria-pressed") !== "true") await timeButton.click();
      await expect(timeButton).toHaveAttribute("aria-pressed", "true");

      const completedSwitch = dialog.getByRole("switch", { name: "Marcação já realizada" });
      await expect(completedSwitch).toBeVisible();
      await expect(completedSwitch).not.toBeChecked();
      await completedSwitch.click();
      await expect(dialog.getByText("Como foi pago?")).toBeVisible();
      await dialog.getByRole("button", { name: /^Vale\/Cupão/ }).click();

      await page.setViewportSize({ width: 390, height: 844 });
      await completedSwitch.scrollIntoViewIfNeeded();
      await expect(completedSwitch).toBeVisible();
      await expect(dialog.getByRole("button", { name: /^Vale\/Cupão/ })).toHaveAttribute("aria-pressed", "true");
      await expectNoHorizontalOverflow(page);

      await dialog.getByRole("button", { name: /Criar marcação/i }).click();
      await expect(dialog).not.toBeVisible();

      const appointmentsResponse = await request.get(
        `/api/appointments?barberId=${barber.id}&date=${pastDateKey}`,
      );
      expect(appointmentsResponse.ok()).toBe(true);
      const appointment = (await appointmentsResponse.json()).find((item: any) =>
        item.customerName === customerName,
      );
      expect(appointment).toBeTruthy();
      expect(appointment.status).toBe("completed");
      expect(appointment.paymentMethod).toBe("voucher");
      appointmentId = appointment.id;

      const paymentBreakdown = page.getByTestId("dashboard-payment-breakdown");
      for (const viewport of [
        { width: 390, height: 844 },
        { width: 820, height: 1_080 },
        { width: 1_440, height: 900 },
      ]) {
        await page.setViewportSize(viewport);
        await paymentBreakdown.scrollIntoViewIfNeeded();
        await expect(paymentBreakdown).toBeVisible();
        await expect(paymentBreakdown.getByText("Vale/Cupão", { exact: true })).toBeVisible();
        await expectNoHorizontalOverflow(page);
      }
    } finally {
      if (appointmentId) {
        await request.patch(`/api/appointments/${appointmentId}/status`, { data: { status: "cancelled" } });
      }
    }
  });

  test("warns before manually booking a blacklisted customer", async ({ page, request }) => {
    await loginAdminRequest(request);

    const nationalNumber = `6${String(Date.now()).slice(-8)}`;
    const blacklistedPhone = `+34${nationalNumber}`;
    const customerName = `Cliente QA blacklist ${nationalNumber.slice(-4)}`;
    const blacklistResponse = await request.post("/api/admin/blacklist", {
      data: {
        phone: blacklistedPhone,
        reason: "Teste aviso marcacao manual",
      },
    });
    expect(blacklistResponse.status(), await blacklistResponse.text()).toBe(201);
    const { id: blacklistId } = await blacklistResponse.json();
    const blacklistPath = `/api/admin/blacklist/${blacklistId}`;
    const bookingPath = "/api/appointments/block";
    const servicesResponse = await request.get("/api/services");
    expect(servicesResponse.ok()).toBe(true);
    const [service] = await servicesResponse.json();
    const barberResponse = await request.post("/api/barbers", {
      data: { name: `Blacklist QA ${blacklistId}`, specialty: "Fixture", color: "#0EA5E9", serviceIds: [service.id] },
    });
    expect(barberResponse.ok(), await barberResponse.text()).toBe(true);
    const barber = await barberResponse.json();
    const mutations: string[] = [];
    page.on("request", (request) => {
      const path = new URL(request.url()).pathname;
      if (path === blacklistPath || path === bookingPath) mutations.push(`${request.method()} ${path}`);
    });

    await page.setViewportSize({ width: 1440, height: 900 });
    await loginAdmin(page);
    await page.getByRole("tab", { name: "Agenda" }).click();
    await advanceAgendaToNextOpenDay(page, 7);
    await page.getByRole("button", { name: "Nova marcação", exact: true }).click();

    const dialog = page.getByRole("dialog", { name: /manual/i });
    await expect(dialog).toBeVisible();
    await selectDialogOption(page, dialog, 0, barber.name);
    await selectDialogOption(page, dialog, 1, service.name);
    const manualCountrySelect = dialog.getByLabel("País do telemóvel da marcação manual");
    await selectPhoneCountry(page, manualCountrySelect, "Espanha", "+34");
    await expect(dialog.locator("#manual-booking-phone")).toHaveAttribute("placeholder", "612 34 56 78");
    await dialog.locator("#manual-booking-name").fill(customerName);
    await dialog.locator("#manual-booking-phone").fill(nationalNumber);
    await clickFirstEnabledManualTime(dialog);
    await dialog.getByRole("button", { name: /Criar/i }).click();

    const warningDialog = page.getByRole("alertdialog", { name: "Cliente bloqueado" });
    await expect(warningDialog).toBeVisible();
    await expect(warningDialog).toContainText(blacklistedPhone);
    await expect(warningDialog).toContainText("Para criar esta marcação, remova primeiro o cliente da lista de bloqueio.");
    await expect(warningDialog.getByRole("button", { name: "Criar na mesma" })).toHaveCount(0);
    await page.keyboard.press("Escape");
    await expect(warningDialog).not.toBeVisible();
    await expect(dialog.locator("#manual-booking-name")).toHaveValue(customerName);
    await dialog.getByRole("button", { name: /Criar/i }).click();
    await expect(warningDialog).toBeVisible();
    expect(mutations).toEqual([]);
    const [removed, created] = await Promise.all([
      page.waitForResponse((response) => response.request().method() === "DELETE" && new URL(response.url()).pathname === blacklistPath),
      page.waitForResponse((response) => response.request().method() === "POST" && new URL(response.url()).pathname === bookingPath),
      warningDialog.getByRole("button", { name: "Desbloquear e criar" }).click(),
    ]);
    expect(removed.status()).toBe(200);
    expect(created.status()).toBe(201);
    await expect(warningDialog).not.toBeVisible();
    await expect(dialog).not.toBeVisible();

    const blacklistAfterResponse = await request.get("/api/admin/blacklist");
    expect(blacklistAfterResponse.ok()).toBe(true);
    const blacklistAfter = await blacklistAfterResponse.json();
    expect(blacklistAfter.some((entry: any) => entry.phone === blacklistedPhone)).toBe(false);

    const appointmentsResponse = await request.get(`/api/appointments?barberId=${barber.id}`);
    expect(appointmentsResponse.ok()).toBe(true);
    const appointments = await appointmentsResponse.json();
    expect(appointments.filter((appointment: any) => appointment.customerName === customerName)).toEqual([
      expect.objectContaining({
        customerPhone: blacklistedPhone,
        customerName,
      }),
    ]);
    expect(mutations).toEqual([`DELETE ${blacklistPath}`, `POST ${bookingPath}`]);
  });

  test("uses manual and automatic service agenda labels", async ({ page, request }) => {
    await loginAdminRequest(request);

    const barbersResponse = await request.get("/api/barbers?includeHidden=true");
    expect(barbersResponse.ok()).toBe(true);
    const [barber] = await barbersResponse.json();
    expect(barber).toBeTruthy();

    await loginAdmin(page);
    await page.getByRole("tab", { name: "Serviços" }).click();
    await page.getByRole("button", { name: "Adicionar Serviço" }).click();

    const serviceDialog = page.getByRole("dialog", { name: "Novo Serviço" });
    const serviceInputs = serviceDialog.locator("input");
    await serviceInputs.nth(0).fill("Corte A");
    await serviceInputs.nth(1).fill("Teste de etiqueta na agenda");
    await serviceInputs.nth(2).fill("Corte B");
    await serviceInputs.nth(3).fill("10");
    await serviceInputs.nth(4).fill("60");
    await serviceDialog.getByRole("button", { name: "Criar Serviço" }).click();
    await expect(page.getByText("Agenda: Corte B")).toBeVisible();

    const servicesResponse = await request.get("/api/services?includeHidden=true");
    expect(servicesResponse.ok()).toBe(true);
    const services = await servicesResponse.json();
    const service = services.find((item: any) => item.name === "Corte A");
    expect(service).toBeTruthy();
    expect(service.agendaLabel).toBe("Corte B");

    const madeixasServiceResponse = await request.post("/api/services", {
      data: {
        name: "Madeixas QA",
        description: "Teste de etiqueta automatica",
        price: 1000,
        duration: 60,
      },
    });
    expect(madeixasServiceResponse.ok(), await madeixasServiceResponse.text()).toBe(true);
    const madeixasService = await madeixasServiceResponse.json();
    expect(madeixasService.agendaLabel ?? null).toBe(null);

    const assignedServiceIds = Array.from(new Set([
      ...services.map((item: any) => item.id),
      service.id,
      madeixasService.id,
    ]));
    const assignServicesResponse = await request.patch(`/api/barbers/${barber.id}/services`, {
      data: { serviceIds: assignedServiceIds },
    });
    expect(assignServicesResponse.ok(), await assignServicesResponse.text()).toBe(true);

    const createResponse = await request.post("/api/appointments/block", {
      data: {
        barberId: barber.id,
        serviceId: service.id,
        startTime: futureThursdayIso(1, 14, 0),
        name: "Cliente Etiqueta",
        phone: "912695733",
        isManualBooking: true,
      },
    });
    expect(createResponse.ok(), await createResponse.text()).toBe(true);

    const createMadeixasResponse = await request.post("/api/appointments/block", {
      data: {
        barberId: barber.id,
        serviceId: madeixasService.id,
        startTime: futureThursdayIso(1, 15, 0),
        name: "Cliente Madeixas",
        phone: "912695734",
        isManualBooking: true,
      },
    });
    expect(createMadeixasResponse.ok(), await createMadeixasResponse.text()).toBe(true);

    await page.reload();
    await page.getByRole("tab", { name: "Agenda" }).click();
    await selectAgendaDay(page);
    const agendaAppointment = page.getByRole("button", {
      name: /Abrir detalhes da marcação de Cliente Etiqueta/,
    }).first();
    await expect(agendaAppointment).toBeVisible();
    await expect(agendaAppointment).toContainText("Corte B");
    await expect(agendaAppointment).not.toContainText("Corte A");

    const automaticAgendaAppointment = page.locator("button:visible").filter({ hasText: "Cliente Madeixas" }).first();
    await expect(automaticAgendaAppointment).toBeVisible();
    await expect(automaticAgendaAppointment).toContainText("Madeixas QA");
    await expect(automaticAgendaAppointment).not.toContainText("Serviço");

    await expect.poll(async () => agendaAppointment.evaluate((element) => {
      const column = element.parentElement;
      if (!column) return false;
      const appointmentRect = element.getBoundingClientRect();
      const columnRect = column.getBoundingClientRect();
      return appointmentRect.bottom <= columnRect.bottom + 1;
    })).toBe(true);
  });

  test("keeps the admin dashboard usable on mobile and saves internal notes", async ({ page, request }) => {
    await loginAdminRequest(request);
    const [service] = await (await request.get("/api/services")).json();
    const barberResponse = await request.post("/api/barbers", {
      data: { name: "Barbeiro de notas QA", specialty: "Fixture", color: "#0EA5E9", serviceIds: [service.id] },
    });
    expect(barberResponse.ok(), await barberResponse.text()).toBe(true);
    const { id: barberId } = await barberResponse.json();
    await createManualAppointmentForCurrentWeek(request, {
      barberId,
      name: "Notas Internas QA",
      phone: "912695706",
      hour: 17,
      minute: 0,
    });

    await page.addInitScript(() => {
      const listeners = new Map<string, Set<EventListenerOrEventListenerObject>>();
      const visualViewport = {
        width: 390,
        height: 844,
        offsetLeft: 0,
        offsetTop: 0,
        pageLeft: 0,
        pageTop: 0,
        scale: 1,
        addEventListener(type: string, listener: EventListenerOrEventListenerObject) {
          const typeListeners = listeners.get(type) ?? new Set<EventListenerOrEventListenerObject>();
          typeListeners.add(listener);
          listeners.set(type, typeListeners);
        },
        removeEventListener(type: string, listener: EventListenerOrEventListenerObject) {
          listeners.get(type)?.delete(listener);
        },
      };
      Object.defineProperty(window, "visualViewport", { configurable: true, value: visualViewport });
      Object.defineProperty(window, "__setVisualViewportForTest", {
        configurable: true,
        value: (height: number, offsetTop = 0) => {
          visualViewport.height = height;
          visualViewport.offsetTop = offsetTop;
          for (const listener of listeners.get("resize") ?? []) {
            if (typeof listener === "function") listener.call(visualViewport, new Event("resize"));
            else listener.handleEvent(new Event("resize"));
          }
        },
      });
    });

    await page.setViewportSize({ width: 390, height: 844 });
    await loginAdmin(page);
    await selectAgendaDay(page);

    await expect(page.getByText("Resumo do dia")).toBeVisible();
    await expect(page.getByText("Indicadores principais")).toBeVisible();
    await expectNoHorizontalOverflow(page);

    const appointmentButton = page.getByRole("button", {
      name: /Abrir detalhes da marcação de Notas Internas QA/,
    }).first();
    await expect(appointmentButton).toBeVisible();
    await appointmentButton.click();

    const dialog = page.getByRole("dialog");
    await expect(dialog).toHaveAttribute("data-mobile-viewport-aware", "true");
    await expect(dialog.getByText("Notas internas", { exact: true })).toBeVisible();
    const notesInput = dialog.locator("textarea").last();
    await expect(notesInput).toBeEnabled();

    const noteText = "Prefere máquina 0.5.\nBarba curta.\nConfirmar alergias antes do produto.";
    await notesInput.fill(noteText);
    await page.evaluate(() => (window as any).__setVisualViewportForTest(360, 12));
    await expect.poll(async () => dialog.evaluate((element) => {
      const rect = element.getBoundingClientRect();
      return rect.top >= 11 && rect.bottom <= 373;
    })).toBe(true);
    await expect.poll(async () => notesInput.evaluate((element) => {
      const inputRect = element.getBoundingClientRect();
      const dialogRect = element.closest('[role="dialog"]')!.getBoundingClientRect();
      return inputRect.top >= dialogRect.top && inputRect.bottom <= dialogRect.bottom;
    })).toBe(true);

    const saveNotesButton = dialog.getByRole("button", { name: "Guardar notas" });
    await saveNotesButton.scrollIntoViewIfNeeded();
    await expect(saveNotesButton).toBeVisible();
    await saveNotesButton.click();
    await expect(page.getByText("As notas internas do cliente foram atualizadas.").first()).toBeVisible();
    await page.evaluate(() => (window as any).__setVisualViewportForTest(844));
    await expectNoHorizontalOverflow(page);

    await page.reload();
    await expect(page.getByText("Resumo do dia")).toBeVisible();
    await selectAgendaDay(page);

    const reloadedAppointmentButton = page.getByRole("button", {
      name: /Abrir detalhes da marcação de Notas Internas QA/,
    }).first();
    await expect(reloadedAppointmentButton).toBeVisible();
    await reloadedAppointmentButton.click();
    const reloadedDialog = page.getByRole("dialog");
    await expect(reloadedDialog.locator("textarea").last()).toHaveValue(noteText);
    await expectNoHorizontalOverflow(page);

    await page.keyboard.press("Escape");
    await page.setViewportSize({ width: 1440, height: 900 });
    await selectAgendaDay(page);
    await reloadedAppointmentButton.click();
    const desktopDialog = page.getByRole("dialog", { name: "Detalhes da marcação" });
    await expect.poll(async () => desktopDialog.evaluate((element) => {
      const rect = element.getBoundingClientRect();
      return Math.abs((rect.top + rect.bottom) / 2 - 450) <= 2 && rect.height <= 810;
    })).toBe(true);
    await desktopDialog.getByRole("button", { name: "Histórico" }).click();
    const historyDialog = page.getByRole("dialog", { name: "Histórico do cliente" });
    await expect(historyDialog.locator("textarea")).toHaveValue(noteText);
  });

  test("saves email-only customer notes by appointment id on mobile and desktop", async ({ page, request }) => {
    const customerName = `Notas Email QA ${Date.now()}`;
    await createManualAppointmentForCurrentWeek(request, {
      name: customerName,
      phone: "",
      email: `notes-${Date.now()}@example.test`,
      hour: 22,
      minute: 0,
      allowOutsideHours: true,
    });

    await page.setViewportSize({ width: 390, height: 844 });
    await loginAdmin(page);
    await selectAgendaDay(page);
    const appointmentButton = page.getByRole("button", {
      name: new RegExp(`Abrir detalhes da marcação de ${customerName}`),
    }).first();
    await expect(appointmentButton).toBeVisible();
    await appointmentButton.click();

    const mobileDialog = page.getByRole("dialog", { name: "Detalhes da marcação" });
    await expect(mobileDialog.getByText("Notas internas", { exact: true })).toBeVisible();
    await expect(mobileDialog.getByText("Adicione um telemóvel ou email à marcação para utilizar notas internas.")).toHaveCount(0);
    const mobileNotes = mobileDialog.locator("textarea").last();
    await expect(mobileNotes).toBeEnabled();
    await expect(mobileDialog.getByText(/Não registe informação sensível ou dados de saúde/)).toBeVisible();
    const noteText = "Cliente identificado apenas por email.";
    await mobileNotes.fill(noteText);
    const notesRequestPromise = page.waitForRequest((request) =>
      request.method() === "PATCH" && new URL(request.url()).pathname === "/api/admin/customers/notes",
    );
    await mobileDialog.getByRole("button", { name: "Guardar notas" }).click();
    const notesRequest = await notesRequestPromise;
    expect(notesRequest.postDataJSON()).toMatchObject({ notes: noteText });
    expect(notesRequest.postDataJSON().appointmentId).toEqual(expect.any(Number));
    await expect(page.getByText("As notas internas do cliente foram atualizadas.").first()).toBeVisible();
    await expectNoHorizontalOverflow(page);

    await mobileDialog.getByRole("button", { name: "Fechar" }).click();
    await expect(mobileDialog).not.toBeVisible();
    await page.setViewportSize({ width: 1440, height: 900 });
    await selectAgendaDay(page);
    await appointmentButton.click();
    const desktopDialog = page.getByRole("dialog", { name: "Detalhes da marcação" });
    await expect(desktopDialog.locator("textarea").last()).toHaveValue(noteText);
    await desktopDialog.getByRole("button", { name: "Histórico" }).click();
    const historyDialog = page.getByRole("dialog", { name: "Histórico do cliente" });
    await expect(historyDialog.locator("textarea")).toHaveValue(noteText);
    await expectNoHorizontalOverflow(page);
  });

  test("keeps customer history errors local and retries in the appointment location", async ({ page, request }) => {
    const customerName = `Histórico retry QA ${Date.now()}`;
    await loginAdminRequest(request);
    const startTime = futureThursdayIso(1, 15, 0);
    await createExportAppointment(request, { name: customerName, phone: "912695746", startTime });
    const locationsResponse = await request.get("/api/account/locations");
    expect(locationsResponse.ok(), await locationsResponse.text()).toBe(true);
    const [appointmentLocation] = await locationsResponse.json();
    expect(appointmentLocation?.id).toBeTruthy();

    await page.setViewportSize({ width: 390, height: 844 });
    await loginAdmin(page);
    await selectAgendaDay(page, startTime);
    const requestedLocationIds: string[] = [];
    let failNextHistoryRequest = false;
    await page.route("**/api/admin/customers/history?appointmentId=*", async (route) => {
      requestedLocationIds.push(route.request().headers()["x-location-id"] || "");
      if (failNextHistoryRequest) {
        failNextHistoryRequest = false;
        await route.fulfill({
          status: 503,
          contentType: "application/json",
          body: JSON.stringify({ code: "CUSTOMER_HISTORY_TEMPORARY", message: "Falha simulada" }),
        });
        return;
      }
      await route.continue();
    });

    const appointmentButton = page.getByRole("button", {
      name: new RegExp(`Abrir detalhes da marcação de ${customerName}`),
    }).first();
    await expect(appointmentButton).toBeVisible();
    await appointmentButton.click();
    const detailsDialog = page.getByRole("dialog", { name: "Detalhes da marcação" });
    await expect(detailsDialog.locator("textarea").last()).toBeEnabled();

    failNextHistoryRequest = true;
    await detailsDialog.getByRole("button", { name: "Histórico" }).click();
    const historyDialog = page.getByRole("dialog", { name: "Histórico do cliente" });
    await expect(historyDialog).toBeVisible();
    await expect(historyDialog.getByRole("alert")).toContainText("Não foi possível carregar o histórico.");
    await expect(historyDialog.getByRole("button", { name: "Tentar novamente" })).toBeVisible();
    await expect(page.locator("[data-radix-toast-viewport]").getByText("Não foi possível carregar o histórico.")).toHaveCount(0);

    await historyDialog.getByRole("button", { name: "Tentar novamente" }).click();
    await expect(historyDialog.getByText(customerName)).toBeVisible();
    await expect(historyDialog.getByText("Notas do cliente")).toBeVisible();
    await expect(historyDialog.getByText("Sem histórico para este cliente.")).toHaveCount(0);
    expect(requestedLocationIds.length).toBeGreaterThanOrEqual(3);
    expect(requestedLocationIds.every((locationId) => locationId === String(appointmentLocation.id))).toBe(true);
    await expectNoHorizontalOverflow(page);
  });

  test("loads an old admin appointment without contact through its stable appointment id", async ({ page, request }) => {
    await loginAdminRequest(request);
    const [barbersResponse, servicesResponse] = await Promise.all([
      request.get("/api/barbers"),
      request.get("/api/services"),
    ]);
    const { barber, service } = getCompatibleBarberAndService(
      await barbersResponse.json(),
      await servicesResponse.json(),
    );
    const pastThursday = new Date();
    const daysBackToPreviousThursday = ((pastThursday.getDay() - 4 + 7) % 7) || 7;
    pastThursday.setDate(pastThursday.getDate() - daysBackToPreviousThursday);
    pastThursday.setHours(14, 0, 0, 0);
    const customerName = `Histórico sem contacto QA ${Date.now()}`;
    const createResponse = await request.post("/api/appointments/block", {
      data: {
        barberId: barber.id,
        serviceId: service.id,
        startTime: pastThursday.toISOString(),
        name: customerName,
        phone: "",
        customerEmail: "",
        isManualBooking: true,
      },
    });
    expect(createResponse.status(), await createResponse.text()).toBe(201);
    const appointmentsResponse = await request.get(
      `/api/appointments?barberId=${barber.id}&date=${dateKeyFromIso(pastThursday.toISOString())}`,
    );
    const appointment = (await appointmentsResponse.json()).find((item: any) => item.customerName === customerName);
    expect(appointment).toMatchObject({
      customerPhone: "",
      customerEmail: null,
      status: "booked",
      paymentMethod: "pending",
    });

    const historyRequests: string[] = [];
    await page.route("**/api/admin/customers/history?appointmentId=*", async (route) => {
      historyRequests.push(route.request().url());
      await route.continue();
    });
    await page.setViewportSize({ width: 1440, height: 900 });
    await loginAdmin(page);
    await selectAgendaDay(page, pastThursday.toISOString());
    await page.getByRole("button", {
      name: new RegExp(`Abrir detalhes da marcação de ${customerName}`),
    }).first().click();

    const detailsDialog = page.getByRole("dialog", { name: "Detalhes da marcação" });
    await expect(detailsDialog.getByText("Adicione um telemóvel ou email à marcação para utilizar notas internas.")).toBeVisible();
    await expect(detailsDialog.locator("textarea")).toHaveCount(0);
    await detailsDialog.getByRole("button", { name: "Histórico" }).click();

    const historyDialog = page.getByRole("dialog", { name: "Histórico do cliente" });
    await expect(historyDialog.getByText(customerName)).toBeVisible();
    await expect(historyDialog.getByText("Sem telemóvel ou email associado")).toBeVisible();
    await expect(historyDialog.getByText("Sem um contacto que identifique o cliente, o histórico apresenta apenas esta marcação.")).toBeVisible();
    await expect(historyDialog.getByText(service.name)).toBeVisible();
    await expect(historyDialog.getByText("Adicione um telemóvel ou email à marcação para utilizar notas internas.")).toBeVisible();
    await expect(historyDialog.locator("textarea")).toHaveCount(0);
    await expect(historyDialog.getByText("Total").locator("..").getByText("1", { exact: true })).toBeVisible();
    expect(historyRequests).toEqual([
      expect.stringContaining(`/api/admin/customers/history?appointmentId=${appointment.id}`),
    ]);
    expect(historyRequests.some((url) => url.includes("/customers//history"))).toBe(false);
  });

  test("keeps manual and public availability in sync without exposing occupied blocks", async ({ page, request }) => {
    test.setTimeout(120_000);
    await loginAdminRequest(request);
    const suffix = `${Date.now()}-${Math.floor(Math.random() * 1000)}`;
    const bookingDate = new Date(futureThursdayIso(1, 12));
    const at = (time: string) => calendarTimeInTimeZone(bookingDate, time, "Europe/Lisbon").toISOString();
    const appointmentStart = at("16:30");
    const appointmentDateKey = dateKeyFromIso(appointmentStart);
    const originalShopAvailability = await (await request.get("/api/shop/availability")).json();
    const createdAppointmentIds: number[] = [];
    const createdBarberIds: number[] = [];
    const createdServiceIds: number[] = [];

    const standardHours = Array.from({ length: 7 }, (_, dayOfWeek) => ({
      dayOfWeek,
      startTime: "09:00",
      endTime: "20:00",
      isOpen: true,
    }));
    const saveAppointmentId = async (name: string) => {
      const response = await request.get(`/api/appointments?date=${appointmentDateKey}`);
      expect(response.ok(), await response.text()).toBe(true);
      const appointment = (await response.json()).find((item: any) => item.customerName === name);
      expect(appointment).toBeTruthy();
      createdAppointmentIds.push(appointment.id);
      return appointment;
    };

    let barber: any;
    let secondBarber: any;
    let shortService: any;
    let longService: any;

    try {
      expect((await request.patch("/api/shop/availability", { data: standardHours })).ok()).toBe(true);
      const shortServiceResponse = await request.post("/api/services", { data: {
        name: `Disponibilidade 30 QA ${suffix}`,
        description: "Serviço de teste da disponibilidade manual",
        price: 1500,
        duration: 30,
        isVisible: true,
      } });
      expect(shortServiceResponse.status(), await shortServiceResponse.text()).toBe(201);
      shortService = await shortServiceResponse.json();
      createdServiceIds.push(shortService.id);

      const longServiceResponse = await request.post("/api/services", { data: {
        name: `Disponibilidade 60 QA ${suffix}`,
        description: "Serviço longo de teste da disponibilidade manual",
        price: 2500,
        duration: 60,
        isVisible: true,
      } });
      expect(longServiceResponse.status(), await longServiceResponse.text()).toBe(201);
      longService = await longServiceResponse.json();
      createdServiceIds.push(longService.id);

      const createBarber = async (name: string) => {
        const response = await request.post("/api/barbers", { data: {
          name,
          specialty: "Disponibilidade manual",
          isVisible: true,
          serviceIds: [shortService.id, longService.id],
        } });
        expect(response.status(), await response.text()).toBe(201);
        const created = await response.json();
        createdBarberIds.push(created.id);
        const hoursResponse = await request.patch(`/api/barbers/${created.id}/availability`, {
          data: standardHours.map((row) => ({ ...row, isWorking: true })),
        });
        expect(hoursResponse.ok(), await hoursResponse.text()).toBe(true);
        return created;
      };
      barber = await createBarber(`Disponibilidade Pedro QA ${suffix}`);
      secondBarber = await createBarber(`Disponibilidade Livre QA ${suffix}`);

      const createManual = async (name: string, time: string, serviceId: number, allowOutsideHours = false) => {
        const response = await request.post("/api/appointments/block", { data: {
          barberId: barber.id,
          serviceId,
          startTime: at(time),
          name,
          phone: "912695707",
          customerEmail: "",
          isManualBooking: true,
          allowOutsideHours,
        } });
        expect(response.status(), await response.text()).toBe(201);
        return saveAppointmentId(name);
      };

      const firstBusy = await createManual(`Ocupado 16h30 QA ${suffix}`, "16:30", longService.id);
      await createManual(`Ocupado 18h QA ${suffix}`, "18:00", longService.id);
      await createManual(`Ocupado exterior QA ${suffix}`, "07:00", shortService.id, true);

      const publicBusyResponse = await request.get(`/api/appointments/public?barberId=${barber.id}&date=${appointmentDateKey}`);
      expect(publicBusyResponse.ok()).toBe(true);
      const publicBusyAppointments = await publicBusyResponse.json();
      expect(publicBusyAppointments.some((item: any) => item.id === firstBusy.id)).toBe(true);

      await page.setViewportSize({ width: 1440, height: 900 });
      await loginAdmin(page);

      let dialog = await openManualBookingFromAgendaSlot(page, appointmentStart, "09:00");
      await selectDialogOption(page, dialog, 0, barber.name);
      await selectDialogOption(page, dialog, 1, shortService.name);
      const initialTime = dialog.getByRole("button", { name: "09:00", exact: true });
      await expect(initialTime).toHaveAttribute("aria-pressed", "true");
      await initialTime.click();
      await expect(initialTime).toHaveAttribute("aria-pressed", "false");
      await expect(dialog.getByText("Escolha a hora de início.")).toBeVisible();
      await expect(dialog.getByRole("button", { name: "Manhã" })).toHaveCount(0);
      await expect(dialog.getByRole("button", { name: "Tarde" })).toHaveCount(0);
      await expect(dialog.getByRole("button", { name: "Dia inteiro" })).toHaveCount(0);
      await expect(dialog.getByRole("button", { name: "Limpar" })).toHaveCount(0);

      await expect(dialog.getByRole("button", { name: "16:30", exact: true })).toBeDisabled();
      await expect(dialog.getByRole("button", { name: "17:00", exact: true })).toBeDisabled();
      await expect(dialog.getByRole("button", { name: "17:30", exact: true })).toBeEnabled();
      await expect(dialog.getByRole("button", { name: "18:00", exact: true })).toBeDisabled();
      await expect(dialog.getByRole("button", { name: "18:30", exact: true })).toBeDisabled();
      await expect(dialog.getByRole("button", { name: "16:30", exact: true })).toHaveAttribute("title", "Indisponível");

      await dialog.getByRole("button", { name: "17:30", exact: true }).click();
      await expect(dialog.getByText("1 horário selecionado")).toBeVisible();
      await selectDialogOption(page, dialog, 1, longService.name);
      await expect(dialog.getByRole("button", { name: "17:30", exact: true })).toBeDisabled();
      await expect(dialog.getByText("Escolha a hora de início.")).toBeVisible();
      await selectDialogOption(page, dialog, 1, shortService.name);

      const firstAvailableTime = dialog.getByRole("button", { name: "17:30", exact: true });
      const secondAvailableTime = dialog.getByRole("button", { name: "19:00", exact: true });
      await firstAvailableTime.click();
      await expect(firstAvailableTime).toHaveAttribute("aria-pressed", "true");
      await secondAvailableTime.click();
      await expect(firstAvailableTime).toHaveAttribute("aria-pressed", "false");
      await expect(secondAvailableTime).toHaveAttribute("aria-pressed", "true");
      await expect(dialog.getByText("1 horário selecionado")).toBeVisible();

      await selectDialogOption(page, dialog, 0, secondBarber.name);
      await expect(dialog.getByRole("button", { name: "16:30", exact: true })).toBeEnabled();
      await selectDialogOption(page, dialog, 0, barber.name);
      await expect(dialog.getByRole("button", { name: "16:30", exact: true })).toBeDisabled();

      const alternateDate = new Date(bookingDate);
      alternateDate.setDate(bookingDate.getDate() + (bookingDate.getDate() === 1 ? 1 : -1));
      await dialog.getByTestId("manual-booking-date-trigger").click();
      await page.getByRole("grid").last().locator("[role='gridcell']:not(.day-outside)")
        .filter({ hasText: new RegExp(`^${alternateDate.getDate()}$`) })
        .click();
      await expect(dialog.getByRole("button", { name: "16:30", exact: true })).toBeEnabled();
      await dialog.getByTestId("manual-booking-date-trigger").click();
      await page.getByRole("grid").last().locator("[role='gridcell']:not(.day-outside)")
        .filter({ hasText: new RegExp(`^${bookingDate.getDate()}$`) })
        .click();
      await expect(dialog.getByRole("button", { name: "16:30", exact: true })).toBeDisabled();

      await dialog.getByLabel("Permitir horários fora do horário normal").click();
      await expect(dialog.getByRole("button", { name: "06:00", exact: true })).toBeEnabled();
      await expect(dialog.getByRole("button", { name: "07:00", exact: true })).toBeDisabled();
      await page.setViewportSize({ width: 390, height: 844 });
      await expectNoHorizontalOverflow(page);
      await dialog.getByRole("button", { name: "Fechar" }).click();
      await expect(dialog).not.toBeVisible();

      const cancelResponse = await request.patch(`/api/appointments/${firstBusy.id}/status`, {
        data: { status: "cancelled" },
      });
      expect(cancelResponse.ok(), await cancelResponse.text()).toBe(true);

      await page.setViewportSize({ width: 1440, height: 900 });
      dialog = await openManualBookingFromAgendaSlot(page, appointmentStart, "09:00");
      await selectDialogOption(page, dialog, 0, barber.name);
      await selectDialogOption(page, dialog, 1, shortService.name);
      await expect(dialog.getByRole("button", { name: "16:30", exact: true })).toBeEnabled();

      const publicAppointmentStart = at("15:00");
      const publicCreateResponse = await request.post("/api/appointments", { data: {
        barberId: barber.id,
        serviceId: longService.id,
        startTime: publicAppointmentStart,
        customerName: `Público sincronizado QA ${suffix}`,
        customerPhone: "912695709",
        customerEmail: null,
      } });
      expect(publicCreateResponse.ok(), await publicCreateResponse.text()).toBe(true);
      const publicAppointment = await saveAppointmentId(`Público sincronizado QA ${suffix}`);

      await dialog.getByRole("button", { name: "Fechar" }).click();
      dialog = await openManualBookingFromAgendaSlot(page, publicAppointmentStart, "09:00");
      await selectDialogOption(page, dialog, 0, barber.name);
      await selectDialogOption(page, dialog, 1, shortService.name);
      await expect(dialog.getByRole("button", { name: "15:00", exact: true })).toBeDisabled();
      await expect(dialog.getByRole("button", { name: "15:30", exact: true })).toBeDisabled();

      const forcedOverlap = await request.post("/api/appointments/block", { data: {
        barberId: barber.id,
        serviceId: shortService.id,
        startTime: at("15:30"),
        name: `Sobreposição forçada QA ${suffix}`,
        phone: "912695710",
        customerEmail: "",
        isManualBooking: true,
      } });
      expect(forcedOverlap.status()).toBe(409);
      expect(await forcedOverlap.text()).toMatch(/reservado|sobreposi|indisponível/i);
      expect(createdAppointmentIds).toContain(publicAppointment.id);
      await expectNoHorizontalOverflow(page);
    } finally {
      for (const appointmentId of createdAppointmentIds) {
        await request.patch(`/api/appointments/${appointmentId}/status`, { data: { status: "cancelled" } });
      }
      for (const barberId of createdBarberIds) {
        await request.patch(`/api/barbers/${barberId}`, { data: { isVisible: false } });
      }
      for (const serviceId of createdServiceIds) {
        await request.patch(`/api/services/${serviceId}`, { data: { isVisible: false } });
      }
      await request.patch("/api/shop/availability", { data: originalShopAvailability });
    }
  });

  test("reduces large barber photos before saving them", async ({ page }) => {
    await loginAdmin(page);

    await page.getByRole("tab", { name: "Equipa" }).click();
    await page.getByRole("button", { name: "Editar" }).first().click();

    const dialog = page.getByRole("dialog", { name: "Editar Barbeiro" });
    await expect(dialog).toBeVisible();

    const uploadedSize = await page.evaluate(async () => {
      const input = document.querySelector<HTMLInputElement>('input[type="file"][accept*="image/jpeg"]');
      if (!input) throw new Error("Photo input not found");

      const canvas = document.createElement("canvas");
      canvas.width = 2200;
      canvas.height = 2200;

      const context = canvas.getContext("2d");
      if (!context) throw new Error("Canvas not available");

      const imageData = context.createImageData(canvas.width, canvas.height);
      for (let offset = 0; offset < imageData.data.length; offset += 65536) {
        crypto.getRandomValues(imageData.data.subarray(offset, Math.min(offset + 65536, imageData.data.length)));
      }
      for (let alpha = 3; alpha < imageData.data.length; alpha += 4) {
        imageData.data[alpha] = 255;
      }
      context.putImageData(imageData, 0, 0);

      const blob = await new Promise<Blob>((resolve, reject) => {
        canvas.toBlob((result) => {
          if (!result) reject(new Error("Large image was not created"));
          else resolve(result);
        }, "image/png");
      });

      const transfer = new DataTransfer();
      transfer.items.add(new File([blob], "foto-grande.png", { type: "image/png" }));
      input.files = transfer.files;
      input.dispatchEvent(new Event("change", { bubbles: true }));
      return blob.size;
    });

    expect(uploadedSize).toBeGreaterThan(10 * 1024 * 1024);
    expect(uploadedSize).toBeLessThanOrEqual(25 * 1024 * 1024);
    await expect(page.getByText("A imagem deve ter no máximo 10 MB.")).not.toBeVisible();

    const preview = dialog.locator('img[src^="data:image/jpeg"]').first();
    await expect(preview).toBeVisible({ timeout: 15000 });

    const optimizedSize = await preview.evaluate((image) => {
      const src = (image as HTMLImageElement).currentSrc || (image as HTMLImageElement).src;
      const base64 = src.split(";base64,")[1] || "";
      const padding = base64.endsWith("==") ? 2 : base64.endsWith("=") ? 1 : 0;
      return Math.ceil((base64.length * 3) / 4) - padding;
    });

    expect(optimizedSize).toBeLessThanOrEqual(900 * 1024);
  });

  test("shows simultaneous appointments in separate barber columns", async ({ page, request }) => {
    const appointmentStart = await createConcurrentManualAppointmentsForCurrentWeek(request);

    await page.setViewportSize({ width: 1440, height: 900 });
    await loginAdmin(page);
    await selectAgendaDay(page, appointmentStart);

    const firstAppointment = page.getByRole("button", { name: /Grupo Agenda 1/ }).first();
    const secondAppointment = page.getByRole("button", { name: /Grupo Agenda 2/ }).first();
    const thirdAppointment = page.getByRole("button", { name: /Grupo Agenda 3/ }).first();

    await expect(firstAppointment).toBeVisible();
    await expect(secondAppointment).toBeVisible();
    await expect(thirdAppointment).toBeVisible();

    const boxes = await Promise.all([
      firstAppointment.boundingBox(),
      secondAppointment.boundingBox(),
      thirdAppointment.boundingBox(),
    ]);
    expect(boxes.every(Boolean)).toBe(true);
    const [firstBox, secondBox, thirdBox] = boxes as NonNullable<typeof boxes[number]>[];

    expect(firstBox.y).toBeCloseTo(secondBox.y, 0);
    expect(firstBox.y).toBeCloseTo(thirdBox.y, 0);
    expect(firstBox.height).toBeCloseTo(secondBox.height, 0);
    expect(firstBox.height).toBeCloseTo(thirdBox.height, 0);
    expect(firstBox.x).toBeLessThan(secondBox.x);
    expect(secondBox.x).toBeLessThan(thirdBox.x);
    await expectNoHorizontalOverflow(page);
  });

  test("keeps dense daily appointments aligned across barber columns", async ({ page, request }) => {
    await loginAdminRequest(request);

    const createServiceResponse = await request.post("/api/services", {
      data: {
        name: `Agenda Lanes Longo ${Date.now()}`,
        description: "Teste de lanes densos",
        price: 1200,
        duration: 60,
      },
    });
    expect(createServiceResponse.ok(), await createServiceResponse.text()).toBe(true);
    const service = await createServiceResponse.json();

    const createdBarbers = [];
    for (const [index, color] of ["#22C55E", "#38BDF8", "#8B5CF6", "#F97316"].entries()) {
      const createBarberResponse = await request.post("/api/barbers", {
        data: {
          name: `Agenda Lanes Barbeiro ${index + 1} ${Date.now()}`,
          specialty: "Teste de lanes",
          color,
          isVisible: true,
          serviceIds: [service.id],
        },
      });
      expect(createBarberResponse.ok(), await createBarberResponse.text()).toBe(true);
      createdBarbers.push(await createBarberResponse.json());
    }

    for (const [index, barber] of createdBarbers.entries()) {
      const createResponse = await request.post("/api/appointments/block", {
        data: {
          barberId: barber.id,
          serviceId: service.id,
          startTime: futureThursdayIso(1, 16, 30),
          name: `Agenda Lane Cliente ${index + 1}`,
          phone: `91269578${index}`,
          isManualBooking: true,
        },
      });
      expect(createResponse.ok(), await createResponse.text()).toBe(true);
    }

    await page.setViewportSize({ width: 1440, height: 900 });
    await loginAdmin(page);
    await selectAgendaDay(page, futureThursdayIso(1));

    const sameStartBoxes = await Promise.all(
      [1, 2, 3, 4].map(async (index) => {
        const appointment = page.getByRole("button", { name: new RegExp(`Agenda Lane Cliente ${index}`) }).first();
        await expect(appointment).toBeVisible();
        const box = await appointment.boundingBox();
        expect(box).toBeTruthy();
        return box!;
      }),
    );

    const firstTop = sameStartBoxes[0].y;
    sameStartBoxes.forEach((box) => {
      expect(box.y).toBeCloseTo(firstTop, 0);
      expect(box.height).toBeCloseTo(sameStartBoxes[0].height, 0);
    });
    for (let index = 1; index < sameStartBoxes.length; index += 1) {
      expect(sameStartBoxes[index - 1].x).toBeLessThan(sameStartBoxes[index].x);
    }
    await expectNoHorizontalOverflow(page);
  });

  test("keeps overlapping daily agenda cards in separate barber columns", async ({ page, request }) => {
    await loginAdminRequest(request);

    const [barbersResponse, servicesResponse] = await Promise.all([
      request.get("/api/barbers?includeHidden=true"),
      request.get("/api/services?includeHidden=true"),
    ]);
    expect(barbersResponse.ok()).toBe(true);
    expect(servicesResponse.ok()).toBe(true);

    const services = await servicesResponse.json();
    expect(services[0]).toBeTruthy();

    const createLongServiceResponse = await request.post("/api/services", {
      data: {
        name: `Agenda Lane Longo ${Date.now()}`,
        description: "Teste de lanes da agenda",
        price: 1000,
        duration: 60,
      },
    });
    expect(createLongServiceResponse.ok(), await createLongServiceResponse.text()).toBe(true);
    const longService = await createLongServiceResponse.json();

    const createShortServiceResponse = await request.post("/api/services", {
      data: {
        name: `Agenda Lane Curto ${Date.now()}`,
        description: "Teste de lanes da agenda",
        price: 800,
        duration: 30,
      },
    });
    expect(createShortServiceResponse.ok(), await createShortServiceResponse.text()).toBe(true);
    const shortService = await createShortServiceResponse.json();

    const createTinyServiceResponse = await request.post("/api/services", {
      data: {
        name: `Agenda Lane Minimo ${Date.now()}`,
        description: "Teste de lanes da agenda",
        price: 500,
        duration: 15,
      },
    });
    expect(createTinyServiceResponse.ok(), await createTinyServiceResponse.text()).toBe(true);
    const tinyService = await createTinyServiceResponse.json();

    const barbers = [];
    for (const [index, color] of ["#22C55E", "#8B5CF6"].entries()) {
      const createBarberResponse = await request.post("/api/barbers", {
        data: {
          name: `Agenda Lane Barbeiro ${index + 1} ${Date.now()}`,
          specialty: "Teste de agenda",
          color,
          isVisible: true,
          serviceIds: [longService.id, shortService.id, tinyService.id],
        },
      });
      expect(createBarberResponse.ok(), await createBarberResponse.text()).toBe(true);
      barbers.push(await createBarberResponse.json());
    }

    const appointments = [
      {
        barberId: barbers[0].id,
        serviceId: longService.id,
        startTime: futureThursdayIso(1, 11, 0),
        name: "Lane Agenda Longo QA",
        phone: "912695761",
      },
      {
        barberId: barbers[1].id,
        serviceId: shortService.id,
        startTime: futureThursdayIso(1, 11, 30),
        name: "Lane Agenda Sobreposto QA",
        phone: "912695762",
      },
      {
        barberId: barbers[1].id,
        serviceId: shortService.id,
        startTime: futureThursdayIso(1, 12, 0),
        name: "Lane Agenda Seguinte QA",
        phone: "912695763",
      },
      {
        barberId: barbers[1].id,
        serviceId: tinyService.id,
        startTime: futureThursdayIso(1, 12, 30),
        name: "Lane Agenda Minimo QA",
        phone: "912695764",
      },
    ];

    for (const appointment of appointments) {
      const createResponse = await request.post("/api/appointments/block", {
        data: {
          ...appointment,
          isManualBooking: true,
        },
      });
      expect(createResponse.ok(), await createResponse.text()).toBe(true);
    }

    await page.setViewportSize({ width: 1440, height: 900 });
    await loginAdmin(page);
    await selectAgendaDay(page, futureThursdayIso(1));

    const longAppointment = page.getByRole("button", { name: /Lane Agenda Longo QA/ }).first();
    const overlappingAppointment = page.getByRole("button", { name: /Lane Agenda Sobreposto QA/ }).first();
    const nextAppointment = page.getByRole("button", { name: /Lane Agenda Seguinte QA/ }).first();
    const tinyAppointment = page.getByRole("button", { name: /Lane Agenda Minimo QA/ }).first();

    await expect(longAppointment).toBeVisible();
    await expect(overlappingAppointment).toBeVisible();
    await expect(nextAppointment).toBeVisible();
    await expect(tinyAppointment).toBeVisible();
    await expect(overlappingAppointment).toContainText("11:30");
    await expect(overlappingAppointment).toContainText("Lane Agenda Sobreposto QA");
    await expect(tinyAppointment).toContainText("12:30");
    await expect(tinyAppointment).toContainText("Lane Agenda Minimo QA");

    const cardContentMetrics = await Promise.all([longAppointment, overlappingAppointment, nextAppointment, tinyAppointment].map((appointment) =>
      appointment.evaluate((element) => ({
        clientHeight: element.clientHeight,
        scrollHeight: element.scrollHeight,
      })),
    ));
    cardContentMetrics.forEach(({ clientHeight, scrollHeight }) => {
      expect(scrollHeight).toBeLessThanOrEqual(clientHeight + 1);
    });

    if (process.env.VISUAL_QA === "true") {
      await page.getByTestId("agenda-calendar").screenshot({ path: "test-results/agenda-short-cards-desktop.png" });
    }

    const boxes = await Promise.all([
      longAppointment.boundingBox(),
      overlappingAppointment.boundingBox(),
      nextAppointment.boundingBox(),
    ]);
    expect(boxes.every(Boolean)).toBe(true);
    const [longBox, overlappingBox, nextBox] = boxes as NonNullable<typeof boxes[number]>[];

    const intersects = (first: typeof longBox, second: typeof longBox) =>
      first.x < second.x + second.width &&
      first.x + first.width > second.x &&
      first.y < second.y + second.height &&
      first.y + first.height > second.y;

    expect(intersects(longBox, overlappingBox)).toBe(false);
    expect(intersects(overlappingBox, nextBox)).toBe(false);
    expect(nextBox.width).toBeGreaterThan(80);

    await overlappingAppointment.click();
    const appointmentDialog = page.getByRole("dialog");
    await expect(appointmentDialog.getByText("Lane Agenda Sobreposto QA")).toBeVisible();
    await expectNoHorizontalOverflow(page);
  });

  test("positions daily agenda cards proportionally to their real start time and duration", async ({ page, request }) => {
    await loginAdminRequest(request);

    const timestamp = Date.now();
    const createFortyFiveMinuteServiceResponse = await request.post("/api/services", {
      data: {
        name: `Agenda Minutos 45 ${timestamp}`,
        description: "Teste de posicao da agenda",
        price: 900,
        duration: 45,
      },
    });
    expect(createFortyFiveMinuteServiceResponse.ok(), await createFortyFiveMinuteServiceResponse.text()).toBe(true);
    const fortyFiveMinuteService = await createFortyFiveMinuteServiceResponse.json();

    const createFiftyMinuteServiceResponse = await request.post("/api/services", {
      data: {
        name: `Agenda Minutos 50 ${timestamp}`,
        description: "Teste de posicao da agenda",
        price: 1000,
        duration: 50,
      },
    });
    expect(createFiftyMinuteServiceResponse.ok(), await createFiftyMinuteServiceResponse.text()).toBe(true);
    const fiftyMinuteService = await createFiftyMinuteServiceResponse.json();

    const createBarberResponse = await request.post("/api/barbers", {
      data: {
        name: `Agenda Minutos Barbeiro ${timestamp}`,
        specialty: "Teste de escala",
        color: "#38BDF8",
        isVisible: true,
        serviceIds: [fortyFiveMinuteService.id, fiftyMinuteService.id],
      },
    });
    expect(createBarberResponse.ok(), await createBarberResponse.text()).toBe(true);
    const barber = await createBarberResponse.json();

    const appointments = [
      {
        barberId: barber.id,
        serviceId: fortyFiveMinuteService.id,
        startTime: futureThursdayIso(1, 9, 30),
        name: "Agenda Minutos Meio",
        phone: "912695771",
      },
      {
        barberId: barber.id,
        serviceId: fiftyMinuteService.id,
        startTime: futureThursdayIso(1, 10, 30),
        name: "Agenda Minutos Cinquenta",
        phone: "912695772",
      },
    ];

    for (const appointment of appointments) {
      const createResponse = await request.post("/api/appointments/block", {
        data: {
          ...appointment,
          isManualBooking: true,
        },
      });
      expect(createResponse.ok(), await createResponse.text()).toBe(true);
    }

    await page.setViewportSize({ width: 1440, height: 900 });
    await loginAdmin(page);

    await page.getByText("Todos os barbeiros").first().click();
    await page.getByRole("option", { name: barber.name }).click();
    await selectAgendaDay(page, futureThursdayIso(1));

    const halfHourAppointment = page.getByRole("button", { name: /Agenda Minutos Meio/ }).first();
    const fiftyMinuteAppointment = page.getByRole("button", { name: /Agenda Minutos Cinquenta/ }).first();

    await expect(halfHourAppointment).toBeVisible();
    await expect(fiftyMinuteAppointment).toBeVisible();

    const halfHourGeometry = await halfHourAppointment.evaluate((element) => {
      const htmlElement = element as HTMLElement;
      return {
        top: parseFloat(htmlElement.style.top),
        height: parseFloat(htmlElement.style.height),
      };
    });
    const fiftyMinuteGeometry = await fiftyMinuteAppointment.evaluate((element) => {
      const htmlElement = element as HTMLElement;
      return {
        top: parseFloat(htmlElement.style.top),
        height: parseFloat(htmlElement.style.height),
      };
    });
    const slotScale = await page
      .locator(`button[aria-label="Criar marcação para ${barber.name} em ${dateLabelFromIso(futureThursdayIso(1))} às 10:00"]`)
      .evaluate((element) => parseFloat((element as HTMLElement).style.top));

    const pixelsPerMinute = slotScale / 60;
    expect(halfHourGeometry.top).toBeCloseTo(30 * pixelsPerMinute, 1);
    expect(halfHourGeometry.height).toBeCloseTo(45 * pixelsPerMinute, 1);
    expect(fiftyMinuteGeometry.top).toBeCloseTo(90 * pixelsPerMinute, 1);
    expect(fiftyMinuteGeometry.height).toBeCloseTo(50 * pixelsPerMinute, 1);
  });
});

test.describe("agenda interaction", () => {
  test("mobile agenda starts at today and retains earlier days of the same week", async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.clock.setFixedTime(new Date("2026-12-23T12:00:00Z"));
    await loginAdmin(page);
    const agenda = page.getByTestId("weekly-agenda");
    const days = agenda.getByTestId("day-agenda-mobile-barber").filter({ visible: true });
    const earlier = agenda.getByText(/Dias anteriores desta semana/);
    await expect(days).toHaveCount(5);
    await expect(days.first()).toHaveAttribute("aria-current", "date");
    await earlier.click();
    await expect(days).toHaveCount(7);
    await expect(days.first()).toContainText("21/12/2026");
    await agenda.getByRole("button", { name: "Semana anterior" }).click();
    await expect(days.first()).toContainText("14/12/2026");
    await expect(days).toHaveCount(7);
    await agenda.getByRole("button", { name: "Hoje", exact: true }).click();
    await expect(days.first()).toContainText("23/12/2026");
    await expect(days.first()).toBeInViewport();
    await expect(days).toHaveCount(5);
  });

  test("filters every agenda status explicitly and keeps daily counts aligned on desktop and mobile", async ({ page, request }) => {
    await loginAdminRequest(request);
    const [barbersResponse, servicesResponse] = await Promise.all([
      request.get("/api/barbers?includeHidden=true"),
      request.get("/api/services?includeHidden=true"),
    ]);
    expect(barbersResponse.ok(), await barbersResponse.text()).toBe(true);
    expect(servicesResponse.ok(), await servicesResponse.text()).toBe(true);

    const visibleBarbers = (await barbersResponse.json()).filter((barber: any) => barber.isVisible !== false);
    const [service] = await servicesResponse.json();
    expect(visibleBarbers.length).toBeGreaterThanOrEqual(2);
    expect(service).toBeTruthy();

    const [primaryBarber, secondaryBarber] = visibleBarbers;
    const targetStarts = [
      futureThursdayIso(1, 9, 0),
      futureThursdayIso(1, 9, 30),
      futureThursdayIso(1, 10, 0),
      futureThursdayIso(1, 10, 30),
      futureThursdayIso(1, 21, 0),
      futureThursdayIso(1, 11, 30),
    ];
    const targetDayKey = localDateKey(new Date(targetStarts[0]));
    const targetDateLabel = dateLabelFromIso(targetStarts[0]);
    const fixtureAppointments = [
      { id: 90001, barberId: primaryBarber.id, status: "booked", customerName: "Filtro Marcada Principal" },
      { id: 90002, barberId: primaryBarber.id, status: "completed", customerName: "Filtro Concluída" },
      { id: 90003, barberId: primaryBarber.id, status: "cancelled", customerName: "Filtro Cancelada" },
      { id: 90004, barberId: primaryBarber.id, status: "late_cancelled", customerName: "Filtro Cancelamento Tardio" },
      { id: 90005, barberId: primaryBarber.id, status: "no_show", customerName: "Filtro Falta Fora Horas" },
      { id: 90006, barberId: secondaryBarber.id, status: "booked", customerName: "Filtro Marcada Secundária" },
    ].map((appointment, index) => ({
      ...appointment,
      locationId: 1,
      serviceId: service.id,
      startTime: targetStarts[index],
      customerEmail: null,
      customerPhone: "900000000",
      durationMinutes: 30,
      serviceNameSnapshot: service.name,
      servicePriceCentsSnapshot: service.price,
      manualOutsideHours: false,
      paymentMethod: appointment.status === "completed" ? "cash" : "pending",
      cancelToken: `agenda-filter-${appointment.id}`,
      cancelledAt: null,
      depositRequired: false,
      depositReason: null,
      rescheduleRevision: 0,
      notificationRevision: 0,
      whatsappOptIn: false,
      whatsappOptInAt: null,
      seriesId: null,
      seriesOccurrenceIndex: null,
      createdAt: targetStarts[index],
      canManage: true,
    }));

    const appointmentMutationRequests: string[] = [];
    page.on("request", (requestEvent) => {
      const url = new URL(requestEvent.url());
      if (url.pathname.startsWith("/api/appointments") && !["GET", "HEAD"].includes(requestEvent.method())) {
        appointmentMutationRequests.push(`${requestEvent.method()} ${url.pathname}`);
      }
    });
    await page.route("**/api/appointments*", async (route) => {
      const requestEvent = route.request();
      const url = new URL(requestEvent.url());
      if (requestEvent.method() === "GET" && url.pathname === "/api/appointments") {
        await route.fulfill({
          status: 200,
          contentType: "application/json",
          body: JSON.stringify(fixtureAppointments),
        });
        return;
      }
      await route.continue();
    });

    const weeklyAgenda = page.getByTestId("weekly-agenda");
    const selectStatus = async (currentLabel: string, nextLabel: string) => {
      await weeklyAgenda.getByRole("combobox").filter({ hasText: currentLabel }).click();
      await page.getByRole("option", { name: nextLabel, exact: true }).click();
    };
    const desktopDayCount = weeklyAgenda.getByTestId(`weekly-agenda-day-count-${targetDayKey}`).filter({ visible: true });
    const appointmentButton = (name: string) => weeklyAgenda.getByRole("button", {
      name: new RegExp(`Abrir detalhes da marcação de ${name}`),
    }).filter({ visible: true });

    await page.setViewportSize({ width: 1440, height: 900 });
    await loginAdmin(page);
    await selectAgendaDay(page, targetStarts[0]);

    await expect(weeklyAgenda.getByRole("combobox").filter({ hasText: "Marcadas" })).toBeVisible();
    await expect(desktopDayCount).toHaveText("2");
    await expect(appointmentButton("Filtro Marcada Principal")).toBeVisible();
    await expect(appointmentButton("Filtro Marcada Secundária")).toBeVisible();
    await expect(appointmentButton("Filtro Concluída")).toHaveCount(0);

    await selectStatus("Marcadas", "Todas");
    await expect(desktopDayCount).toHaveText("6");
    for (const appointment of fixtureAppointments) {
      await expect(appointmentButton(appointment.customerName)).toBeVisible();
    }

    await selectStatus("Todas", "Concluídas");
    await expect(desktopDayCount).toHaveText("1");
    await expect(appointmentButton("Filtro Concluída")).toBeVisible();
    await expect(appointmentButton("Filtro Marcada Principal")).toHaveCount(0);

    await selectStatus("Concluídas", "Canceladas");
    await expect(desktopDayCount).toHaveText("1");
    await expect(appointmentButton("Filtro Cancelada")).toBeVisible();

    await selectStatus("Canceladas", "Cancelamentos tardios");
    await expect(desktopDayCount).toHaveText("1");
    await expect(appointmentButton("Filtro Cancelamento Tardio")).toBeVisible();

    await selectStatus("Cancelamentos tardios", "Faltas");
    await expect(desktopDayCount).toHaveText("1");
    await expect(appointmentButton("Filtro Falta Fora Horas")).toBeVisible();

    await selectStatus("Faltas", "Todas");
    await weeklyAgenda.getByRole("combobox").filter({ hasText: "Todos os barbeiros" }).click();
    await page.getByRole("option", { name: primaryBarber.name, exact: true }).click();
    await expect(desktopDayCount).toHaveText("5");
    await expect(appointmentButton("Filtro Marcada Secundária")).toHaveCount(0);

    await selectStatus("Todas", "Marcadas");
    await expect(desktopDayCount).toHaveText("1");
    await expect(appointmentButton("Filtro Marcada Principal")).toBeVisible();

    await weeklyAgenda.getByRole("combobox").filter({ hasText: primaryBarber.name }).click();
    await page.getByRole("option", { name: "Todos os barbeiros", exact: true }).click();
    await page.setViewportSize({ width: 390, height: 844 });
    const mobileDay = weeklyAgenda.getByTestId("day-agenda-mobile-barber")
      .filter({ hasText: targetDateLabel })
      .filter({ visible: true });
    await expect(mobileDay.getByText("2 no dia", { exact: true })).toBeVisible();
    await expect(mobileDay.getByRole("button", { name: /Filtro Marcada Principal/ })).toBeVisible();
    await expect(mobileDay.getByRole("button", { name: /Filtro Marcada Secundária/ })).toBeVisible();

    await selectStatus("Marcadas", "Todas");
    await expect(mobileDay.getByText("6 no dia", { exact: true })).toBeVisible();
    await expect(mobileDay.getByRole("button", { name: /Filtro Falta Fora Horas/ })).toBeVisible();
    expect(appointmentMutationRequests).toEqual([]);
  });

  test("reaches secondary admin tabs on mobile without horizontal panning", async ({ page }) => {
    await page.setViewportSize({ width: 320, height: 780 });
    await loginAdmin(page);
    const tabs = page.getByRole("tablist", { name: "Áreas da administração" });
    const menu = page.getByRole("button", { name: "Menu", exact: true });
    await menu.click();
    await expect(menu).toHaveAttribute("aria-expanded", "true");
    const secondary = tabs.getByRole("tab", { name: "Bloqueados", exact: true });
    await expect(secondary).toBeVisible();
    expect(await tabs.evaluate(el => el.scrollWidth <= el.clientWidth + 1)).toBe(true);
    await secondary.click();
    await expect(menu).toHaveAttribute("aria-expanded", "false");
    await expect(page.getByText("Clientes bloqueados", { exact: true })).toBeVisible();
    await menu.click();
    await menu.press("Escape");
    await expect(menu).toHaveAttribute("aria-expanded", "false");
    await expectNoHorizontalOverflow(page);
  });

  test("supports keyboard slot selection and excludes historical blocks and elapsed times from Próximas", async ({ page }) => {
    const now = Date.now();
    const records = ["QA futura", "QA anterior", "QA bloqueio", "QA cancelada", "QA concluída"].map((customerName, i) => ({
      id: 100 + i, locationId: 1, barberId: 1, serviceId: i === 2 ? null : 1,
      customerPhone: "", customerName, durationMinutes: 30,
      status: ["booked", "booked", "booked", "cancelled", "completed"][i],
      startTime: new Date(now + [1, -1, 2, 1, -2][i] * 3600000).toISOString(),
    }));
    await page.route(url => url.pathname === "/api/appointments", route => route.fulfill({ json: records }));
    await page.setViewportSize({ width: 1366, height: 900 });
    await loginAdmin(page);
    const slots = page.getByTestId("day-agenda-grid").locator("button[data-agenda-time]");
    await expect(slots.first()).toHaveAttribute("tabindex", "0");
    await expect(slots.nth(1)).toHaveAttribute("tabindex", "-1");
    await slots.first().press("ArrowDown");
    await expect(slots.nth(1)).toBeFocused();
    await slots.nth(1).press("Enter");
    await expect(page.getByRole("dialog")).toBeVisible();
    await page.keyboard.press("Escape");
    await page.getByRole("tab", { name: "Marcações", exact: true }).click();
    await page.getByRole("button", { name: "Próximas", exact: true }).click();
    const list = page.getByRole("tabpanel", { name: "Marcações" });
    await expect(list.getByText("QA futura", { exact: true })).toBeVisible();
    await expect(list).not.toContainText(/QA (anterior|bloqueio|cancelada|concluída)/);
  });

  test("keeps horizontal agenda panning without trapping the page scroll", async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 700 });
    await loginAdmin(page);

    const horizontalAgenda = page.locator(".weekly-agenda-horizontal-scroll");
    await expect(horizontalAgenda).toBeVisible();
    await expect(horizontalAgenda).toHaveCSS("overflow-x", "auto");
    await expect(horizontalAgenda).toHaveCSS("overflow-y", "hidden");
    await expect(horizontalAgenda).toHaveCSS("overscroll-behavior-y", "auto");
    await expect(horizontalAgenda).toHaveCSS("touch-action", "auto");

    const hasHorizontalOverflow = await horizontalAgenda.evaluate(
      (element) => element.scrollWidth > element.clientWidth,
    );
    if (hasHorizontalOverflow) {
      const scrollLeftBefore = await horizontalAgenda.evaluate((element) => element.scrollLeft);
      await horizontalAgenda.hover({ position: { x: 200, y: 250 } });
      await page.mouse.wheel(500, 0);
      await expect
        .poll(() => horizontalAgenda.evaluate((element) => element.scrollLeft))
        .toBeGreaterThan(scrollLeftBefore);
    }

    const pageScrollBefore = await page.evaluate(() => window.scrollY);
    await horizontalAgenda.hover({ position: { x: 200, y: 250 } });
    await page.mouse.wheel(0, 500);
    await expect.poll(() => page.evaluate(() => window.scrollY)).toBeGreaterThan(pageScrollBefore);
  });
});

test.describe("admin list stability", () => {
  test("keeps admin lists from flashing empty while data is loading", async ({ page }) => {
    await page.route((url) => url.pathname === "/api/barbers" && url.searchParams.get("includeHidden") === "true", async (route) => {
      await new Promise((resolve) => setTimeout(resolve, 1200));
      await route.continue();
    });

    await loginAdmin(page);
    await page.getByRole("tab", { name: "Equipa" }).click();

    await expect(page.getByText(/barbeiros ativos neste momento/)).toHaveCount(0);
    await expect(page.getByText("A carregar barbeiros...")).toBeVisible();
    await expect(page.getByText("A carregar barbeiros...")).not.toBeVisible({ timeout: 5000 });
    await expect(page.getByText(/barbeiros ativos neste momento/)).toHaveCount(0);
  });

  test("marks API list responses as non-cacheable", async ({ request }) => {
    await loginAdminRequest(request);

    const barbersResponse = await request.get("/api/barbers?includeHidden=true");
    const servicesResponse = await request.get("/api/services?includeHidden=true");
    const conditionalBarbersResponse = await request.get("/api/barbers?includeHidden=true", {
      headers: { "If-None-Match": '"forced-stale-etag"' },
    });

    expect(barbersResponse.ok(), await barbersResponse.text()).toBe(true);
    expect(servicesResponse.ok(), await servicesResponse.text()).toBe(true);
    expect(conditionalBarbersResponse.ok(), await conditionalBarbersResponse.text()).toBe(true);
    expect(barbersResponse.headers()["cache-control"]).toContain("no-store");
    expect(servicesResponse.headers()["cache-control"]).toContain("no-store");
    expect(barbersResponse.headers()["etag"]).toBeUndefined();
    expect(servicesResponse.headers()["etag"]).toBeUndefined();
    expect(conditionalBarbersResponse.status()).toBe(200);
  });
});

test.describe("booking rules", () => {
  test("exports a management-ready Excel report with numeric revenue", async ({ request }) => {
    await loginAdminRequest(request);

    const completedStart = futureThursdayIso(-4, 9, 0);
    const bookedStart = futureThursdayIso(4, 14, 0);
    const completed = await createExportAppointment(request, {
      name: "Excel Completed QA",
      phone: "912695741",
      startTime: completedStart,
    });
    const booked = await createExportAppointment(request, {
      name: "Excel Booked QA",
      phone: "912695742",
      startTime: bookedStart,
    });

    const statusResponse = await request.patch(`/api/appointments/${completed.appointment.id}/status`, {
      data: { status: "completed", paymentMethod: "card" },
    });
    expect(statusResponse.ok()).toBe(true);

    const completedDateKey = dateKeyFromIso(completedStart);
    const bookedDateKey = dateKeyFromIso(bookedStart);
    const exportResponse = await request.get(
      `/api/admin/export?startDate=${completedDateKey}&endDate=${bookedDateKey}&barberId=all`,
    );
    expect(exportResponse.ok()).toBe(true);
    expect(exportResponse.headers()["content-type"]).toContain("spreadsheetml.sheet");

    const workbook = new ExcelJS.Workbook();
    await workbook.xlsx.load(await exportResponse.body());

    for (const sheetName of ["Resumo Financeiro", "Detalhe dos Movimentos"]) {
      expect(workbook.getWorksheet(sheetName), `${sheetName} sheet`).toBeTruthy();
    }
    for (const removedSheetName of ["Resumo Geral", "Resumo por Barbeiro", "Resumo por Serviço", "Resumo diário", "Despesas", "Detalhe Completo"]) {
      expect(workbook.getWorksheet(removedSheetName), `${removedSheetName} removed`).toBeUndefined();
    }

    const completedServiceValue = completed.service.price / 100;
    const bookedServiceValue = booked.service.price / 100;
    const summarySheet = workbook.getWorksheet("Resumo Financeiro");
    expect(summarySheet!.getCell("A1").value).toBe("Resumo financeiro");
    expect(summarySheet!.getCell("A5").value).toBe("Barbeiro");
    expect(summarySheet!.getCell("B5").value).toBe("Todos os barbeiros");
    const summaryValues = new Map<string, unknown>();
    summarySheet?.eachRow((row) => {
      summaryValues.set(String(row.getCell(1).value), row.getCell(2).value);
    });
    expect(Number(summaryValues.get("Receita de serviços concluídos"))).toBeGreaterThanOrEqual(completedServiceValue);
    expect(Number(summaryValues.get("Recebimentos confirmados"))).toBeGreaterThanOrEqual(completedServiceValue);
    expect(Number(summaryValues.get("Recebimentos em multibanco"))).toBeGreaterThanOrEqual(completedServiceValue);

    const detailSheet = workbook.getWorksheet("Detalhe dos Movimentos");
    expect(detailSheet).toBeTruthy();
    expect(detailSheet!.getCell("A1").value).toBe("Detalhe dos movimentos");
    expect(detailSheet!.getCell("D3").value).toBe("Barbeiro");
    expect(detailSheet!.getCell("E3").value).toBe("Todos os barbeiros");
    const detailHeaderRow = getHeaderRow(detailSheet!, "Data do serviço");
    const headers = detailHeaderRow.values as unknown[];
    const appointmentIdCol = headers.indexOf("ID da marcação");
    const statusCol = headers.indexOf("Estado");
    const paymentMethodCol = headers.indexOf("Método de pagamento");
    const realizedCol = headers.findIndex((value) => normalizedCellText(value).startsWith("valor recebido"));
    const finalValueCol = headers.findIndex((value) => normalizedCellText(value).startsWith("valor final"));
    expect(appointmentIdCol).toBeGreaterThan(0);
    expect(statusCol).toBeGreaterThan(0);
    expect(paymentMethodCol).toBeGreaterThan(0);
    expect(realizedCol).toBeGreaterThan(0);
    expect(finalValueCol).toBeGreaterThan(0);

    let completedRow: ExcelJS.Row | undefined;
    let bookedRow: ExcelJS.Row | undefined;
    detailSheet!.eachRow((row, rowNumber) => {
      if (rowNumber <= detailHeaderRow.number) return;
      if (row.getCell(appointmentIdCol).value === completed.appointment.id) completedRow = row;
      if (row.getCell(appointmentIdCol).value === booked.appointment.id) bookedRow = row;
    });

    expect(completedRow).toBeTruthy();
    expect(bookedRow).toBeTruthy();
    expect(completedRow!.getCell(statusCol).value).toBe("Concluída");
    expect(completedRow!.getCell(paymentMethodCol).value).toBe("Multibanco");
    expect(completedRow!.getCell(realizedCol).value).toBe(completedServiceValue);
    expect(completedRow!.getCell(finalValueCol).value).toBe(completedServiceValue);
    expect(bookedRow!.getCell(statusCol).value).toBe("Marcada");
    expect(bookedRow!.getCell(paymentMethodCol).value).toBeNull();
    expect(bookedRow!.getCell(realizedCol).value).toBe(0);
    expect(bookedRow!.getCell(finalValueCol).value).toBe(bookedServiceValue);

    workbook.eachSheet((sheet) => {
      sheet.eachRow({ includeEmpty: true }, (row) => {
        row.eachCell({ includeEmpty: true }, (cell) => {
          expect(cell.value, `${sheet.name}!${cell.address} must not contain a serialized empty string`).not.toBe("");
        });
      });
    });
    expect(summarySheet!.getCell("A2").value).toBeNull();
    expect(summarySheet!.getCell("B7").value).toBeNull();
  });

  test("exports a readable accounting workbook when the period has no movements", async ({ request }) => {
    await loginAdminRequest(request);
    const response = await request.get(
      "/api/admin/export?startDate=2045-01-02&endDate=2045-01-02&barberId=all",
    );
    expect(response.ok(), await response.text()).toBe(true);
    const workbook = new ExcelJS.Workbook();
    await workbook.xlsx.load(await response.body());
    expect(workbook.worksheets.map((sheet) => sheet.name)).toEqual([
      "Resumo Financeiro",
      "Detalhe dos Movimentos",
    ]);
    const summary = workbook.getWorksheet("Resumo Financeiro")!;
    expect(summary.getCell("A1").value).toBe("Resumo financeiro");
    expect(summary.getCell("A5").value).toBe("Barbeiro");
    expect(summary.getCell("B5").value).toBe("Todos os barbeiros");
    expect(getCellValueByFirstColumnLabel(summary, "Receita de servicos concluidos")).toBe(0);
    expect(getCellValueByFirstColumnLabel(summary, "Recebimentos confirmados")).toBe(0);
    expect(getCellValueByFirstColumnLabel(summary, "Pagamentos por confirmar")).toBe(0);
    const detail = workbook.getWorksheet("Detalhe dos Movimentos")!;
    expect(detail.getCell("A1").value).toBe("Detalhe dos movimentos");
    expect(detail.getCell("D3").value).toBe("Barbeiro");
    expect(detail.getCell("E3").value).toBe("Todos os barbeiros");
    const headerRow = getHeaderRow(detail, "Data do serviço");
    expect(detail.getCell(headerRow.number + 1, 1).value)
      .toBe("Sem movimentos no período para o filtro selecionado.");
    expect(detail.rowCount).toBe(headerRow.number + 1);
  });

  test("exports completed appointments by payment method for accounting filters", async ({ request }) => {
    await loginAdminRequest(request);

    const uniqueWeeksBack = 96 + (Date.now() % 10);
    const cash = await createExportAppointment(request, {
      name: "Excel Dinheiro QA",
      phone: "912695781",
      startTime: futureThursdayIso(-uniqueWeeksBack, 9, 0),
    });
    const card = await createExportAppointment(request, {
      name: "Excel Multibanco QA",
      phone: "912695782",
      startTime: futureThursdayIso(-uniqueWeeksBack, 10, 0),
    });
    const gift = await createExportAppointment(request, {
      name: "Excel Oferta QA",
      phone: "912695783",
      startTime: futureThursdayIso(-uniqueWeeksBack, 11, 0),
    });

    const missingPaymentResponse = await request.patch(`/api/appointments/${cash.appointment.id}/status`, {
      data: { status: "completed" },
    });
    expect(missingPaymentResponse.status()).toBe(400);
    expect(await missingPaymentResponse.text()).toContain("Indique como o cliente pagou");

    for (const [appointment, paymentMethod] of [
      [cash.appointment, "cash"],
      [card.appointment, "card"],
      [gift.appointment, "gift"],
    ] as const) {
      const response = await request.patch(`/api/appointments/${appointment.id}/status`, {
        data: { status: "completed", paymentMethod },
      });
      expect(response.ok(), await response.text()).toBe(true);
    }

    const dateKey = dateKeyFromIso(cash.appointment.startTime);
    const exportResponse = await request.get(`/api/admin/export?startDate=${dateKey}&endDate=${dateKey}&barberId=all`);
    expect(exportResponse.ok(), await exportResponse.text()).toBe(true);

    const workbook = new ExcelJS.Workbook();
    await workbook.xlsx.load(await exportResponse.body());
    const detailSheet = workbook.getWorksheet("Detalhe dos Movimentos");
    expect(detailSheet).toBeTruthy();

    const detailHeaderRow = getHeaderRow(detailSheet!, "Data do serviço");
    const headers = detailHeaderRow.values as unknown[];
    const appointmentIdCol = headers.indexOf("ID da marcação");
    const paymentCol = headers.indexOf("Método de pagamento");
    const receivedCol = headers.findIndex((value) => normalizedCellText(value).startsWith("valor recebido"));
    expect(appointmentIdCol).toBeGreaterThan(0);
    expect(paymentCol).toBeGreaterThan(0);
    expect(receivedCol).toBeGreaterThan(0);

    const rowsByAppointmentId = new Map<number, ExcelJS.Row>();
    detailSheet!.eachRow((row, rowNumber) => {
      if (rowNumber > detailHeaderRow.number) {
        rowsByAppointmentId.set(Number(row.getCell(appointmentIdCol).value), row);
      }
    });

    expect(rowsByAppointmentId.get(cash.appointment.id)?.getCell(paymentCol).value).toBe("Dinheiro");
    expect(rowsByAppointmentId.get(card.appointment.id)?.getCell(paymentCol).value).toBe("Multibanco");
    expect(rowsByAppointmentId.get(gift.appointment.id)?.getCell(paymentCol).value).toBe("Oferta");
    expect(Number(rowsByAppointmentId.get(cash.appointment.id)?.getCell(receivedCol).value)).toBeGreaterThan(0);
    expect(Number(rowsByAppointmentId.get(card.appointment.id)?.getCell(receivedCol).value)).toBeGreaterThan(0);
    expect(rowsByAppointmentId.get(gift.appointment.id)?.getCell(receivedCol).value).toBe(0);

    const summarySheet = workbook.getWorksheet("Resumo Financeiro");
    const summaryValues = new Map<string, unknown>();
    summarySheet?.eachRow((row) => {
      summaryValues.set(String(row.getCell(1).value), row.getCell(2).value);
    });
    expect(Number(summaryValues.get("Receita de serviços concluídos"))).toBeGreaterThan(0);
    expect(Number(summaryValues.get("Recebimentos confirmados"))).toBeGreaterThan(0);
    expect(Number(summaryValues.get("Recebimentos em dinheiro"))).toBeGreaterThan(0);
    expect(Number(summaryValues.get("Recebimentos em multibanco"))).toBeGreaterThan(0);
    expect(Number(summaryValues.get("Ofertas (valor dos serviços, sem recebimento)"))).toBeGreaterThan(0);
  });

  test("keeps archived barbers out of the normal export filter while preserving their historical movements", async ({ request }) => {
    await loginAdminRequest(request);
    const suffix = Date.now();
    const serviceResponse = await request.post("/api/services", { data: {
      name: `Historico export ${suffix}`,
      agendaLabel: "Historico",
      description: "Servico para filtro historico",
      price: 1500,
      duration: 30,
    } });
    expect(serviceResponse.ok(), await serviceResponse.text()).toBe(true);
    const service = await serviceResponse.json();
    const barberResponse = await request.post("/api/barbers", { data: {
      name: `Barbeiro historico ${suffix}`,
      specialty: "Historico",
      color: "#64748B",
      isVisible: true,
      serviceIds: [service.id],
    } });
    expect(barberResponse.ok(), await barberResponse.text()).toBe(true);
    const barber = await barberResponse.json();
    const startTime = futureThursdayIso(-(110 + (suffix % 10)), 10, 0);
    const reportDate = dateKeyFromIso(startTime);
    const customerName = `Movimento historico ${suffix}`;

    try {
      const createResponse = await request.post("/api/appointments/block", { data: {
        barberId: barber.id,
        serviceId: service.id,
        startTime,
        name: customerName,
        phone: "+351912697210",
        isManualBooking: true,
      } });
      expect(createResponse.status(), await createResponse.text()).toBe(201);
      const appointmentsResponse = await request.get(`/api/appointments?barberId=${barber.id}&date=${reportDate}`);
      expect(appointmentsResponse.ok(), await appointmentsResponse.text()).toBe(true);
      const appointment = (await appointmentsResponse.json()).find((item: any) => item.customerName === customerName);
      expect(appointment).toBeTruthy();

      const archiveResponse = await request.patch(`/api/barbers/${barber.id}`, {
        data: { isVisible: false },
      });
      expect(archiveResponse.ok(), await archiveResponse.text()).toBe(true);

      const optionsResponse = await request.get(
        `/api/admin/export/barbers?startDate=${reportDate}&endDate=${reportDate}`,
      );
      expect(optionsResponse.ok(), await optionsResponse.text()).toBe(true);
      const options = await optionsResponse.json();
      expect(options.active.map((item: any) => item.id)).not.toContain(barber.id);
      expect(options.historical).toEqual(expect.arrayContaining([
        expect.objectContaining({ id: barber.id, name: barber.name }),
      ]));

      const unrelatedDate = new Date().toISOString().slice(0, 10);
      const unrelatedOptions = await (await request.get(
        `/api/admin/export/barbers?startDate=${unrelatedDate}&endDate=${unrelatedDate}`,
      )).json();
      expect(unrelatedOptions.historical.map((item: any) => item.id)).not.toContain(barber.id);

      for (const barberId of ["all", String(barber.id)]) {
        const exportResponse = await request.get(
          `/api/admin/export?startDate=${reportDate}&endDate=${reportDate}&barberId=${barberId}`,
        );
        expect(exportResponse.ok(), await exportResponse.text()).toBe(true);
        const workbook = new ExcelJS.Workbook();
        await workbook.xlsx.load(await exportResponse.body());
        const detailSheet = workbook.getWorksheet("Detalhe dos Movimentos")!;
        const headerRow = getHeaderRow(detailSheet, "Data do serviço");
        const appointmentIdColumn = (headerRow.values as unknown[]).indexOf("ID da marcação");
        const appointmentIds: number[] = [];
        detailSheet.eachRow((row, rowNumber) => {
          if (rowNumber > headerRow.number) appointmentIds.push(Number(row.getCell(appointmentIdColumn).value));
        });
        expect(appointmentIds).toContain(appointment.id);
      }
    } finally {
      await request.patch(`/api/barbers/${barber.id}`, { data: { isVisible: true } });
    }
  });

  test("keeps cancelled appointments and no-shows out of accounting revenue", async ({ request }) => {
    await loginAdminRequest(request);
    const services = await (await request.get("/api/services")).json();
    const service = services[0];
    const suffix = Date.now();
    const barberResponse = await request.post("/api/barbers", { data: {
      name: `Estados Excel ${suffix}`,
      specialty: "Estados",
      color: "#0F766E",
      isVisible: true,
      serviceIds: [service.id],
    } });
    expect(barberResponse.ok(), await barberResponse.text()).toBe(true);
    const barber = await barberResponse.json();
    const starts = [9, 11, 13].map((hour) => futureThursdayIso(-130, hour, 0));
    const names = ["Concluida", "Cancelada", "Falta"].map((status) => `${status} ${suffix}`);
    for (let index = 0; index < starts.length; index += 1) {
      const response = await request.post("/api/appointments/block", { data: {
        barberId: barber.id,
        serviceId: service.id,
        startTime: starts[index],
        name: names[index],
        phone: `+35191269724${index}`,
        isManualBooking: true,
        allowOutsideHours: true,
      } });
      expect(response.status(), await response.text()).toBe(201);
    }
    const reportDate = dateKeyFromIso(starts[0]);
    const appointments = await (await request.get(
      `/api/appointments?barberId=${barber.id}&date=${reportDate}`,
    )).json();
    const byName = new Map(appointments.map((appointment: any) => [appointment.customerName, appointment]));
    const completed = byName.get(names[0]) as any;
    const cancelled = byName.get(names[1]) as any;
    const noShow = byName.get(names[2]) as any;
    expect(completed).toBeTruthy();
    expect(cancelled).toBeTruthy();
    expect(noShow).toBeTruthy();
    expect((await request.patch(`/api/appointments/${completed.id}/status`, {
      data: { status: "completed", paymentMethod: "cash" },
    })).ok()).toBe(true);
    expect((await request.patch(`/api/appointments/${cancelled.id}`, {
      data: { status: "cancelled" },
    })).ok()).toBe(true);
    expect((await request.patch(`/api/appointments/${noShow.id}`, {
      data: { status: "no_show" },
    })).ok()).toBe(true);

    const exportResponse = await request.get(
      `/api/admin/export?startDate=${reportDate}&endDate=${reportDate}&barberId=${barber.id}`,
    );
    expect(exportResponse.ok(), await exportResponse.text()).toBe(true);
    const workbook = new ExcelJS.Workbook();
    await workbook.xlsx.load(await exportResponse.body());
    const summary = workbook.getWorksheet("Resumo Financeiro")!;
    expect(getCellValueByFirstColumnLabel(summary, "Receita de servicos concluidos")).toBe(service.price / 100);
    expect(getCellValueByFirstColumnLabel(summary, "Recebimentos confirmados")).toBe(service.price / 100);
    const detail = workbook.getWorksheet("Detalhe dos Movimentos")!;
    const headerRow = getHeaderRow(detail, "Data do serviço");
    const headers = headerRow.values as unknown[];
    const idColumn = headers.indexOf("ID da marcação");
    const statusColumn = headers.indexOf("Estado");
    const valueColumn = headers.indexOf("Valor final (€)");
    const receivedColumn = headers.indexOf("Valor recebido (€)");
    const rowsById = new Map<number, ExcelJS.Row>();
    detail.eachRow((row, rowNumber) => {
      if (rowNumber > headerRow.number) rowsById.set(Number(row.getCell(idColumn).value), row);
    });
    expect(rowsById.get(completed.id)?.getCell(statusColumn).value).toBe("Concluída");
    expect(rowsById.get(completed.id)?.getCell(receivedColumn).value).toBe(service.price / 100);
    expect(rowsById.get(cancelled.id)?.getCell(statusColumn).value).toBe("Cancelada");
    expect(rowsById.get(cancelled.id)?.getCell(valueColumn).value).toBe(service.price / 100);
    expect(rowsById.get(cancelled.id)?.getCell(receivedColumn).value).toBe(0);
    expect(rowsById.get(noShow.id)?.getCell(statusColumn).value).toBe("Falta");
    expect(rowsById.get(noShow.id)?.getCell(valueColumn).value).toBe(service.price / 100);
    expect(rowsById.get(noShow.id)?.getCell(receivedColumn).value).toBe(0);
  });

  test("keeps historical barber payouts in the separate settlement sheet", async ({ request }) => {
    test.setTimeout(120000);
    await loginAdminRequest(request);

    const suffix = Date.now();
    const createServiceResponse = await request.post("/api/services", {
      data: {
        name: `Financeiro Servico ${suffix}`,
        agendaLabel: "Financeiro",
        description: "Servico para validar acertos financeiros",
        price: 10000,
        duration: 1,
      },
    });
    expect(createServiceResponse.ok(), await createServiceResponse.text()).toBe(true);
    const service = await createServiceResponse.json();

    const createBarberResponse = await request.post("/api/barbers", {
      data: {
        name: `Financeiro Barbeiro ${suffix}`,
        specialty: "Comissao historica",
        color: "#38BDF8",
        isVisible: true,
        serviceIds: [service.id],
        compensationModel: "commission",
        commissionPercent: 40,
      },
    });
    expect(createBarberResponse.ok(), await createBarberResponse.text()).toBe(true);
    const barber = await createBarberResponse.json();

    const historicalStart = futureThursdayIso(-6, 9, 0);
    const currentRuleStart = futureThursdayIso(-5, 9, 0);
    const startDateKey = dateKeyFromIso(historicalStart);
    const endDateKey = dateKeyFromIso(currentRuleStart);

    const historicalAppointmentResponse = await request.post("/api/appointments/block", {
      data: {
        barberId: barber.id,
        serviceId: service.id,
        startTime: historicalStart,
        name: `Cliente historico financeiro ${suffix}`,
        phone: "+351912697001",
        isManualBooking: true,
        isAlreadyCompleted: true,
        paymentMethod: "cash",
      },
    });
    expect(historicalAppointmentResponse.status(), await historicalAppointmentResponse.text()).toBe(201);

    const updateCompensationResponse = await request.patch(`/api/barbers/${barber.id}`, {
      data: {
        compensationModel: "commission",
        commissionPercent: 50,
      },
    });
    expect(updateCompensationResponse.ok(), await updateCompensationResponse.text()).toBe(true);

    const currentAppointmentResponse = await request.post("/api/appointments/block", {
      data: {
        barberId: barber.id,
        serviceId: service.id,
        startTime: currentRuleStart,
        name: `Cliente atual financeiro ${suffix}`,
        phone: "+351912697002",
        isManualBooking: true,
        allowOutsideHours: true,
        isAlreadyCompleted: true,
        paymentMethod: "cash",
      },
    });
    expect(currentAppointmentResponse.status(), await currentAppointmentResponse.text()).toBe(201);

    const exportResponse = await request.get(
      `/api/admin/export?startDate=${startDateKey}&endDate=${endDateKey}&barberId=${barber.id}`,
    );
    expect(exportResponse.ok(), await exportResponse.text()).toBe(true);

    const workbook = new ExcelJS.Workbook();
    await workbook.xlsx.load(await exportResponse.body());

    const financialSheet = workbook.getWorksheet("Resumo Financeiro");
    const compensationSheet = workbook.getWorksheet("Acertos com Barbeiros");
    const detailSheet = workbook.getWorksheet("Detalhe dos Movimentos");
    expect(financialSheet).toBeTruthy();
    expect(compensationSheet).toBeTruthy();
    expect(detailSheet).toBeTruthy();

    expect(getCellValueByFirstColumnLabel(financialSheet!, "Receita de servicos concluidos")).toBe(200);
    expect(getCellValueByFirstColumnLabel(financialSheet!, "Recebimentos confirmados")).toBe(200);
    expect(getCellValueByFirstColumnLabel(financialSheet!, "Pagamentos por confirmar")).toBe(0);
    expect(getCellValueByFirstColumnLabel(financialSheet!, "Despesas registadas")).toBeUndefined();
    expect(getCellValueByFirstColumnLabel(financialSheet!, "Saldo de recebimentos apos despesas registadas")).toBeUndefined();

    const compensationHeaderRow = getHeaderRow(compensationSheet!, "Barbeiro");
    const compensationHeaders = compensationHeaderRow.values as unknown[];
    const compensationBarberCol = compensationHeaders.indexOf("Barbeiro");
    const compensationRevenueCol = compensationHeaders.findIndex((value) =>
      normalizedCellText(value).startsWith("base de acerto"),
    );
    const commissionCol = compensationHeaders.findIndex((value) =>
      normalizedCellText(value).startsWith("comissoes do barbeiro"),
    );
    const barberValueCol = compensationHeaders.findIndex((value) =>
      normalizedCellText(value).startsWith("valor do barbeiro"),
    );
    const shopValueCol = compensationHeaders.findIndex((value) =>
      normalizedCellText(value).startsWith("valor da barbearia"),
    );
    let compensationRow: ExcelJS.Row | undefined;
    compensationSheet!.eachRow((row, rowNumber) => {
      if (rowNumber > compensationHeaderRow.number && row.getCell(compensationBarberCol).value === barber.name) compensationRow = row;
    });
    expect(compensationRow).toBeTruthy();
    expect(compensationRow!.getCell(compensationRevenueCol).value).toBe(200);
    expect(compensationRow!.getCell(commissionCol).value).toBe(80);
    expect(compensationRow!.getCell(barberValueCol).value).toBe(80);
    expect(compensationRow!.getCell(shopValueCol).value).toBe(120);

    const detailHeaderRow = getHeaderRow(detailSheet!, "Data do serviço");
    const detailHeaders = detailHeaderRow.values as unknown[];
    const detailBarberCol = detailHeaders.indexOf("Barbeiro");
    const detailValueCol = detailHeaders.findIndex((value) => normalizedCellText(value).startsWith("valor final"));
    const detailRows: ExcelJS.Row[] = [];
    detailSheet!.eachRow((row, rowNumber) => {
      if (rowNumber > detailHeaderRow.number && row.getCell(detailBarberCol).value === barber.name) detailRows.push(row);
    });
    expect(detailRows).toHaveLength(2);
    expect(detailRows.map((row) => row.getCell(detailValueCol).value)).toEqual([100, 100]);
  });

  test("shows chair rent as barber adjustment and shop income in the Excel finance report", async ({ request }) => {
    await loginAdminRequest(request);

    const suffix = Date.now();
    const createServiceResponse = await request.post("/api/services", {
      data: {
        name: `Aluguer cadeira servico ${suffix}`,
        agendaLabel: "Aluguer",
        description: "Servico para validar aluguer de cadeira",
        price: 10000,
        duration: 60,
      },
    });
    expect(createServiceResponse.ok(), await createServiceResponse.text()).toBe(true);
    const service = await createServiceResponse.json();

    const createBarberResponse = await request.post("/api/barbers", {
      data: {
        name: `Aluguer cadeira barbeiro ${suffix}`,
        specialty: "Aluguer de cadeira",
        color: "#F97316",
        isVisible: true,
        serviceIds: [service.id],
        compensationModel: "chair_rent",
        chairRentCents: 2500,
        chairRentPeriod: "month",
      },
    });
    expect(createBarberResponse.ok(), await createBarberResponse.text()).toBe(true);
    const barber = await createBarberResponse.json();

    const startTime = futureThursdayIso(-7, 11, 0);
    const dateKey = dateKeyFromIso(startTime);
    const customerName = `Cliente aluguer cadeira ${suffix}`;
    const createAppointmentResponse = await request.post("/api/appointments/block", {
      data: {
        barberId: barber.id,
        serviceId: service.id,
        startTime,
        name: customerName,
        phone: "+351912697003",
        isManualBooking: true,
        isAlreadyCompleted: true,
        paymentMethod: "cash",
      },
    });
    expect(createAppointmentResponse.status(), await createAppointmentResponse.text()).toBe(201);

    const exportResponse = await request.get(
      `/api/admin/export?startDate=${dateKey}&endDate=${dateKey}&barberId=${barber.id}`,
    );
    expect(exportResponse.ok(), await exportResponse.text()).toBe(true);

    const workbook = new ExcelJS.Workbook();
    await workbook.xlsx.load(await exportResponse.body());

    const financialSheet = workbook.getWorksheet("Resumo Financeiro");
    const compensationSheet = workbook.getWorksheet("Acertos com Barbeiros");
    expect(financialSheet).toBeTruthy();
    expect(compensationSheet).toBeTruthy();

    expect(getCellValueByFirstColumnLabel(financialSheet!, "Receita de servicos concluidos")).toBe(100);
    expect(getCellValueByFirstColumnLabel(financialSheet!, "Recebimentos confirmados")).toBe(100);
    expect(getCellValueByFirstColumnLabel(financialSheet!, "Pagamentos por confirmar")).toBe(0);
    expect(getCellValueByFirstColumnLabel(financialSheet!, "Despesas registadas")).toBeUndefined();
    expect(getCellValueByFirstColumnLabel(financialSheet!, "Saldo de recebimentos apos despesas registadas")).toBeUndefined();

    const compensationHeaderRow = getHeaderRow(compensationSheet!, "Barbeiro");
    const compensationHeaders = compensationHeaderRow.values as unknown[];
    const compensationBarberCol = compensationHeaders.indexOf("Barbeiro");
    const rentCol = compensationHeaders.findIndex((value) =>
      normalizedCellText(value).startsWith("aluguer de cadeira"),
    );
    const barberValueCol = compensationHeaders.findIndex((value) =>
      normalizedCellText(value).startsWith("valor do barbeiro"),
    );
    const shopValueCol = compensationHeaders.findIndex((value) =>
      normalizedCellText(value).startsWith("valor da barbearia"),
    );
    let compensationRow: ExcelJS.Row | undefined;
    compensationSheet!.eachRow((row, rowNumber) => {
      if (rowNumber > compensationHeaderRow.number && row.getCell(compensationBarberCol).value === barber.name) compensationRow = row;
    });
    expect(compensationRow).toBeTruthy();
    expect(compensationRow!.getCell(rentCol).value).toBe(25);
    expect(compensationRow!.getCell(barberValueCol).value).toBe(75);
    expect(compensationRow!.getCell(shopValueCol).value).toBe(25);
  });

  test("adds, summarizes, exports and removes a business expense from the reports screen", async ({ page }) => {
    await loginAdmin(page);

    const expenseDescription = `Despesa UI ${Date.now()}`;
    let expenseId: number | undefined;
    try {
      await page.getByRole("tab", { name: "Relatórios" }).click();
      await page.getByPlaceholder("Ex.: renda de julho, lâminas, eletricidade").fill(expenseDescription);
      await page.getByPlaceholder("Ex.: 125,50").fill("42,75");
      await page.getByPlaceholder("Opcional. Ex.: pago em dinheiro, fornecedor, referência.").fill("Registo criado pelo teste UI");
      await page.getByRole("button", { name: "Registar despesa" }).click();

      await expect(page.getByText("Despesa registada.", { exact: true })).toBeVisible();
      const expensesResponse = await page.request.get("/api/admin/expenses");
      expect(expensesResponse.ok(), await expensesResponse.text()).toBe(true);
      const expenses = await expensesResponse.json();
      const createdExpense = expenses.find((expense: any) => expense.description === expenseDescription);
      expect(createdExpense).toBeTruthy();
      expenseId = createdExpense.id;
      const expectedTotalCents = expenses.reduce((total: number, expense: any) => total + expense.amountCents, 0);

      const expenseRow = page.getByTestId(`business-expense-${expenseId}`);
      await expect(expenseRow.getByText(expenseDescription)).toBeVisible();
      await expect(expenseRow.getByText("42,75 €", { exact: true })).toBeVisible();
      await expect(page.getByTestId("business-expenses-total")).toHaveText(
        `${(expectedTotalCents / 100).toFixed(2).replace(".", ",")} €`,
      );

      const today = new Date().toISOString().slice(0, 10);
      const exportResponse = await page.request.get(`/api/admin/export?startDate=${today}&endDate=${today}&barberId=all`);
      expect(exportResponse.ok(), await exportResponse.text()).toBe(true);
      const workbook = new ExcelJS.Workbook();
      await workbook.xlsx.load(await exportResponse.body());
      const expensesSheet = workbook.getWorksheet("Resumo Financeiro");
      expect(expensesSheet).toBeTruthy();
      expect(Number(getCellValueByFirstColumnLabel(expensesSheet!, "Despesas registadas"))).toBeGreaterThanOrEqual(42.75);
      const expenseHeaderRow = getHeaderRow(expensesSheet!, "Data");
      const exportedDescriptions: string[] = [];
      expensesSheet!.eachRow((row, rowNumber) => {
        if (rowNumber > expenseHeaderRow.number) exportedDescriptions.push(String(row.getCell(3).value || ""));
      });
      expect(exportedDescriptions).toContain(expenseDescription);

      await expenseRow.getByRole("button").click();
      await expect(page.getByText("Despesa removida.", { exact: true })).toBeVisible();
      await expect(page.getByTestId(`business-expense-${expenseId}`)).toHaveCount(0);
      expenseId = undefined;
    } finally {
      if (expenseId) await page.request.delete(`/api/admin/expenses/${expenseId}`);
    }
  });

  test("stores an optional email for a manual booking and keeps its cancellation link usable", async ({ page, request }) => {
    await loginAdminRequest(request);
    const [barbersResponse, servicesResponse] = await Promise.all([
      request.get("/api/barbers"),
      request.get("/api/services"),
    ]);
    const { barber, service } = getCompatibleBarberAndService(
      await barbersResponse.json(),
      await servicesResponse.json(),
    );
    const customerName = `QA Agenda ${Date.now() % 10000}`;
    const customerEmail = `qa${Date.now() % 10000}@example.test`;
    let appointmentId: number | undefined;

    try {
      await page.setViewportSize({ width: 390, height: 844 });
      await loginAdmin(page);
      await advanceAgendaToNextOpenDay(page, 15);
      await page.getByRole("button", { name: "Nova marcação" }).click();

      const dialog = page.getByRole("dialog", { name: "Nova marcação" });
      await expect(dialog).toBeVisible();
      await expect(dialog.getByText("O email mantém-se disponível em ambas as opções.")).toBeVisible();
      await expect(dialog.getByText("Com um número válido, a confirmação e as atualizações serão enviadas por WhatsApp.")).toHaveCount(0);
      await expect(dialog.getByText("As marcações criadas manualmente são confirmadas por email. O WhatsApp só é utilizado quando existe consentimento do cliente.")).toHaveCount(0);
      await expect(dialog.getByRole("checkbox", { name: /WhatsApp/i })).toHaveCount(0);
      await expect(dialog.getByText("Telemóvel (opcional)")).toBeVisible();
      await expect(dialog.locator("#manual-booking-email")).toHaveAttribute("placeholder", "exemplo@email.com");
      await expect(dialog.locator("#manual-booking-email")).toHaveAttribute("aria-invalid", "false");
      await selectDialogOption(page, dialog, 0, barber.name);
      await selectDialogOption(page, dialog, 1, service.name);
      await dialog.getByPlaceholder("João").fill(customerName);
      await dialog.locator("#manual-booking-phone").fill("912695781");
      const notify = dialog.getByRole("button", { name: "Criar e enviar notificações" });
      const silent = dialog.getByRole("button", { name: "Criar sem WhatsApp/SMS" });
      await expect(silent).toBeVisible();
      await dialog.locator("#manual-booking-email").fill(`  ${customerEmail.toUpperCase()}  `);
      await clickFirstEnabledManualTime(dialog);
      await expectNoHorizontalOverflow(page);
      for (const width of [320,390,1366]) {
        await page.setViewportSize({width,height:900});
        await expect(notify).toBeEnabled();
        for (const button of [notify,silent]) {
          await expect.poll(() => button.evaluate(el => {
            const rect=el.getBoundingClientRect();
            return rect.left >= 0 && rect.right <= innerWidth+1 && rect.top >= 0 && rect.bottom <= innerHeight+1
              && el.scrollWidth <= el.clientWidth+1 && el.scrollHeight <= el.clientHeight+1
              ? "visible" : [innerWidth,rect.toJSON(),el.clientWidth,el.clientHeight,el.scrollWidth,el.scrollHeight];
          })).toEqual("visible");
        }
        if (process.env.AUDIT_EVIDENCE_DIR) {
          await expect(page.getByText("Sessão iniciada com sucesso", {exact:true})).toHaveCount(0, {timeout:10000});
          await dialog.locator("#manual-booking-email").evaluate(el=>el.scrollIntoView({block:"center"}));
          await dialog.screenshot({path:process.env.AUDIT_EVIDENCE_DIR + "/manual-" + width + ".png",animations:"disabled"});
        }
      }
      await notify.click();
      await expect(dialog).not.toBeVisible();

      const appointmentsResponse = await request.get("/api/appointments");
      expect(appointmentsResponse.ok(), await appointmentsResponse.text()).toBe(true);
      const appointment = (await appointmentsResponse.json()).find(
        (candidate: any) => candidate.customerName === customerName,
      );
      expect(appointment).toBeTruthy();
      expect(appointment.customerEmail).toBe(customerEmail);
      expect(appointment.whatsappOptIn).toBe(true);
      expect(appointment.whatsappOptInAt).toBeTruthy();
      expect(appointment.cancelToken).toBeTruthy();
      appointmentId = appointment.id;

      const cancellationResponse = await request.post(`/api/appointments/cancel/${appointment.cancelToken}`);
      expect(cancellationResponse.ok(), await cancellationResponse.text()).toBe(true);

      await page.getByRole("button", { name: "Nova marcação" }).click();
      await expect(page.locator("#manual-booking-email")).toHaveValue("");
      await expect(page.getByRole("checkbox", { name: /WhatsApp/i })).toHaveCount(0);
    } finally {
      if (appointmentId) {
        await request.patch(`/api/appointments/${appointmentId}/status`, { data: { status: "cancelled" } });
      }
    }
  });

  test("stores explicit manual communication consent and allows omitting email", async ({ request }) => {
    await loginAdminRequest(request);
    const [barbersResponse, servicesResponse] = await Promise.all([
      request.get("/api/barbers"), request.get("/api/services"),
    ]);
    const { barber, service } = getCompatibleBarberAndService(
      await barbersResponse.json(), await servicesResponse.json(),
    );
    const customerName = `Manual WhatsApp Sem Email QA ${Date.now()}`;
    let appointment: any;
    try {
      const response = await request.post("/api/appointments/block", { data: {
        barberId: barber.id, serviceId: service.id, startTime: futureThursdayIso(41, 16, 30),
        name: customerName, phone: "+351912695788", customerEmail: "",
        notificationChoice: "notify", isManualBooking: true,
      } });
      expect(response.status(), await response.text()).toBe(201);

      const appointmentsResponse = await request.get("/api/appointments");
      appointment = (await appointmentsResponse.json()).find((candidate: any) => candidate.customerName === customerName);
      expect(appointment).toBeTruthy();
      expect(appointment.customerEmail).toBeNull();
      expect(appointment.whatsappOptIn).toBe(true);
      expect(appointment.whatsappOptInAt).toBeTruthy();
      expect(appointment.status).toBe("booked");

      await expect.poll(async () => {
        const auditResponse = await request.get("/api/admin/audit-logs?limit=100");
        const entry = (await auditResponse.json()).find((log: any) =>
          log.action === "appointment.created_manual" && log.entityId === appointment.id,
        );
        return entry ? JSON.parse(entry.metadata || "{}").whatsappOptInSource : undefined;
      }).toBe("admin_manual");
    } finally {
      if (appointment?.id) {
        await request.patch(`/api/appointments/${appointment.id}/status`, { data: { status: "cancelled" } });
      }
    }
  });

  test("admin visible updates and cancellation create one correctly classified event each", async ({ request }) => {
    await loginAdminRequest(request);
    const [barbersResponse, servicesResponse] = await Promise.all([
      request.get("/api/barbers"), request.get("/api/services"),
    ]);
    const { barber, service } = getCompatibleBarberAndService(
      await barbersResponse.json(), await servicesResponse.json(),
    );
    const services = await servicesResponse.json();
    const alternateService = services.find((item: any) => item.id !== service.id
      && item.isVisible !== false
      && (!Array.isArray(barber.serviceIds) || barber.serviceIds.length === 0 || barber.serviceIds.includes(item.id)));
    expect(alternateService).toBeTruthy();
    const originalStart = futureThursdayIso(95, 10, 0);
    const rescheduledStart = futureThursdayIso(95, 11, 0);
    const customerName = `Admin notifications QA ${Date.now()}`;
    let appointment: any;
    try {
      const createResponse = await request.post("/api/appointments/block", { data: {
        barberId: barber.id, serviceId: service.id, startTime: originalStart,
        name: customerName, phone: "+351912695799",
        customerEmail: "admin-notifications@example.com", isManualBooking: true,
      } });
      expect(createResponse.status(), await createResponse.text()).toBe(201);
      const appointmentsResponse = await request.get("/api/appointments");
      appointment = (await appointmentsResponse.json()).find((candidate: any) => candidate.customerName === customerName);
      expect(appointment).toBeTruthy();

      const initialEvents = await (await request.get(`/api/admin/dev/notifications/appointment/${appointment.id}`, { headers: notificationOperatorTestHeaders })).json();
      expect(initialEvents.map((event: any) => event.eventType)).toEqual(["appointment_confirmation"]);

      const serviceUpdate = await request.patch(`/api/appointments/${appointment.id}`, {
        data: { serviceId: alternateService.id },
      });
      expect(serviceUpdate.ok(), await serviceUpdate.text()).toBe(true);
      let events = await (await request.get(`/api/admin/dev/notifications/appointment/${appointment.id}`, { headers: notificationOperatorTestHeaders })).json();
      expect(events.map((event: any) => event.eventType)).toEqual([
        "appointment_confirmation", "appointment_updated",
      ]);

      const noOpUpdate = await request.patch(`/api/appointments/${appointment.id}`, {
        data: { serviceId: alternateService.id },
      });
      expect(noOpUpdate.ok(), await noOpUpdate.text()).toBe(true);
      events = await (await request.get(`/api/admin/dev/notifications/appointment/${appointment.id}`, { headers: notificationOperatorTestHeaders })).json();
      expect(events).toHaveLength(2);

      const rescheduleUpdate = await request.patch(`/api/appointments/${appointment.id}`, {
        data: { startTime: rescheduledStart, serviceId: service.id },
      });
      expect(rescheduleUpdate.ok(), await rescheduleUpdate.text()).toBe(true);
      events = await (await request.get(`/api/admin/dev/notifications/appointment/${appointment.id}`, { headers: notificationOperatorTestHeaders })).json();
      expect(events.map((event: any) => event.eventType)).toEqual([
        "appointment_confirmation", "appointment_updated", "appointment_rescheduled",
      ]);

      const cancellation = await request.patch(`/api/appointments/${appointment.id}/status`, {
        data: { status: "cancelled", expectedStatus: "booked" },
      });
      expect(cancellation.ok(), await cancellation.text()).toBe(true);
      const repeatedCancellation = await request.patch(`/api/appointments/${appointment.id}/status`, {
        data: { status: "cancelled", expectedStatus: "booked" },
      });
      expect(repeatedCancellation.status()).toBe(409);
      events = await (await request.get(`/api/admin/dev/notifications/appointment/${appointment.id}`, { headers: notificationOperatorTestHeaders })).json();
      expect(events.map((event: any) => event.eventType)).toEqual([
        "appointment_confirmation", "appointment_updated", "appointment_rescheduled", "appointment_cancelled",
      ]);
    } finally {
      if (appointment?.id) {
        await request.patch(`/api/appointments/${appointment.id}/status`, {
          data: { status: "cancelled", expectedStatus: "booked" },
        });
      }
    }
  });

  test("allows a manual booking without phone and does not opt it into WhatsApp", async ({ request }) => {
    await loginAdminRequest(request);
    const [barbersResponse, servicesResponse] = await Promise.all([
      request.get("/api/barbers"), request.get("/api/services"),
    ]);
    const { barber, service } = getCompatibleBarberAndService(
      await barbersResponse.json(), await servicesResponse.json(),
    );
    const customerName = `Manual Sem Telemóvel QA ${Date.now()}`;
    let appointment: any;
    try {
      const response = await request.post("/api/appointments/block", { data: {
        barberId: barber.id, serviceId: service.id, startTime: futureThursdayIso(42, 16, 30),
        name: customerName, phone: "", customerEmail: "manual-sem-telefone@example.com",
        isManualBooking: true,
      } });
      expect(response.status(), await response.text()).toBe(201);

      const appointmentsResponse = await request.get("/api/appointments");
      appointment = (await appointmentsResponse.json()).find((candidate: any) => candidate.customerName === customerName);
      expect(appointment).toBeTruthy();
      expect(appointment.customerPhone).toBe("");
      expect(appointment.whatsappOptIn).toBe(false);
      expect(appointment.whatsappOptInAt).toBeNull();
      expect(appointment.status).toBe("booked");

      await expect.poll(async () => {
        const auditResponse = await request.get("/api/admin/audit-logs?limit=100");
        const entry = (await auditResponse.json()).find((log: any) =>
          log.action === "appointment.created_manual" && log.entityId === appointment.id,
        );
        return entry ? JSON.parse(entry.metadata || "{}").whatsappOptInSource : undefined;
      }).toBeNull();
    } finally {
      if (appointment?.id) {
        await request.patch(`/api/appointments/${appointment.id}/status`, { data: { status: "cancelled" } });
      }
    }
  });

  test("rejects an invalid optional email in manual bookings at the UI and API boundaries", async ({ page, request }) => {
    await loginAdminRequest(request);
    const [barbersResponse, servicesResponse] = await Promise.all([
      request.get("/api/barbers"),
      request.get("/api/services"),
    ]);
    const { barber, service } = getCompatibleBarberAndService(
      await barbersResponse.json(),
      await servicesResponse.json(),
    );

    const apiResponse = await request.post("/api/appointments/block", {
      data: {
        barberId: barber.id,
        serviceId: service.id,
        startTime: futureThursdayIso(8, 16, 0),
        name: "Email inválido API",
        phone: "912695782",
        customerEmail: "email-invalido",
        isManualBooking: true,
      },
    });
    expect(apiResponse.status()).toBe(400);
    expect(await apiResponse.json()).toMatchObject({ field: "customerEmail" });

    const nonStringEmailResponse = await request.post("/api/appointments/block", {
      data: {
        barberId: barber.id,
        serviceId: service.id,
        startTime: futureThursdayIso(8, 16, 30),
        name: "Email inválido API objeto",
        phone: "912695784",
        customerEmail: { address: "cliente@example.com" },
        isManualBooking: true,
      },
    });
    expect(nonStringEmailResponse.status()).toBe(400);
    expect(await nonStringEmailResponse.json()).toMatchObject({ field: "customerEmail" });

    await loginAdmin(page);
    await advanceAgendaToNextOpenDay(page, 22);
    await page.getByRole("button", { name: "Nova marcação" }).click();
    const dialog = page.getByRole("dialog", { name: "Nova marcação" });
    await selectDialogOption(page, dialog, 0, barber.name);
    await selectDialogOption(page, dialog, 1, service.name);
    await dialog.getByPlaceholder("João").fill("Email inválido UI");
    await dialog.locator("#manual-booking-phone").fill("912695783");
    await dialog.locator("#manual-booking-email").fill("email-invalido");
    await clickFirstEnabledManualTime(dialog);
    await dialog.getByTestId("appointment-block-submit").click();
    await expect(dialog.locator("#manual-booking-email")).toHaveAttribute("aria-invalid", "true");
    await expect(dialog.locator("#manual-booking-email-error")).toHaveText(
      "Introduza um email válido, por exemplo cliente@email.com.",
    );
    await expect(dialog).toBeVisible();
  });

  test("stores email and explicit communication consent across every recurring manual appointment", async ({ request }) => {
    await loginAdminRequest(request);
    const [barbersResponse, servicesResponse] = await Promise.all([
      request.get("/api/barbers"),
      request.get("/api/services"),
    ]);
    const { barber, service } = getCompatibleBarberAndService(
      await barbersResponse.json(),
      await servicesResponse.json(),
    );
    const customerName = `Manual Recorrente Email QA ${Date.now()}`;
    const customerEmail = `manual-recorrente-${Date.now()}@example.com`;
    let createdAppointments: any[] = [];

    try {
      const response = await request.post("/api/appointments/block", {
        data: {
          barberId: barber.id,
          serviceId: service.id,
          startTime: futureThursdayIso(12, 17, 0),
          name: customerName,
          phone: "+351912695787",
          customerEmail,
          notificationChoice: "notify",
          isManualBooking: true,
          isRecurring: true,
          recurringWeeks: 2,
          recurringMonths: 1,
        },
      });
      expect(response.status(), await response.text()).toBe(201);
      const creation = await response.json();
      expect(creation.seriesId).toEqual(expect.any(String));
      expect(creation.notificationEventId).toEqual(expect.any(Number));

      const appointmentsResponse = await request.get("/api/appointments");
      expect(appointmentsResponse.ok(), await appointmentsResponse.text()).toBe(true);
      createdAppointments = (await appointmentsResponse.json()).filter(
        (appointment: any) => appointment.customerName === customerName,
      );
      expect(createdAppointments.length).toBeGreaterThan(1);
      expect(createdAppointments.every((appointment: any) => appointment.customerEmail === customerEmail)).toBe(true);
      expect(createdAppointments.every((appointment: any) => appointment.whatsappOptIn === true)).toBe(true);
      expect(createdAppointments.every((appointment: any) => appointment.whatsappOptInAt)).toBe(true);
      expect(new Set(createdAppointments.map((appointment: any) => appointment.whatsappOptInAt)).size).toBe(1);
      expect(createdAppointments.every((appointment: any) => appointment.cancelToken)).toBe(true);
      expect(createdAppointments.every((appointment: any) => appointment.seriesId === creation.seriesId)).toBe(true);
      expect(createdAppointments.map((appointment: any) => appointment.seriesOccurrenceIndex)).toEqual([0, 1]);
      await expect.poll(async () => {
        const auditResponse = await request.get("/api/admin/audit-logs?limit=100");
        const entry = (await auditResponse.json()).find((log: any) =>
          log.action === "appointment.created_manual" && log.entityId === createdAppointments[0]?.id,
        );
        return entry ? JSON.parse(entry.metadata || "{}").whatsappOptInSource : undefined;
      }).toBe("admin_manual");
    } finally {
      await Promise.all(createdAppointments.map((appointment: any) =>
        request.patch(`/api/appointments/${appointment.id}/status`, { data: { status: "cancelled" } }),
      ));
    }
  });

  test("keeps a calculated single recurrence as a normal appointment without a series", async ({ request }) => {
    await loginAdminRequest(request);
    const [barbersResponse, servicesResponse] = await Promise.all([
      request.get("/api/barbers"), request.get("/api/services"),
    ]);
    const { barber, service } = getCompatibleBarberAndService(
      await barbersResponse.json(), await servicesResponse.json(),
    );
    const customerName = `Recorrência Única QA ${Date.now()}`;
    let created: any[] = [];
    try {
      const response = await request.post("/api/appointments/block", { data: {
        barberId: barber.id, serviceId: service.id, startTime: futureThursdayIso(18, 17, 0),
        name: customerName, phone: "+351912695786", customerEmail: "recorrencia-unica@example.com",
        isManualBooking: true, isRecurring: true, recurringWeeks: 52, recurringMonths: 1,
      } });
      expect(response.status(), await response.text()).toBe(201);
      const body = await response.json();
      expect(body.seriesId).toBeUndefined();
      const appointmentsResponse = await request.get(`/api/appointments?barberId=${barber.id}`);
      created = (await appointmentsResponse.json()).filter((appointment: any) => appointment.customerName === customerName);
      expect(created).toHaveLength(1);
      expect(created[0].seriesId).toBeNull();
      expect(created[0].seriesOccurrenceIndex).toBeNull();
    } finally {
      await Promise.all(created.map((appointment: any) =>
        request.patch(`/api/appointments/${appointment.id}/status`, { data: { status: "cancelled" } }),
      ));
    }
  });

  test("warns when a manual booking uses a blacklisted email", async ({ page, request }) => {
    await loginAdminRequest(request);
    const email = `manual-blacklist-${Date.now()}@example.com`;
    const blacklistResponse = await request.post("/api/admin/blacklist", {
      data: {
        phone: "+351912695785",
        email,
        reason: "Teste de email em marcação manual",
      },
    });
    expect(blacklistResponse.ok(), await blacklistResponse.text()).toBe(true);
    const blacklistEntry = await blacklistResponse.json();

    try {
      const [barbersResponse, servicesResponse] = await Promise.all([
        request.get("/api/barbers"),
        request.get("/api/services"),
      ]);
      const { barber, service } = getCompatibleBarberAndService(
        await barbersResponse.json(),
        await servicesResponse.json(),
      );

      await loginAdmin(page);
      await advanceAgendaToNextOpenDay(page, 29);
      await page.getByRole("button", { name: "Nova marcação" }).click();
      const dialog = page.getByRole("dialog", { name: "Nova marcação" });
      await selectDialogOption(page, dialog, 0, barber.name);
      await selectDialogOption(page, dialog, 1, service.name);
      await dialog.getByPlaceholder("João").fill("Cliente Email Blacklist");
      await dialog.locator("#manual-booking-phone").fill("912695786");
      await dialog.locator("#manual-booking-email").fill(email.toUpperCase());
      await clickFirstEnabledManualTime(dialog);
      await dialog.getByTestId("appointment-block-submit").click();

      const warning = page.getByRole("alertdialog", { name: "Cliente bloqueado" });
      await expect(warning).toBeVisible();
      await expect(warning).toContainText(`Este email (${email}) está na lista de bloqueio.`);
    } finally {
      await request.delete(`/api/admin/blacklist/${blacklistEntry.id}`);
    }
  });

  test("keeps past manual bookings open unless completion and payment are explicitly requested", async ({ request }) => {
    await loginAdminRequest(request);

    const [barbersResponse, servicesResponse] = await Promise.all([
      request.get("/api/barbers"),
      request.get("/api/services"),
    ]);
    expect(barbersResponse.ok()).toBe(true);
    expect(servicesResponse.ok()).toBe(true);

    const [barber] = await barbersResponse.json();
    const [service] = await servicesResponse.json();
    const pastStart = futureThursdayIso(-6, 17, 0);
    const dateKey = dateKeyFromIso(pastStart);
    const customerName = `Registo histórico QA ${Date.now()}`;
    const directCustomerName = `${customerName} direto`;
    const directStart = futureThursdayIso(-6, 16, 0);
    let createdAppointments: any[] = [];

    try {
      const createResponse = await request.post("/api/appointments/block", {
        data: {
          barberId: barber.id,
          serviceId: service.id,
          startTime: pastStart,
          name: customerName,
          phone: "+351912695740",
          isManualBooking: true,
        },
      });
      expect(createResponse.status(), await createResponse.text()).toBe(201);

      const appointmentsResponse = await request.get(`/api/appointments?barberId=${barber.id}&date=${dateKey}`);
      expect(appointmentsResponse.ok()).toBe(true);
      createdAppointments = (await appointmentsResponse.json()).filter((appointment: any) =>
        appointment.customerName === customerName,
      );
      expect(createdAppointments).toHaveLength(1);
      expect(createdAppointments[0].status).toBe("booked");
      expect(createdAppointments[0].paymentMethod).toBe("pending");

      const completeNormallyResponse = await request.patch(`/api/appointments/${createdAppointments[0].id}/status`, {
        data: { status: "completed", paymentMethod: "cash" },
      });
      expect(completeNormallyResponse.status(), await completeNormallyResponse.text()).toBe(200);
      expect(await completeNormallyResponse.json()).toMatchObject({
        status: "completed",
        paymentMethod: "cash",
      });

      const missingPaymentResponse = await request.post("/api/appointments/block", {
        data: {
          barberId: barber.id,
          serviceId: service.id,
          startTime: futureThursdayIso(-6, 15, 0),
          name: `${customerName} sem pagamento`,
          phone: "+351912695746",
          isManualBooking: true,
          isAlreadyCompleted: true,
        },
      });
      expect(missingPaymentResponse.status(), await missingPaymentResponse.text()).toBe(400);
      expect(await missingPaymentResponse.json()).toMatchObject({
        message: "Indique como o cliente pagou antes de concluir a marcação.",
      });

      const directResponse = await request.post("/api/appointments/block", {
        data: {
          barberId: barber.id,
          serviceId: service.id,
          startTime: directStart,
          name: directCustomerName,
          phone: "+351912695747",
          isManualBooking: true,
          isAlreadyCompleted: true,
          paymentMethod: "cash",
        },
      });
      expect(directResponse.status(), await directResponse.text()).toBe(201);
      const directAppointment = (await directResponse.json()).appointments[0];
      expect(directAppointment).toMatchObject({ status: "completed", paymentMethod: "cash" });
      createdAppointments.push(directAppointment);
      const editCompletedResponse = await request.patch(`/api/appointments/${directAppointment.id}`, {
        data: { servicePriceCents: service.price + 100 },
      });
      expect(editCompletedResponse.status(), await editCompletedResponse.text()).toBe(409);
      expect(await editCompletedResponse.json()).toMatchObject({
        message: "Apenas marcações ativas podem ser editadas.",
      });

      const editorPathResponse = await request.post("/api/appointments/block", {
        data: {
          barberId: barber.id,
          serviceId: service.id,
          startTime: futureThursdayIso(-6, 14, 0),
          name: `${customerName} editor`,
          phone: "+351912695749",
          isManualBooking: true,
        },
      });
      expect(editorPathResponse.status(), await editorPathResponse.text()).toBe(201);
      const editorPathAppointment = (await editorPathResponse.json()).appointments[0];
      createdAppointments.push(editorPathAppointment);
      const editorMissingPayment = await request.patch(`/api/appointments/${editorPathAppointment.id}`, {
        data: { status: "completed" },
      });
      expect(editorMissingPayment.status(), await editorMissingPayment.text()).toBe(400);
      expect(await editorMissingPayment.json()).toMatchObject({
        message: "Indique como o cliente pagou antes de concluir a marcação.",
      });
      const editorCompleted = await request.patch(`/api/appointments/${editorPathAppointment.id}`, {
        data: { status: "completed", paymentMethod: "cash" },
      });
      expect(editorCompleted.status(), await editorCompleted.text()).toBe(200);
      expect(await editorCompleted.json()).toMatchObject({ status: "completed", paymentMethod: "cash" });

      const duplicateResponse = await request.post("/api/appointments/block", {
        data: {
          barberId: barber.id,
          serviceId: service.id,
          startTime: pastStart,
          name: `${customerName} duplicado`,
          phone: "+351912695741",
          isManualBooking: true,
        },
      });
      expect(duplicateResponse.status(), await duplicateResponse.text()).toBe(409);

      const recurringResponse = await request.post("/api/appointments/block", {
        data: {
          barberId: barber.id,
          serviceId: service.id,
          startTime: futureThursdayIso(-6, 15, 0),
          name: `${customerName} recorrente`,
          phone: "+351912695742",
          isManualBooking: true,
          isRecurring: true,
          recurringWeeks: 1,
          recurringMonths: 1,
        },
      });
      expect(recurringResponse.status(), await recurringResponse.text()).toBe(400);

      await expect.poll(async () => {
        const auditResponse = await request.get("/api/admin/audit-logs?limit=100");
        const entry = (await auditResponse.json()).find((log: any) =>
          log.action === "appointment.created_manual" && log.entityId === directAppointment.id,
        );
        return entry ? JSON.parse(entry.metadata || "{}") : null;
      }).toMatchObject({ createdStatus: "completed", paymentMethod: "cash" });

      const exportResponse = await request.get(
        `/api/admin/export?startDate=${dateKey}&endDate=${dateKey}&barberId=${barber.id}`,
      );
      expect(exportResponse.ok(), await exportResponse.text()).toBe(true);
      const workbook = new ExcelJS.Workbook();
      await workbook.xlsx.load(await exportResponse.body());
      const detailSheet = workbook.getWorksheet("Detalhe dos Movimentos");
      expect(detailSheet).toBeTruthy();

      const detailHeaderRow = getHeaderRow(detailSheet!, "Data do serviço");
      const headers = detailHeaderRow.values as unknown[];
      const appointmentIdColumn = headers.indexOf("ID da marcação");
      const paymentColumn = headers.findIndex((value) => normalizedCellText(value).startsWith("metodo de pagamento"));
      const confirmationColumn = headers.findIndex((value) => normalizedCellText(value).startsWith("confirmacao do pagamento"));
      const receivedColumn = headers.findIndex((value) => normalizedCellText(value).startsWith("valor recebido"));
      expect(paymentColumn).toBeGreaterThan(0);
      expect(receivedColumn).toBeGreaterThan(0);
      let detailRow: ExcelJS.Row | undefined;
      let directDetailRow: ExcelJS.Row | undefined;
      detailSheet!.eachRow((row, rowNumber) => {
        if (rowNumber > detailHeaderRow.number && row.getCell(appointmentIdColumn).value === createdAppointments[0].id) detailRow = row;
        if (rowNumber > detailHeaderRow.number && row.getCell(appointmentIdColumn).value === directAppointment.id) directDetailRow = row;
      });

      expect(detailRow).toBeTruthy();
      expect(directDetailRow).toBeTruthy();
      expect(detailRow!.getCell(paymentColumn).value).toBe("Dinheiro");
      expect(detailRow!.getCell(confirmationColumn).value).toBe("Confirmado");
      expect(detailRow!.getCell(receivedColumn).value).toBe(service.price / 100);
      expect(directDetailRow!.getCell(paymentColumn).value).toBe("Dinheiro");
      expect(directDetailRow!.getCell(confirmationColumn).value).toBe("Confirmado");
      expect(directDetailRow!.getCell(receivedColumn).value).toBe(service.price / 100);
    } finally {
      if (createdAppointments.length === 0) {
        const appointmentsResponse = await request.get(`/api/appointments?barberId=${barber.id}&date=${dateKey}`);
        if (appointmentsResponse.ok()) {
          createdAppointments = (await appointmentsResponse.json()).filter((appointment: any) =>
            appointment.customerName === customerName,
          );
        }
      }

      await Promise.all(createdAppointments.map((appointment: any) =>
        request.patch(`/api/appointments/${appointment.id}/status`, { data: { status: "cancelled" } }),
      ));
    }
  });

  test("keeps future manual bookings open until their real appointment time passes", async ({ request }) => {
    await loginAdminRequest(request);

    const futureStart = futureThursdayIso(6, 16, 30);
    const { appointment, barber } = await createExportAppointment(request, {
      name: `Manual futura QA ${Date.now()}`,
      phone: "+351912695745",
      startTime: futureStart,
    });

    try {
      expect(appointment.status).toBe("booked");

      const directCompletedResponse = await request.post("/api/appointments/block", {
        data: {
          barberId: barber.id,
          serviceId: appointment.serviceId,
          startTime: futureThursdayIso(6, 18, 0),
          name: `Manual futura direta QA ${Date.now()}`,
          phone: "+351912695748",
          isManualBooking: true,
          isAlreadyCompleted: true,
          paymentMethod: "cash",
          allowOutsideHours: true,
        },
      });
      expect(directCompletedResponse.status(), await directCompletedResponse.text()).toBe(400);
      expect(await directCompletedResponse.json()).toMatchObject({
        message: "Só pode marcar como feita depois da hora de fim da marcação.",
      });

      const editorBypassResponse = await request.patch(`/api/appointments/${appointment.id}`, {
        data: { status: "completed", paymentMethod: "cash" },
      });
      expect(editorBypassResponse.status(), await editorBypassResponse.text()).toBe(400);
      expect(await editorBypassResponse.json()).toMatchObject({
        message: "Só pode marcar como feita depois da hora de fim da marcação.",
      });

      const completedResponse = await request.patch(`/api/appointments/${appointment.id}/status`, {
        data: { status: "completed", paymentMethod: "cash" },
      });
      expect(completedResponse.status(), await completedResponse.text()).toBe(400);
      expect(await completedResponse.json()).toMatchObject({
        message: "Só pode marcar como feita depois da hora de fim da marcação.",
      });

      const noShowResponse = await request.patch(`/api/appointments/${appointment.id}/status`, {
        data: { status: "no_show" },
      });
      expect(noShowResponse.status(), await noShowResponse.text()).toBe(400);
      expect(await noShowResponse.json()).toMatchObject({
        message: "Só pode marcar falta depois da hora da marcação.",
      });

      const latestResponse = await request.get(`/api/appointments?barberId=${barber.id}&date=${dateKeyFromIso(futureStart)}`);
      expect(latestResponse.ok(), await latestResponse.text()).toBe(true);
      const latestAppointment = (await latestResponse.json()).find((item: any) => item.id === appointment.id);
      expect(latestAppointment.status).toBe("booked");
    } finally {
      await request.patch(`/api/appointments/${appointment.id}/status`, { data: { status: "cancelled" } });
    }
  });

  test("rejects malformed phone numbers sent directly to the booking API", async ({ request }) => {
    const [barbersResponse, servicesResponse] = await Promise.all([
      request.get("/api/barbers"),
      request.get("/api/services"),
    ]);
    expect(barbersResponse.ok()).toBe(true);
    expect(servicesResponse.ok()).toBe(true);

    const [barber] = await barbersResponse.json();
    const [service] = await servicesResponse.json();

    const response = await request.post("/api/appointments", {
      data: {
        barberId: barber.id,
        serviceId: service.id,
        startTime: futureThursdayIso(1, 17, 30),
        customerName: "Numero Esquisito",
        customerPhone: "91--0000000",
        customerEmail: null,
      },
    });

    expect(response.status()).toBe(400);
  });

  test("does not expose barber credentials through barber APIs", async ({ request }) => {
    const publicResponse = await request.get("/api/barbers");
    expect(publicResponse.ok()).toBe(true);
    const publicBarbers = await publicResponse.json();
    expect(publicBarbers.length).toBeGreaterThan(0);
    expect(publicBarbers[0]).not.toHaveProperty("password");
    expect(publicBarbers[0]).not.toHaveProperty("email");

    await loginAdminRequest(request);
    const privateResponse = await request.get("/api/barbers?includeHidden=true");
    expect(privateResponse.ok()).toBe(true);
    const privateBarbers = await privateResponse.json();
    expect(privateBarbers.length).toBeGreaterThan(0);
    expect(privateBarbers[0]).toHaveProperty("email");
    expect(privateBarbers[0]).not.toHaveProperty("password");
  });

  test("allows creating multiple barbers without login email", async ({ request }) => {
    await loginAdminRequest(request);

    const createPayload = (name: string) => ({
      name,
      specialty: "Teste",
      bio: "",
      avatar: null,
      email: "",
      color: "#F97316",
      serviceIds: [],
    });

    const firstResponse = await request.post("/api/barbers", {
      data: createPayload(`Sem Email A ${Date.now()}`),
    });
    expect(firstResponse.status()).toBe(201);
    expect((await firstResponse.json()).email).toBeNull();

    const secondResponse = await request.post("/api/barbers", {
      data: createPayload(`Sem Email B ${Date.now()}`),
    });
    expect(secondResponse.status()).toBe(201);
    expect((await secondResponse.json()).email).toBeNull();
  });

  test("rejects creating barbers without required profile fields", async ({ request }) => {
    await loginAdminRequest(request);

    const response = await request.post("/api/barbers", {
      data: {
        name: "   ",
        specialty: "",
        bio: "",
        avatar: null,
        email: "",
        color: "#F97316",
        serviceIds: [],
      },
    });

    expect(response.status()).toBe(400);
    const body = await response.json();
    expect(body.message).toContain("Indique");
  });

  test("rejects invalid barber assignments without leaving partial changes", async ({ request }) => {
    await loginAdminRequest(request);
    const marker = `Atomic Barber QA ${Date.now()}`;
    const invalidCreateResponse = await request.post("/api/barbers", {
      data: {
        name: marker,
        specialty: "QA",
        email: "",
        color: "#F97316",
        serviceIds: [999_999],
      },
    });
    expect(invalidCreateResponse.status(), await invalidCreateResponse.text()).toBe(400);

    const barbersResponse = await request.get("/api/barbers?includeHidden=true");
    const barbers = await barbersResponse.json();
    expect(barbers.some((barber: any) => barber.name === marker)).toBe(false);

    const [barber] = barbers;
    const originalName = barber.name;
    const invalidUpdateResponse = await request.patch(`/api/barbers/${barber.id}`, {
      data: {
        name: `${originalName} alteração indevida`,
        serviceIds: [999_999],
      },
    });
    expect(invalidUpdateResponse.status(), await invalidUpdateResponse.text()).toBe(400);

    const refreshedResponse = await request.get("/api/barbers?includeHidden=true");
    const refreshedBarber = (await refreshedResponse.json()).find((item: any) => item.id === barber.id);
    expect(refreshedBarber.name).toBe(originalName);

    const missingDeleteResponse = await request.delete("/api/barbers/999999");
    expect(missingDeleteResponse.status(), await missingDeleteResponse.text()).toBe(404);
  });

  test("records admin actions in the audit log", async ({ request }) => {
    await loginAdminRequest(request);

    const blacklistResponse = await request.post("/api/admin/blacklist", {
      data: { phone: "912695708", reason: "E2E audit log" },
    });
    expect(blacklistResponse.ok()).toBe(true);

    const auditResponse = await request.get("/api/admin/audit-logs?limit=10");
    expect(auditResponse.ok()).toBe(true);
    const logs = await auditResponse.json();

    expect(logs.some((log: any) =>
      log.action === "customer.blocked" &&
      String(log.summary).includes("912695708"),
    )).toBe(true);
  });

  test("blocks a blacklisted international phone with the same country prefix", async ({ request }) => {
    await loginAdminRequest(request);

    const blacklistResponse = await request.post("/api/admin/blacklist", {
      data: { phone: "+34912695703", reason: "E2E guard" },
    });
    expect(blacklistResponse.ok()).toBe(true);

    const [barbersResponse, servicesResponse] = await Promise.all([
      request.get("/api/barbers"),
      request.get("/api/services"),
    ]);
    expect(barbersResponse.ok()).toBe(true);
    expect(servicesResponse.ok()).toBe(true);

    const [barber] = await barbersResponse.json();
    const [service] = await servicesResponse.json();

    const createResponse = await request.post("/api/appointments", {
      data: {
        barberId: barber.id,
        serviceId: service.id,
        startTime: futureThursdayIso(47, 16, 30),
        customerName: "QA Blacklist",
        customerPhone: "+34912695703",
        customerEmail: "qa-blacklist@example.com",
      },
    });

    expect(createResponse.status()).toBe(403);
    const createBody = await createResponse.json();
    expect(createBody.message).toContain("Não é possível realizar a marcação online");
  });

  test("does not confuse the same local phone number between countries", async ({ request }) => {
    await loginAdminRequest(request);

    const blacklistResponse = await request.post("/api/admin/blacklist", {
      data: { phone: "912695702", reason: "E2E country isolation" },
    });
    expect(blacklistResponse.ok()).toBe(true);

    const [barbersResponse, servicesResponse] = await Promise.all([
      request.get("/api/barbers"),
      request.get("/api/services"),
    ]);
    const [barber] = await barbersResponse.json();
    const [service] = await servicesResponse.json();

    const createResponse = await request.post("/api/appointments", {
      data: {
        barberId: barber.id,
        serviceId: service.id,
        startTime: futureThursdayIso(47, 17, 0),
        customerName: "QA Country Isolation",
        customerPhone: "+34912695702",
        customerEmail: "qa-country-isolation@example.com",
      },
    });

    expect(createResponse.ok(), await createResponse.text()).toBe(true);
    expect((await createResponse.json()).customerPhone).toBe("+34912695702");
  });

  test("preserves Portuguese country code when storing customer phone", async ({ request }) => {
    const [barbersResponse, servicesResponse] = await Promise.all([
      request.get("/api/barbers"),
      request.get("/api/services"),
    ]);
    expect(barbersResponse.ok()).toBe(true);
    expect(servicesResponse.ok()).toBe(true);

    const [barber] = await barbersResponse.json();
    const [service] = await servicesResponse.json();
    const createResponse = await request.post("/api/appointments", {
      data: {
        barberId: barber.id,
        serviceId: service.id,
        startTime: futureThursdayIso(8, 16, 30),
        customerName: "QA Indicativo",
        customerPhone: "+351912695704",
        customerEmail: "qa-indicativo@example.com",
      },
    });
    expect(createResponse.ok(), await createResponse.text()).toBe(true);

    const createdAppointment = await createResponse.json();
    expect(createdAppointment.customerPhone).toBe("+351912695704");
  });

  test("asks before cancelling future appointments when blocking a customer", async ({ request }) => {
    await loginAdminRequest(request);
    const [barbersResponse, servicesResponse] = await Promise.all([
      request.get("/api/barbers"),
      request.get("/api/services"),
    ]);
    expect(barbersResponse.ok()).toBe(true);
    expect(servicesResponse.ok()).toBe(true);

    const [barber] = await barbersResponse.json();
    const [service] = await servicesResponse.json();
    const startTime = futureThursdayIso(9, 11, 30);
    const createResponse = await request.post("/api/appointments", {
      data: {
        barberId: barber.id,
        serviceId: service.id,
        startTime,
        customerName: "QA Blacklist Futuro",
        customerPhone: "+351912695740",
        customerEmail: "qa-blacklist-futuro@example.com",
      },
    });
    expect(createResponse.ok(), await createResponse.text()).toBe(true);

    const blockResponse = await request.post("/api/admin/blacklist", {
      data: {
        phone: "912695740",
        email: "qa-blacklist-futuro@example.com",
        reason: "Teste com marcacao futura",
      },
    });
    expect(blockResponse.status()).toBe(409);
    const blockBody = await blockResponse.json();
    expect(blockBody.code).toBe("CUSTOMER_HAS_FUTURE_APPOINTMENTS");
    expect(blockBody.futureAppointments).toHaveLength(1);
  });

  test("keeps future appointments when blocking customer without cancelling", async ({ request }) => {
    await loginAdminRequest(request);
    const [barbersResponse, servicesResponse] = await Promise.all([
      request.get("/api/barbers"),
      request.get("/api/services"),
    ]);
    expect(barbersResponse.ok()).toBe(true);
    expect(servicesResponse.ok()).toBe(true);

    const [barber] = await barbersResponse.json();
    const [service] = await servicesResponse.json();
    const startTime = futureThursdayIso(10, 16, 30);
    const createResponse = await request.post("/api/appointments", {
      data: {
        barberId: barber.id,
        serviceId: service.id,
        startTime,
        customerName: "QA Blacklist Manter",
        customerPhone: "+351912695741",
        customerEmail: "qa-blacklist-manter@example.com",
      },
    });
    expect(createResponse.ok(), await createResponse.text()).toBe(true);
    const appointment = await createResponse.json();

    const blockResponse = await request.post("/api/admin/blacklist", {
      data: {
        phone: "912695741",
        email: "qa-blacklist-manter@example.com",
        reason: "Teste manter marcacao futura",
        cancelFutureAppointments: false,
      },
    });
    expect(blockResponse.ok(), await blockResponse.text()).toBe(true);
    const blockBody = await blockResponse.json();
    expect(blockBody.cancelledAppointments).toHaveLength(0);

    const appointmentsResponse = await request.get(`/api/appointments?date=${dateKeyFromIso(startTime)}`);
    expect(appointmentsResponse.ok()).toBe(true);
    const appointments = await appointmentsResponse.json();
    expect(appointments.find((item: any) => item.id === appointment.id)?.status).toBe("booked");
  });

  test("cancels future appointments when blocking customer with cancellation", async ({ request }) => {
    await loginAdminRequest(request);
    const [barbersResponse, servicesResponse] = await Promise.all([
      request.get("/api/barbers"),
      request.get("/api/services"),
    ]);
    expect(barbersResponse.ok()).toBe(true);
    expect(servicesResponse.ok()).toBe(true);

    const [barber] = await barbersResponse.json();
    const [service] = await servicesResponse.json();
    const startTime = futureThursdayIso(11, 14, 30);
    const createResponse = await request.post("/api/appointments", {
      data: {
        barberId: barber.id,
        serviceId: service.id,
        startTime,
        customerName: "QA Blacklist Cancelar",
        customerPhone: "+351912695752",
        customerEmail: "qa-blacklist-cancelar@example.com",
      },
    });
    expect(createResponse.ok(), await createResponse.text()).toBe(true);
    const appointment = await createResponse.json();

    const blockResponse = await request.post("/api/admin/blacklist", {
      data: {
        phone: "912695752",
        email: "qa-blacklist-cancelar@example.com",
        reason: "Teste cancelar marcacao futura",
        cancelFutureAppointments: true,
      },
    });
    expect(blockResponse.ok(), await blockResponse.text()).toBe(true);
    const blockBody = await blockResponse.json();
    expect(blockBody.cancelledAppointments).toHaveLength(1);

    const appointmentsResponse = await request.get(`/api/appointments?date=${dateKeyFromIso(startTime)}`);
    expect(appointmentsResponse.ok()).toBe(true);
    const appointments = await appointmentsResponse.json();
    expect(appointments.find((item: any) => item.id === appointment.id)?.status).toBe("cancelled");
  });

  test("supports the full public booking reschedule and cancellation lifecycle", async ({ request }) => {
    const [barbersResponse, servicesResponse] = await Promise.all([
      request.get("/api/barbers"),
      request.get("/api/services"),
    ]);
    expect(barbersResponse.ok()).toBe(true);
    expect(servicesResponse.ok()).toBe(true);

    const [barber] = await barbersResponse.json();
    const [service] = await servicesResponse.json();
    const uniqueWeeksAhead = 18 + (Math.floor(Date.now() / 1000) % 10);
    const originalStart = futureThursdayIso(uniqueWeeksAhead, 10, 0);
    const rescheduledStart = futureWeekdayIso(1, uniqueWeeksAhead, 11, 0);

    const createResponse = await request.post("/api/appointments", {
      data: {
        barberId: barber.id,
        serviceId: service.id,
        startTime: originalStart,
        customerName: "Fluxo Completo QA",
        customerPhone: "912695753",
        customerEmail: "fluxo-completo@example.com",
      },
    });
    expect(createResponse.ok(), await createResponse.text()).toBe(true);
    const appointment = await createResponse.json();
    expect(appointment.cancelToken).toBeTruthy();

    const tokenDetailsResponse = await request.get(`/api/appointments/token/${appointment.cancelToken}`);
    expect(tokenDetailsResponse.ok(), await tokenDetailsResponse.text()).toBe(true);
    expect((await tokenDetailsResponse.json()).status).toBe("booked");

    const duplicateResponse = await request.post("/api/appointments", {
      data: {
        barberId: barber.id,
        serviceId: service.id,
        startTime: originalStart,
        customerName: "Duplicado QA",
        customerPhone: "912695754",
        customerEmail: null,
      },
    });
    expect(duplicateResponse.status()).toBe(409);

    const rescheduleResponse = await request.post(`/api/appointments/reschedule/${appointment.cancelToken}`, {
      data: { startTime: rescheduledStart },
    });
    expect(rescheduleResponse.ok(), await rescheduleResponse.text()).toBe(true);
    expect(new Date((await rescheduleResponse.json()).startTime).getTime()).toBe(new Date(rescheduledStart).getTime());

    const oldDateAppointmentsResponse = await request.get(
      `/api/appointments/public?barberId=${barber.id}&date=${dateKeyFromIso(originalStart)}`,
    );
    expect(oldDateAppointmentsResponse.ok()).toBe(true);
    expect((await oldDateAppointmentsResponse.json()).some((item: any) => item.id === appointment.id)).toBe(false);

    const newDateAppointmentsResponse = await request.get(
      `/api/appointments/public?barberId=${barber.id}&date=${dateKeyFromIso(rescheduledStart)}`,
    );
    expect(newDateAppointmentsResponse.ok()).toBe(true);
    expect((await newDateAppointmentsResponse.json()).some((item: any) => item.id === appointment.id)).toBe(true);

    const invalidRescheduleResponse = await request.post(`/api/appointments/reschedule/${appointment.cancelToken}`, {
      data: { startTime: "not-a-date" },
    });
    expect(invalidRescheduleResponse.status()).toBe(400);

    const outsideScheduleResponse = await request.post(`/api/appointments/reschedule/${appointment.cancelToken}`, {
      data: { startTime: futureWeekdayIso(1, uniqueWeeksAhead, 6, 0) },
    });
    expect(outsideScheduleResponse.status()).toBe(400);

    const cancelResponse = await request.post(`/api/appointments/cancel/${appointment.cancelToken}`);
    expect(cancelResponse.ok(), await cancelResponse.text()).toBe(true);
    expect(["cancelled", "late_cancelled"]).toContain((await cancelResponse.json()).status);

    const repeatedCancelResponse = await request.post(`/api/appointments/cancel/${appointment.cancelToken}`);
    expect(repeatedCancelResponse.ok(), await repeatedCancelResponse.text()).toBe(true);
    expect((await repeatedCancelResponse.json()).alreadyCancelled).toBe(true);

    const cancelledRescheduleResponse = await request.post(`/api/appointments/reschedule/${appointment.cancelToken}`, {
      data: { startTime: futureWeekdayIso(1, uniqueWeeksAhead, 13, 0) },
    });
    expect(cancelledRescheduleResponse.status()).toBe(409);

    const publicAfterCancelResponse = await request.get(
      `/api/appointments/public?barberId=${barber.id}&date=${dateKeyFromIso(rescheduledStart)}`,
    );
    expect(publicAfterCancelResponse.ok()).toBe(true);
    expect((await publicAfterCancelResponse.json()).some((item: any) => item.id === appointment.id)).toBe(false);
  });

  test("assigns no-preference bookings to the least busy available barber", async ({ request }) => {
    const [barbersResponse, servicesResponse] = await Promise.all([
      request.get("/api/barbers"),
      request.get("/api/services"),
    ]);
    expect(barbersResponse.ok()).toBe(true);
    expect(servicesResponse.ok()).toBe(true);

    const barbers = await barbersResponse.json();
    const [service] = await servicesResponse.json();
    expect(barbers.length).toBeGreaterThanOrEqual(2);
    expect(service).toBeTruthy();

    const busyBarber = barbers[0];
    const lessBusyBarber = barbers[1];
    const uniqueWeeksAhead = 16 + (Math.floor(Date.now() / 1000) % 20);

    const existingBookingResponse = await request.post("/api/appointments", {
      data: {
        barberId: busyBarber.id,
        serviceId: service.id,
        startTime: futureThursdayIso(uniqueWeeksAhead, 10, 0),
        customerName: "Carga Existente QA",
        customerPhone: "912695735",
        customerEmail: null,
      },
    });
    expect(existingBookingResponse.ok(), await existingBookingResponse.text()).toBe(true);

    const noPreferenceResponse = await request.post("/api/appointments", {
      data: {
        barberId: 0,
        serviceId: service.id,
        startTime: futureThursdayIso(uniqueWeeksAhead, 15, 0),
        customerName: "Sem Preferencia QA",
        customerPhone: "912695736",
        customerEmail: null,
      },
    });
    expect(noPreferenceResponse.ok(), await noPreferenceResponse.text()).toBe(true);
    const noPreferenceBooking = await noPreferenceResponse.json();

    expect(noPreferenceBooking.barberId).toBe(lessBusyBarber.id);
  });

  test("explains the failed time when a recurring manual booking is outside the schedule", async ({ request }) => {
    await loginAdminRequest(request);

    const [barbersResponse, servicesResponse] = await Promise.all([
      request.get("/api/barbers"),
      request.get("/api/services"),
    ]);
    expect(barbersResponse.ok()).toBe(true);
    expect(servicesResponse.ok()).toBe(true);

    const [barber] = await barbersResponse.json();
    const [service] = await servicesResponse.json();
    const outsideScheduleStart = futureThursdayIso(52, 19, 30);
    const expectedLocalDateTime = new Intl.DateTimeFormat("pt-PT", {
      timeZone: "Europe/Lisbon",
      day: "2-digit",
      month: "2-digit",
      year: "numeric",
      hour: "2-digit",
      minute: "2-digit",
      hour12: false,
    }).format(new Date(outsideScheduleStart)).replace(",", "");

    const response = await request.post("/api/appointments/block", {
      data: {
        barberId: barber.id,
        serviceId: service.id,
        startTime: outsideScheduleStart,
        name: "Recorrente Fora Horario QA",
        phone: "912695737",
        isManualBooking: true,
        isRecurring: true,
        recurringWeeks: 1,
        recurringMonths: 1,
      },
    });

    expect(response.status()).toBe(400);
    const body = await response.json();
    expect(body.message).toContain(expectedLocalDateTime);
    expect(body.message).toContain("60 min");
  });

  test("keeps every annual recurring manual booking at 14:00 through both Lisbon daylight saving changes", async ({ request }) => {
    await loginAdminRequest(request);

    const servicesResponse = await request.get("/api/services");
    expect(servicesResponse.ok()).toBe(true);

    const [service] = await servicesResponse.json();
    const createBarberResponse = await request.post("/api/barbers", {
      data: {
        name: `Recorrente DST ${Date.now()}`,
        specialty: "Teste isolado de recorrência anual",
        color: "#0EA5E9",
        isVisible: true,
        serviceIds: [service.id],
      },
    });
    expect(createBarberResponse.ok(), await createBarberResponse.text()).toBe(true);
    const barber = await createBarberResponse.json();

    const customerName = "Recorrente Anual Hora Lisboa QA";
    const now = new Date();
    const targetYear = now.getUTCFullYear() + 1;
    const seriesStart = new Date(Date.UTC(targetYear, 8, 24, 13));
    seriesStart.setUTCDate(seriesStart.getUTCDate() + (4 - seriesStart.getUTCDay() + 7) % 7);
    let createdSeries: any[] = [];

    try {
      const response = await request.post("/api/appointments/block", {
        data: {
          barberId: barber.id,
          serviceId: service.id,
          // 14:00 in Lisbon while WEST (UTC+1).
          startTime: seriesStart.toISOString(),
          name: customerName,
          phone: "912695738",
          isManualBooking: true,
          isRecurring: true,
          recurringWeeks: 1,
          recurringMonths: 12,
        },
      });

      expect(response.status(), await response.text()).toBe(201);

      const appointmentsResponse = await request.get(`/api/appointments?barberId=${barber.id}`);
      expect(appointmentsResponse.ok()).toBe(true);
      createdSeries = (await appointmentsResponse.json()).filter((appointment: any) =>
        appointment.customerName === customerName,
      );

      expect(createdSeries).toHaveLength(51);

      const localDateTimes = createdSeries.map((appointment: any) => {
        const parts = lisbonDateTimeParts(appointment.startTime);
        return `${parts.year}-${parts.month}-${parts.day} ${parts.hour}:${parts.minute}`;
      });

      expect(localDateTimes.every((dateTime: string) => dateTime.endsWith(" 14:00"))).toBe(true);
      expect(localDateTimes.some((dateTime: string) => dateTime.startsWith(`${targetYear}-11-`))).toBe(true);
      expect(localDateTimes.some((dateTime: string) => dateTime.startsWith(`${targetYear + 1}-04-`))).toBe(true);
      const offsets = createdSeries.map((appointment: any) => new Date(appointment.startTime).getUTCHours());
      expect(offsets[0]).toBe(13);
      expect(offsets.filter((offset: number, index: number) => index > 0 && offset !== offsets[index - 1])).toEqual([14, 13]);

      const utcHours = [...new Set(createdSeries.map((appointment: any) =>
        new Date(appointment.startTime).getUTCHours(),
      ))].sort();
      expect(utcHours).toEqual([13, 14]);
      expect(createdSeries.every((appointment: any) =>
        formatAppointmentForEmail(new Date(appointment.startTime)).time === "14:00h"
      )).toBe(true);
    } finally {
      if (createdSeries.length === 0) {
        const appointmentsResponse = await request.get(`/api/appointments?barberId=${barber.id}`);
        if (appointmentsResponse.ok()) {
          createdSeries = (await appointmentsResponse.json()).filter((appointment: any) =>
            appointment.customerName === customerName,
          );
        }
      }

      await Promise.all(createdSeries.map((appointment: any) =>
        request.patch(`/api/appointments/${appointment.id}/status`, { data: { status: "cancelled" } }),
      ));
      await request.patch(`/api/barbers/${barber.id}`, { data: { isVisible: false } });
    }
  });

  test("keeps after-midnight exceptions on the correct Lisbon calendar day", async ({ request }) => {
    await loginAdminRequest(request);
    const [barbersResponse, servicesResponse] = await Promise.all([
      request.get("/api/barbers?includeHidden=true"),
      request.get("/api/services?includeHidden=true"),
    ]);
    const [barber] = await barbersResponse.json();
    const [service] = await servicesResponse.json();
    const suffix = Date.now();
    const startTime = futureThursdayIso(58 + (suffix % 10), 0, 30);
    const localParts = lisbonDateTimeParts(startTime);
    const shopDate = `${localParts.year}-${localParts.month}-${localParts.day}`;
    const customerName = `Meia-noite Lisboa ${suffix}`;
    let appointmentId: number | undefined;

    try {
      const createResponse = await request.post("/api/appointments/block", {
        data: {
          barberId: barber.id,
          serviceId: service.id,
          startTime,
          name: customerName,
          phone: "+351912695734",
          isManualBooking: true,
          allowOutsideHours: true,
        },
      });
      expect(createResponse.status(), await createResponse.text()).toBe(201);

      const correctDayResponse = await request.get(
        `/api/appointments?barberId=${barber.id}&date=${shopDate}`,
      );
      expect(correctDayResponse.ok()).toBe(true);
      const correctDayAppointments = await correctDayResponse.json();
      const appointment = correctDayAppointments.find((item: any) => item.customerName === customerName);
      expect(appointment).toBeTruthy();
      appointmentId = appointment.id;

      const previousShopDate = new Date(Date.UTC(
        Number(localParts.year),
        Number(localParts.month) - 1,
        Number(localParts.day) - 1,
      )).toISOString().slice(0, 10);
      const previousDayResponse = await request.get(
        `/api/appointments?barberId=${barber.id}&date=${previousShopDate}`,
      );
      expect((await previousDayResponse.json()).some((item: any) => item.customerName === customerName)).toBe(false);

      const dashboardResponse = await request.get(
        `/api/admin/dashboard?startDate=${shopDate}&endDate=${shopDate}&barberId=${barber.id}`,
      );
      expect(dashboardResponse.ok(), await dashboardResponse.text()).toBe(true);
      const dashboard = await dashboardResponse.json();
      const dashboardDay = dashboard.daily.find((day: any) => day.date === shopDate);
      expect(dashboardDay).toBeTruthy();
      expect(dashboardDay.appointments).toBeGreaterThanOrEqual(1);
      expect(dashboard.summary.busiestHour).toBe("00:00");

      const exportResponse = await request.get(
        `/api/admin/export?startDate=${shopDate}&endDate=${shopDate}&barberId=${barber.id}`,
      );
      expect(exportResponse.ok(), await exportResponse.text()).toBe(true);
      const workbook = new ExcelJS.Workbook();
      await workbook.xlsx.load(await exportResponse.body());
      const detailSheet = workbook.getWorksheet("Detalhe dos Movimentos");
      expect(detailSheet).toBeTruthy();
      const detailHeaderRow = getHeaderRow(detailSheet!, "Data do serviço");
      const headers = detailHeaderRow.values as unknown[];
      const appointmentIdColumn = headers.indexOf("ID da marcação");
      const dateColumn = headers.indexOf("Data do serviço");
      let detailRow: ExcelJS.Row | undefined;
      detailSheet!.eachRow((row, rowNumber) => {
        if (rowNumber > detailHeaderRow.number && row.getCell(appointmentIdColumn).value === appointmentId) detailRow = row;
      });
      expect(detailRow).toBeTruthy();
      const exportedDate = detailRow!.getCell(dateColumn).value;
      expect(exportedDate).toBeInstanceOf(Date);
      expect((exportedDate as Date).toISOString().slice(0, 10)).toBe(shopDate);
      expect((exportedDate as Date).toISOString().slice(11, 16)).toBe("00:30");
    } finally {
      if (appointmentId) {
        await request.patch(`/api/appointments/${appointmentId}/status`, { data: { status: "cancelled" } });
      }
    }
  });

  test("allows only one concurrent booking for the same barber and slot", async ({ request }) => {
    const [barbersResponse, servicesResponse] = await Promise.all([
      request.get("/api/barbers"),
      request.get("/api/services"),
    ]);
    expect(barbersResponse.ok()).toBe(true);
    expect(servicesResponse.ok()).toBe(true);

    const [barber] = await barbersResponse.json();
    const [service] = await servicesResponse.json();
    const uniqueWeeksAhead = 12 + (Math.floor(Date.now() / 1000) % 20);
    const startTime = futureThursdayIso(uniqueWeeksAhead, 15, 0);

    const bookingPayload = {
      barberId: barber.id,
      serviceId: service.id,
      startTime,
      customerEmail: null,
    };

    const responses = await Promise.all([
      request.post("/api/appointments", {
        data: {
          ...bookingPayload,
          customerName: "Concorrente A",
          customerPhone: "912695731",
        },
      }),
      request.post("/api/appointments", {
        data: {
          ...bookingPayload,
          customerName: "Concorrente B",
          customerPhone: "912695732",
        },
      }),
    ]);

    const statuses = responses.map((response) => response.status()).sort();
    expect(statuses).toEqual([201, 409]);

    await loginAdminRequest(request);
    const dateKey = dateKeyFromIso(startTime);
    const appointmentsResponse = await request.get(`/api/appointments?barberId=${barber.id}&date=${dateKey}`);
    expect(appointmentsResponse.ok(), await appointmentsResponse.text()).toBe(true);
    const matchingAppointments = (await appointmentsResponse.json()).filter((appointment: any) =>
      appointment.startTime === startTime
      && appointment.status === "booked"
      && ["Concorrente A", "Concorrente B"].includes(appointment.customerName),
    );
    expect(matchingAppointments).toHaveLength(1);
  });

  test("allows only one of five simultaneous final confirmations for the same slot", async ({ request }) => {
    const [barbersResponse, servicesResponse] = await Promise.all([
      request.get("/api/barbers"),
      request.get("/api/services"),
    ]);
    expect(barbersResponse.ok()).toBe(true);
    expect(servicesResponse.ok()).toBe(true);

    const { barber, service } = getCompatibleBarberAndService(
      await barbersResponse.json(),
      await servicesResponse.json(),
    );
    const uniqueWeeksAhead = 160 + (Date.now() % 20);
    const startTime = futureThursdayIso(uniqueWeeksAhead, 16, 0);
    const dateKey = dateKeyFromIso(startTime);

    const responses = await Promise.all(
      Array.from({ length: 5 }, (_, index) =>
        request.post("/api/appointments", {
          data: {
            barberId: barber.id,
            serviceId: service.id,
            startTime,
            customerEmail: null,
            customerName: `Concorrente Final ${index + 1}`,
            customerPhone: `91269610${index}`,
          },
        }),
      ),
    );

    const statuses = responses.map((response) => response.status()).sort();
    expect(statuses).toEqual([201, 409, 409, 409, 409]);

    await loginAdminRequest(request);
    const appointmentsResponse = await request.get(`/api/appointments?barberId=${barber.id}&date=${dateKey}`);
    expect(appointmentsResponse.ok(), await appointmentsResponse.text()).toBe(true);
    const appointments = await appointmentsResponse.json();
    const matchingAppointments = appointments.filter((appointment: any) =>
      appointment.startTime === startTime &&
      appointment.status === "booked" &&
      String(appointment.customerName).startsWith("Concorrente Final"),
    );
    expect(matchingAppointments).toHaveLength(1);
  });

  test("does not leave a partial recurring series when concurrent series overlap", async ({ request }) => {
    await loginAdminRequest(request);
    const [barbersResponse, servicesResponse] = await Promise.all([
      request.get("/api/barbers?includeHidden=true"),
      request.get("/api/services?includeHidden=true"),
    ]);
    expect(barbersResponse.ok()).toBe(true);
    expect(servicesResponse.ok()).toBe(true);

    const { barber, service } = getCompatibleBarberAndService(
      await barbersResponse.json(),
      await servicesResponse.json(),
    );
    const suffix = Date.now();
    const firstStart = futureThursdayIso(60 + (suffix % 10), 17, 0);
    const secondStartDate = new Date(firstStart);
    secondStartDate.setDate(secondStartDate.getDate() + 7);
    const customerNames = [`Série concorrente A ${suffix}`, `Série concorrente B ${suffix}`];

    const recurringPayload = {
      barberId: barber.id,
      serviceId: service.id,
      phone: "+351912695733",
      isManualBooking: true,
      isRecurring: true,
      recurringWeeks: 1,
      recurringMonths: 1,
    };

    const responses = await Promise.all([
      request.post("/api/appointments/block", {
        data: { ...recurringPayload, startTime: firstStart, name: customerNames[0] },
      }),
      request.post("/api/appointments/block", {
        data: { ...recurringPayload, startTime: secondStartDate.toISOString(), name: customerNames[1] },
      }),
    ]);

    const statuses = responses.map((response) => response.status()).sort();
    expect(statuses[0]).toBe(201);
    expect([400, 409]).toContain(statuses[1]);

    const appointmentsResponse = await request.get(`/api/appointments?barberId=${barber.id}`);
    expect(appointmentsResponse.ok()).toBe(true);
    const appointments = await appointmentsResponse.json();
    const createdSeries = appointments.filter((appointment: any) =>
      customerNames.includes(appointment.customerName),
    );
    const seriesCounts = customerNames
      .map((name) => createdSeries.filter((appointment: any) => appointment.customerName === name).length)
      .sort((left, right) => left - right);

    expect(seriesCounts).toEqual([0, 4]);

    await Promise.all(createdSeries.map((appointment: any) =>
      request.patch(`/api/appointments/${appointment.id}/status`, { data: { status: "cancelled" } }),
    ));
  });

  test("rejects a conflicting multi-slot block without saving the free slots", async ({ request }) => {
    await loginAdminRequest(request);
    const [barbersResponse, servicesResponse] = await Promise.all([
      request.get("/api/barbers?includeHidden=true"),
      request.get("/api/services?includeHidden=true"),
    ]);
    const [barber] = await barbersResponse.json();
    const [service] = await servicesResponse.json();
    const weeksAhead = 100 + (Date.now() % 10);
    const freeBefore = futureThursdayIso(weeksAhead, 14, 0);
    const occupiedStart = futureThursdayIso(weeksAhead, 16, 0);
    const freeAfter = futureThursdayIso(weeksAhead, 18, 0);
    const batchName = `Lote atómico QA ${Date.now()}`;
    let occupiedAppointmentId: number | undefined;

    try {
      const occupiedResponse = await request.post("/api/appointments/block", {
        data: {
          barberId: barber.id,
          serviceId: service.id,
          startTime: occupiedStart,
          name: "Conflito de lote QA",
          phone: "+351912695735",
          isManualBooking: true,
        },
      });
      expect(occupiedResponse.status(), await occupiedResponse.text()).toBe(201);

      const dateParts = lisbonDateTimeParts(occupiedStart);
      const dateKey = `${dateParts.year}-${dateParts.month}-${dateParts.day}`;
      const occupiedListResponse = await request.get(`/api/appointments?barberId=${barber.id}&date=${dateKey}`);
      const occupiedAppointment = (await occupiedListResponse.json()).find((item: any) =>
        item.customerName === "Conflito de lote QA",
      );
      occupiedAppointmentId = occupiedAppointment?.id;
      expect(occupiedAppointmentId).toBeTruthy();

      const batchResponse = await request.post("/api/appointments/block", {
        data: {
          barberId: barber.id,
          serviceId: service.id,
          startTime: freeBefore,
          startTimes: [freeBefore, occupiedStart, freeAfter],
          name: batchName,
          phone: "+351912695736",
          isManualBooking: true,
        },
      });
      expect(batchResponse.status(), await batchResponse.text()).toBe(400);

      const afterResponse = await request.get(`/api/appointments?barberId=${barber.id}&date=${dateKey}`);
      const afterAppointments = await afterResponse.json();
      expect(afterAppointments.filter((item: any) => item.customerName === batchName)).toHaveLength(0);
    } finally {
      if (occupiedAppointmentId) {
        await request.patch(`/api/appointments/${occupiedAppointmentId}/status`, { data: { status: "cancelled" } });
      }
    }
  });

  test("rejects an absence that overlaps an existing customer appointment", async ({ request }) => {
    await loginAdminRequest(request);
    const [barbersResponse, servicesResponse] = await Promise.all([
      request.get("/api/barbers?includeHidden=true"),
      request.get("/api/services?includeHidden=true"),
    ]);
    expect(barbersResponse.ok(), await barbersResponse.text()).toBe(true);
    expect(servicesResponse.ok(), await servicesResponse.text()).toBe(true);
    const { barber, service } = getCompatibleBarberAndService(
      await barbersResponse.json(),
      await servicesResponse.json(),
    );
    const weeksAhead = 150 + (Date.now() % 20);
    const startTime = futureThursdayIso(weeksAhead, 16, 0);
    const dateKey = dateKeyFromIso(startTime);
    const customerName = `Cliente Ausencia Conflito QA ${Date.now()}`;
    let appointmentId: number | undefined;

    try {
      const bookingResponse = await request.post("/api/appointments/block", {
        data: {
          barberId: barber.id,
          serviceId: service.id,
          startTime,
          name: customerName,
          phone: "+351912695737",
          isManualBooking: true,
        },
      });
      expect(bookingResponse.status(), await bookingResponse.text()).toBe(201);

      const appointmentsResponse = await request.get(`/api/appointments?barberId=${barber.id}&date=${dateKey}`);
      expect(appointmentsResponse.ok(), await appointmentsResponse.text()).toBe(true);
      const dayAppointments = await appointmentsResponse.json();
      const createdAppointment = dayAppointments.find((appointment: any) =>
        appointment.customerName === customerName,
      );
      appointmentId = createdAppointment?.id;
      expect(appointmentId).toBeTruthy();

      const absenceResponse = await request.post("/api/appointments/block", {
        data: {
          barberId: barber.id,
          serviceId: null,
          startTime,
          startTimes: [startTime],
          name: "AUSENCIA QA",
          phone: "900000000",
          isManualBooking: false,
        },
      });
      expect(absenceResponse.status(), await absenceResponse.text()).toBe(409);
      const absenceBody = await absenceResponse.json();
      expect(absenceBody.code).toBe("ABSENCE_HAS_EXISTING_APPOINTMENTS");
      expect(absenceBody.message).toMatch(/reatribua|cancele/i);
      expect(absenceBody.affectedAppointments).toEqual(expect.arrayContaining([
        expect.objectContaining({ id: appointmentId, customerName }),
      ]));

      const afterResponse = await request.get(`/api/appointments?barberId=${barber.id}&date=${dateKey}`);
      expect(afterResponse.ok(), await afterResponse.text()).toBe(true);
      const afterAppointments = await afterResponse.json();
      expect(afterAppointments.some((appointment: any) => appointment.customerName === "AUSENCIA QA")).toBe(false);
    } finally {
      if (appointmentId) {
        await request.patch(`/api/appointments/${appointmentId}/status`, { data: { status: "cancelled" } });
      }
    }
  });

  test("rejects public bookings and reschedules in the past", async ({ request }) => {
    const [barbersResponse, servicesResponse] = await Promise.all([
      request.get("/api/barbers"),
      request.get("/api/services"),
    ]);
    const [barber] = await barbersResponse.json();
    const [service] = await servicesResponse.json();
    const bookedStart = futureThursdayIso(39, 10, 0);

    const createResponse = await request.post("/api/appointments", {
      data: {
        barberId: barber.id,
        serviceId: service.id,
        startTime: bookedStart,
        customerName: "Passado QA",
        customerPhone: "912695761",
        customerEmail: null,
      },
    });
    expect(createResponse.status(), await createResponse.text()).toBe(201);
    const appointment = await createResponse.json();

    const pastThursday = futureThursdayIso(-3, 10, 0);
    const pastCreateResponse = await request.post("/api/appointments", {
      data: {
        barberId: barber.id,
        serviceId: service.id,
        startTime: pastThursday,
        customerName: "Passado Direto QA",
        customerPhone: "912695762",
        customerEmail: null,
      },
    });
    expect(pastCreateResponse.status()).toBe(400);
    expect((await pastCreateResponse.json()).message).toContain("futura");

    const pastRescheduleResponse = await request.post(`/api/appointments/reschedule/${appointment.cancelToken}`, {
      data: { startTime: pastThursday },
    });
    expect(pastRescheduleResponse.status()).toBe(400);
    expect((await pastRescheduleResponse.json()).message).toContain("futura");
  });

  test("uses different free barbers for simultaneous no-preference bookings", async ({ request }) => {
    const [barbersResponse, servicesResponse] = await Promise.all([
      request.get("/api/barbers"),
      request.get("/api/services"),
    ]);
    const barbers = (await barbersResponse.json()).filter((barber: any) => barber.isVisible !== false);
    const services = await servicesResponse.json();
    const service = services.find((item: any) =>
      barbers.filter((barber: any) =>
        !Array.isArray(barber.serviceIds) || barber.serviceIds.length === 0 || barber.serviceIds.includes(item.id),
      ).length >= 2,
    );
    expect(service).toBeTruthy();
    const startTime = futureThursdayIso(40, 15, 0);

    const responses = await Promise.all([
      request.post("/api/appointments", {
        data: {
          barberId: 0,
          serviceId: service.id,
          startTime,
          customerName: "Sem Preferência A",
          customerPhone: "912695763",
          customerEmail: null,
        },
      }),
      request.post("/api/appointments", {
        data: {
          barberId: 0,
          serviceId: service.id,
          startTime,
          customerName: "Sem Preferência B",
          customerPhone: "912695764",
          customerEmail: null,
        },
      }),
    ]);

    expect(responses.map((response) => response.status()).sort()).toEqual([201, 201]);
    const created = await Promise.all(responses.map((response) => response.json()));
    expect(new Set(created.map((appointment) => appointment.barberId)).size).toBe(2);
  });

  test("keeps blacklist additions idempotent even with normalized and concurrent duplicates", async ({ request }) => {
    await loginAdminRequest(request);
    const phone = "912695765";
    const email = "blacklist-duplicate@example.com";
    const payload = {
      phone,
      email,
      reason: "Teste de duplicado",
      cancelFutureAppointments: false,
    };

    const [firstResponse, concurrentResponse] = await Promise.all([
      request.post("/api/admin/blacklist", { data: payload }),
      request.post("/api/admin/blacklist", {
        data: { ...payload, phone: "+351 912 695 765", email: " BLACKLIST-DUPLICATE@EXAMPLE.COM " },
      }),
    ]);
    expect([firstResponse.status(), concurrentResponse.status()].sort()).toEqual([200, 201]);
    const bodies = await Promise.all([firstResponse.json(), concurrentResponse.json()]);
    expect(bodies.filter((body) => body.alreadyBlacklisted === true)).toHaveLength(1);

    const repeatedResponse = await request.post("/api/admin/blacklist", {
      data: { ...payload, email: "Blacklist-Duplicate@Example.com" },
    });
    expect(repeatedResponse.status()).toBe(200);
    expect((await repeatedResponse.json()).alreadyBlacklisted).toBe(true);

    const listResponse = await request.get("/api/admin/blacklist");
    const entries = (await listResponse.json()).filter((entry: any) =>
      entry.phone === phone || entry.email?.toLowerCase() === email,
    );
    expect(entries).toHaveLength(1);

    const blockedByEmailResponse = await request.post("/api/appointments", {
      data: {
        barberId: 1,
        serviceId: 1,
        startTime: futureThursdayIso(41, 16, 0),
        customerName: "Email Bloqueado QA",
        customerPhone: "912695766",
        customerEmail: "BLACKLIST-DUPLICATE@EXAMPLE.COM",
      },
    });
    expect(blockedByEmailResponse.status()).toBe(403);

    const deleteResponse = await request.delete(`/api/admin/blacklist/${entries[0].id}`);
    expect(deleteResponse.ok()).toBe(true);
    const repeatedDeleteResponse = await request.delete(`/api/admin/blacklist/${entries[0].id}`);
    expect(repeatedDeleteResponse.status()).toBe(404);
  });

  test("rejects partial overlaps but permits an appointment exactly at the previous end", async ({ request }) => {
    const [barbersResponse, servicesResponse] = await Promise.all([
      request.get("/api/barbers"),
      request.get("/api/services"),
    ]);
    const [barber] = await barbersResponse.json();
    const services = await servicesResponse.json();
    const service = services.find((item: any) =>
      !Array.isArray(barber.serviceIds) || barber.serviceIds.length === 0 || barber.serviceIds.includes(item.id),
    );
    const originalStart = futureThursdayIso(42, 10, 0);
    const originalEnd = new Date(new Date(originalStart).getTime() + service.duration * 60_000).toISOString();
    const partialStart = new Date(new Date(originalStart).getTime() + 30 * 60_000).toISOString();

    const originalResponse = await request.post("/api/appointments", {
      data: {
        barberId: barber.id,
        serviceId: service.id,
        startTime: originalStart,
        customerName: "Limite Original QA",
        customerPhone: "912695767",
        customerEmail: null,
      },
    });
    expect(originalResponse.status(), await originalResponse.text()).toBe(201);

    const overlapResponse = await request.post("/api/appointments", {
      data: {
        barberId: barber.id,
        serviceId: service.id,
        startTime: partialStart,
        customerName: "Sobreposição Parcial QA",
        customerPhone: "912695768",
        customerEmail: null,
      },
    });
    expect(overlapResponse.status()).toBe(409);

    const adjacentResponse = await request.post("/api/appointments", {
      data: {
        barberId: barber.id,
        serviceId: service.id,
        startTime: originalEnd,
        customerName: "Limite Adjacente QA",
        customerPhone: "912695769",
        customerEmail: null,
      },
    });
    expect(adjacentResponse.status(), await adjacentResponse.text()).toBe(201);
  });

  test("rejects malformed manual bookings without returning 500 or storing broken data", async ({ request }) => {
    await loginAdminRequest(request);
    const [barbersResponse, servicesResponse] = await Promise.all([
      request.get("/api/barbers?includeHidden=true"),
      request.get("/api/services?includeHidden=true"),
    ]);
    const [barber] = await barbersResponse.json();
    const [service] = await servicesResponse.json();
    const validStart = futureThursdayIso(43, 16, 0);
    const basePayload = {
      barberId: barber.id,
      serviceId: service.id,
      startTime: validStart,
      name: "Manual Inválida QA",
      phone: "912695771",
      isManualBooking: true,
      allowOutsideHours: false,
    };

    const cases = [
      { payload: { ...basePayload, startTime: "not-a-date" }, message: /data|hora/i },
      { payload: { ...basePayload, startTime: null, serviceId: null, isManualBooking: false }, message: /data|hora/i },
      { payload: { ...basePayload, serviceId: service.id, isManualBooking: false }, message: /ausência|serviço/i },
      { payload: { ...basePayload, phone: "123" }, message: /telemóvel/i },
      { payload: { ...basePayload, name: "N".repeat(81) }, message: /nome/i },
      { payload: { ...basePayload, barberId: 999999, serviceId: null, isManualBooking: false }, message: /barbeiro/i },
      { payload: { ...basePayload, allowOutsideHours: "false" }, message: /inválid/i },
      {
        payload: {
          ...basePayload,
          isRecurring: true,
          recurringWeeks: 1,
          recurringMonths: 999999,
        },
        message: /repetição/i,
      },
    ];

    for (const testCase of cases) {
      const response = await request.post("/api/appointments/block", { data: testCase.payload });
      expect(response.status()).toBe(400);
      expect((await response.json()).message).toMatch(testCase.message);
    }

    const nullBodyResponse = await request.post("/api/appointments/block", {
      data: null,
    });
    expect(nullBodyResponse.status(), await nullBodyResponse.text()).toBe(400);

    const appointmentsResponse = await request.get(`/api/appointments?date=${dateKeyFromIso(validStart)}`);
    expect(appointmentsResponse.ok()).toBe(true);
    expect((await appointmentsResponse.json()).some((item: any) => item.customerName === basePayload.name)).toBe(false);
  });

  test("does not allow direct public bookings with hidden barbers or services", async ({ request }) => {
    await loginAdminRequest(request);
    const [barbersResponse, servicesResponse] = await Promise.all([
      request.get("/api/barbers?includeHidden=true"),
      request.get("/api/services?includeHidden=true"),
    ]);
    const [visibleBarber] = await barbersResponse.json();
    const visibleServices = await servicesResponse.json();
    const [visibleService] = visibleServices;

    const hiddenBarberResponse = await request.post("/api/barbers", {
      data: {
        name: "Barbeiro Oculto QA",
        specialty: "Não publicável",
        color: "#334455",
        isVisible: false,
        serviceIds: [visibleService.id],
      },
    });
    expect(hiddenBarberResponse.status(), await hiddenBarberResponse.text()).toBe(201);
    const hiddenBarber = await hiddenBarberResponse.json();

    const hiddenServiceResponse = await request.post("/api/services", {
      data: {
        name: "Serviço Oculto QA",
        description: "Não publicável",
        price: 1000,
        duration: 30,
        isVisible: false,
      },
    });
    expect(hiddenServiceResponse.status(), await hiddenServiceResponse.text()).toBe(201);
    const hiddenService = await hiddenServiceResponse.json();
    const defaultProfessional = await request.post("/api/barbers", { data: { name: "QA Default Services", specialty: "QA", color: "#334455", isVisible: false } });
    expect(defaultProfessional.status()).toBe(201);
    const assigned = (await defaultProfessional.json()).serviceIds;
    expect(assigned).toContain(visibleService.id);
    expect(assigned).not.toContain(hiddenService.id);

    const hiddenBarberBooking = await request.post("/api/appointments", {
      data: {
        barberId: hiddenBarber.id,
        serviceId: visibleService.id,
        startTime: futureThursdayIso(44, 15, 0),
        customerName: "Oculto Barbeiro QA",
        customerPhone: "912695772",
        customerEmail: null,
      },
    });
    expect(hiddenBarberBooking.status()).toBe(400);
    expect((await hiddenBarberBooking.json()).message).toMatch(/barbeiro.*indisponível/i);

    const hiddenServiceBooking = await request.post("/api/appointments", {
      data: {
        barberId: visibleBarber.id,
        serviceId: hiddenService.id,
        startTime: futureThursdayIso(44, 16, 0),
        customerName: "Oculto Serviço QA",
        customerPhone: "912695773",
        customerEmail: null,
      },
    });
    expect(hiddenServiceBooking.status()).toBe(400);
    expect((await hiddenServiceBooking.json()).message).toMatch(/serviço.*indisponível/i);

    const hiddenBarberManualBooking = await request.post("/api/appointments/block", {
      data: {
        barberId: hiddenBarber.id,
        serviceId: visibleService.id,
        startTime: futureThursdayIso(44, 17, 0),
        name: "Manual Barbeiro Oculto QA",
        phone: "+351912695774",
        isManualBooking: true,
      },
    });
    expect(hiddenBarberManualBooking.status(), await hiddenBarberManualBooking.text()).toBe(400);

    const hiddenServiceManualBooking = await request.post("/api/appointments/block", {
      data: {
        barberId: visibleBarber.id,
        serviceId: hiddenService.id,
        startTime: futureThursdayIso(44, 18, 0),
        name: "Manual Serviço Oculto QA",
        phone: "+351912695775",
        isManualBooking: true,
      },
    });
    expect(hiddenServiceManualBooking.status(), await hiddenServiceManualBooking.text()).toBe(400);
  });

  test("does not hide a barber while future appointments still depend on that column", async ({ request }) => {
    await loginAdminRequest(request);
    const servicesResponse = await request.get("/api/services");
    expect(servicesResponse.ok()).toBe(true);
    const [service] = await servicesResponse.json();
    const suffix = Date.now();
    const barberResponse = await request.post("/api/barbers", {
      data: {
        name: `Future Column ${suffix}`,
        specialty: "QA",
        color: "#06B6D4",
        isVisible: true,
        serviceIds: [service.id],
      },
    });
    expect(barberResponse.status(), await barberResponse.text()).toBe(201);
    const barber = await barberResponse.json();
    let appointmentId: number | undefined;

    try {
      const bookingResponse = await request.post("/api/appointments/block", {
        data: {
          barberId: barber.id,
          serviceId: service.id,
          startTime: futureThursdayIso(70 + (suffix % 10), 16, 0),
          name: `Future Column Client ${suffix}`,
          phone: "+351912695776",
          isManualBooking: true,
        },
      });
      expect(bookingResponse.status(), await bookingResponse.text()).toBe(201);

      const appointmentsResponse = await request.get(`/api/appointments?barberId=${barber.id}`);
      const appointment = (await appointmentsResponse.json()).find((item: any) =>
        item.customerName === `Future Column Client ${suffix}`,
      );
      expect(appointment).toBeTruthy();
      appointmentId = appointment.id;

      const hideResponse = await request.patch(`/api/barbers/${barber.id}`, {
        data: { isVisible: false },
      });
      expect(hideResponse.status(), await hideResponse.text()).toBe(409);
      expect((await hideResponse.json()).message).toMatch(/marcações futuras/i);

      const barberAfterResponse = await request.get(`/api/barbers/${barber.id}`);
      expect(barberAfterResponse.ok()).toBe(true);
      expect((await barberAfterResponse.json()).isVisible).toBe(true);
    } finally {
      if (appointmentId) {
        await request.patch(`/api/appointments/${appointmentId}/status`, { data: { status: "cancelled" } });
      }
      await request.delete(`/api/barbers/${barber.id}`);
    }
  });

  test("allows only one booking when a customer and the barber confirm the same slot simultaneously", async ({ request }) => {
    await loginAdminRequest(request);
    const [barbersResponse, servicesResponse] = await Promise.all([
      request.get("/api/barbers"),
      request.get("/api/services"),
    ]);
    const barber = (await barbersResponse.json()).find((item: any) => item.isVisible !== false);
    const services = await servicesResponse.json();
    const service = services.find((item: any) =>
      !Array.isArray(barber.serviceIds) || barber.serviceIds.length === 0 || barber.serviceIds.includes(item.id),
    );
    const startTime = futureThursdayIso(150 + (Date.now() % 10), 15, 30);
    const publicCustomerName = `Cliente Concorrente ${Date.now()}`;
    const manualCustomerName = `Manual Concorrente ${Date.now()}`;
    let createdAppointment: any;

    try {
      const [publicResponse, manualResponse] = await Promise.all([
        request.post("/api/appointments", {
          data: {
            barberId: barber.id,
            serviceId: service.id,
            startTime,
            customerName: publicCustomerName,
            customerPhone: "+351912695790",
            customerEmail: null,
          },
        }),
        request.post("/api/appointments/block", {
          data: {
            barberId: barber.id,
            serviceId: service.id,
            startTime,
            name: manualCustomerName,
            phone: "+351912695791",
            customerEmail: null,
            isManualBooking: true,
          },
        }),
      ]);

      const responseDiagnostics = {
        public: { status: publicResponse.status(), body: await publicResponse.text() },
        manual: { status: manualResponse.status(), body: await manualResponse.text() },
      };
      const statuses = [publicResponse.status(), manualResponse.status()];
      expect(statuses.filter((status) => status === 201), JSON.stringify(responseDiagnostics)).toHaveLength(1);
      expect(statuses.filter((status) => status === 400 || status === 409), JSON.stringify(responseDiagnostics)).toHaveLength(1);
      const rejectedResponse = publicResponse.status() === 201 ? responseDiagnostics.manual : responseDiagnostics.public;
      expect(rejectedResponse.body).toMatch(/horário.*(indisponível|reservado)/i);

      const dateKey = dateKeyFromIso(startTime);
      const appointmentsResponse = await request.get(`/api/appointments?barberId=${barber.id}&date=${dateKey}`);
      expect(appointmentsResponse.ok(), await appointmentsResponse.text()).toBe(true);
      const matchingAppointments = (await appointmentsResponse.json()).filter((appointment: any) =>
        appointment.startTime === startTime &&
        [publicCustomerName, manualCustomerName].includes(appointment.customerName),
      );
      expect(matchingAppointments).toHaveLength(1);
      createdAppointment = matchingAppointments[0];
    } finally {
      if (createdAppointment?.id) {
        await request.patch(`/api/appointments/${createdAppointment.id}/status`, {
          data: { status: "cancelled" },
        });
      }
    }
  });

  test("formats confirmation and cancellation email times in Lisbon in summer and winter", () => {
    const summer = formatAppointmentForEmail(new Date("2026-09-05T08:30:00.000Z"));
    const winter = formatAppointmentForEmail(new Date("2026-12-05T09:30:00.000Z"));

    expect(summer.time).toBe("09:30h");
    expect(summer.date).toContain("5 de setembro de 2026");
    expect(winter.time).toBe("09:30h");
    expect(winter.date).toContain("5 de dezembro de 2026");
  });

  test("validates service name, price and duration at the API boundary", async ({ request }) => {
    await loginAdminRequest(request);
    const invalidServices = [
      { name: "", description: "Sem nome", price: 1000, duration: 30, isVisible: true },
      { name: "Preço Negativo", description: "Inválido", price: -1, duration: 30, isVisible: true },
      { name: "Duração Zero", description: "Inválido", price: 1000, duration: 0, isVisible: true },
      { name: "Duração Absurda", description: "Inválido", price: 1000, duration: 100000, isVisible: true },
    ];

    for (const payload of invalidServices) {
      const response = await request.post("/api/services", { data: payload });
      expect(response.status()).toBe(400);
    }

    const servicesResponse = await request.get("/api/services?includeHidden=true");
    const [service] = await servicesResponse.json();
    const invalidUpdateResponse = await request.patch(`/api/services/${service.id}`, {
      data: { duration: -30 },
    });
    expect(invalidUpdateResponse.status()).toBe(400);
  });

  test("handles two simultaneous cancellations idempotently", async ({ request }) => {
    const [barbersResponse, servicesResponse] = await Promise.all([
      request.get("/api/barbers"),
      request.get("/api/services"),
    ]);
    const [barber] = await barbersResponse.json();
    const services = await servicesResponse.json();
    const service = services.find((item: any) =>
      !Array.isArray(barber.serviceIds) || barber.serviceIds.length === 0 || barber.serviceIds.includes(item.id),
    );
    expect(service).toBeTruthy();
    const createResponse = await request.post("/api/appointments", {
      data: {
        barberId: barber.id,
        serviceId: service.id,
        startTime: futureThursdayIso(45, 16, 0),
        customerName: "Cancelamento Concorrente QA",
        customerPhone: "912695774",
        customerEmail: null,
      },
    });
    expect(createResponse.status(), await createResponse.text()).toBe(201);
    const appointment = await createResponse.json();

    const responses = await Promise.all([
      request.post(`/api/appointments/cancel/${appointment.cancelToken}`),
      request.post(`/api/appointments/cancel/${appointment.cancelToken}`),
    ]);
    expect(responses.map((response) => response.status())).toEqual([200, 200]);
    const bodies = await Promise.all(responses.map((response) => response.json()));
    expect(bodies.filter((body) => body.alreadyCancelled === true)).toHaveLength(1);
    expect(bodies.filter((body) => body.alreadyCancelled !== true)).toHaveLength(1);
  });

  test("does not let a stale admin action overwrite a simultaneous customer cancellation", async ({ request }) => {
    const [barbersResponse, servicesResponse] = await Promise.all([
      request.get("/api/barbers"),
      request.get("/api/services"),
    ]);
    const [barber] = await barbersResponse.json();
    const services = await servicesResponse.json();
    const service = services.find((item: any) =>
      !Array.isArray(barber.serviceIds) || barber.serviceIds.length === 0 || barber.serviceIds.includes(item.id),
    );
    expect(service).toBeTruthy();
    const startTime = futureThursdayIso(85 + (Date.now() % 10), 15, 0);
    const createResponse = await request.post("/api/appointments", {
      data: {
        barberId: barber.id,
        serviceId: service.id,
        startTime,
        customerName: "Estado Concorrente QA",
        customerPhone: "912695777",
        customerEmail: null,
      },
    });
    expect(createResponse.status(), await createResponse.text()).toBe(201);
    const appointment = await createResponse.json();
    await loginAdminRequest(request);

    const responses = await Promise.all([
      request.post(`/api/appointments/cancel/${appointment.cancelToken}`),
      request.patch(`/api/appointments/${appointment.id}/status`, {
        data: { status: "cancelled", expectedStatus: "booked" },
      }),
    ]);
    expect(responses.map((response) => response.status()).sort()).toEqual([200, 409]);

    const startParts = lisbonDateTimeParts(startTime);
    const appointmentDate = `${startParts.year}-${startParts.month}-${startParts.day}`;
    const appointmentResponse = await request.get(`/api/appointments?barberId=${barber.id}&date=${appointmentDate}`);
    const latestAppointment = (await appointmentResponse.json()).find((item: any) => item.id === appointment.id);
    expect(["cancelled", "late_cancelled"]).toContain(latestAppointment.status);
  });

  test("keeps simultaneous cancellation and reschedule results internally consistent", async ({ request }) => {
    const [barbersResponse, servicesResponse] = await Promise.all([
      request.get("/api/barbers"),
      request.get("/api/services"),
    ]);
    const [barber] = await barbersResponse.json();
    const services = await servicesResponse.json();
    const service = services.find((item: any) =>
      !Array.isArray(barber.serviceIds) || barber.serviceIds.length === 0 || barber.serviceIds.includes(item.id),
    );
    const originalStart = futureThursdayIso(46, 15, 0);
    const requestedStart = futureWeekdayIso(1, 46, 15, 0);
    const createResponse = await request.post("/api/appointments", {
      data: {
        barberId: barber.id,
        serviceId: service.id,
        startTime: originalStart,
        customerName: "Cancelar Reagendar QA",
        customerPhone: "912695775",
        customerEmail: null,
      },
    });
    expect(createResponse.status(), await createResponse.text()).toBe(201);
    const appointment = await createResponse.json();

    const [rescheduleResponse, cancelResponse] = await Promise.all([
      request.post(`/api/appointments/reschedule/${appointment.cancelToken}`, {
        data: { startTime: requestedStart },
      }),
      request.post(`/api/appointments/cancel/${appointment.cancelToken}`),
    ]);
    expect(cancelResponse.status()).toBe(200);
    expect([200, 409]).toContain(rescheduleResponse.status());

    const detailsResponse = await request.get(`/api/appointments/token/${appointment.cancelToken}`);
    expect(detailsResponse.ok()).toBe(true);
    const details = await detailsResponse.json();
    expect(["cancelled", "late_cancelled"]).toContain(details.status);
    expect(new Date(details.startTime).getTime()).toBe(
      new Date(rescheduleResponse.status() === 200 ? requestedStart : originalStart).getTime(),
    );
  });

  test("marks overlapping slots unavailable using the existing appointment duration", () => {
    const selectedDate = new Date(2026, 5, 11);
    const slots = getAvailableTimeSlots({
      selectedService: { id: 1, duration: 30 },
      selectedDate,
      selectedBarberId: 1,
      visibleBarbers: [{ id: 1, serviceIds: [1] }],
      availabilityRows: [],
      shopAvailabilityRows: [
        { dayOfWeek: 4, startTime: "09:00", endTime: "13:00", isOpen: true },
      ],
      existingAppointments: [
        {
          id: 1,
          barberId: 1,
          serviceId: 2,
          startTime: new Date(2026, 5, 11, 9, 0).toISOString(),
          duration: 50,
        },
      ],
      now: new Date(2026, 5, 10, 12, 0),
    });

    const byTime = new Map(slots.map((slot) => [slot.time, slot.available]));
    expect(byTime.get("09:00")).toBe(false);
    expect(byTime.get("09:30")).toBe(false);
    expect(byTime.get("10:00")).toBe(true);
  });

  test("stores different blocked phone numbers even when they share the same email", async ({ request }) => {
    await loginAdminRequest(request);
    const suffix = String(Date.now()).slice(-7);
    const email = `blacklist-shared-${suffix}@example.com`;
    const phones = [`+35191${suffix}`, `+35192${suffix}`];

    try {
      const firstResponse = await request.post("/api/admin/blacklist", {
        data: { phone: phones[0], email, cancelFutureAppointments: false },
      });
      const secondResponse = await request.post("/api/admin/blacklist", {
        data: { phone: phones[1], email, cancelFutureAppointments: false },
      });

      expect(firstResponse.status(), await firstResponse.text()).toBe(201);
      expect(secondResponse.status(), await secondResponse.text()).toBe(201);

      const blacklistResponse = await request.get("/api/admin/blacklist");
      expect(blacklistResponse.ok()).toBe(true);
      const matchingEntries = (await blacklistResponse.json()).filter(
        (entry: any) => entry.email === email,
      );
      expect(matchingEntries.map((entry: any) => entry.phone).sort()).toEqual(
        phones.sort(),
      );
    } finally {
      const blacklistResponse = await request.get("/api/admin/blacklist");
      if (blacklistResponse.ok()) {
        const entries = await blacklistResponse.json();
        await Promise.all(
          entries
            .filter((entry: any) => entry.email === email)
            .map((entry: any) => request.delete(`/api/admin/blacklist/${entry.id}`)),
        );
      }
    }
  });

  test("allows only one simultaneous removal of the same blacklist entry", async ({ request }) => {
    await loginAdminRequest(request);
    const suffix = String(Date.now()).slice(-7);
    const createResponse = await request.post("/api/admin/blacklist", {
      data: {
        phone: `+35193${suffix}`,
        email: `blacklist-delete-${suffix}@example.com`,
        cancelFutureAppointments: false,
      },
    });
    expect(createResponse.status(), await createResponse.text()).toBe(201);
    const entry = await createResponse.json();

    const responses = await Promise.all([
      request.delete(`/api/admin/blacklist/${entry.id}`),
      request.delete(`/api/admin/blacklist/${entry.id}`),
    ]);

    expect(responses.map((response) => response.status()).sort()).toEqual([200, 404]);
  });

  test("rejects impossible or reversed appointment date filters", async ({ request }) => {
    const impossibleDate = await request.get("/api/appointments/public?date=2027-02-31");
    const invalidBarber = await request.get("/api/appointments/public?barberId=not-a-number&date=2027-08-12");
    const reversedRange = await request.get(
      "/api/appointments/public?startDate=2027-08-20&endDate=2027-08-10",
    );

    for (const response of [impossibleDate, invalidBarber, reversedRange]) {
      expect(response.status(), await response.text()).toBe(400);
    }
  });

  test("caps open public booking ranges at a finite operational horizon", async ({ request }) => {
    const windowResponse = await request.get("/api/public-booking-window");
    expect(windowResponse.ok(), await windowResponse.text()).toBe(true);
    const bookingWindow = await windowResponse.json();
    expect(bookingWindow.enabled).toBe(false);
    expect(bookingWindow.maxDate).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    expect(bookingWindow.maxDate).not.toBe("9999-12-31");

    const supportedRange = await request.get(
      `/api/appointments/public?startDate=${bookingWindow.today}&endDate=${bookingWindow.maxDate}`,
    );
    const formerSentinel = await request.get(
      `/api/appointments/public?startDate=${bookingWindow.today}&endDate=9999-12-31`,
    );
    expect(supportedRange.ok(), await supportedRange.text()).toBe(true);
    expect(formerSentinel.ok(), await formerSentinel.text()).toBe(true);
    expect(await formerSentinel.json()).toEqual(await supportedRange.json());
  });

  test("does not advance manipulated booking URLs with impossible or past dates", async ({ page, request }) => {
    const [barbersResponse, servicesResponse] = await Promise.all([
      request.get("/api/barbers"),
      request.get("/api/services"),
    ]);
    const [barber] = await barbersResponse.json();
    const service = (await servicesResponse.json()).find((item: any) =>
      !Array.isArray(barber.serviceIds) || barber.serviceIds.length === 0 || barber.serviceIds.includes(item.id),
    );
    expect(barber).toBeTruthy();
    expect(service).toBeTruthy();

    await page.goto(
      `/booking?barberId=${barber.id}&serviceId=${service.id}&date=2027-02-31&time=10:00`,
    );
    await expect(page.getByText("Resumo da Marcação")).not.toBeVisible();
    await expect(page.getByText(/março.*2027/i)).not.toBeVisible();
    await expect(page.getByText("Data e hora", { exact: true }).first()).toBeVisible();

    await page.goto(
      `/booking?barberId=${barber.id}&serviceId=${service.id}&date=2020-01-02&time=10:00`,
    );
    await expect(page.getByText("Resumo da Marcação")).not.toBeVisible();
    await expect(page.getByText(/janeiro.*2020/i)).not.toBeVisible();
    await expect(page.getByText("Data e hora", { exact: true }).first()).toBeVisible();
  });

  test("rejects moving an appointment to a missing or invalid barber", async ({ request }) => {
    await loginAdminRequest(request);
    const servicesResponse = await request.get("/api/services");
    expect(servicesResponse.ok()).toBe(true);
    const [service] = await servicesResponse.json();
    expect(service).toBeTruthy();

    const suffix = `${Date.now()}-${Math.floor(Math.random() * 1000)}`;
    const createBarberResponse = await request.post("/api/barbers", {
      data: {
        name: `Invalid Move QA ${suffix}`,
        specialty: "Agenda de testes",
        email: `invalid-move-${suffix}@example.com`,
        color: "#A78BFA",
        isVisible: true,
        serviceIds: [service.id],
      },
    });
    expect(createBarberResponse.ok(), await createBarberResponse.text()).toBe(true);
    const barber = await createBarberResponse.json();

    const startTime = futureThursdayIso(18, 10, 0);
    const name = `Missing Barber QA ${Date.now()}`;
    const createResponse = await request.post("/api/appointments/block", {
      data: {
        barberId: barber.id,
        serviceId: service.id,
        startTime,
        name,
        phone: "+351912345671",
        isManualBooking: true,
      },
    });
    expect(createResponse.status(), await createResponse.text()).toBe(201);

    const appointmentsResponse = await request.get(`/api/appointments?date=${dateKeyFromIso(startTime)}`);
    const appointment = (await appointmentsResponse.json()).find((item: any) => item.customerName === name);
    expect(appointment).toBeTruthy();

    try {
      const missingBarberResponse = await request.patch(`/api/appointments/${appointment.id}`, {
        data: { barberId: 999_999 },
      });
      const zeroBarberResponse = await request.patch(`/api/appointments/${appointment.id}`, {
        data: { barberId: 0 },
      });
      expect(missingBarberResponse.status(), await missingBarberResponse.text()).toBe(400);
      expect(zeroBarberResponse.status(), await zeroBarberResponse.text()).toBe(400);
    } finally {
      await request.patch(`/api/appointments/${appointment.id}/status`, {
        data: { status: "cancelled" },
      });
    }
  });

  test("rejects duplicate barber login emails without returning a server error", async ({ request }) => {
    await loginAdminRequest(request);
    const suffix = Date.now();
    const email = `duplicate-barber-${suffix}@example.com`;
    const createdIds: number[] = [];

    try {
      const invalidEmailResponse = await request.post("/api/barbers", {
        data: {
          name: `Email Inválido QA ${suffix}`,
          specialty: "QA",
          email: "email-invalido",
          color: "#EF4444",
          isVisible: true,
        },
      });
      expect(invalidEmailResponse.status(), await invalidEmailResponse.text()).toBe(400);

      const [firstResponse, duplicateResponse] = await Promise.all([
        request.post("/api/barbers", {
          data: {
            name: `Email QA A ${suffix}`,
            specialty: "QA",
            email,
            color: "#0EA5E9",
            isVisible: true,
          },
        }),
        request.post("/api/barbers", {
          data: {
            name: `Email QA B ${suffix}`,
            specialty: "QA",
            email: email.toUpperCase(),
            color: "#22C55E",
            isVisible: true,
          },
        }),
      ]);
      expect([firstResponse.status(), duplicateResponse.status()].sort()).toEqual([201, 409]);
      const createdResponse = firstResponse.status() === 201 ? firstResponse : duplicateResponse;
      const rejectedResponse = firstResponse.status() === 409 ? firstResponse : duplicateResponse;
      createdIds.push((await createdResponse.json()).id);

      const duplicateBody = await rejectedResponse.json();
      expect(duplicateBody.message).toContain("email");
    } finally {
      for (const id of createdIds) {
        await request.delete(`/api/barbers/${id}`);
      }
    }
  });

  test("archives services used by bookings and reports missing services", async ({ request }) => {
    await loginAdminRequest(request);
    const suffix = Date.now();
    const createServiceResponse = await request.post("/api/services", {
      data: {
        name: `Serviço Protegido QA ${suffix}`,
        description: "Teste de remoção segura",
        price: 1500,
        duration: 30,
        isVisible: true,
      },
    });
    expect(createServiceResponse.status(), await createServiceResponse.text()).toBe(201);
    const service = await createServiceResponse.json();

    const barbersResponse = await request.get("/api/barbers?includeHidden=true");
    const [barber] = await barbersResponse.json();
    const serviceIds = Array.from(new Set([...(barber.serviceIds || []), service.id]));
    const assignmentResponse = await request.patch(`/api/barbers/${barber.id}/services`, {
      data: { serviceIds },
    });
    expect(assignmentResponse.ok(), await assignmentResponse.text()).toBe(true);

    const startTime = futureThursdayIso(20, 11, 0);
    const customerName = `Protected Service QA ${suffix}`;
    const appointmentResponse = await request.post("/api/appointments/block", {
      data: {
        barberId: barber.id,
        serviceId: service.id,
        startTime,
        name: customerName,
        phone: "+351912345672",
        isManualBooking: true,
      },
    });
    expect(appointmentResponse.status(), await appointmentResponse.text()).toBe(201);
    const appointmentsResponse = await request.get(`/api/appointments?date=${dateKeyFromIso(startTime)}`);
    const appointment = (await appointmentsResponse.json()).find(
      (item: any) => item.customerName === customerName,
    );
    expect(appointment).toBeTruthy();

    try {
      const protectedDeleteResponse = await request.delete(`/api/services/${service.id}`);
      expect(protectedDeleteResponse.status(), await protectedDeleteResponse.text()).toBe(200);
      expect(await protectedDeleteResponse.json()).toMatchObject({ mode: "deactivated" });

      const stillPresentResponse = await request.get("/api/services?includeHidden=true");
      expect((await stillPresentResponse.json()).find((item: any) => item.id === service.id)).toMatchObject({
        isActive: false,
      });
    } finally {
      await request.patch(`/api/appointments/${appointment.id}/status`, {
        data: { status: "cancelled" },
      });
      await request.delete(`/api/services/${service.id}`);
    }

    const missingDeleteResponse = await request.delete("/api/services/999999");
    expect(missingDeleteResponse.status(), await missingDeleteResponse.text()).toBe(404);
  });

  test("requires authentication for management data and mutations", async ({ playwright }) => {
    const anonymous = await playwright.request.newContext({
      baseURL: `http://127.0.0.1:${Number(process.env.E2E_PORT || 5015)}`,
    });
    try {
      const responses = await Promise.all([
        anonymous.get("/api/appointments"),
        anonymous.get("/api/admin/dashboard"),
        anonymous.get("/api/admin/blacklist"),
        anonymous.get("/api/admin/export"),
        anonymous.post("/api/services", {
          data: { name: "Unauthorized", price: 1000, duration: 30 },
        }),
        anonymous.post("/api/appointments/block", {
          data: { barberId: 1, startTime: futureThursdayIso(), isManualBooking: false },
        }),
      ]);

      for (const response of responses) {
        expect(response.status()).toBe(401);
      }
    } finally {
      await anonymous.dispose();
    }
  });

  test("rejects malformed login and update bodies without returning 500", async ({ request }) => {
    const malformedLoginResponse = await request.post("/api/admin/login", { data: null });
    expect(malformedLoginResponse.status(), await malformedLoginResponse.text()).toBe(400);
    expect((await malformedLoginResponse.json()).message).toBe("Pedido JSON inválido.");

    await loginAdminRequest(request);
    const malformedAppointmentResponse = await request.patch("/api/appointments/999999", {
      data: null,
    });
    const malformedStatusResponse = await request.patch("/api/appointments/999999/status", {
      data: null,
    });
    expect(malformedAppointmentResponse.status(), await malformedAppointmentResponse.text()).toBe(400);
    expect(malformedStatusResponse.status(), await malformedStatusResponse.text()).toBe(400);
  });

  test("keeps barber invitations single-use, replaces older links and accepts only one concurrent password", async ({ request, playwright }) => {
    await loginAdminRequest(request);
    const suffix = Date.now();
    const email = `invite-qa-${suffix}@example.com`;
    const createBarberResponse = await request.post("/api/barbers", {
      data: {
        name: `Convite QA ${suffix}`,
        specialty: "QA",
        email,
        color: "#8B5CF6",
        isVisible: true,
        serviceIds: [],
      },
    });
    expect(createBarberResponse.status(), await createBarberResponse.text()).toBe(201);
    const barber = await createBarberResponse.json();

    try {
      const [firstInviteResponse, secondInviteResponse] = await Promise.all([
        request.post(`/api/barbers/${barber.id}/invite`, { data: {} }),
        request.post(`/api/barbers/${barber.id}/invite`, { data: {} }),
      ]);
      expect(firstInviteResponse.status(), await firstInviteResponse.text()).toBe(201);
      expect(secondInviteResponse.status(), await secondInviteResponse.text()).toBe(201);
      const firstInvite = await firstInviteResponse.json();
      const secondInvite = await secondInviteResponse.json();
      const firstToken = new URL(firstInvite.inviteUrl).pathname.split("/").pop();
      const secondToken = new URL(secondInvite.inviteUrl).pathname.split("/").pop();
      expect(firstToken).toBeTruthy();
      expect(secondToken).toBeTruthy();

      const inviteStatusResponses = await Promise.all([
        request.get(`/api/barber-invites/${firstToken}`),
        request.get(`/api/barber-invites/${secondToken}`),
      ]);
      expect(inviteStatusResponses.map((response) => response.status()).sort()).toEqual([200, 404]);
      const activeToken = inviteStatusResponses[0].status() === 200 ? firstToken : secondToken;

      const malformedPasswordResponse = await request.post(`/api/barber-invites/${activeToken}/accept`, {
        data: { password: { unexpected: true } },
      });
      expect(malformedPasswordResponse.status(), await malformedPasswordResponse.text()).toBe(400);

      const baseURL = `http://127.0.0.1:${Number(process.env.E2E_PORT || 5015)}`;
      const firstGuest = await playwright.request.newContext({ baseURL });
      const secondGuest = await playwright.request.newContext({ baseURL });
      const passwords = [`Password-A-${suffix}`, `Password-B-${suffix}`];
      try {
        const acceptanceResponses = await Promise.all([
          firstGuest.post(`/api/barber-invites/${activeToken}/accept`, { data: { password: passwords[0] } }),
          secondGuest.post(`/api/barber-invites/${activeToken}/accept`, { data: { password: passwords[1] } }),
        ]);
        expect(acceptanceResponses.map((response) => response.status()).sort()).toEqual([200, 409]);
        const acceptedIndex = acceptanceResponses.findIndex((response) => response.status() === 200);

        const usedInviteResponse = await request.get(`/api/barber-invites/${activeToken}`);
        expect(usedInviteResponse.status(), await usedInviteResponse.text()).toBe(404);

        const loginContext = await playwright.request.newContext({ baseURL });
        try {
          const loginResponse = await loginContext.post("/api/admin/login", {
            data: { username: email.toUpperCase(), password: passwords[acceptedIndex] },
          });
          expect(loginResponse.status(), await loginResponse.text()).toBe(200);
          expect((await loginResponse.json()).role).toBe("barber");
        } finally {
          await loginContext.dispose();
        }
      } finally {
        await firstGuest.dispose();
        await secondGuest.dispose();
      }
    } finally {
      await request.delete(`/api/barbers/${barber.id}`);
    }
  });

  test("revokes previous barber access and invites when the login email changes", async ({ request, playwright }) => {
    await loginAdminRequest(request);
    const suffix = Date.now();
    const originalEmail = `barber-email-old-${suffix}@example.com`;
    const newEmail = `barber-email-new-${suffix}@example.com`;
    const originalPassword = `Original-${suffix}`;
    const newPassword = `Replacement-${suffix}`;
    const createResponse = await request.post("/api/barbers", {
      data: {
        name: `Email Access QA ${suffix}`,
        specialty: "QA",
        email: originalEmail,
        color: "#8B5CF6",
        isVisible: true,
        serviceIds: [],
      },
    });
    expect(createResponse.status(), await createResponse.text()).toBe(201);
    const barber = await createResponse.json();

    const baseURL = `http://127.0.0.1:${Number(process.env.E2E_PORT || 5015)}`;
    const barberContext = await playwright.request.newContext({ baseURL });
    const loginContext = await playwright.request.newContext({ baseURL });
    try {
      const initialInviteResponse = await request.post(`/api/barbers/${barber.id}/invite`, { data: {} });
      expect(initialInviteResponse.status(), await initialInviteResponse.text()).toBe(201);
      const initialToken = new URL((await initialInviteResponse.json()).inviteUrl).pathname.split("/").pop();
      expect(initialToken).toBeTruthy();
      const acceptResponse = await barberContext.post(`/api/barber-invites/${initialToken}/accept`, {
        data: { password: originalPassword },
      });
      expect(acceptResponse.status(), await acceptResponse.text()).toBe(200);

      const pendingInviteResponse = await request.post(`/api/barbers/${barber.id}/invite`, { data: {} });
      expect(pendingInviteResponse.status(), await pendingInviteResponse.text()).toBe(201);
      const pendingToken = new URL((await pendingInviteResponse.json()).inviteUrl).pathname.split("/").pop();
      expect(pendingToken).toBeTruthy();

      const updateResponse = await request.patch(`/api/barbers/${barber.id}`, {
        data: { email: newEmail },
      });
      expect(updateResponse.status(), await updateResponse.text()).toBe(200);
      const updatedBarber = await updateResponse.json();
      expect(updatedBarber.email).toBe(newEmail);
      expect(updatedBarber.accessReset).toBe(true);
      expect(updatedBarber).not.toHaveProperty("password");

      const invalidatedInviteResponse = await request.get(`/api/barber-invites/${pendingToken}`);
      expect(invalidatedInviteResponse.status(), await invalidatedInviteResponse.text()).toBe(404);

      const revokedSessionResponse = await barberContext.get("/api/admin/me");
      expect(revokedSessionResponse.status(), await revokedSessionResponse.text()).toBe(200);
      expect(await revokedSessionResponse.json()).toEqual({ authorized: false, role: "" });

      const oldEmailLogin = await loginContext.post("/api/admin/login", {
        data: { username: originalEmail, password: originalPassword },
      });
      expect(oldEmailLogin.status(), await oldEmailLogin.text()).toBe(401);
      const inheritedPasswordLogin = await loginContext.post("/api/admin/login", {
        data: { username: newEmail, password: originalPassword },
      });
      expect(inheritedPasswordLogin.status(), await inheritedPasswordLogin.text()).toBe(403);

      const replacementInviteResponse = await request.post(`/api/barbers/${barber.id}/invite`, { data: {} });
      expect(replacementInviteResponse.status(), await replacementInviteResponse.text()).toBe(201);
      const replacementToken = new URL((await replacementInviteResponse.json()).inviteUrl).pathname.split("/").pop();
      expect(replacementToken).toBeTruthy();
      const replacementInviteDetails = await request.get(`/api/barber-invites/${replacementToken}`);
      expect(replacementInviteDetails.status(), await replacementInviteDetails.text()).toBe(200);
      expect((await replacementInviteDetails.json()).barberEmail).toBe(newEmail);

      const replacementAcceptResponse = await loginContext.post(`/api/barber-invites/${replacementToken}/accept`, {
        data: { password: newPassword },
      });
      expect(replacementAcceptResponse.status(), await replacementAcceptResponse.text()).toBe(200);
      const authorizedWithReplacementResponse = await loginContext.get("/api/admin/me");
      expect((await authorizedWithReplacementResponse.json()).authorized).toBe(true);
    } finally {
      await barberContext.dispose();
      await loginContext.dispose();
      await request.delete(`/api/barbers/${barber.id}`);
    }
  });

  test("allows an administrator to add a barber login email from the edit dialog", async ({ page, request }) => {
    await loginAdminRequest(request);
    const suffix = Date.now();
    const name = `Edit Email QA ${suffix}`;
    const email = `edit-email-${suffix}@example.com`;
    const createResponse = await request.post("/api/barbers", {
      data: {
        name,
        specialty: "QA",
        color: "#8B5CF6",
        isVisible: true,
        serviceIds: [],
      },
    });
    expect(createResponse.status(), await createResponse.text()).toBe(201);
    const barber = await createResponse.json();

    try {
      await loginAdmin(page);
      await page.getByRole("tab", { name: "Equipa" }).click();
      const card = page.getByTestId("team-barber-card").filter({ hasText: name });
      await expect(card).toBeVisible();
      await card.getByRole("button", { name: "Editar" }).click();

      const dialog = page.getByRole("dialog", { name: "Editar Barbeiro" });
      const emailInput = dialog.getByLabel("Email de acesso");
      await expect(emailInput).toBeVisible();
      await emailInput.fill(email);
      await dialog.getByRole("button", { name: "Guardar" }).click();
      await expect(dialog).not.toBeVisible();
      await expect(
        page.getByLabel("Notificações (F8)").getByText(
          "Email atualizado. O acesso anterior foi revogado; crie um novo convite para o barbeiro.",
        ),
      ).toBeVisible();

      const barbersResponse = await request.get("/api/barbers?includeHidden=true");
      expect(barbersResponse.status(), await barbersResponse.text()).toBe(200);
      const savedBarber = (await barbersResponse.json()).find((candidate: any) => candidate.id === barber.id);
      expect(savedBarber.email).toBe(email);
    } finally {
      await request.delete(`/api/barbers/${barber.id}`);
    }
  });

  test("allows an administrator to update and remove the public barber bio", async ({ page, request }) => {
    await loginAdminRequest(request);
    const suffix = Date.now();
    const name = `Edit Bio QA ${suffix}`;
    const initialBio = `Apresentação inicial ${suffix}`;
    const updatedBio = `Especialista em cortes personalizados ${suffix}.`;
    const createResponse = await request.post("/api/barbers", {
      data: {
        name,
        specialty: "Cortes modernos",
        bio: initialBio,
        color: "#8B5CF6",
        isVisible: true,
        serviceIds: [],
      },
    });
    expect(createResponse.status(), await createResponse.text()).toBe(201);
    const barber = await createResponse.json();

    try {
      await loginAdmin(page);
      await page.getByRole("tab", { name: "Equipa" }).click();
      const card = page.getByTestId("team-barber-card").filter({ hasText: name });
      await expect(card).toBeVisible();
      await card.getByRole("button", { name: "Editar" }).click();

      let dialog = page.getByRole("dialog", { name: "Editar Barbeiro" });
      const bioInput = dialog.getByLabel("Bio");
      await expect(bioInput).toHaveValue(initialBio);
      await bioInput.fill(updatedBio);
      await dialog.getByRole("button", { name: "Guardar" }).click();
      await expect(dialog).not.toBeVisible();

      let barbersResponse = await request.get("/api/barbers?includeHidden=true");
      expect(barbersResponse.status(), await barbersResponse.text()).toBe(200);
      let savedBarber = (await barbersResponse.json()).find((candidate: any) => candidate.id === barber.id);
      expect(savedBarber.bio).toBe(updatedBio);

      await page.goto("/");
      const publicCard = page.locator("article").filter({ hasText: name });
      await expect(publicCard).toBeVisible();
      await expect(publicCard.getByText(updatedBio)).toBeVisible();
      await expect(publicCard.getByText(initialBio)).toHaveCount(0);

      await page.goto("/admin");
      await expect(page.getByRole("tab", { name: "Agenda" })).toBeVisible();
      await page.getByRole("tab", { name: "Equipa" }).click();
      const updatedCard = page.getByTestId("team-barber-card").filter({ hasText: name });
      await updatedCard.getByRole("button", { name: "Editar" }).click();
      dialog = page.getByRole("dialog", { name: "Editar Barbeiro" });
      await dialog.getByLabel("Bio").fill("");
      await dialog.getByRole("button", { name: "Guardar" }).click();
      await expect(dialog).not.toBeVisible();

      barbersResponse = await request.get("/api/barbers?includeHidden=true");
      expect(barbersResponse.status(), await barbersResponse.text()).toBe(200);
      savedBarber = (await barbersResponse.json()).find((candidate: any) => candidate.id === barber.id);
      expect(savedBarber.bio).toBeNull();

      await page.goto("/");
      const publicCardWithoutBio = page.locator("article").filter({ hasText: name });
      await expect(publicCardWithoutBio).toBeVisible();
      await expect(publicCardWithoutBio.getByText(updatedBio)).toHaveCount(0);
    } finally {
      await request.delete(`/api/barbers/${barber.id}`);
    }
  });

  test("revokes an open barber session when that barber is removed", async ({ request, playwright }) => {
    await loginAdminRequest(request);
    const suffix = Date.now();
    const email = `removed-barber-${suffix}@example.com`;
    const password = `Password-${suffix}`;
    const createResponse = await request.post("/api/barbers", {
      data: {
        name: `Removed Barber ${suffix}`,
        specialty: "QA",
        email,
        color: "#EF4444",
        isVisible: true,
        serviceIds: [],
      },
    });
    expect(createResponse.status(), await createResponse.text()).toBe(201);
    const barber = await createResponse.json();

    const inviteResponse = await request.post(`/api/barbers/${barber.id}/invite`, { data: {} });
    expect(inviteResponse.status(), await inviteResponse.text()).toBe(201);
    const invite = await inviteResponse.json();
    const token = new URL(invite.inviteUrl).pathname.split("/").pop();
    expect(token).toBeTruthy();

    const baseURL = `http://127.0.0.1:${Number(process.env.E2E_PORT || 5015)}`;
    const barberContext = await playwright.request.newContext({ baseURL });
    const freshContext = await playwright.request.newContext({ baseURL });
    try {
      const acceptResponse = await barberContext.post(`/api/barber-invites/${token}/accept`, {
        data: { password },
      });
      expect(acceptResponse.status(), await acceptResponse.text()).toBe(200);

      const authorizedResponse = await barberContext.get("/api/admin/me");
      expect((await authorizedResponse.json()).authorized).toBe(true);

      const deleteResponse = await request.delete(`/api/barbers/${barber.id}`);
      expect(deleteResponse.status(), await deleteResponse.text()).toBe(200);

      const revokedResponse = await barberContext.get("/api/admin/me");
      expect(revokedResponse.ok()).toBe(true);
      expect(await revokedResponse.json()).toEqual({ authorized: false, role: "" });

      const protectedResponse = await barberContext.get("/api/appointments");
      expect(protectedResponse.status(), await protectedResponse.text()).toBe(401);

      const loginResponse = await freshContext.post("/api/admin/login", {
        data: { username: email, password },
      });
      expect(loginResponse.status(), await loginResponse.text()).toBe(401);
    } finally {
      await barberContext.dispose();
      await freshContext.dispose();
    }
  });

  test("validates administrator creation and rejects concurrent duplicate usernames", async ({ request, playwright }) => {
    await loginAdminRequest(request);
    const suffix = Date.now();
    const username = `admin-qa-${suffix}`;

    const invalidResponses = await Promise.all([
      request.post("/api/admin/create", { data: {} }),
      request.post("/api/admin/create", {
        data: { username: `${username}-short`, password: "123", email: "" },
      }),
      request.post("/api/admin/create", {
        data: { username: `${username}-email`, password: "Password-123", email: "invalid-email" },
      }),
    ]);
    for (const response of invalidResponses) {
      expect(response.status(), await response.text()).toBe(400);
    }

    const responses = await Promise.all([
      request.post("/api/admin/create", {
        data: { username, password: "Password-Admin-1", email: `${username}@example.com` },
      }),
      request.post("/api/admin/create", {
        data: { username: username.toUpperCase(), password: "Password-Admin-2", email: null },
      }),
    ]);
    expect(responses.map((response) => response.status()).sort()).toEqual([201, 409]);
    const acceptedIndex = responses.findIndex((response) => response.status() === 201);
    const body = await responses[acceptedIndex].json();
    expect(body).not.toHaveProperty("password");

    const loginContext = await playwright.request.newContext({
      baseURL: `http://127.0.0.1:${Number(process.env.E2E_PORT || 5015)}`,
    });
    try {
      const loginResponse = await loginContext.post("/api/admin/login", {
        data: {
          username: username.toUpperCase(),
          password: acceptedIndex === 0 ? "Password-Admin-1" : "Password-Admin-2",
        },
      });
      expect(loginResponse.status(), await loginResponse.text()).toBe(200);
      expect((await loginResponse.json()).role).toBe("admin");
    } finally {
      await loginContext.dispose();
    }
  });

  test("does not expose other barber emails or hidden profiles to a barber account", async ({ request, playwright, baseURL }) => {
    await loginAdminRequest(request);
    const suffix = Date.now();
    const createdIds: number[] = [];
    const servicesResponse = await request.get("/api/services");
    expect(servicesResponse.ok()).toBe(true);
    const [service] = await servicesResponse.json();
    expect(service).toBeTruthy();
    const createBarber = async (name: string, email: string, isVisible: boolean) => {
      const response = await request.post("/api/barbers", {
        data: {
          name,
          specialty: "QA",
          email,
          color: "#14B8A6",
          isVisible,
          serviceIds: isVisible ? [service.id] : [],
          compensationModel: "commission",
          commissionPercent: 40,
        },
      });
      expect(response.status(), await response.text()).toBe(201);
      const barber = await response.json();
      createdIds.push(barber.id);
      return barber;
    };

    const ownEmail = `barber-own-${suffix}@example.com`;
    const otherEmail = `barber-other-${suffix}@example.com`;
    const hiddenEmail = `barber-hidden-${suffix}@example.com`;
    const ownBarber = await createBarber(`Barber Own ${suffix}`, ownEmail, true);
    const otherBarber = await createBarber(`Barber Other ${suffix}`, otherEmail, true);
    const hiddenBarber = await createBarber(`Barber Hidden ${suffix}`, hiddenEmail, false);
    const exportDate = futureThursdayIso(6, 11, 0);
    const exportDateKey = dateKeyFromIso(exportDate);
    const ownCustomerName = `Own Export ${suffix}`;
    const otherCustomerName = `Other Export ${suffix}`;
    const ownAppointmentResponse = await request.post("/api/appointments/block", {
      data: {
        barberId: ownBarber.id,
        serviceId: service.id,
        startTime: exportDate,
        name: ownCustomerName,
        phone: "+351912697201",
        isManualBooking: true,
      },
    });
    expect(ownAppointmentResponse.status(), await ownAppointmentResponse.text()).toBe(201);
    const otherAppointmentResponse = await request.post("/api/appointments/block", {
      data: {
        barberId: otherBarber.id,
        serviceId: service.id,
        startTime: futureThursdayIso(6, 12, 0),
        name: otherCustomerName,
        phone: "+351912697202",
        isManualBooking: true,
      },
    });
    expect(otherAppointmentResponse.status(), await otherAppointmentResponse.text()).toBe(201);
    const appointmentsResponse = await request.get(`/api/appointments?date=${exportDateKey}`);
    expect(appointmentsResponse.ok()).toBe(true);
    const createdAppointments = await appointmentsResponse.json();
    const ownAppointmentId = createdAppointments.find((appointment: any) => appointment.customerName === ownCustomerName)?.id;
    const otherAppointmentId = createdAppointments.find((appointment: any) => appointment.customerName === otherCustomerName)?.id;
    expect(ownAppointmentId).toBeTruthy();
    expect(otherAppointmentId).toBeTruthy();

    try {
      const inviteResponse = await request.post(`/api/barbers/${ownBarber.id}/invite`, { data: {} });
      expect(inviteResponse.status(), await inviteResponse.text()).toBe(201);
      const invite = await inviteResponse.json();
      const token = new URL(invite.inviteUrl).pathname.split("/").pop();
      const barberContext = await playwright.request.newContext({
        baseURL,
      });
      try {
        const acceptResponse = await barberContext.post(`/api/barber-invites/${token}/accept`, {
          data: { password: `Password-${suffix}` },
        });
        expect(acceptResponse.status(), await acceptResponse.text()).toBe(200);

        const ownAppointmentsResponse = await barberContext.get(`/api/appointments?date=${exportDateKey}`);
        expect(ownAppointmentsResponse.ok(), await ownAppointmentsResponse.text()).toBe(true);
        const ownAppointments = await ownAppointmentsResponse.json();
        expect(ownAppointments.some((appointment: any) => appointment.id === ownAppointmentId)).toBe(true);
        expect(ownAppointments.some((appointment: any) => appointment.id === otherAppointmentId)).toBe(false);

        const teamAgendaResponse = await barberContext.get(`/api/appointments?date=${exportDateKey}&scope=team`);
        expect(teamAgendaResponse.ok(), await teamAgendaResponse.text()).toBe(true);
        const teamAgenda = await teamAgendaResponse.json();
        const ownTeamAppointment = teamAgenda.find((appointment: any) => appointment.id === ownAppointmentId);
        const colleagueAppointment = teamAgenda.find((appointment: any) => appointment.id === otherAppointmentId);
        expect(ownTeamAppointment).toMatchObject({
          barberId: ownBarber.id,
          customerName: ownCustomerName,
          canManage: true,
        });
        expect(ownTeamAppointment.customerPhone).toBeTruthy();
        expect(ownTeamAppointment.cancelToken).toBeTruthy();
        expect(colleagueAppointment).toMatchObject({
          barberId: otherBarber.id,
          customerName: otherCustomerName,
          customerPhone: "",
          customerEmail: null,
          cancelToken: "",
          paymentMethod: "pending",
          depositRequired: false,
          depositReason: null,
          createdAt: null,
          canManage: false,
        });

        const forbiddenColleagueUpdate = await barberContext.patch(
          `/api/appointments/${otherAppointmentId}/status`,
          { data: { status: "cancelled", expectedStatus: "booked" } },
        );
        expect(forbiddenColleagueUpdate.status(), await forbiddenColleagueUpdate.text()).toBe(403);

        const invalidAgendaScopeResponse = await barberContext.get("/api/appointments?scope=invalid");
        expect(invalidAgendaScopeResponse.status(), await invalidAgendaScopeResponse.text()).toBe(400);

        const listResponse = await barberContext.get("/api/barbers?includeHidden=true");
        expect(listResponse.ok()).toBe(true);
        const listedBarbers = await listResponse.json();
        const listedOwn = listedBarbers.find((barber: any) => barber.id === ownBarber.id);
        const listedOther = listedBarbers.find((barber: any) => barber.id === otherBarber.id);
        expect(listedOwn.email).toBe(ownEmail);
        expect(listedOwn).not.toHaveProperty("compensationModel");
        expect(listedOwn).not.toHaveProperty("commissionPercent");
        expect(listedOwn).not.toHaveProperty("chairRentCents");
        expect(listedOwn).not.toHaveProperty("chairRentPeriod");
        expect(listedOther).not.toHaveProperty("email");
        expect(listedBarbers.some((barber: any) => barber.id === hiddenBarber.id)).toBe(false);

        const otherResponse = await barberContext.get(`/api/barbers/${otherBarber.id}`);
        expect(otherResponse.ok()).toBe(true);
        expect(await otherResponse.json()).not.toHaveProperty("email");
        const ownResponse = await barberContext.get(`/api/barbers/${ownBarber.id}`);
        expect(ownResponse.ok()).toBe(true);
        const ownProfile = await ownResponse.json();
        expect(ownProfile.email).toBe(ownEmail);
        expect(ownProfile).not.toHaveProperty("compensationModel");
        const dashboardResponse = await barberContext.get("/api/admin/dashboard");
        expect(dashboardResponse.status(), await dashboardResponse.text()).toBe(401);
        const forbiddenExportResponse = await barberContext.get(
          `/api/admin/export?startDate=${exportDateKey}&endDate=${exportDateKey}&barberId=${otherBarber.id}`,
        );
        expect(forbiddenExportResponse.status(), await forbiddenExportResponse.text()).toBe(403);

        const ownExportResponse = await barberContext.get(
          `/api/admin/export?startDate=${exportDateKey}&endDate=${exportDateKey}&barberId=all`,
        );
        expect(ownExportResponse.ok(), await ownExportResponse.text()).toBe(true);
        const workbook = new ExcelJS.Workbook();
        await workbook.xlsx.load(await ownExportResponse.body());
        expect(workbook.getWorksheet("Resumo")).toBeTruthy();
        expect(workbook.getWorksheet("Detalhe")).toBeTruthy();
        expect(workbook.getWorksheet("Resumo Geral")).toBeUndefined();
        expect(workbook.getWorksheet("Resumo Financeiro")).toBeUndefined();
        expect(workbook.getWorksheet("Acertos Barbeiros")).toBeUndefined();
        expect(workbook.getWorksheet("Acertos com Barbeiros")).toBeUndefined();
        expect(workbook.getWorksheet("Despesas")).toBeUndefined();
        const detailSheet = workbook.getWorksheet("Detalhe");
        const exportedCustomers: string[] = [];
        detailSheet!.eachRow((row, rowNumber) => {
          if (rowNumber === 1) return;
          const customerName = String(row.getCell(5).value || "");
          if (customerName) exportedCustomers.push(customerName);
        });
        expect(exportedCustomers).toContain(ownCustomerName);
        expect(exportedCustomers).not.toContain(otherCustomerName);
        const hiddenResponse = await barberContext.get(`/api/barbers/${hiddenBarber.id}`);
        expect(hiddenResponse.status(), await hiddenResponse.text()).toBe(404);
      } finally {
        await barberContext.dispose();
      }
    } finally {
      if (ownAppointmentId) {
        await request.patch(`/api/appointments/${ownAppointmentId}/status`, { data: { status: "cancelled" } });
      }
      if (otherAppointmentId) {
        await request.patch(`/api/appointments/${otherAppointmentId}/status`, { data: { status: "cancelled" } });
      }
      for (const id of createdIds.reverse()) {
        await request.delete(`/api/barbers/${id}`);
      }
    }
  });

  test("hides administrator-only agenda actions from a barber session", async ({ page, request }) => {
    await loginAdminRequest(request);
    const suffix = Date.now();
    const email = `barber-ui-${suffix}@example.com`;
    const password = `Password-${suffix}`;
    const customerName = `Cliente Barber UI ${suffix}`;
    const colleagueCustomerName = `Cliente Colega UI ${suffix}`;
    const startTime = futureThursdayIso(4, 10, 0);
    const colleagueStartTime = futureThursdayIso(4, 11, 0);
    const servicesResponse = await request.get("/api/services?includeHidden=true");
    expect(servicesResponse.ok()).toBe(true);
    const [service] = await servicesResponse.json();
    expect(service).toBeTruthy();
    const createBarberResponse = await request.post("/api/barbers", {
      data: {
        name: `Barber UI ${suffix}`,
        specialty: "QA",
        email,
        color: "#0EA5E9",
        isVisible: true,
        serviceIds: [service.id],
      },
    });
    expect(createBarberResponse.status(), await createBarberResponse.text()).toBe(201);
    const barber = await createBarberResponse.json();
    const createColleagueResponse = await request.post("/api/barbers", {
      data: {
        name: `Barber Colega UI ${suffix}`,
        specialty: "QA",
        email: `barber-colleague-ui-${suffix}@example.com`,
        color: "#8B5CF6",
        isVisible: true,
        serviceIds: [service.id],
      },
    });
    expect(createColleagueResponse.status(), await createColleagueResponse.text()).toBe(201);
    const colleague = await createColleagueResponse.json();
    let appointmentId: number | undefined;
    let colleagueAppointmentId: number | undefined;

    try {
      const appointmentResponse = await request.post("/api/appointments/block", {
        data: {
          barberId: barber.id,
          serviceId: service.id,
          startTime,
          name: customerName,
          phone: "+351912345679",
          isManualBooking: true,
        },
      });
      expect(appointmentResponse.status(), await appointmentResponse.text()).toBe(201);
      const appointmentsResponse = await request.get(`/api/appointments?date=${dateKeyFromIso(startTime)}`);
      expect(appointmentsResponse.ok()).toBe(true);
      appointmentId = (await appointmentsResponse.json()).find(
        (appointment: any) => appointment.customerName === customerName,
      )?.id;
      expect(appointmentId).toBeTruthy();

      const colleagueAppointmentResponse = await request.post("/api/appointments/block", {
        data: {
          barberId: colleague.id,
          serviceId: service.id,
          startTime: colleagueStartTime,
          name: colleagueCustomerName,
          phone: "+351912345680",
          isManualBooking: true,
        },
      });
      expect(colleagueAppointmentResponse.status(), await colleagueAppointmentResponse.text()).toBe(201);
      const allAppointmentsResponse = await request.get(`/api/appointments?date=${dateKeyFromIso(colleagueStartTime)}`);
      expect(allAppointmentsResponse.ok()).toBe(true);
      colleagueAppointmentId = (await allAppointmentsResponse.json()).find(
        (appointment: any) => appointment.customerName === colleagueCustomerName,
      )?.id;
      expect(colleagueAppointmentId).toBeTruthy();

      const inviteResponse = await request.post(`/api/barbers/${barber.id}/invite`, { data: {} });
      expect(inviteResponse.status(), await inviteResponse.text()).toBe(201);
      const invite = await inviteResponse.json();
      const token = new URL(invite.inviteUrl).pathname.split("/").pop();
      const acceptResponse = await page.request.post(`/api/barber-invites/${token}/accept`, {
        data: { password },
      });
      expect(acceptResponse.status(), await acceptResponse.text()).toBe(200);

      await page.goto("/admin");
      await expect(page.getByRole("tab", { name: "Agenda" })).toBeVisible();
      await selectAgendaDay(page, colleagueStartTime);
      await expect(page.getByText(barber.name, { exact: true }).first()).toBeVisible();
      await expect(page.getByText(colleague.name, { exact: true }).first()).toBeVisible();
      const colleagueAgendaButton = page.getByRole("button", {
        name: new RegExp(`Abrir detalhes da marcação de ${colleagueCustomerName}`),
      }).first();
      await expect(colleagueAgendaButton).toBeVisible();
      await colleagueAgendaButton.click();
      const colleagueDialog = page.getByRole("dialog");
      await expect(colleagueDialog.getByText(/pertence a outro barbeiro/i)).toBeVisible();
      await expect(colleagueDialog.getByText("+351912345680")).toHaveCount(0);
      await expect(colleagueDialog.getByRole("button", { name: "Feita" })).toHaveCount(0);
      await expect(colleagueDialog.getByRole("button", { name: /Histórico/ })).toHaveCount(0);
      await expect(colleagueDialog.getByRole("button", { name: /Ligar/ })).toHaveCount(0);
      await page.keyboard.press("Escape");
      await expect(page.getByRole("button", { name: "Bloquear período" })).toHaveCount(0);
      await expect(page.getByRole("button", { name: "Nova marcação" })).toHaveCount(0);
      await expect(page.getByRole("button", { name: /^Criar marcação para/ })).toHaveCount(0);
      await expect(page.getByRole("button", { name: "Criar" })).toHaveCount(0);
      await expect(page.getByRole("tab", { name: "Equipa" })).toHaveCount(0);
      await expect(page.getByRole("tab", { name: "Serviços" })).toHaveCount(0);

      const expensesResponse = await page.request.get("/api/admin/expenses");
      expect(expensesResponse.status(), await expensesResponse.text()).toBe(401);
      const createExpenseResponse = await page.request.post("/api/admin/expenses", {
        data: {
          category: "other",
          description: `Despesa proibida ${suffix}`,
          amountCents: 100,
          expenseDate: dateKeyFromIso(startTime),
          recurrence: "once",
        },
      });
      expect(createExpenseResponse.status(), await createExpenseResponse.text()).toBe(401);

      await page.getByRole("tab", { name: "Relatórios" }).click();
      await expect(page.getByText("Exportar Relatório Excel")).toBeVisible();
      await expect(page.getByText(barber.name, { exact: true })).toBeVisible();
      await expect(page.getByText("Despesas da Barbearia")).toHaveCount(0);
      await expect(page.getByText("Resumo financeiro")).toHaveCount(0);
      await expect(page.getByRole("button", { name: "Registar despesa" })).toHaveCount(0);
      await expectNoHorizontalOverflow(page);

      await page.setViewportSize({ width: 390, height: 844 });
      await expect(page.getByText("Exportar Relatório Excel")).toBeVisible();
      await expect(page.getByText(barber.name, { exact: true })).toBeVisible();
      await expect(page.getByRole("tab", { name: "Marcações", exact: true })).toBeInViewport();
      await expectNoHorizontalOverflow(page);

      await page.getByRole("tab", { name: "Marcações" }).click();
      await expect(page.getByRole("button", { name: "Nova marcação", exact: true })).toHaveCount(0);
      await page.getByRole("button", { name: "Próximas" }).click();
      await page.getByRole("button", { name: new RegExp(`Abrir detalhes da marcação de ${customerName}`) }).click();
      const detailsDialog = page.getByRole("dialog");
      await expect(detailsDialog.getByRole("button", { name: "Feita" })).toBeVisible();
      await expect(detailsDialog.getByRole("button", { name: "Editar", exact: true })).toHaveCount(0);
      await expect(detailsDialog.getByRole("button", { name: "Bloquear", exact: true })).toHaveCount(0);
      await expectNoHorizontalOverflow(page);
    } finally {
      if (appointmentId) {
        await request.patch(`/api/appointments/${appointmentId}/status`, { data: { status: "cancelled" } });
      }
      if (colleagueAppointmentId) {
        await request.patch(`/api/appointments/${colleagueAppointmentId}/status`, { data: { status: "cancelled" } });
      }
      await request.delete(`/api/barbers/${colleague.id}`);
      await request.delete(`/api/barbers/${barber.id}`);
    }
  });

  test("rejects invalid resource identifiers without taking down the API", async ({ request }) => {
    const invalidPublicResponses = await Promise.all([
      request.get("/api/barbers/not-a-number"),
      request.get("/api/barbers/not-a-number/availability"),
      request.get(`/api/appointments/public?barberId=not-a-number&date=${dateKeyFromIso(futureThursdayIso())}`),
    ]);
    for (const response of invalidPublicResponses) {
      expect(response.status(), await response.text()).toBe(400);
    }

    await loginAdminRequest(request);
    const invalidAdminResponses = await Promise.all([
      request.patch("/api/barbers/not-a-number", { data: { name: "Nunca" } }),
      request.patch("/api/barbers/not-a-number/reset-password", { data: {} }),
      request.patch("/api/services/not-a-number", { data: { name: "Nunca" } }),
      request.patch("/api/appointments/not-a-number/status", { data: { status: "completed", paymentMethod: "cash" } }),
      request.get("/api/admin/dashboard?barberId=not-a-number"),
    ]);
    for (const response of invalidAdminResponses) {
      expect(response.status(), await response.text()).toBe(400);
    }

    const healthyResponse = await request.get("/api/barbers");
    expect(healthyResponse.status(), await healthyResponse.text()).toBe(200);
  });

  test("rejects overlapping shop and barber working periods without losing the saved schedule", async ({ request }) => {
    await loginAdminRequest(request);
    const shopResponse = await request.get("/api/shop/availability");
    const barbersResponse = await request.get("/api/barbers?includeHidden=true");
    expect(shopResponse.ok()).toBe(true);
    expect(barbersResponse.ok()).toBe(true);
    const originalShopRows = await shopResponse.json();
    const [barber] = await barbersResponse.json();
    expect(barber).toBeTruthy();

    const barberResponse = await request.get(`/api/barbers/${barber.id}/availability`);
    expect(barberResponse.ok()).toBe(true);
    const originalBarberRows = await barberResponse.json();

    const overlappingPeriods = [
      { dayOfWeek: 1, startTime: "09:00", endTime: "13:00" },
      { dayOfWeek: 1, startTime: "12:30", endTime: "16:00" },
    ];
    const shopPatchResponse = await request.patch("/api/shop/availability", {
      data: overlappingPeriods.map((row) => ({ ...row, isOpen: true })),
    });
    const barberPatchResponse = await request.patch(`/api/barbers/${barber.id}/availability`, {
      data: overlappingPeriods.map((row) => ({ ...row, isWorking: true })),
    });
    expect(shopPatchResponse.status(), await shopPatchResponse.text()).toBe(400);
    expect(barberPatchResponse.status(), await barberPatchResponse.text()).toBe(400);

    const [shopAfterResponse, barberAfterResponse] = await Promise.all([
      request.get("/api/shop/availability"),
      request.get(`/api/barbers/${barber.id}/availability`),
    ]);
    expect(await shopAfterResponse.json()).toEqual(originalShopRows);
    expect(await barberAfterResponse.json()).toEqual(originalBarberRows);
  });
});

test.describe("admin mutation pending states", () => {
  async function createPendingAppointment(
    request: APIRequestContext,
    label: string,
    weeksBack: number,
    hour: number,
  ) {
    await loginAdminRequest(request);
    const startTime = futureThursdayIso(-weeksBack, hour, 0);
    return {
      ...(await createExportAppointment(request, {
        name: `${label} ${Date.now()}`,
        phone: `+35191269${String(weeksBack).padStart(4, "0").slice(-4)}`,
        startTime,
      })),
      startTime,
    };
  }

  async function openAppointmentDetails(page: Page, customerName: string, startTime: string) {
    await loginAdmin(page);
    await selectAgendaDay(page, startTime);
    const appointmentButton = page.getByRole("button", {
      name: new RegExp(`Abrir detalhes da marcação de ${customerName}`),
    }).first();
    await expect(appointmentButton).toBeVisible();
    await appointmentButton.click();
    const detailsDialog = page.getByRole("dialog", { name: "Detalhes da marcação" });
    await expect(detailsDialog).toBeVisible();
    return detailsDialog;
  }

  test("blocks double-submit and competing appointment actions while a slow cash completion is pending", async ({ page, request }) => {
    const { appointment, barber, startTime } = await createPendingAppointment(request, "Pending Dinheiro QA", 9, 9);
    const statusPath = `/api/appointments/${appointment.id}/status`;
    let requestCount = 0;
    let submittedPaymentMethod: string | undefined;
    const responseGate = Promise.withResolvers<void>();

    await page.route((url) => url.pathname === statusPath, async (route) => {
      requestCount += 1;
      submittedPaymentMethod = route.request().postDataJSON()?.paymentMethod;
      await responseGate.promise;
      await route.continue();
    });

    try {
      await page.setViewportSize({ width: 390, height: 844 });
      const detailsDialog = await openAppointmentDetails(page, appointment.customerName, startTime);
      await detailsDialog.getByRole("button", { name: "Feita" }).click();
      const paymentDialog = page.getByRole("alertdialog", { name: "Como foi pago?" });
      await expect(paymentDialog.getByRole("button", { name: "Voltar" })).toBeFocused();
      await page.keyboard.press("Escape");
      await expect(paymentDialog).not.toBeVisible();
      await expect(detailsDialog).toBeVisible();
      await detailsDialog.getByRole("button", { name: "Feita" }).click();
      await expect(paymentDialog).toContainText(
        "Esta escolha fica registada no relatório Excel e permite distinguir os pagamentos em dinheiro, Multibanco, vale/cupão e oferta.",
      );

      await paymentDialog.locator("[data-payment-method]").evaluateAll((buttons) => {
        (buttons[0] as HTMLButtonElement).click();
        (buttons[0] as HTMLButtonElement).click();
        (buttons[1] as HTMLButtonElement).click();
      });

      await expect.poll(() => requestCount).toBe(1);
      await expect(paymentDialog.locator('[data-payment-method="cash"]')).toBeDisabled();
      await expect(paymentDialog.locator('[data-payment-method="card"]')).toBeDisabled();
      await expect(paymentDialog.locator('[data-payment-method="voucher"]')).toBeDisabled();
      await expect(paymentDialog.locator('[data-payment-method="gift"]')).toBeDisabled();
      await expect(page.getByTestId("appointment-action-no-show")).toBeDisabled();
      await expect(page.getByTestId("appointment-action-cancel")).toBeDisabled();
      await expect(page.getByTestId("appointment-action-block-customer")).toBeDisabled();
      await expect(page.getByTestId("appointment-action-edit")).toBeDisabled();
      const pendingOverlay = paymentDialog.getByRole("status", { name: "A processar pagamento..." });
      await expect(paymentDialog).toHaveAttribute("aria-busy", "true");
      await expect(pendingOverlay).toBeVisible();
      await expect(pendingOverlay.locator("img")).toHaveAttribute("src", "/images/logo.jpg");
      await expect(pendingOverlay.locator("span[aria-hidden='true']")).toHaveClass(/animate-spin/);
      await expect(pendingOverlay.locator("img")).not.toHaveClass(/animate-spin/);
      await expectNoHorizontalOverflow(page);

      await page.setViewportSize({ width: 820, height: 1_080 });
      await expect(paymentDialog.getByRole("status", { name: "A processar pagamento..." })).toBeVisible();
      await expectNoHorizontalOverflow(page);
      await page.setViewportSize({ width: 1_440, height: 900 });
      await expect(paymentDialog.getByRole("status", { name: "A processar pagamento..." })).toBeVisible();
      await expectNoHorizontalOverflow(page);

      responseGate.resolve();
      await expect(paymentDialog).not.toBeVisible({ timeout: 7_500 });
      expect(requestCount).toBe(1);
      expect(submittedPaymentMethod).toBe("cash");
      const appointmentResponse = await request.get(`/api/appointments?barberId=${barber.id}&date=${dateKeyFromIso(startTime)}`);
      const updated = (await appointmentResponse.json()).find((candidate: any) => candidate.id === appointment.id);
      expect(updated).toMatchObject({ status: "completed", paymentMethod: "cash" });
    } finally {
      responseGate.resolve();
      await page.unroute((url) => url.pathname === statusPath);
    }
  });

  for (const [paymentMethod, label, weeksBack, hour] of [
    ["card", "Multibanco", 10, 10],
    ["voucher", "Vale/Cupão", 13, 10],
    ["gift", "Oferta", 11, 11],
  ] as const) {
    test(`shows delayed feedback for a slow ${label} completion`, async ({ page, request }) => {
      const { appointment, barber, startTime } = await createPendingAppointment(request, `Pending ${label} QA`, weeksBack, hour);
      const statusPath = `/api/appointments/${appointment.id}/status`;
      let requestCount = 0;
      const responseGate = Promise.withResolvers<void>();

      await page.route((url) => url.pathname === statusPath, async (route) => {
        requestCount += 1;
        await responseGate.promise;
        await route.continue();
      });

      try {
        const detailsDialog = await openAppointmentDetails(page, appointment.customerName, startTime);
        await detailsDialog.getByRole("button", { name: "Feita" }).click();
        const paymentDialog = page.getByRole("alertdialog", { name: "Como foi pago?" });
        await paymentDialog.locator(`[data-payment-method="${paymentMethod}"]`).click();
        await expect.poll(() => requestCount).toBe(1);
        await expect(paymentDialog.getByRole("status", { name: "A processar pagamento..." })).toBeVisible();
        responseGate.resolve();
        await expect(paymentDialog).not.toBeVisible({ timeout: 5_000 });
        expect(requestCount).toBe(1);
        const appointmentResponse = await request.get(`/api/appointments?barberId=${barber.id}&date=${dateKeyFromIso(startTime)}`);
        const updated = (await appointmentResponse.json()).find((candidate: any) => candidate.id === appointment.id);
        expect(updated).toMatchObject({ status: "completed", paymentMethod });
      } finally {
        responseGate.resolve();
        await page.unroute((url) => url.pathname === statusPath);
      }
    });
  }

  test("unlocks payment controls after backend and network errors and permits an explicit retry", async ({ page, request }) => {
    const { appointment, startTime } = await createPendingAppointment(request, "Pending Retry QA", 12, 12);
    const statusPath = `/api/appointments/${appointment.id}/status`;
    let attempt = 0;
    const serverErrorGate = Promise.withResolvers<void>();
    const networkErrorGate = Promise.withResolvers<void>();

    await page.route((url) => url.pathname === statusPath, async (route) => {
      attempt += 1;
      if (attempt === 1) {
        await serverErrorGate.promise;
        await route.fulfill({ status: 500, contentType: "application/json", body: JSON.stringify({ message: "Falha simulada" }) });
        return;
      }
      if (attempt === 2) {
        await networkErrorGate.promise;
        await route.abort("timedout");
        return;
      }
      await route.continue();
    });

    try {
      const detailsDialog = await openAppointmentDetails(page, appointment.customerName, startTime);
      await detailsDialog.getByRole("button", { name: "Feita" }).click();
      const paymentDialog = page.getByRole("alertdialog", { name: "Como foi pago?" });
      const cashButton = paymentDialog.locator('[data-payment-method="cash"]');
      const cardButton = paymentDialog.locator('[data-payment-method="card"]');
      const giftButton = paymentDialog.locator('[data-payment-method="gift"]');

      await cashButton.click();
      await expect.poll(() => attempt).toBe(1);
      await expect(cashButton).toBeDisabled();
      serverErrorGate.resolve();
      await expect(cashButton).toBeEnabled({ timeout: 5_000 });
      await expect(paymentDialog.getByRole("status", { name: "A processar pagamento..." })).not.toBeVisible();
      await expect(page.getByText("Falha simulada", { exact: true })).toBeVisible();
      expect(attempt).toBe(1);

      await cardButton.click();
      await expect.poll(() => attempt).toBe(2);
      await expect(cardButton).toBeDisabled();
      networkErrorGate.resolve();
      await expect(cardButton).toBeEnabled({ timeout: 5_000 });
      await expect(paymentDialog.getByRole("status", { name: "A processar pagamento..." })).not.toBeVisible();
      expect(attempt).toBe(2);

      await giftButton.click();
      await expect(paymentDialog).not.toBeVisible({ timeout: 5_000 });
      expect(attempt).toBe(3);
    } finally {
      serverErrorGate.resolve();
      networkErrorGate.resolve();
      await page.unroute((url) => url.pathname === statusPath);
    }
  });

  test("manual creation and appointment editing each submit only once while their request is slow", async ({ page, request }) => {
    await loginAdminRequest(request);
    const [barbersResponse, servicesResponse] = await Promise.all([
      request.get("/api/barbers"),
      request.get("/api/services"),
    ]);
    const { barber, service } = getCompatibleBarberAndService(
      await barbersResponse.json(),
      await servicesResponse.json(),
    );
    const futureStart = futureThursdayIso(20, 10, 0);
    const manualCustomerName = `Pending Criação QA ${Date.now()}`;
    let manualRequestCount = 0;

    await page.route((url) => url.pathname === "/api/appointments/block", async (route) => {
      manualRequestCount += 1;
      await new Promise((resolve) => setTimeout(resolve, 700));
      await route.continue();
    });

    await loginAdmin(page);
    await selectAgendaDay(page, futureStart);
    await page.getByRole("button", { name: "Nova marcação" }).click();
    const manualDialog = page.getByRole("dialog", { name: "Nova marcação" });
    await selectDialogOption(page, manualDialog, 0, barber.name);
    await selectDialogOption(page, manualDialog, 1, service.name);
    await manualDialog.getByPlaceholder("João").fill(manualCustomerName);
    await manualDialog.locator("#manual-booking-phone").fill("912695799");
    await clickFirstEnabledManualTime(manualDialog);
    const createButton = manualDialog.getByTestId("appointment-block-submit");
    await createButton.evaluate((button) => {
      (button as HTMLButtonElement).click();
      button.closest('[role="group"]')?.querySelector("button")?.click();
      (button as HTMLButtonElement).click();
    });
    await expect(createButton).toBeDisabled();
    await expect(manualDialog.getByRole("status", { name: "A criar marcação..." })).toBeVisible();
    await expect(manualDialog).not.toBeVisible({ timeout: 5_000 });
    expect(manualRequestCount).toBe(1);
    await page.unroute((url) => url.pathname === "/api/appointments/block");

    const appointmentsResponse = await request.get(`/api/appointments?barberId=${barber.id}&date=${dateKeyFromIso(futureStart)}`);
    const createdAppointment = (await appointmentsResponse.json()).find(
      (candidate: any) => candidate.customerName === manualCustomerName,
    );
    expect(createdAppointment).toBeTruthy();

    await selectAgendaDay(page, createdAppointment.startTime);
    await page.getByRole("button", {
      name: new RegExp(`Abrir detalhes da marcação de ${manualCustomerName}`),
    }).first().click();
    const detailsDialog = page.getByRole("dialog", { name: "Detalhes da marcação" });
    await detailsDialog.getByRole("button", { name: "Editar", exact: true }).click();
    const editDialog = page.getByRole("dialog", { name: "Editar marcação" });
    let editRequestCount = 0;
    await page.route((url) => url.pathname === `/api/appointments/${createdAppointment.id}`, async (route) => {
      editRequestCount += 1;
      await new Promise((resolve) => setTimeout(resolve, 700));
      await route.continue();
    });
    const saveButton = editDialog.getByTestId("edit-appointment-save");
    await saveButton.evaluate((button) => {
      (button as HTMLButtonElement).click();
      (button as HTMLButtonElement).click();
    });
    await expect(saveButton).toBeDisabled();
    await expect(editDialog.getByRole("status", { name: "A guardar marcação..." })).toBeVisible();
    await expect(editDialog).not.toBeVisible({ timeout: 5_000 });
    expect(editRequestCount).toBe(1);
    await page.unroute((url) => url.pathname === `/api/appointments/${createdAppointment.id}`);
  });

  test("Extras and service creation reject duplicate submits while their requests are pending", async ({ page }) => {
    await loginAdmin(page);
    await page.getByRole("tab", { name: "Extras", exact: true }).click();
    await page.getByRole("button", { name: "Novo Extra" }).click();
    const extraDialog = page.getByRole("dialog", { name: "Novo Extra" });
    await extraDialog.getByLabel("Nome").fill(`Pending Extra QA ${Date.now()}`);
    await extraDialog.getByLabel("Valor (€)").fill("4,50");
    let extraRequestCount = 0;
    await page.route((url) => url.pathname === "/api/admin/extras", async (route) => {
      if (route.request().method() !== "POST") {
        await route.continue();
        return;
      }
      extraRequestCount += 1;
      await new Promise((resolve) => setTimeout(resolve, 650));
      await route.continue();
    });
    const createExtraButton = extraDialog.getByRole("button", { name: "Criar Extra" });
    await createExtraButton.evaluate((button) => {
      (button as HTMLButtonElement).click();
      (button as HTMLButtonElement).click();
    });
    await expect(createExtraButton).toBeDisabled();
    await expect(extraDialog).not.toBeVisible({ timeout: 5_000 });
    expect(extraRequestCount).toBe(1);
    await page.unroute((url) => url.pathname === "/api/admin/extras");

    await page.getByRole("tab", { name: "Serviços", exact: true }).click();
    await page.getByRole("button", { name: "Adicionar Serviço" }).click();
    const serviceDialog = page.getByRole("dialog", { name: "Novo Serviço" });
    const serviceInputs = serviceDialog.locator("input");
    await serviceInputs.nth(0).fill(`Pending Serviço QA ${Date.now()}`);
    await serviceInputs.nth(3).fill("19.50");
    await serviceInputs.nth(4).fill("30");
    let serviceRequestCount = 0;
    await page.route((url) => url.pathname === "/api/services", async (route) => {
      if (route.request().method() !== "POST") {
        await route.continue();
        return;
      }
      serviceRequestCount += 1;
      await new Promise((resolve) => setTimeout(resolve, 650));
      await route.continue();
    });
    const createServiceButton = serviceDialog.getByRole("button", { name: "Criar Serviço" });
    await createServiceButton.evaluate((button) => {
      (button as HTMLButtonElement).click();
      (button as HTMLButtonElement).click();
    });
    await expect(createServiceButton).toBeDisabled();
    await expect(serviceDialog).not.toBeVisible({ timeout: 5_000 });
    expect(serviceRequestCount).toBe(1);
    await page.unroute((url) => url.pathname === "/api/services");
  });
});

test("Admin runtime identification, daily counters and mobile navigation stay coherent", async ({ page, request }) => {
  expect((await request.get("/api/admin/runtime-status")).status()).toBe(401);
  await loginAdminRequest(request);
  const runtime = await request.get("/api/admin/runtime-status");
  expect(runtime.status()).toBe(200);
  expect(Object.keys(await runtime.json()).sort()).toEqual(["externalSendingDisabled"]);
  const [professionals, services] = await Promise.all([
    request.get("/api/barbers?includeHidden=true").then(r => r.json()),
    request.get("/api/services?includeHidden=true").then(r => r.json()),
  ]);
  const professional = professionals.find((p: any) => p.isVisible !== false);
  const service = services[0];
  const now = new Date();
  const start = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 9);
  const statuses = ["booked", "booked", "completed", "cancelled", "late_cancelled", "no_show", "booked"];
  const entries = statuses.map((status, i) => ({
    id: 92000 + i, locationId: 1, barberId: professional.id, serviceId: i === 6 ? null : service.id,
    serviceNameSnapshot: i === 6 ? null : service.name, servicePriceCentsSnapshot: i === 6 ? null : service.price,
    customerName: `QA Counter ${i} ${"NomeMuitoComprido".repeat(12)}`, customerPhone: i === 6 ? "" : "+12025550180", customerEmail: null,
    status, durationMinutes: 30, paymentMethod: status === "completed" ? "cash" : "pending",
    startTime: new Date(+start + i * 30 * 60000).toISOString(), canManage: true,
  }));
  await page.route("**/api/appointments*", route => {
    if (route.request().method() === "GET" && new URL(route.request().url()).pathname === "/api/appointments") return route.fulfill({ json: entries });
    return route.continue();
  });
  await page.route("**/api/admin/runtime-status", route => route.fulfill({json:{buildSha:"a".repeat(40),externalSendingDisabled:true}}));
  await page.setViewportSize({width:1366,height:900});
  await loginAdmin(page);
  await expect(page.getByTestId("admin-build-version")).toHaveCount(0);
  await expect(page.getByText("Versão aaaaaaaa")).toHaveCount(0);
  await expect(page.getByText("Envios externos desligados",{exact:true})).toBeVisible();
  await expect(page.getByText("Marcadas hoje",{exact:true}).locator("..").getByText("2",{exact:true})).toBeVisible();
  await expect(page.getByTestId("today-status-breakdown")).toHaveText("1 concluída · 2 canceladas · 1 falta");
  const day = localDateKey(start);
  await expect(page.getByTestId(`weekly-agenda-day-count-${day}`).filter({visible:true})).toHaveText("2");
  for (const width of [320,375,390]) {
    await page.setViewportSize({width,height:780});
    const menu=page.getByRole("button",{name:"Menu",exact:true});
    await expect(menu).toBeVisible();
    await expect(page.getByRole("tab",{name:"Agenda",exact:true})).toBeVisible();
    await expect(page.getByRole("tab",{name:"Marcações",exact:true})).toBeVisible();
    await expect(page.getByRole("tab",{name:"Serviços",exact:true})).toBeHidden();
    await menu.click();
    await expect(page.getByRole("tab",{name:"Serviços",exact:true})).toBeVisible();
    await page.getByRole("tab",{name:"Serviços",exact:true}).focus();
    await page.keyboard.press("Escape");
    await expect(menu).toBeFocused();
    await expect(page.getByRole("tab",{name:"Serviços",exact:true})).toBeHidden();
    expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBeLessThanOrEqual(width+1);
    expect(await page.getByText("Próxima marcação",{exact:true}).locator("..").evaluate(element=>element.getBoundingClientRect().right<=innerWidth+1)).toBe(true);
  }
  await page.getByRole("button",{name:"Menu",exact:true}).click();
  await page.getByRole("tab",{name:"Serviços",exact:true}).click();
  await expect(page.getByRole("tabpanel",{name:"Serviços",exact:true})).toBeVisible();
  await expect(page.getByText("Serviços",{exact:true}).filter({visible:true}).first()).toBeVisible();
  await page.reload();
  await expect(page.getByRole("tabpanel",{name:"Serviços",exact:true})).toBeVisible();
  await page.getByRole("tab",{name:"Agenda",exact:true}).click();
  await expect(page.getByTestId("weekly-agenda")).toBeVisible();
});