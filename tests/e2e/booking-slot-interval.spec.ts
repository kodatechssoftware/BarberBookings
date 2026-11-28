import { expect, test } from "@playwright/test";

const lisbonDateTimeFormatter = new Intl.DateTimeFormat("en-GB", {
  timeZone: "Europe/Lisbon",
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
  hourCycle: "h23",
});

function lisbonParts(instant: Date) {
  const parts = lisbonDateTimeFormatter.formatToParts(instant);
  const value = (type: string) => Number(parts.find((part) => part.type === type)?.value);
  return {
    year: value("year"),
    month: value("month"),
    day: value("day"),
    hour: value("hour"),
    minute: value("minute"),
  };
}

function lisbonDateTimeIso(date: Date, hour: number, minute = 0) {
  const localTimeAsUtc = Date.UTC(
    date.getUTCFullYear(),
    date.getUTCMonth(),
    date.getUTCDate(),
    hour,
    minute,
  );
  let instant = localTimeAsUtc;
  for (let attempt = 0; attempt < 2; attempt += 1) {
    const local = lisbonParts(new Date(instant));
    const representedLocalAsUtc = Date.UTC(
      local.year,
      local.month - 1,
      local.day,
      local.hour,
      local.minute,
    );
    instant += localTimeAsUtc - representedLocalAsUtc;
  }
  return new Date(instant).toISOString();
}

function futureThursdayDate(weeksAhead: number) {
  const today = lisbonParts(new Date());
  const date = new Date(Date.UTC(today.year, today.month - 1, today.day));
  const daysUntilThursday = (4 - date.getUTCDay() + 7) % 7 || 7;
  date.setUTCDate(date.getUTCDate() + daysUntilThursday + weeksAhead * 7);
  return date;
}

function futureThursdayIso(weeksAhead: number, hour: number, minute = 0) {
  return lisbonDateTimeIso(futureThursdayDate(weeksAhead), hour, minute);
}

function futureSummerThursdayDate(maxDate: string) {
  const today = lisbonParts(new Date());
  const todayDate = Date.UTC(today.year, today.month - 1, today.day);
  const [maxYear, maxMonth, maxDay] = maxDate.split("-").map(Number);
  const maxDateValue = Date.UTC(maxYear, maxMonth - 1, maxDay);
  let summerThursday = new Date(Date.UTC(today.year, 6, 1));
  summerThursday.setUTCDate(
    summerThursday.getUTCDate() + (4 - summerThursday.getUTCDay() + 7) % 7,
  );
  if (summerThursday.getTime() <= todayDate) {
    summerThursday = new Date(Date.UTC(today.year + 1, 6, 1));
    summerThursday.setUTCDate(
      summerThursday.getUTCDate() + (4 - summerThursday.getUTCDay() + 7) % 7,
    );
  }
  return summerThursday.getTime() <= maxDateValue ? summerThursday : null;
}

