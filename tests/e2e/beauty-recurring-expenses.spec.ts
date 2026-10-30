import { expect, test, type Page } from "@playwright/test";

async function loginAdmin(page: Page) {
  const response = await page.request.post("/api/admin/login", {
    data: { username: "admin", password: "Playwright-Test-Admin-2026!" },
  });
  expect(response.ok(), await response.text()).toBe(true);
}

async function mockReports(page: Page) {
  await page.route("**/api/admin/dashboard?**", (route) => route.fulfill({
    json: {
      range: { startDate: "2026-10-01", endDate: "2026-10-30", days: 30, barberId: "all" },
      summary: { appointments: 0, completed: 0, booked: 0, cancellations: 0, noShows: 0, revenueCents: 0, nominalCompletedCents: 0, receivedCents: 0, cashCents: 0, cardCents: 0, voucherCents: 0, giftCents: 0, pendingPaymentCents: 0, projectedRevenueCents: 0, extrasRevenueCents: 0, barberRevenueCents: 0, establishmentRevenueCents: 0, commissionCents: 0, chairRentCents: 0, businessExpensesIncluded: true, businessExpensesCents: 0, establishmentResultCents: 0, nominalServiceRevenueCents: 0, nominalExtrasRevenueCents: 0, directCostCents: 0, directMarginCents: 0, averageTicketCents: 0, completionRate: 0, noShowRate: 0, upcomingWeek: 0, inactiveCustomers: 0, busiestHour: null },
      daily: [], barbers: [], services: [], inactiveCustomers: [],
    },
  }));
  await page.route("**/api/admin/export/barbers?**", (route) => route.fulfill({ json: { active: [], historical: [] } }));
}

