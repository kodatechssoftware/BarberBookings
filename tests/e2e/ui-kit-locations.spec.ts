import { expect, test, type Page, type Locator } from "@playwright/test";
import { beautyBusinessCopy } from "../../shared/business/copy/beauty.pt";
import { barberBusinessCopy } from "../../shared/business/copy/barber.pt";

const beauty = process.env.BUSINESS_VERTICAL === "beauty";
const copy = (beauty ? beautyBusinessCopy : barberBusinessCopy).admin;

async function login(page: Page) {
  const response = await page.request.post("/api/admin/login", {
    data: { username: "admin", password: "Playwright-Test-Admin-2026!" },
  });
  expect(response.ok(), await response.text()).toBe(true);
}

async function settle(dialog: Locator) {
  await expect(dialog).toBeVisible();
  await dialog.evaluate(async (element) => {
    await Promise.all(element.getAnimations().map((animation) => animation.finished.catch(() => {})));
  });
}

async function doubleClick(button: Locator) {
  await button.evaluate((element) => {
    (element as HTMLButtonElement).click();
    (element as HTMLButtonElement).click();
  });
}

test("location fields preserve draft creation, custom maps, pending errors and visibility rules", async ({ page }, testInfo) => {
  test.setTimeout(60_000);
  await login(page);
  const locationConfig = await (await page.request.get("/api/multi-location/config")).json();
  test.skip(!locationConfig.enabled, "Requires multiple locations");
  const initial = await (await page.request.get("/api/admin/locations")).json();
  const primary = { ...initial.find((item: any) => item.isDefault), timezone: "Atlantic/Azores" };
  const locations = [primary];
  const creates: any[] = [];
  const edits: any[] = [];
  let release!: () => void;
  const gate = new Promise<void>((resolve) => { release = resolve; });
  await page.route((url) => /^\/api\/admin\/locations(?:\/\d+)?$/.test(url.pathname), async (route) => {
    const request = route.request();
    if (request.method() === "POST") {
      const draft = request.postDataJSON();
      creates.push(draft);
      const location = { ...draft, id: 8101, isDefault: false };
      locations.push(location);
      return route.fulfill({ status: 201, json: location });
    }
    if (request.method() === "PATCH") {
      edits.push(request.postDataJSON());
      if (edits.length === 1) {
        await gate;
        return route.fulfill({ status: 503, json: { message: "Falha temporária de localização" } });
      }
      Object.assign(locations[1], request.postDataJSON());
      return route.fulfill({ json: locations[1] });
    }
    return route.fulfill({ json: locations });
  });
  try {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto("/admin");
    await page.getByRole("tab", { name: "Localizações", exact: true }).click();
    await page.getByRole("button", { name: `Editar ${primary.name}`, exact: true }).click();
    const edit = page.getByRole("dialog", { name: "Editar localização", exact: true });
    await expect(edit.getByRole("switch", { name: "Visível no site" })).toBeDisabled();
    await edit.getByRole("button", { name: "Close", exact: true }).click();
    await page.getByRole("button", { name: "Nova localização", exact: true }).click();
    const create = page.getByRole("dialog", { name: "Nova localização", exact: true });
    await expect(create.getByRole("button", { name: "Guardar localização" })).toBeDisabled();
    await create.getByRole("textbox", { name: "Nome da localização", exact: true }).fill("Localização kit com uma designação suficientemente longa para quebrar linha");
    await create.getByRole("textbox", { name: "Morada completa", exact: true }).fill("Praça do Comércio, 25, Lisboa");
    await create.getByLabel("Logótipo da localização").fill("/images/logo-local.svg");
    await create.getByLabel("Telefone", { exact: true }).fill("210000000");
    await create.getByLabel("Email", { exact: true }).fill("kit@example.test");
    const summary = create.locator("summary");
    await summary.focus();
    await page.keyboard.press("Enter");
    await create.getByLabel("Link do Google Maps", { exact: true }).fill("https://maps.app.goo.gl/kit");
    await create.getByLabel("Link de incorporação do mapa").fill("https://www.google.com/maps/embed?pb=kit");
    await create.evaluate((element) => { element.scrollTop = 0; });
    await page.screenshot({ path: testInfo.outputPath("location-create-mobile.png"), animations: "disabled" });
    const save = create.getByRole("button", { name: "Guardar localização", exact: true });
    await save.scrollIntoViewIfNeeded();
    await expect(save).toBeInViewport({ ratio: 1 });
    await save.click();
    await expect(create).not.toBeVisible();
    expect(creates).toEqual([{
      name: locations[1].name, address: "Praça do Comércio, 25, Lisboa", logoUrl: "/images/logo-local.svg",
      phone: "210000000", email: "kit@example.test", timezone: "Atlantic/Azores", isActive: false,
      mapUrl: "https://maps.app.goo.gl/kit", mapEmbedUrl: "https://www.google.com/maps/embed?pb=kit",
    }]);
    await page.setViewportSize({ width: 1440, height: 1000 });
    await page.getByRole("button", { name: `Editar ${locations[1].name}`, exact: true }).click();
    await edit.getByRole("textbox", { name: "Morada completa", exact: true }).fill("Avenida dos Aliados, Porto");
    await expect(edit.getByLabel("Link do Google Maps", { exact: true })).not.toBeVisible();
    await settle(edit);
    await doubleClick(edit.getByRole("button", { name: "Guardar localização", exact: true }));
    await expect.poll(() => edits.length).toBe(1);
    await expect(edit.getByRole("button", { name: "Guardar localização", exact: true })).toHaveAttribute("aria-busy", "true");
    await page.keyboard.press("Escape");
    await edit.getByRole("button", { name: "Close", exact: true }).click();
    await expect(edit).toBeVisible();
    release();
    await expect(edit.getByRole("button", { name: "Guardar localização", exact: true })).toBeEnabled();
    await expect(edit.getByRole("textbox", { name: "Morada completa", exact: true })).toHaveValue("Avenida dos Aliados, Porto");
    await page.screenshot({ path: testInfo.outputPath("location-edit-desktop.png"), animations: "disabled" });
    await edit.getByRole("button", { name: "Guardar localização", exact: true }).click();
    await expect(edit).not.toBeVisible();
    expect(edits[1]).toEqual(edits[0]);
    expect(edits[1]).toEqual({ ...creates[0], address: "Avenida dos Aliados, Porto" });
    await page.getByRole("button", { name: `Editar ${locations[1].name}`, exact: true }).click();
    await edit.locator("summary").focus();
    await page.keyboard.press("Space");
    await edit.getByRole("button", { name: "Usar apenas a morada" }).click();
    await expect(edit.getByLabel("Link do Google Maps", { exact: true })).toHaveValue("");
    await expect(edit.getByLabel("Link de incorporação do mapa")).toHaveValue("");
    await edit.getByRole("switch", { name: "Visível no site" }).focus();
    await page.keyboard.press("Space");
    await expect(edit.getByRole("switch")).toBeChecked();
    await edit.getByRole("button", { name: "Guardar localização", exact: true }).click();
    await expect(edit).not.toBeVisible();
    expect(edits[2]).toEqual({ ...edits[1], mapUrl: "", mapEmbedUrl: "", isActive: true });
    await expect(page.getByText("Visível", { exact: true }).last()).toBeVisible();
    await expect(page.getByRole("link", { name: "Ver mapa" }).last()).toHaveAttribute("href", `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(locations[1].address)}`);
    await page.screenshot({ path: testInfo.outputPath("locations-desktop.png"), animations: "disabled" });
    await page.setViewportSize({ width: 390, height: 844 });
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
    locations.push({ ...primary, id: 8102, name: "Local 3", isDefault: false }, { ...primary, id: 8103, name: "Local 4", isDefault: false });
    await page.reload();
    await page.getByRole("tab", { name: "Localizações", exact: true }).click();
    await expect(page.getByRole("button", { name: "Nova localização", exact: true })).toBeDisabled();
  } finally { release(); }
});

