import { expect, test } from "@playwright/test";

test("Admin tabs preserve panels, keyboard traversal and focus inside horizontal scrolling", async ({ page }, testInfo) => {
  await page.request.post("/api/admin/login", { data: { username: "admin", password: "Playwright-Test-Admin-2026!" } });
  await page.route("**/api/admin/expense-series*", (route) => route.fulfill({ json: [] }));
  await page.setViewportSize({ width: 320, height: 844 });
  await page.goto("/admin");
  const list = page.getByRole("tablist", { name: "Secções de administração" });
  const first = list.getByRole("tab", { name: "Agenda", exact: true });
  const last = list.getByRole("tab", { name: "Relatórios", exact: true });
  await expect(list).toHaveCSS("scrollbar-width", "thin");
  await expect(list).toHaveCSS("touch-action", "auto");
  await first.focus();
  await page.keyboard.press("End");
  await expect(last).toBeFocused();
  await expect(last).toHaveAttribute("aria-selected", "true");
  await expect(last).toBeInViewport({ ratio: 1 });
  await expect(last).toHaveCSS("outline-width", "2px");
  await expect(last).toHaveCSS("outline-offset", "2px");
  const layout = await last.evaluate((element) => {
    const rect = element.getBoundingClientRect();
    const list = element.closest('[role="tablist"]') as HTMLElement;
    const parent = list.getBoundingClientRect();
    return { top: rect.top - parent.top, bottom: parent.bottom - rect.bottom, left: rect.left - parent.left, right: parent.right - rect.right, scroll: list.scrollLeft };
  });
  expect(layout.scroll).toBeGreaterThan(0);
  for (const side of [layout.top, layout.bottom, layout.left, layout.right]) expect(side).toBeGreaterThanOrEqual(4);
  await page.keyboard.press("Tab");
  const reports = page.getByRole("tabpanel", { name: "Relatórios", exact: true });
  await expect(reports).toBeFocused();
  await expect(reports).toHaveCSS("outline-style", "solid");
  await expect(page.getByTestId("weekly-agenda")).toHaveCount(0);
  await last.focus();
  await page.keyboard.press("Home");
  await expect(first).toBeFocused();
  await expect(first).toHaveAttribute("aria-selected", "true");
  await expect(page.getByTestId("weekly-agenda")).toBeVisible();
  await page.keyboard.down("ArrowRight");
  await expect(list.getByRole("tab", { name: "Marcações", exact: true })).toBeFocused();
  await page.keyboard.up("ArrowRight");
  await expect(page.getByRole("heading", { name: "Lista de marcações" })).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await page.screenshot({ path: testInfo.outputPath("admin-navigation-320.png"), animations: "disabled" });
});

