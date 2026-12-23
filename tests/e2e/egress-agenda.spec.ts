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