test("single establishment retains custom-map drafts, confirmation focus and saved choices", async ({ page }) => {
  await login(page);
  const runtime = await (await page.request.get("/api/runtime-config")).json();
  const locationConfig = await (await page.request.get("/api/multi-location/config")).json();
  test.skip(runtime.vertical !== "beauty" || locationConfig.enabled, "Requires Beauty single-location mode");
  const [original] = await (await page.request.get("/api/admin/locations")).json();
  const path = `/api/admin/locations/${original.id}`;
  const restore = {
    name: original.name, address: original.address, phone: original.phone ?? "", email: original.email ?? "",
    logoUrl: original.logoUrl ?? "", mapUrl: original.mapUrl ?? "", mapEmbedUrl: original.mapEmbedUrl ?? "",
    timezone: original.timezone,
  };
  let failNextSave = true;
  await page.route((url) => url.pathname === path, async (route) => {
    if (route.request().method() === "PATCH" && failNextSave) {
      failNextSave = false;
      return route.fulfill({ status: 503, json: { message: "Falha temporária de localização" } });
    }
    return route.continue();
  });
  try {
    await page.goto("/admin");
    await page.getByRole("tab", { name: "Estabelecimento", exact: true }).click();
    await expect(page.getByRole("button", { name: "Nova localização" })).toHaveCount(0);
    await page.getByRole("button", { name: `Editar ${original.name}`, exact: true }).click();
    const dialog = page.getByRole("dialog", { name: "Editar localização" });
    await expect(dialog.getByLabel("Logótipo da localização")).not.toBeVisible();
    await expect(dialog.getByRole("switch", { name: "Visível no site" })).toHaveCount(0);
    await dialog.locator("summary").focus();
    await page.keyboard.press("Enter");
    await dialog.getByLabel("Logótipo da localização").fill("/images/beauty-logo.svg");
    const customMap = dialog.getByRole("switch", { name: "Utilizar localização personalizada" });
    if (!(await customMap.isChecked())) await customMap.click();
    const map = "https://www.google.com/maps/search/?api=1&query=Porto";
    const embed = "https://www.google.com/maps?q=Porto&output=embed";
    await dialog.getByLabel("Link do Google Maps", { exact: true }).fill(map);
    await dialog.getByLabel("Link de incorporação do mapa").fill(embed);
    await dialog.getByRole("textbox", { name: "Morada completa", exact: true }).fill("Avenida dos Aliados, 100, Porto");
    await expect(dialog.getByRole("status")).toBeVisible();
    await customMap.focus();
    await page.keyboard.press("Space");
    const confirmation = page.getByRole("alertdialog", { name: "Usar mapa automático?" });
    await confirmation.getByRole("button", { name: "Manter localização personalizada" }).click();
    await expect(customMap).toBeChecked();
    await expect(customMap).toBeFocused();
    await expect(dialog.getByLabel("Link do Google Maps", { exact: true })).toHaveValue(map);
    await dialog.getByRole("button", { name: "Guardar localização" }).click();
    await expect(page.getByText("Falha temporária de localização", { exact: false })).toBeVisible();
    await expect(dialog.getByRole("textbox", { name: "Morada completa", exact: true })).toHaveValue("Avenida dos Aliados, 100, Porto");
    await expect(dialog.getByLabel("Link de incorporação do mapa")).toHaveValue(embed);
    await dialog.getByRole("button", { name: "Guardar localização" }).click();
    await expect(dialog).not.toBeVisible();
    await expect.poll(async () => (await (await page.request.get("/api/admin/locations")).json())[0]).toMatchObject({
      address: "Avenida dos Aliados, 100, Porto", logoUrl: "/images/beauty-logo.svg", mapUrl: map, mapEmbedUrl: embed,
    });
    await page.getByRole("button", { name: `Editar ${original.name}`, exact: true }).click();
    await dialog.locator("summary").click();
    await expect(customMap).toBeChecked();
    await expect(dialog.getByLabel("Link do Google Maps", { exact: true })).toHaveValue(map);
    await dialog.getByRole("button", { name: "Usar mapa automático" }).click();
    await confirmation.getByRole("button", { name: "Usar mapa automático" }).click();
    await expect(customMap).not.toBeChecked();
    await expect(dialog.getByLabel("Link do Google Maps", { exact: true })).toHaveCount(0);
    await expect(dialog.getByLabel("Logótipo da localização")).toHaveValue("/images/beauty-logo.svg");
    await dialog.getByRole("button", { name: "Guardar localização" }).click();
    await expect(dialog).not.toBeVisible();
    await expect.poll(async () => (await (await page.request.get("/api/admin/locations")).json())[0]).toMatchObject({
      logoUrl: "/images/beauty-logo.svg", mapUrl: null, mapEmbedUrl: null,
    });
  } finally {
    const response = await page.request.patch(path, { data: restore });
    expect(response.ok(), await response.text()).toBe(true);
  }
});