test("Beauty manages recurring series and scoped occurrence edits on mobile and desktop", async ({ page }, testInfo) => {
  test.setTimeout(60_000);
  await page.setViewportSize({ width: 390, height: 844 });
  await mockReports(page);
  let seriesState: "active" | "paused" | "ended" = "active";
  let draftSeriesVisible = true;
  let failSeriesLoad = true;
  let failOccurrenceSave = true;
  let releaseOccurrenceSave!: () => void;
  const occurrenceSaveGate = new Promise<void>((resolve) => { releaseOccurrenceSave = resolve; });
  const mutationBodies: Array<{ method: string; url: string; body: any }> = [];
  const locationDate = new Date();
  const locationToday = locationDate.toISOString().slice(0, 10);
  const scheduledDate = locationToday;
  locationDate.setUTCDate(locationDate.getUTCDate() + 1);
  const minimumFutureEffectiveFrom = locationDate.toISOString().slice(0, 10);
  const futureDate = new Date();
  futureDate.setDate(futureDate.getDate() + 28);
  const futureEffectiveDate = futureDate.toISOString().slice(0, 10);

  await page.route("**/api/admin/expenses?**", (route) => route.fulfill({
    json: [{
      id: 71,
      locationId: 1,
      category: "rent",
      description: "Renda do espaço",
      amountCents: 45000,
      expenseDate: `${scheduledDate}T00:00:00.000Z`,
      recurrence: "monthly",
      notes: "Contrato principal",
      recurringSeriesId: 9,
      recurringVersionId: 12,
      scheduledDate,
      isOccurrenceOverride: false,
      createdAt: "2026-10-01T00:00:00.000Z",
      updatedAt: "2026-10-01T00:00:00.000Z",
    }],
  }));
  await page.route("**/api/admin/expenses/*/occurrence", async (route) => {
    mutationBodies.push({
      method: route.request().method(),
      url: route.request().url(),
      body: route.request().postDataJSON(),
    });
    if (failOccurrenceSave) {
      failOccurrenceSave = false;
      await occurrenceSaveGate;
      return route.fulfill({ status: 503, json: { message: "Falha temporária ao guardar ocorrência." } });
    }
    await route.fulfill({ status: 200, json: { ok: true } });
  });
  await page.route("**/api/admin/expense-series**", async (route) => {
    const request = route.request();
    if (request.method() !== "GET") {
      const body = request.postData() ? request.postDataJSON() : null;
      mutationBodies.push({ method: request.method(), url: request.url(), body });
      if (request.url().endsWith("/state")) seriesState = body.action === "pause" ? "paused" : body.action === "end" ? "ended" : "active";
      if (request.method() === "DELETE" && request.url().endsWith("/10")) draftSeriesVisible = false;
      await route.fulfill({ status: 200, json: { ok: true } });
      return;
    }
    if (failSeriesLoad) return route.fulfill({ status: 503, json: { message: "Catálogo temporariamente indisponível." } });
    await route.fulfill({ json: [{
      id: 9,
      locationId: 1,
      status: seriesState,
      anchorDate: "2026-10-01",
      endedOn: null,
      occurrenceCount: 1,
      hasOccurrences: true,
      locationToday,
      minimumFutureEffectiveFrom,
      nextOccurrenceDate: futureEffectiveDate,
      currentVersion: { id: 12, effectiveFrom: "2026-10-01", category: "rent", description: "Renda do espaço", amountCents: 45000, recurrence: "monthly", weekday: null, monthDay: 1, notes: "Contrato principal", createdAt: "2026-10-01T09:00:00.000Z" },
      versions: [{ id: 12, effectiveFrom: "2026-10-01", category: "rent", description: "Renda do espaço", amountCents: 45000, recurrence: "monthly", weekday: null, monthDay: 1, notes: "Contrato principal", createdAt: "2026-10-01T09:00:00.000Z" }],
      pauses: [],
      occurrences: [{ id: 71, scheduledDate, category: "rent", description: "Renda do espaço", amountCents: 45000, recurrence: "monthly", notes: "Contrato principal", isOccurrenceOverride: false, updatedAt: "2026-10-01T09:00:00.000Z" }],
    }, ...(draftSeriesVisible ? [{
      id: 10,
      locationId: 1,
      status: "active",
      anchorDate: futureEffectiveDate,
      endedOn: null,
      occurrenceCount: 0,
      hasOccurrences: false,
      locationToday,
      minimumFutureEffectiveFrom,
      nextOccurrenceDate: futureEffectiveDate,
      currentVersion: { id: 13, effectiveFrom: futureEffectiveDate, category: "internet", description: "Subscrição futura", amountCents: 2990, recurrence: "monthly", weekday: null, monthDay: 1, notes: null, createdAt: "2026-10-01T09:00:00.000Z" },
      versions: [{ id: 13, effectiveFrom: futureEffectiveDate, category: "internet", description: "Subscrição futura", amountCents: 2990, recurrence: "monthly", weekday: null, monthDay: 1, notes: null, createdAt: "2026-10-01T09:00:00.000Z" }],
      pauses: [],
      occurrences: [],
    }] : [])] });
  });

  await loginAdmin(page);
  await page.goto("/admin");
  await page.getByRole("tab", { name: "Relatórios", exact: true }).click();
  const manager = page.getByTestId("recurring-expenses-manager");
  await expect(manager.getByRole("alert")).toContainText("Não foi possível carregar as séries");
  failSeriesLoad = false;
  await manager.getByRole("button", { name: "Tentar novamente" }).click();
  await expect(page.getByTestId("recurring-expense-series-9")).toContainText("Renda do espaço");
  await expect(page.getByTestId("recurring-expense-series-9").getByText("Ativa", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Pausar" }).click();
  const pauseDialog = page.getByRole("dialog", { name: "Pausar recorrência" });
  await expect(pauseDialog.getByLabel("Data de início da pausa")).toHaveValue(minimumFutureEffectiveFrom);
  await expect(pauseDialog.getByLabel("Data de início da pausa")).toHaveAttribute("min", minimumFutureEffectiveFrom);
  await expect(pauseDialog.getByLabel("Data de retoma da série")).toHaveAccessibleDescription(/Sem data de retoma/);
  await page.screenshot({ path: testInfo.outputPath("recurring-pause-mobile.png"), animations: "disabled" });
  await pauseDialog.getByRole("button", { name: "Confirmar pausa" }).click();
  await expect.poll(() => mutationBodies.some((entry) => entry.url.endsWith("/api/admin/expense-series/9/state")
    && entry.body.action === "pause"
    && entry.body.effectiveFrom === minimumFutureEffectiveFrom
    && entry.body.resumeOn === null)).toBe(true);

  await page.getByRole("button", { name: "Editar ocorrência Renda do espaço" }).click();
  const dialog = page.getByRole("dialog", { name: "Editar despesa recorrente" });
  await expect(dialog.getByLabel("Âmbito da alteração")).toContainText("Apenas esta ocorrência");
  await expect(dialog.getByLabel("Âmbito da alteração")).toHaveAccessibleDescription(/corrigida individualmente/);
  await dialog.getByLabel("Âmbito da alteração").click();
  await expect(page.getByRole("option", { name: "Esta e as seguintes" })).toHaveAttribute("data-disabled");
  await page.keyboard.press("Escape");
  await dialog.getByLabel("Valor da ocorrência").fill("475,00");
  const saveOccurrence = dialog.getByRole("button", { name: "Guardar", exact: true });
  await saveOccurrence.evaluate((button) => { (button as HTMLButtonElement).click(); (button as HTMLButtonElement).click(); });
  await expect(saveOccurrence).toBeDisabled();
  await expect(saveOccurrence).toHaveAttribute("aria-busy", "true");
  releaseOccurrenceSave();
  await expect(page.getByText("Falha temporária ao guardar ocorrência.", { exact: true })).toBeVisible();
  await expect(dialog.getByLabel("Valor da ocorrência")).toHaveValue("475,00");
  await expect(saveOccurrence).toBeEnabled();
  expect(mutationBodies.filter((entry) => entry.url.endsWith("/occurrence"))).toHaveLength(1);
  await page.screenshot({ path: testInfo.outputPath("recurring-occurrence-mobile.png"), animations: "disabled" });
  await saveOccurrence.click();
  await expect(dialog).toHaveCount(0);
  const occurrenceMutations = mutationBodies.filter((entry) => entry.url.endsWith("/occurrence"));
  expect(occurrenceMutations).toHaveLength(2);
  expect(occurrenceMutations[1].body).toEqual(occurrenceMutations[0].body);
  await expect.poll(() => mutationBodies.some((entry) => entry.url.endsWith("/api/admin/expenses/71/occurrence") && entry.body.amountCents === 47500)).toBe(true);

  await page.getByTestId("recurring-expense-series-9").getByRole("button", { name: "Editar futuro" }).click();
  const futureDialog = page.getByRole("dialog", { name: "Alterar esta e as ocorrências seguintes" });
  await expect(futureDialog.getByLabel("Data de efeito da série")).toHaveAttribute("min", minimumFutureEffectiveFrom);
  await futureDialog.getByLabel("Data de efeito da série").fill(futureEffectiveDate);
  await futureDialog.getByLabel("Valor da série").fill("500,00");
  await futureDialog.getByRole("button", { name: "Guardar alteração futura" }).click();
  await expect.poll(() => mutationBodies.some((entry) => entry.url.endsWith("/api/admin/expense-series/9/versions")
    && entry.body.effectiveFrom === futureEffectiveDate
    && entry.body.amountCents === 50000)).toBe(true);

  const draftCard = page.getByTestId("recurring-expense-series-10");
  await expect(draftCard.getByRole("button", { name: "Editar", exact: true })).toBeVisible();
  await expect(draftCard.getByRole("button", { name: "Apagar", exact: true })).toBeVisible();
  await draftCard.getByRole("button", { name: "Editar", exact: true }).click();
  const draftDialog = page.getByRole("dialog", { name: "Editar série recorrente" });
  await expect(draftDialog).toContainText("ainda não teve impacto financeiro");
  await draftDialog.getByRole("button", { name: "Cancelar" }).click();
  await draftCard.getByRole("button", { name: "Apagar", exact: true }).click();
  const confirmation = page.getByRole("alertdialog", { name: "Apagar esta série sem histórico?" });
  await expect(confirmation.getByRole("button", { name: "Cancelar", exact: true })).toBeFocused();
  await confirmation.getByRole("button", { name: "Cancelar", exact: true }).click();
  expect(mutationBodies.some((entry) => entry.method === "DELETE")).toBe(false);
  await expect(draftCard.getByRole("button", { name: "Apagar", exact: true })).toBeFocused();
  await draftCard.getByRole("button", { name: "Apagar", exact: true }).click();
  await confirmation.getByRole("button", { name: "Apagar série", exact: true }).click();
  await expect.poll(() => mutationBodies.some((entry) => entry.method === "DELETE" && entry.url.endsWith("/api/admin/expense-series/10"))).toBe(true);

  expect(await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 1)).toBe(false);
  await page.setViewportSize({ width: 1440, height: 1000 });
  const seriesCard = page.getByTestId("recurring-expense-series-9");
  const secondary = seriesCard.getByText(/^Desde /);
  await expect.poll(() => secondary.evaluate((element) => {
    const surface = element.closest('[data-testid^="recurring-expense-series-"]')!;
    const luminance = (color: string) => {
      const rgb = color.match(/[\d.]+/g)!.slice(0, 3).map(Number).map((value) => value / 255)
        .map((value) => value <= .04045 ? value / 12.92 : ((value + .055) / 1.055) ** 2.4);
      return .2126 * rgb[0] + .7152 * rgb[1] + .0722 * rgb[2];
    };
    const a = luminance(getComputedStyle(element).color);
    const b = luminance(getComputedStyle(surface).backgroundColor);
    return (Math.max(a, b) + .05) / (Math.min(a, b) + .05);
  })).toBeGreaterThanOrEqual(4.5);
  await seriesCard.getByRole("button", { name: "Retomar", exact: true }).click();
  await expect(seriesCard.getByText("Ativa", { exact: true })).toBeVisible();
  await seriesCard.getByRole("button", { name: "Terminar", exact: true }).click();
  const endDialog = page.getByRole("dialog", { name: "Terminar recorrência" });
  await expect(endDialog.getByLabel("Data de término da série")).toHaveValue(futureEffectiveDate);
  await endDialog.getByRole("button", { name: "Confirmar término" }).click();
  await expect(seriesCard.getByText("Terminada", { exact: true })).toBeVisible();
  expect(mutationBodies).toEqual(expect.arrayContaining([
    expect.objectContaining({ body: { action: "resume", effectiveFrom: locationToday } }),
    expect.objectContaining({ body: { action: "end", effectiveFrom: futureEffectiveDate } }),
  ]));
  await seriesCard.locator("summary").focus();
  await page.keyboard.press("Enter");
  await expect(seriesCard.locator("details")).toHaveAttribute("open", "");
  await expect(seriesCard.getByText("Alterações da série", { exact: true })).toBeVisible();
  await manager.getByLabel("Filtrar séries por estado").click();
  await page.getByRole("option", { name: "Ativas", exact: true }).click();
  await expect(manager.getByText("Ainda não existem séries neste estado.")).toBeVisible();
  await manager.getByLabel("Filtrar séries por estado").click();
  await page.getByRole("option", { name: "Terminadas", exact: true }).click();
  await expect(seriesCard).toBeVisible();
  await manager.screenshot({ path: testInfo.outputPath("recurring-series-desktop.png"), animations: "disabled" });
  expect(await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 1)).toBe(false);
});