test("60-minute runtime config governs public, Admin, customer-token reschedule UI and recurring temporal choices", async ({ page, request }) => {
  const configResponse = await request.get("/api/multi-location/config");
  expect(configResponse.ok(), await configResponse.text()).toBe(true);
  expect(await configResponse.json()).toMatchObject({
    enabled: false,
    bookingSlotIntervalMinutes: 60,
  });

  const categoryLogin = await request.post("/api/admin/login", {
    data: { username: "admin", password: "Playwright-Test-Admin-2026!" },
  });
  expect(categoryLogin.ok(), await categoryLogin.text()).toBe(true);

  const createCategory = async (name: string) => {
    const response = await request.post("/api/service-categories", { data: { name } });
    expect(response.status(), await response.text()).toBe(201);
    return response.json();
  };
  const createService = async (name: string, categoryId: number | null) => {
    const response = await request.post("/api/services", {
      data: {
        name,
        description: `${name} descrição`,
        price: 1500,
        duration: 30,
        isVisible: true,
        categoryId,
      },
    });
    expect(response.status(), await response.text()).toBe(201);
    return response.json();
  };
  const createBarber = async (name: string, serviceIds: number[]) => {
    const response = await request.post("/api/barbers", {
      data: {
        name,
        specialty: "Categorias QA",
        bio: "Teste de categorias no Booking",
        color: "#4f46e5",
        isVisible: true,
        serviceIds,
      },
    });
    expect(response.status(), await response.text()).toBe(201);
    return response.json();
  };

  const categoryA = await createCategory("Categoria A booking QA");
  const categoryB = await createCategory("Categoria B booking QA");
  const service1 = await createService("Serviço 1 categorias QA", categoryA.id);
  const service = await createService("Serviço 2 categorias QA", categoryA.id);
  const service3 = await createService("Serviço 3 categorias QA", categoryB.id);
  const uncategorizedService = await createService("Serviço 4 categorias QA", null);

  await page.goto("/admin");
  await page.getByPlaceholder("Introduza o email ou nome de utilizador").fill("admin");
  await page.locator('input[type="password"]').fill("Playwright-Test-Admin-2026!");
  await page.getByRole("button", { name: "Entrar" }).click();
  await page.getByRole("tab", { name: "Serviços" }).click();
  const unassignedServiceCard = page.getByTestId(`admin-service-card-${service.id}`);
  await expect(unassignedServiceCard.getByText(
    "Para este serviço aparecer nas marcações online, associe-o a pelo menos um barbeiro visível na área Equipa.",
    { exact: true },
  )).toBeVisible();

  await createBarber("Barbeiro categorias completas QA", [service1.id, service.id, service3.id, uncategorizedService.id]);
  const barber = await createBarber("Barbeiro categorias parciais QA", [service1.id, service.id, uncategorizedService.id]);
  const shopHours = Array.from({ length: 7 }, (_, dayOfWeek) => ({
    dayOfWeek,
    startTime: "08:00",
    endTime: "20:00",
    isOpen: true,
  }));
  const professionalHours = Array.from({ length: 7 }, (_, dayOfWeek) => ({
    dayOfWeek,
    startTime: "08:00",
    endTime: "20:00",
    isWorking: true,
  }));
  const shopHoursResponse = await request.patch("/api/shop/availability", { data: shopHours });
  expect(shopHoursResponse.ok(), await shopHoursResponse.text()).toBe(true);
  const professionalHoursResponse = await request.patch(`/api/barbers/${barber.id}/availability`, { data: professionalHours });
  expect(professionalHoursResponse.ok(), await professionalHoursResponse.text()).toBe(true);

  await page.reload();
  await page.getByRole("tab", { name: "Serviços" }).click();
  const assignedServiceCard = page.getByTestId(`admin-service-card-${service.id}`);
  await expect(assignedServiceCard.getByText("Para este serviço aparecer nas marcações online,", { exact: false })).toHaveCount(0);

  const catalogue = await (await request.get("/api/services")).json();
  expect(catalogue.find((item: any) => item.id === service.id)).toMatchObject({
    categoryId: categoryA.id,
    category: { id: categoryA.id, name: "Categoria A booking QA" },
  });
  expect(catalogue.find((item: any) => item.id === service3.id)).toMatchObject({
    categoryId: categoryB.id,
    category: { id: categoryB.id, name: "Categoria B booking QA" },
  });
  expect(catalogue.find((item: any) => item.id === uncategorizedService.id)).not.toHaveProperty("category");

  await page.goto("/");
  const homeServices = page.locator("#services");
  await expect(homeServices.getByRole("heading", { name: categoryA.name, exact: true })).toBeVisible();
  await expect(homeServices.getByRole("heading", { name: categoryB.name, exact: true })).toBeVisible();
  await expect(homeServices.getByRole("heading", { name: "Outros serviços", exact: true })).toBeVisible();
  await page.getByRole("link", { name: "Marcar agora", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Seleciona o barbeiro" })).toBeVisible();
  await page.getByRole("radio", { name: "Sem preferência", exact: true }).click();
  await page.getByRole("button", { name: "Seguinte" }).click();
  await expect(page.getByRole("heading", { name: "Selecione o Serviço" })).toBeVisible();
  await expect(page.getByRole("heading", { name: categoryA.name, exact: true })).toBeVisible();
  await expect(page.getByRole("heading", { name: categoryB.name, exact: true })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Outros serviços", exact: true })).toBeVisible();

  await page.goto("/book");
  await page.getByRole("radio", { name: barber.name, exact: true }).click();
  await page.getByRole("button", { name: "Seguinte" }).click();
  await expect(page.getByRole("heading", { name: categoryA.name, exact: true })).toBeVisible();
  await expect(page.getByRole("heading", { name: categoryB.name, exact: true })).toHaveCount(0);
  await expect(page.getByRole("radio", { name: service3.name, exact: true })).toHaveCount(0);
  await expect(page.getByRole("heading", { name: "Outros serviços", exact: true })).toBeVisible();
  await expect(page.getByRole("radio", { name: uncategorizedService.name, exact: true })).toBeVisible();
  await page.getByRole("radio", { name: service.name, exact: true }).click();
  await page.getByRole("button", { name: "Seguinte" }).click();
  await expect(page.getByRole("heading", { name: "Selecione a Data" })).toBeVisible();
  await expect(page.getByRole("button", { name: /^\d{2}:(15|30|45)h$/ })).toHaveCount(0);
  const firstHourlySlot = page.locator("button:not([disabled])").filter({ hasText: /^\d{2}:00h$/ }).first();
  await expect(firstHourlySlot).toBeVisible();
  await firstHourlySlot.click();
  await page.getByRole("button", { name: "Seguinte" }).click();
  await expect(page.getByText("Resumo da Marcação")).toBeVisible();
  await page.getByPlaceholder("O seu nome").fill("Categorias e intervalo 60 QA");
  await page.getByPlaceholder("912 345 678").fill("912610000");
  await page.getByPlaceholder("exemplo@email.com").fill("categorias-intervalo@example.test");
  const categorizedBookingResponse = page.waitForResponse((response) =>
    response.url().endsWith("/api/appointments") && response.request().method() === "POST",
  );
  await page.getByRole("button", { name: "Confirmar" }).click();
  const categorizedBooking = await categorizedBookingResponse;
  expect(categorizedBooking.status(), await categorizedBooking.text()).toBe(201);
  expect(await categorizedBooking.json()).toMatchObject({ serviceId: service.id, barberId: barber.id });
  await expect(page.getByRole("heading", { name: "Marcação Confirmada!" })).toBeVisible();

  const uiDate = futureThursdayIso(8, 15).slice(0, 10);
  await page.goto(`/book?barberId=${barber.id}&serviceId=${service.id}&date=${uiDate}&time=15:30`);
  await expect(page.getByRole("heading", { name: "Horários disponíveis", exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: "15:30h", exact: true })).toHaveCount(0);
  await expect(page.getByRole("button", { name: /15:00h|16:00h/, exact: true }).first()).toBeVisible();

  const bookingWindowResponse = await request.get("/api/public-booking-window");
  expect(bookingWindowResponse.ok(), await bookingWindowResponse.text()).toBe(true);
  const bookingWindow = await bookingWindowResponse.json();
  const rescheduleDate = futureSummerThursdayDate(bookingWindow.maxDate) ?? futureThursdayDate(3);
  const originalAppointmentStartUtc = lisbonDateTimeIso(rescheduleDate, 15);
  const selectedRescheduleStartUtc = lisbonDateTimeIso(rescheduleDate, 16);
  const occupiedAppointmentStartUtc = lisbonDateTimeIso(rescheduleDate, 17);
  const invalidPublic = await request.post("/api/appointments", { data: {
    barberId: barber.id,
    serviceId: service.id,
    startTime: futureThursdayIso(3, 15, 30),
    customerName: "Intervalo público inválido",
    customerPhone: "+351912610001",
    customerEmail: "intervalo-invalido@example.test",
  } });
  expect(invalidPublic.status(), await invalidPublic.text()).toBe(400);
  expect(await invalidPublic.json()).toMatchObject({ field: "startTime" });

  const validPublic = await request.post("/api/appointments", { data: {
    barberId: barber.id,
    serviceId: service.id,
    startTime: originalAppointmentStartUtc,
    customerName: "Intervalo público válido",
    customerPhone: "+351912610002",
    customerEmail: "intervalo-valido@example.test",
  } });
  expect(validPublic.status(), await validPublic.text()).toBe(201);
  const publicAppointment = await validPublic.json();
  const conflictingAppointment = await request.post("/api/appointments", { data: {
    barberId: barber.id,
    serviceId: service.id,
    startTime: occupiedAppointmentStartUtc,
    customerName: "Conflito reagendamento QA",
    customerPhone: "+351912610007",
    customerEmail: "conflito-reagendamento@example.test",
  } });
  expect(conflictingAppointment.status(), await conflictingAppointment.text()).toBe(201);

  await page.goto(`/reschedule/${publicAppointment.cancelToken}`);
  await expect(page.getByRole("heading", { name: "Nova hora", exact: true })).toBeVisible();
  const originalAppointmentSlot = page.getByRole("button", { name: "15:00h", exact: true });
  const selectedRescheduleSlot = page.getByRole("button", { name: "16:00h", exact: true });
  const occupiedSlot = page.getByRole("button", { name: "17:00h", exact: true });
  await expect(originalAppointmentSlot).toBeEnabled();
  await expect(selectedRescheduleSlot).toBeEnabled();
  await expect(occupiedSlot).toBeDisabled();
  await expect(page.getByRole("button", { name: "15:30h", exact: true })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "20:00h", exact: true })).toHaveCount(0);
  await selectedRescheduleSlot.click();
  const uiRescheduleResponse = page.waitForResponse((response) =>
    response.url().endsWith(`/api/appointments/reschedule/${publicAppointment.cancelToken}`)
    && response.request().method() === "POST",
  );
  await page.getByRole("button", { name: "Confirmar nova data", exact: true }).click();
  const uiReschedule = await uiRescheduleResponse;
  expect(uiReschedule.status(), await uiReschedule.text()).toBe(200);
  await expect(page.getByRole("heading", { name: "Marcação reagendada", exact: true })).toBeVisible();
  const persistedAppointment = await (await request.get(`/api/appointments/token/${publicAppointment.cancelToken}`)).json();
  expect(new Date(persistedAppointment.startTime).getTime()).toBe(new Date(selectedRescheduleStartUtc).getTime());

  const invalidReschedule = await request.post(`/api/appointments/reschedule/${publicAppointment.cancelToken}`, {
    data: { startTime: futureThursdayIso(4, 15, 30) },
  });
  expect(invalidReschedule.status(), await invalidReschedule.text()).toBe(400);

  const validRescheduleStart = futureThursdayIso(4, 15);
  const validReschedule = await request.post(`/api/appointments/reschedule/${publicAppointment.cancelToken}`, {
    data: { startTime: validRescheduleStart },
  });
  expect(validReschedule.status(), await validReschedule.text()).toBe(200);
  expect(await validReschedule.json()).toMatchObject({
    id: publicAppointment.id,
    startTime: validRescheduleStart,
  });

  const login = await request.post("/api/admin/login", {
    data: { username: "admin", password: "Playwright-Test-Admin-2026!" },
  });
  expect(login.ok(), await login.text()).toBe(true);

  let publicAppointmentEvents = await (await request.get(
    `/api/admin/dev/notifications/appointment/${publicAppointment.id}`,
  )).json();
  expect(publicAppointmentEvents.map((event: any) => event.eventType)).toEqual([
    "appointment_confirmation",
    "appointment_rescheduled",
    "appointment_rescheduled",
  ]);

  const invalidManual = await request.post("/api/appointments/block", { data: {
    barberId: barber.id,
    serviceId: service.id,
    startTime: futureThursdayIso(5, 16, 30),
    name: "Manual inválida",
    phone: "+351912610003",
    customerEmail: "manual-invalida@example.test",
    isManualBooking: true,
    allowOutsideHours: false,
  } });
  expect(invalidManual.status(), await invalidManual.text()).toBe(400);

  const validManual = await request.post("/api/appointments/block", { data: {
    barberId: barber.id,
    serviceId: service.id,
    startTime: futureThursdayIso(5, 16),
    name: "Manual válida",
    phone: "+351912610004",
    customerEmail: "manual-valida@example.test",
    isManualBooking: true,
    allowOutsideHours: false,
  } });
  expect(validManual.status(), await validManual.text()).toBe(201);

  const invalidRecurring = await request.post("/api/appointments/block", { data: {
    barberId: barber.id,
    serviceId: service.id,
    startTime: futureThursdayIso(6, 17, 30),
    name: "Recorrência inválida",
    phone: "+351912610005",
    customerEmail: "recorrencia-invalida@example.test",
    isManualBooking: true,
    isRecurring: true,
    recurringWeeks: 2,
    recurringMonths: 1,
    allowOutsideHours: false,
  } });
  expect(invalidRecurring.status(), await invalidRecurring.text()).toBe(400);

  const validRecurring = await request.post("/api/appointments/block", { data: {
    barberId: barber.id,
    serviceId: service.id,
    startTime: futureThursdayIso(6, 17),
    name: "Recorrência válida",
    phone: "+351912610006",
    customerEmail: "recorrencia-valida@example.test",
    isManualBooking: true,
    isRecurring: true,
    recurringWeeks: 2,
    recurringMonths: 1,
    allowOutsideHours: false,
  } });
  expect(validRecurring.status(), await validRecurring.text()).toBe(201);

  const sameTimeUpdate = await request.patch(`/api/appointments/${publicAppointment.id}`, { data: {
    startTime: validRescheduleStart,
    barberId: barber.id,
    serviceId: service.id,
  } });
  expect(sameTimeUpdate.status(), await sameTimeUpdate.text()).toBe(200);

  const invalidAdminMove = await request.patch(`/api/appointments/${publicAppointment.id}`, { data: {
    startTime: futureThursdayIso(7, 15, 30),
  } });
  expect(invalidAdminMove.status(), await invalidAdminMove.text()).toBe(400);

  publicAppointmentEvents = await (await request.get(
    `/api/admin/dev/notifications/appointment/${publicAppointment.id}`,
  )).json();
  expect(publicAppointmentEvents.map((event: any) => event.eventType)).toEqual([
    "appointment_confirmation",
    "appointment_rescheduled",
    "appointment_rescheduled",
  ]);

  const validAdminMoveStart = futureThursdayIso(7, 15);
  const validAdminMove = await request.patch(`/api/appointments/${publicAppointment.id}`, { data: {
    startTime: validAdminMoveStart,
  } });
  expect(validAdminMove.status(), await validAdminMove.text()).toBe(200);
  expect(await validAdminMove.json()).toMatchObject({ startTime: validAdminMoveStart });
  publicAppointmentEvents = await (await request.get(
    `/api/admin/dev/notifications/appointment/${publicAppointment.id}`,
  )).json();
  expect(publicAppointmentEvents.map((event: any) => event.eventType)).toEqual([
    "appointment_confirmation",
    "appointment_rescheduled",
    "appointment_rescheduled",
    "appointment_rescheduled",
  ]);

  const cancellation = await request.patch(`/api/appointments/${publicAppointment.id}/status`, { data: {
    status: "cancelled",
    expectedStatus: "booked",
  } });
  expect(cancellation.status(), await cancellation.text()).toBe(200);
  publicAppointmentEvents = await (await request.get(
    `/api/admin/dev/notifications/appointment/${publicAppointment.id}`,
  )).json();
  expect(publicAppointmentEvents.map((event: any) => event.eventType)).toEqual([
    "appointment_confirmation",
    "appointment_rescheduled",
    "appointment_rescheduled",
    "appointment_rescheduled",
    "appointment_cancelled",
  ]);
});