test("service association retains local terms, reset policy, buffers and failed-save drafts", async ({ page }, testInfo) => {
  test.setTimeout(45_000);
  await login(page);
  const locationConfig = await (await page.request.get("/api/multi-location/config")).json();
  test.skip(!locationConfig.enabled, "Requires multiple locations");
  let available = [{ id: 8201, name: "Serviço partilhado kit", price: 2100, duration: 60, basePrice: 1235, baseDuration: 30 }];
  let loadError = true;
  const submissions: any[] = [];
  let release!: () => void;
  const gate = new Promise<void>((resolve) => { release = resolve; });
  await page.route((url) => url.pathname === "/api/admin/services/available", (route) => route.fulfill(loadError
    ? { status: 503, json: { message: "Indisponível" } } : { json: available }));
  await page.route((url) => url.pathname === "/api/admin/service-locations", async (route) => {
    submissions.push(route.request().postDataJSON());
    if (submissions.length === 1) {
      await gate;
      return route.fulfill({ status: 503, json: { message: "Associação temporariamente indisponível" } });
    }
    available = [];
    return route.fulfill({ status: 201, json: {} });
  });
  try {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto("/admin");
    await page.getByRole("tab", { name: "Serviços", exact: true }).click();
    const trigger = page.getByRole("button", { name: copy.services.associateTrigger, exact: true });
    await trigger.click();
    const dialog = page.getByRole("dialog", { name: /^Associar serviço a / });
    await expect(dialog.getByRole("alert")).toContainText(copy.services.associateLoadError);
    await dialog.getByRole("button", { name: "Close", exact: true }).click();
    loadError = false;
    await trigger.click();
    const select = dialog.getByRole("combobox", { name: copy.services.associateServiceAria, exact: true });
    await expect(select).toBeEnabled();
    await select.focus();
    await page.keyboard.press("Space");
    await page.getByRole("option", { name: "Serviço partilhado kit", exact: true }).press("Enter");
    await expect(select).toBeFocused();
    await expect(dialog.getByLabel(copy.services.associatePriceLabel, { exact: true })).toHaveValue("12,35");
    await expect(dialog.getByLabel(copy.services.associatePriceLabel, { exact: true })).toHaveAccessibleDescription("Base global: 12.35 €");
    await expect(dialog.getByLabel(copy.services.associateDurationLabel, { exact: true })).toHaveValue("30");
    await dialog.getByLabel(copy.services.associatePriceLabel, { exact: true }).fill("18,75");
    await dialog.getByRole("button", { name: "Close", exact: true }).click();
    await expect(trigger).toBeFocused();
    await trigger.click();
    await expect(dialog.getByLabel(copy.services.associatePriceLabel, { exact: true })).toHaveCount(0);
    await select.click();
    await page.getByRole("option", { name: "Serviço partilhado kit", exact: true }).click();
    await dialog.getByLabel(copy.services.associatePriceLabel, { exact: true }).fill("18,75");
    const save = dialog.getByRole("button", { name: copy.services.associateAction, exact: true });
    await dialog.getByLabel(copy.services.associateDurationLabel, { exact: true }).fill("45");
    if (beauty) {
      await expect(dialog.getByLabel(copy.services.associateBufferBeforeLabel)).toHaveAccessibleDescription(copy.services.buffersHelp);
      await dialog.getByLabel(copy.services.associateBufferBeforeLabel).fill("5");
      await dialog.getByLabel(copy.services.associateBufferAfterLabel).fill("10");
    } else {
      await expect(dialog.locator("#associate-service-buffer-before")).toHaveCount(0);
    }
    await settle(dialog);
    await dialog.evaluate((element) => { element.scrollTop = 0; });
    await page.screenshot({ path: testInfo.outputPath("service-association-mobile.png"), animations: "disabled" });
    await dialog.getByLabel(copy.services.associateDurationLabel, { exact: true }).fill("0");
    await save.click();
    expect(submissions).toHaveLength(0);
    await expect(page.getByText(copy.services.associateInvalidTitle, { exact: true })).toBeVisible();
    await dialog.getByLabel(copy.services.associateDurationLabel, { exact: true }).fill("45");
    await save.scrollIntoViewIfNeeded();
    await expect(save).toBeInViewport({ ratio: 1 });
    await doubleClick(save);
    await expect.poll(() => submissions.length).toBe(1);
    await expect(save).toBeDisabled();
    await expect(select).toBeDisabled();
    await page.keyboard.press("Escape");
    await expect(dialog).toBeVisible();
    release();
    await expect(save).toBeEnabled();
    await expect(dialog.getByLabel(copy.services.associatePriceLabel, { exact: true })).toHaveValue("18,75");
    await expect(dialog.getByLabel(copy.services.associateDurationLabel, { exact: true })).toHaveValue("45");
    await save.click();
    await expect(dialog).not.toBeVisible();
    const expected = { serviceId: 8201, priceOverride: 1875, durationOverride: 45, isActive: true, ...(beauty ? { bufferBeforeMinutes: 5, bufferAfterMinutes: 10 } : {}) };
    expect(submissions).toEqual([expected, expected]);
    await trigger.click();
    await expect(dialog.getByText(copy.services.associateEmpty, { exact: true })).toBeVisible();
    await expect(save).toBeDisabled();
  } finally { release(); }
});