test("Beauty recurrence selector creates a canonical series instead of a labelled one-off", async ({ page }, testInfo) => {
  await mockReports(page);
  const mutations: any[] = [];
  await page.route("**/api/admin/expenses?**", (route) => route.fulfill({ json: [] }));
  await page.route("**/api/admin/expense-series**", async (route) => {
    if (route.request().method() === "GET") return route.fulfill({ json: [] });
    mutations.push(route.request().postDataJSON());
    return route.fulfill({ status: 201, json: { series: { id: 1 }, version: { id: 1 } } });
  });
  await loginAdmin(page);
  await page.goto("/admin");
  await page.getByRole("tab", { name: "Relatórios", exact: true }).click();
  const form = page.getByTestId("expense-entry-form");
  await form.getByLabel("Descrição", { exact: true }).fill("Subscrição mensal");
  await form.getByLabel("Valor", { exact: true }).fill("29,90");
  const dateTrigger = form.getByRole("button", { name: /^Data:/ });
  await dateTrigger.click();
  await expect(page.getByRole("grid")).toBeVisible();
  await page.getByRole("grid").evaluate((element) => Promise.all(element.closest('[data-ui="popover"]')!.getAnimations().map((animation) => animation.finished)));
  await page.keyboard.press("Escape");
  await expect(dateTrigger).toBeFocused();
  expect(mutations).toHaveLength(0);
  await form.getByRole("combobox", { name: "Recorrência", exact: true }).click();
  await page.getByRole("option", { name: "Mensal", exact: true }).click();
  await page.setViewportSize({ width: 390, height: 844 });
  await form.screenshot({ path: testInfo.outputPath("expense-entry-mobile.png"), animations: "disabled" });
  await page.getByRole("button", { name: "Registar despesa" }).click();
  await expect.poll(() => mutations.length).toBe(1);
  expect(mutations[0]).toMatchObject({ description: "Subscrição mensal", amountCents: 2990, recurrence: "monthly" });
  expect(mutations[0].startDate).toMatch(/^\d{4}-\d{2}-\d{2}$/);
  expect(mutations[0].idempotencyKey).toMatch(/^[0-9a-f-]{36}$/);
  expect(mutations[0].expenseDate).toBeUndefined();
});