test("appointment filter composition preserves query scope, date and separate agenda status", async ({ page }, testInfo) => {
  await page.request.post("/api/admin/login", { data: { username: "admin", password: "Playwright-Test-Admin-2026!" } });
  const professionals = await (await page.request.get("/api/barbers?includeHidden=true")).json();
  const services = await (await page.request.get("/api/services?includeHidden=true")).json();
  const [first, second] = professionals.filter((item: any) => item.isVisible !== false);
  expect(second).toBeTruthy();
  const [service] = services;
  const today = new Date();
  const dateKey = (date: Date) => date.toLocaleDateString("en-CA", { timeZone: "Europe/Lisbon" });
  const tomorrow = new Date(today); tomorrow.setDate(tomorrow.getDate() + 1);
  const yesterday = new Date(today); yesterday.setDate(yesterday.getDate() - 1);
  const todayKey = dateKey(today), tomorrowKey = dateKey(tomorrow), yesterdayKey = dateKey(yesterday);
  const fixtures = [
    { id: 8901, day: todayKey, barberId: first.id, status: "booked", customerName: "Kit hoje" },
    { id: 8902, day: todayKey, barberId: first.id, status: "completed", customerName: "Kit concluída" },
    { id: 8903, day: tomorrowKey, barberId: second.id, status: "booked", customerName: "Kit amanhã" },
    { id: 8904, day: yesterdayKey, barberId: first.id, status: "booked", customerName: "Kit ontem" },
  ].map(({ day, ...item }) => ({ ...item, locationId: 1, serviceId: service.id, startTime: `${day}T10:00:00.000Z`, durationMinutes: 30, customerPhone: "", customerEmail: null, serviceNameSnapshot: service.name, servicePriceCentsSnapshot: service.price, paymentMethod: "pending", canManage: true }));
  const queries: URL[] = [];
  const mutations: string[] = [];
  page.on("request", (request) => {
    if (new URL(request.url()).pathname.startsWith("/api/appointments") && !["GET", "HEAD"].includes(request.method())) mutations.push(request.method());
  });
  await page.route((url) => url.pathname === "/api/appointments", (route) => {
    const url = new URL(route.request().url());
    queries.push(url);
    const date = url.searchParams.get("date"), barberId = url.searchParams.get("barberId");
    return route.fulfill({ json: fixtures.filter((item) => (!date || item.startTime.startsWith(date)) && (!barberId || String(item.barberId) === barberId)) });
  });
  await page.setViewportSize({ width: 1440, height: 1000 });
  await page.goto("/admin");
  await page.getByRole("tab", { name: "Marcações", exact: true }).click();
  const filters = page.getByRole("group", { name: "Filtros das marcações", exact: true });
  const choice = filters.getByRole("radiogroup", { name: "Vista das marcações" });
  const row = (name: string) => page.getByRole("button", { name: new RegExp(`Abrir detalhes da marcação de ${name},`) });
  await expect(row("Kit hoje")).toBeVisible();
  await expect(row("Kit concluída")).toBeVisible();
  await expect(row("Kit amanhã")).toHaveCount(0);
  await choice.getByRole("radio", { name: "Dia", exact: true }).focus();
  await page.keyboard.down("ArrowRight");
  const upcoming = choice.getByRole("radio", { name: "Próximas", exact: true });
  await expect(upcoming).toBeChecked();
  await page.keyboard.up("ArrowRight");
  await expect(row("Kit amanhã")).toBeVisible();
  await expect(row("Kit ontem")).toHaveCount(0);
  await expect(filters.getByRole("button", { name: "Hoje em diante" })).toHaveCount(0);
  await expect(filters.getByText("Hoje em diante", { exact: true })).toBeVisible();
  await upcoming.click();
  await expect(upcoming).toBeChecked();
  await filters.getByRole("combobox", { name: "Estado", exact: true }).click();
  await page.getByRole("option", { name: "Concluídas", exact: true }).click();
  await expect(row("Kit concluída")).toBeVisible();
  await expect(row("Kit hoje")).toHaveCount(0);
  await filters.getByRole("combobox", { name: "Filtrar profissional", exact: true }).click();
  await page.getByRole("option", { name: second.name, exact: true }).click();
  await expect(page.getByText("Sem marcações para este estado.", { exact: true })).toBeVisible();
  await expect.poll(() => queries.some((url) => url.searchParams.get("barberId") === String(second.id) && !url.searchParams.has("date"))).toBe(true);
  await filters.getByRole("combobox", { name: "Estado", exact: true }).click();
  await page.getByRole("option", { name: "Todos os estados", exact: true }).click();
  await expect(row("Kit amanhã")).toBeVisible();
  await page.getByRole("tab", { name: "Agenda", exact: true }).click();
  const agendaFilters = page.getByRole("group", { name: "Filtros da agenda", exact: true });
  await expect(agendaFilters.getByRole("combobox", { name: "Filtrar profissional", exact: true })).toContainText(second.name);
  await expect(agendaFilters.getByRole("combobox", { name: "Estado", exact: true })).toContainText("Marcadas");
  await page.getByRole("tab", { name: "Marcações", exact: true }).click();
  await expect(upcoming).toBeChecked();
  await expect(filters.getByRole("combobox", { name: "Estado", exact: true })).toContainText("Todos os estados");
  await page.screenshot({ path: testInfo.outputPath("appointment-filters-desktop.png"), animations: "disabled" });
  await choice.getByRole("radio", { name: "Dia", exact: true }).click();
  await expect(row("Kit amanhã")).toHaveCount(0);
  const date = filters.getByRole("button", { name: /^Data:/ });
  await date.click();
  const selectedDay = page.locator('[role="grid"] [aria-selected="true"]');
  await expect(selectedDay).toBeFocused();
  // Keep DayPicker's keyboard date selection and nested popup focus contract.
  await page.keyboard.press("ArrowRight");
  await page.keyboard.press("Enter");
  await expect(row("Kit amanhã")).toBeVisible();
  await page.locator('[data-ui="popover"]').evaluate(async (element) => {
    await Promise.all(element.getAnimations().map((animation) => animation.finished.catch(() => {})));
  });
  await page.keyboard.press("Escape");
  await expect(date).toBeFocused();
  await expect.poll(() => queries.some((url) => url.searchParams.get("date") === tomorrowKey && url.searchParams.get("barberId") === String(second.id))).toBe(true);
  await page.setViewportSize({ width: 390, height: 844 });
  await filters.scrollIntoViewIfNeeded();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await page.screenshot({ path: testInfo.outputPath("appointment-filters-mobile.png"), animations: "disabled" });
  await filters.getByRole("button", { name: "Manual", exact: true }).click();
  await expect(page.getByRole("dialog", { name: "Marcação manual", exact: true })).toBeVisible();
  expect(mutations).toEqual([]);
});