test("professional association keeps cancellation selection and permits retry without duplicate mutation", async ({ page }, testInfo) => {
  test.setTimeout(45_000);
  await login(page);
  const locationConfig = await (await page.request.get("/api/multi-location/config")).json();
  test.skip(!locationConfig.enabled, "Requires multiple locations");
  let available = [{ id: 8301, name: "Profissional kit" }];
  let loadError = true;
  const submissions: any[] = [];
  let release!: () => void;
  const gate = new Promise<void>((resolve) => { release = resolve; });
  await page.route((url) => url.pathname === "/api/admin/available-barbers", (route) => route.fulfill(loadError
    ? { status: 503, json: { message: "Indisponível" } } : { json: available }));
  await page.route((url) => url.pathname === "/api/admin/location-barbers", async (route) => {
    submissions.push(route.request().postDataJSON());
    if (submissions.length === 1) {
      await gate;
      return route.fulfill({ status: 503, json: { message: "Associação temporariamente indisponível" } });
    }
    available = [];
    return route.fulfill({ status: 201, json: {} });
  });
  try {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto("/admin");
    await page.getByRole("tab", { name: "Equipa", exact: true }).click();
    const trigger = page.getByRole("button", { name: copy.team.associateTrigger, exact: true });
    await trigger.click();
    const dialog = page.getByRole("dialog", { name: copy.team.associateTitle, exact: true });
    await expect(dialog.getByRole("alert")).toContainText(copy.team.associateLoadError);
    await dialog.getByRole("button", { name: "Close", exact: true }).click();
    loadError = false;
    await trigger.click();
    const select = dialog.getByRole("combobox", { name: copy.team.associateAria, exact: true });
    await select.click();
    await page.getByRole("option", { name: "Profissional kit", exact: true }).click();
    await dialog.getByRole("button", { name: "Close", exact: true }).click();
    await expect(trigger).toBeFocused();
    await trigger.click();
    await expect(select).toContainText("Profissional kit");
    await settle(dialog);
    await page.screenshot({ path: testInfo.outputPath("professional-association-mobile.png"), animations: "disabled" });
    const save = dialog.getByRole("button", { name: copy.team.associateAction, exact: true });
    await doubleClick(save);
    await expect.poll(() => submissions.length).toBe(1);
    await expect(save).toBeDisabled();
    await page.keyboard.press("Escape");
    await expect(dialog).toBeVisible();
    release();
    await expect(save).toBeEnabled();
    await expect(select).toContainText("Profissional kit");
    await save.click();
    await expect(dialog).not.toBeVisible();
    expect(submissions).toEqual([{ barberId: 8301 }, { barberId: 8301 }]);
    await trigger.click();
    await expect(dialog.getByText(copy.team.associateEmpty, { exact: true })).toBeVisible();
    await expect(save).toBeDisabled();
  } finally { release(); }
});
