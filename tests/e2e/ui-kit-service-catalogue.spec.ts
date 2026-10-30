import { expect, test } from "@playwright/test";

test("service fields retain category policy, exact payloads and pending/error drafts", async ({ page }, testInfo) => {
  test.setTimeout(60_000);
  await page.setViewportSize({ width: 390, height: 844 });
  const login = await page.request.post("/api/admin/login", {
    data: { username: "admin", password: "Playwright-Test-Admin-2026!" },
  });
  expect(login.ok(), await login.text()).toBe(true);
  const categories: Array<{ id: number; name: string }> = [];
  let serviceId: number | undefined;
  let releaseCreate!: () => void;
  let releaseEdit!: () => void;
  const createGate = new Promise<void>((resolve) => { releaseCreate = resolve; });
  const editGate = new Promise<void>((resolve) => { releaseEdit = resolve; });
  const creates: Record<string, unknown>[] = [];
  const edits: Record<string, unknown>[] = [];
  try {
    for (const name of ["Categoria kit disponível para tratamentos e serviços com preparação", "Categoria kit indisponível"]) {
      const result = await page.request.post("/api/service-categories", { data: { name } });
      expect(result.status(), await result.text()).toBe(201);
      categories.push(await result.json());
    }
    const deactivate = await page.request.patch(`/api/service-categories/${categories[1].id}`, { data: { isActive: false } });
    expect(deactivate.ok(), await deactivate.text()).toBe(true);
    await page.route((url) => url.pathname === "/api/services", async (route) => {
      if (route.request().method() !== "POST") return route.continue();
      creates.push(route.request().postDataJSON());
      await createGate;
      return route.continue();
    });
    await page.goto("/admin");
    await page.getByRole("tab", { name: "Serviços", exact: true }).click();
    await page.getByRole("button", { name: "Adicionar Serviço", exact: true }).click();
    const createDialog = page.getByRole("dialog", { name: "Novo Serviço", exact: true });
    await createDialog.getByLabel("Nome *", { exact: true }).fill("Serviço kit com preparação");
    await createDialog.getByLabel("Descrição", { exact: true }).fill("Descrição inicial");
    await createDialog.getByLabel("Nome curto na agenda (opcional)").fill("Kit");
    await createDialog.getByLabel("Preço (€) *", { exact: true }).fill("12.35");
    await createDialog.getByLabel("Duração (Min) *", { exact: true }).fill("45");
    const preparation = createDialog.getByLabel("Preparação antes (min)");
    await expect(preparation).toHaveAccessibleDescription(/Não altera a duração/);
    await expect(preparation).toHaveAttribute("min", "0");
    await expect(preparation).toHaveAttribute("max", "720");
    await preparation.fill("5");
    await createDialog.getByLabel("Tempo após o serviço (min)").fill("10");
    await createDialog.getByRole("combobox", { name: "Categoria", exact: true }).click();
    await expect(page.getByRole("option", { name: categories[1].name, exact: true })).toHaveCount(0);
    await page.getByRole("option", { name: categories[0].name, exact: true }).click();
    await createDialog.evaluate((element) => { element.scrollTop = 0; });
    await page.screenshot({ path: testInfo.outputPath("service-create-mobile.png"), animations: "disabled" });
    const createButton = createDialog.getByRole("button", { name: "Criar Serviço", exact: true });
    await createButton.scrollIntoViewIfNeeded();
    await expect(createButton).toBeInViewport({ ratio: 1 });
    await createButton.evaluate((button) => { (button as HTMLButtonElement).click(); (button as HTMLButtonElement).click(); });
    await expect(createButton).toBeDisabled();
    await expect(createButton).toHaveAttribute("aria-busy", "true");
    await page.keyboard.press("Escape");
    await expect(createDialog).toBeVisible();
    releaseCreate();
    await expect(createDialog).toHaveCount(0);
    expect(creates).toEqual([{
      name: "Serviço kit com preparação", description: "Descrição inicial", agendaLabel: "Kit",
      price: 1235, duration: 45, bufferBeforeMinutes: 5, bufferAfterMinutes: 10, categoryId: categories[0].id,
    }]);
    const created = (await (await page.request.get("/api/services?includeHidden=true")).json())
      .find((item: { name: string }) => item.name === "Serviço kit com preparação");
    expect(created).toBeTruthy();
    serviceId = created.id;
    await expect(page.getByTestId(`admin-service-card-${serviceId}`)).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1)).toBe(true);
    const assignedInactive = await page.request.patch(`/api/service-categories/${categories[0].id}`, { data: { isActive: false } });
    expect(assignedInactive.ok(), await assignedInactive.text()).toBe(true);
    await page.reload();
    await page.getByRole("tab", { name: "Serviços", exact: true }).click();
    await page.getByTestId(`admin-service-card-${serviceId}`).getByRole("button", { name: "Editar", exact: true }).click();
    const editDialog = page.getByRole("dialog", { name: "Editar Serviço", exact: true });
    const category = editDialog.getByRole("combobox", { name: "Categoria", exact: true });
    await expect(category).toContainText(`${categories[0].name} (inativa)`);
    await category.click();
    await expect(page.getByRole("option", { name: `${categories[0].name} (inativa)`, exact: true })).toBeVisible();
    await expect(page.getByRole("option", { name: `${categories[1].name} (inativa)`, exact: true })).toHaveCount(0);
    await page.getByRole("option", { name: "Sem categoria", exact: true }).click();
    await editDialog.getByLabel("Nome", { exact: true }).fill("Serviço kit editado");
    await editDialog.getByLabel("Descrição", { exact: true }).fill("Descrição editada\nMantém várias linhas");
    await editDialog.getByLabel("Nome curto na agenda (opcional)").fill("Kit novo");
    await editDialog.getByLabel("Preço (€)", { exact: true }).fill("18.75");
    await editDialog.getByLabel("Duração (Min)", { exact: true }).fill("60");
    await editDialog.getByLabel("Preparação antes (min)").fill("15");
    await editDialog.getByLabel("Tempo após o serviço (min)").fill("20");
    await page.route((url) => url.pathname === `/api/services/${serviceId}`, async (route) => {
      if (route.request().method() !== "PATCH") return route.continue();
      edits.push(route.request().postDataJSON());
      if (edits.length === 1) {
        await editGate;
        return route.fulfill({ status: 503, json: { message: "Falha de teste ao guardar serviço." } });
      }
      return route.continue();
    });
    const save = editDialog.getByRole("button", { name: "Guardar", exact: true });
    await save.evaluate((button) => { (button as HTMLButtonElement).click(); (button as HTMLButtonElement).click(); });
    await expect(save).toBeDisabled();
    await expect(save).toHaveAttribute("aria-busy", "true");
    await page.keyboard.press("Escape");
    await expect(editDialog).toBeVisible();
    releaseEdit();
    await expect(page.getByText("Falha de teste ao guardar serviço.", { exact: true })).toBeVisible();
    await expect(save).toBeEnabled();
    await expect(editDialog.getByLabel("Descrição", { exact: true })).toHaveValue("Descrição editada\nMantém várias linhas");
    await expect(editDialog.getByLabel("Preço (€)", { exact: true })).toHaveValue("18.75");
    await expect(category).toContainText("Sem categoria");
    expect(edits).toHaveLength(1);
    await page.setViewportSize({ width: 1440, height: 1000 });
    await editDialog.evaluate((element) => { element.scrollTop = 0; });
    await page.screenshot({ path: testInfo.outputPath("service-edit-desktop.png"), animations: "disabled" });
    await save.click();
    await expect(editDialog).toHaveCount(0);
    expect(edits).toHaveLength(2);
    expect(edits[1]).toEqual(edits[0]);
    expect(edits[1]).toEqual({
      name: "Serviço kit editado", description: "Descrição editada\nMantém várias linhas", agendaLabel: "Kit novo",
      price: 1875, duration: 60, bufferBeforeMinutes: 15, bufferAfterMinutes: 20, categoryId: null,
    });
    const updated = (await (await page.request.get("/api/services?includeHidden=true")).json())
      .find((item: { id: number }) => item.id === serviceId);
    expect(updated).toMatchObject({ name: "Serviço kit editado", price: 1875, duration: 60, bufferBeforeMinutes: 15, bufferAfterMinutes: 20 });
  } finally {
    releaseCreate();
    releaseEdit();
    if (serviceId) await page.request.delete(`/api/services/${serviceId}`);
    for (const category of categories) await page.request.delete(`/api/service-categories/${category.id}`);
  }
});
