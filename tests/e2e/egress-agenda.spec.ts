import { expect, test } from "@playwright/test";

test("admin requests the visible week, then today separately when browsing other weeks", async ({ page }) => {
  expect((await page.request.post("/api/admin/login", {
    data: { username: "admin", password: "Playwright-Test-Admin-2026!" },
  })).ok()).toBe(true);
  const requests: URL[] = [];
  page.on("request", (request) => {
    const url = new URL(request.url());
    if (request.method() === "GET" && url.pathname === "/api/appointments") requests.push(url);
  });
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/admin");
  const agenda = page.getByTestId("weekly-agenda");
  await expect(agenda).toBeVisible();
  await expect.poll(() => requests.find(url=>url.searchParams.has("startDate")&&url.searchParams.has("endDate"))?.searchParams.get("startDate")).toMatch(/^\d{4}-\d{2}-\d{2}$/);
  const first = requests.find(url=>url.searchParams.has("startDate")&&url.searchParams.has("endDate"))!;
  const next = new Date(first.searchParams.get("startDate")!+"T00:00:00Z");
  next.setUTCDate(next.getUTCDate()+7);
  const nextDate = next.toISOString().slice(0,10);
  await agenda.getByRole("button",{name:"Semana seguinte"}).click();
  await expect.poll(()=>requests.some(url=>url.searchParams.get("startDate")===nextDate && url.searchParams.has("endDate"))).toBe(true);
  await expect.poll(()=>requests.some(url=>url.searchParams.has("date"))).toBe(true);
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(agenda).toBeVisible();
  await agenda.getByRole("button",{name:"Hoje", exact:true}).click();
  await expect(agenda.getByTestId("weekly-agenda-day-"+new Date().toISOString().slice(0,10))).toBeAttached();
  expect(requests.every(url=>url.searchParams.has("date")||url.searchParams.has("startDate")||url.searchParams.has("attentionOnly")||url.searchParams.has("appointmentId"))).toBe(true);
  const invalid=await page.request.get("/api/appointments?appointmentId=0");
  expect(invalid.status()).toBe(400);
  const nonexistent=await page.request.get("/api/appointments?appointmentId=999999");
  expect(nonexistent.ok()).toBe(true);
  expect(await nonexistent.json()).toEqual([]);
});

test("agenda distinguishes loading from zero and refreshes the clock on identical rows", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  expect((await page.request.post("/api/admin/login", {
    data: { username: "admin", password: "Playwright-Test-Admin-2026!" },
  })).ok()).toBe(true);
  const start = new Date();
  start.setHours(14, 0, 0, 0);
  await page.clock.install({ time: new Date(+start - 60000) });
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  let weeklyReads = 0;
  await page.route("**/api/appointments?*", async route => {
    if (!new URL(route.request().url()).searchParams.has("endDate")) return route.continue();
    weeklyReads++;
    await gate;
    return route.fulfill({ json: [{
      id: 74001, barberId: 1, locationId: 1, editRevision: 0, startTime: start.toISOString(),
      customerName: "Hora de teste", customerPhone: "", status: "booked", durationMinutes: 5,
      serviceId: null, serviceNameSnapshot: "Serviço curto", servicePriceCentsSnapshot: 2550,
    }] });
  });
  await page.goto("/admin", { waitUntil: "domcontentloaded" });
  try {
    await expect(page.getByTestId("today-status-breakdown")).toHaveText("A carregar o resumo…");
    await expect(page.getByText("Sem próximas marcações hoje")).toHaveCount(0);
    await expect(page.getByText("Marcadas hoje").locator("..")).not.toContainText("0");
  } finally { release(); }
  const next = page.getByText("Próxima marcação", { exact: true }).locator("..");
  await expect(next).toContainText("Hora de teste");
  await expect(page.locator('[data-move-row="74001"]:visible').first()).toHaveAttribute("aria-label", /14:00 a 14:05/);
  const readsAtFirstRender = weeklyReads;
  expect(readsAtFirstRender).toBeGreaterThan(0);
  await page.clock.fastForward(8 * 60_000);
  await expect(next).toContainText("Sem próximas marcações hoje");
  await expect(page.getByText("Faltas prováveis").locator("..")).toContainText("1");
  expect(weeklyReads).toBe(readsAtFirstRender + 1);
  await page.setViewportSize({ width: 1366, height: 900 });
  const dateKey = [start.getFullYear(), String(start.getMonth() + 1).padStart(2, "0"), String(start.getDate()).padStart(2, "0")].join("-");
  await page.getByTestId("weekly-agenda-day-" + dateKey).click();
  const card = page.getByTestId("day-agenda-grid").getByRole("button", { name: /Hora de teste/ });
  await expect(card).toHaveAttribute("aria-label", /14:00 a 14:05/);
  expect((await card.boundingBox())!.height).toBeGreaterThanOrEqual(16);
});
