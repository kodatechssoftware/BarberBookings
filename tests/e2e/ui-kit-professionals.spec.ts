import { expect, test } from "@playwright/test";
import { beautyBusinessCopy } from "../../shared/business/copy/beauty.pt";

const copy = beautyBusinessCopy.admin;

test("professional fields preserve compensation, service and photo drafts across pending saves and retry", async ({ page }, testInfo) => {
  test.setTimeout(60_000);
  await page.setViewportSize({ width: 390, height: 844 });
  const login = await page.request.post("/api/admin/login", { data: { username: "admin", password: "Playwright-Test-Admin-2026!" } });
  expect(login.ok(), await login.text()).toBe(true);
  const services = await (await page.request.get("/api/services?includeHidden=true")).json();
  expect(services.length).toBeGreaterThan(1);
  const creates: any[] = [];
  const edits: any[] = [];
  let professionalId: number | undefined;
  let releaseCreate!: () => void;
  let releaseEdit!: () => void;
  const createGate = new Promise<void>((resolve) => { releaseCreate = resolve; });
  const editGate = new Promise<void>((resolve) => { releaseEdit = resolve; });
  await page.route((url) => url.pathname === "/api/barbers", async (route) => {
    if (route.request().method() !== "POST") return route.continue();
    creates.push(route.request().postDataJSON());
    await createGate;
    const response = await route.fetch();
    if (response.ok()) professionalId = (await response.json()).id;
    return route.fulfill({ response });
  });
  try {
    await page.goto("/admin");
    await page.getByRole("tab", { name: "Equipa", exact: true }).click();
    await page.getByRole("button", { name: copy.team.add, exact: true }).click();
    const create = page.getByRole("dialog", { name: copy.team.addMemberTitle, exact: true });
    await create.getByLabel(copy.team.nameRequiredLabel, { exact: true }).fill("Profissional kit");
    await create.getByLabel(copy.team.specialtyRequiredLabel, { exact: true }).fill("Tratamentos");
    await create.getByLabel(copy.team.bioLabel, { exact: true }).fill("Apresentação inicial");
    await expect(create.getByLabel(copy.team.nameRequiredLabel, { exact: true })).toHaveAttribute("required", "");
    const preset = create.getByRole("button", { name: /^Escolher #/ }).nth(1);
    await preset.focus();
    await page.keyboard.press("Space");
    await expect(preset).toHaveAttribute("aria-pressed", "true");
    const color = (await create.getByLabel(copy.team.agendaColorLabel, { exact: true }).inputValue()).toUpperCase();
    const group = create.getByRole("group", { name: copy.team.servicesPerformedLabel, exact: true });
    await expect(group).toHaveAccessibleDescription(copy.team.serviceSelectionHelp);
    await expect(group.getByRole("checkbox")).toHaveCount(services.length);
    await group.getByRole("checkbox", { name: services[0].name, exact: true }).focus();
    await page.keyboard.press("Space");
    await expect(group.getByRole("checkbox", { name: services[0].name, exact: true })).not.toBeChecked();
    await expect.poll(async () => {
      const surfaces = await Promise.all([services[0], services[1]].map(service => group.getByRole("checkbox", { name: service.name, exact: true }).locator("..").evaluate(element => getComputedStyle(element).backgroundColor)));
      return surfaces[0] !== surfaces[1];
    }).toBe(true);
    // A synthetic PNG exercises the existing file conversion and explicit removal contract.
    await create.locator('input[type="file"]').setInputFiles({
      name: "kit.png", mimeType: "image/png",
      buffer: Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=", "base64"),
    });
    const photo = create.getByRole("group", { name: copy.team.photoLabel, exact: true }).locator("img");
    await expect(photo).toHaveAttribute("src", /^data:image\/jpeg/);
    const avatar = await photo.getAttribute("src");
    await expect(create.getByRole("button", { name: copy.team.uploadPhoto, exact: true })).toHaveAccessibleDescription(copy.team.photoHelp);
    const model = create.getByRole("combobox", { name: copy.compensation.modelLabel, exact: true });
    await expect(model).toHaveAccessibleDescription(new RegExp(copy.compensation.effectiveFromNowHelp.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")));
    await model.click();
    await page.getByRole("option", { name: copy.compensation.workspaceRentModel, exact: true }).click();
    await create.getByLabel(copy.compensation.workspaceRentAmountLabel, { exact: true }).fill("23,45");
    await create.getByRole("combobox", { name: copy.compensation.periodicityLabel, exact: true }).click();
    await page.getByRole("option", { name: copy.compensation.periodWeekOption, exact: true }).click();
    await model.click();
    await page.getByRole("option", { name: copy.compensation.commissionModel, exact: true }).click();
    await create.getByLabel(copy.compensation.professionalPercentLabel, { exact: true }).fill("65");
    await model.click();
    await page.getByRole("option", { name: copy.compensation.workspaceRentModel, exact: true }).click();
    await expect(create.getByLabel(copy.compensation.workspaceRentAmountLabel, { exact: true })).toHaveValue("23,45");
    await expect(create.getByRole("combobox", { name: copy.compensation.periodicityLabel, exact: true })).toContainText(copy.compensation.periodWeekOption);
    await model.click();
    await page.getByRole("option", { name: copy.compensation.commissionModel, exact: true }).click();
    await expect(create.getByLabel(copy.compensation.professionalPercentLabel, { exact: true })).toHaveValue("65");
    await expect(model).toBeFocused();
    await create.getByLabel(copy.team.nameRequiredLabel, { exact: true }).focus();
    await expect(create.getByLabel(copy.team.nameRequiredLabel, { exact: true })).toBeFocused();
    await create.getByRole("heading", { name: copy.team.addMemberTitle, exact: true }).scrollIntoViewIfNeeded();
    await create.evaluate((element) => { element.scrollTop = 0; });
    await page.screenshot({ path: testInfo.outputPath("professional-create-mobile.png"), animations: "disabled" });
    const submit = create.getByRole("button", { name: copy.team.create, exact: true });
    await submit.scrollIntoViewIfNeeded();
    await expect(submit).toBeInViewport({ ratio: 1 });
    await submit.evaluate((button) => { (button as HTMLButtonElement).click(); (button as HTMLButtonElement).click(); });
    await expect(submit).toBeDisabled();
    await expect(submit).toHaveAttribute("aria-busy", "true");
    await page.keyboard.press("Escape");
    await expect(create).toBeVisible();
    await expect.poll(() => creates.length).toBe(1);
    expect(creates[0]).toEqual({
      name: "Profissional kit", specialty: "Tratamentos", bio: "Apresentação inicial", email: "", avatar, color,
      serviceIds: services.slice(1).map((service: any) => service.id),
      compensationModel: "commission", commissionPercent: 65, chairRentAmount: "23,45", chairRentCents: null, chairRentPeriod: null,
    });
    releaseCreate();
    await expect(create).not.toBeVisible();
    expect(professionalId).toBeDefined();
    await page.route((url) => url.pathname === `/api/barbers/${professionalId}`, async (route) => {
      if (route.request().method() !== "PATCH") return route.continue();
      edits.push(route.request().postDataJSON());
      if (edits.length === 1) {
        await editGate;
        return route.fulfill({ status: 503, json: { message: "Falha temporária no perfil" } });
      }
      return route.continue();
    });
    const card = page.getByTestId("team-barber-card").filter({ has: page.getByRole("heading", { name: "Profissional kit", exact: true }) });
    await card.getByRole("button", { name: "Editar", exact: true }).click();
    const edit = page.getByRole("dialog", { name: copy.team.edit, exact: true });
    await page.setViewportSize({ width: 1440, height: 1000 });
    await edit.getByLabel(copy.team.nameLabel, { exact: true }).fill("Profissional kit atualizado");
    await edit.getByLabel(copy.team.specialtyLabel, { exact: true }).fill("Bem-estar");
    await edit.getByLabel(copy.team.bioLabel, { exact: true }).fill("  Apresentação revista\nCom duas linhas  ");
    await expect(edit.getByLabel(copy.team.bioLabel, { exact: true })).toHaveAccessibleDescription(copy.team.publicPresentationHelp);
    await expect(edit.getByLabel(copy.team.emailAccessLabel, { exact: true })).toHaveAccessibleDescription(copy.team.emailChangeHelp);
    await edit.getByRole("button", { name: copy.team.removePhoto, exact: true }).click();
    const editGroup = edit.getByRole("group", { name: copy.team.servicesPerformedLabel, exact: true });
    for (const checkbox of await editGroup.getByRole("checkbox").all()) await checkbox.uncheck();
    await edit.getByRole("combobox", { name: copy.compensation.modelLabel, exact: true }).click();
    await page.getByRole("option", { name: copy.compensation.workspaceRentModel, exact: true }).click();
    await edit.getByLabel(copy.compensation.workspaceRentAmountLabel, { exact: true }).fill("45,67");
    await edit.getByRole("combobox", { name: copy.compensation.periodicityLabel, exact: true }).click();
    await page.getByRole("option", { name: copy.compensation.periodDayOption, exact: true }).click();
    await page.screenshot({ path: testInfo.outputPath("professional-compensation-desktop.png"), animations: "disabled" });
    const save = edit.getByRole("button", { name: copy.common.save, exact: true });
    await save.evaluate((button) => { (button as HTMLButtonElement).click(); (button as HTMLButtonElement).click(); });
    await expect.poll(() => edits.length).toBe(1);
    await expect(save).toHaveAttribute("aria-busy", "true");
    await page.keyboard.press("Escape");
    await expect(edit).toBeVisible();
    releaseEdit();
    await expect(save).toBeEnabled();
    await expect(edit.getByLabel(copy.team.nameLabel, { exact: true })).toHaveValue("Profissional kit atualizado");
    await expect(edit.getByLabel(copy.compensation.workspaceRentAmountLabel, { exact: true })).toHaveValue("45,67");
    await expect(edit.getByRole("button", { name: copy.team.removePhoto, exact: true })).toHaveCount(0);
    await expect(editGroup.getByRole("checkbox", { checked: true })).toHaveCount(0);
    await save.click();
    await expect(edit).not.toBeVisible();
    expect(edits).toEqual([{
      name: "Profissional kit atualizado", specialty: "Bem-estar", bio: "Apresentação revista\nCom duas linhas", email: "", color, avatar: null,
      serviceIds: [], compensationModel: "chair_rent", commissionPercent: null, chairRentCents: 4567, chairRentPeriod: "day",
    }, edits[0]]);
    const updated = page.getByTestId("team-barber-card").filter({ has: page.getByRole("heading", { name: "Profissional kit atualizado", exact: true }) });
    await expect(updated).toContainText(copy.team.serviceSummaryNone);
    await updated.getByRole("button", { name: "Editar", exact: true }).click();
    await edit.getByRole("combobox", { name: copy.compensation.modelLabel, exact: true }).click();
    await page.getByRole("option", { name: copy.compensation.noneModel, exact: true }).click();
    await save.click();
    await expect(edit).not.toBeVisible();
    expect(edits[2]).toMatchObject({ compensationModel: "none", commissionPercent: null, chairRentCents: null, chairRentPeriod: null });
    expect(edits[2]).not.toHaveProperty("avatar");
    expect(edits[2]).not.toHaveProperty("serviceIds");
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  } finally {
    releaseCreate();
    releaseEdit();
    await page.unrouteAll({ behavior: "wait" });
    if (professionalId !== undefined) await page.request.delete(`/api/barbers/${professionalId}`);
  }
});

test("professional editor submits only the fields granted by canonical location capabilities", async ({ page }) => {
  await page.request.post("/api/admin/login", { data: { username: "admin", password: "Playwright-Test-Admin-2026!" } });
  const locations = await (await page.request.get("/api/account/locations")).json();
  const locationId = locations.find((location: any) => location.isDefault).id;
  const professionals = await (await page.request.get("/api/barbers?includeHidden=true")).json();
  const services = await (await page.request.get("/api/services?includeHidden=true")).json();
  const professional = { ...professionals[0], serviceIds: services.map((service: any) => service.id) };
  let allowFinance = true;
  const updates: any[] = [];
  await page.route("**/api/admin/me", (route) => route.fulfill({ json: {
    authorized: true, role: "user", id: 9001, userId: 9001, professionalId: null, name: "Gestor local", email: "local@example.test",
    access: { globalCapabilities: [], locationCapabilities: [{ locationId, capabilities: ["team.view", "catalog.view", "catalog.manage_location", ...(allowFinance ? ["finance.manage_compensation"] : [])] }], presetLabels: [] },
  } }));
  await page.route((url) => url.pathname === "/api/barbers", (route) => route.fulfill({ json: [professional] }));
  await page.route((url) => url.pathname === `/api/barbers/${professional.id}`, (route) => {
    updates.push(route.request().postDataJSON());
    Object.assign(professional, route.request().postDataJSON());
    return route.fulfill({ json: professional });
  });
  await page.goto("/admin");
  await page.getByRole("tab", { name: "Equipa", exact: true }).click();
  await expect(page.getByRole("button", { name: copy.team.add, exact: true })).toHaveCount(0);
  const card = page.getByTestId("team-barber-card");
  await card.getByRole("button", { name: "Editar", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: copy.team.edit, exact: true });
  for (const label of [copy.team.nameLabel, copy.team.specialtyLabel, copy.team.bioLabel, copy.team.emailAccessLabel, copy.team.agendaColorLabel]) {
    await expect(dialog.getByLabel(label, { exact: true })).toHaveCount(0);
  }
  await expect(dialog.getByRole("group", { name: copy.team.photoLabel, exact: true })).toHaveCount(0);
  const group = dialog.getByRole("group", { name: copy.team.servicesPerformedLabel, exact: true });
  for (const checkbox of await group.getByRole("checkbox").all()) await checkbox.uncheck();
  await dialog.getByRole("combobox", { name: copy.compensation.modelLabel, exact: true }).click();
  await page.getByRole("option", { name: copy.compensation.commissionModel, exact: true }).click();
  await dialog.getByLabel(copy.compensation.professionalPercentLabel, { exact: true }).fill("50");
  await dialog.getByRole("button", { name: copy.common.save, exact: true }).click();
  await expect(dialog).not.toBeVisible();
  expect(updates).toEqual([{ serviceIds: [], compensationModel: "commission", commissionPercent: 50, chairRentCents: null, chairRentPeriod: null }]);
  allowFinance = false;
  await page.reload();
  await page.getByRole("tab", { name: "Equipa", exact: true }).click();
  await card.getByRole("button", { name: "Editar", exact: true }).click();
  await expect(dialog.getByRole("combobox", { name: copy.compensation.modelLabel, exact: true })).toHaveCount(0);
  await group.getByRole("checkbox", { name: services[0].name, exact: true }).check();
  await dialog.getByRole("button", { name: copy.common.save, exact: true }).click();
  await expect(dialog).not.toBeVisible();
  expect(updates[1]).toEqual({ serviceIds: [services[0].id] });
});
