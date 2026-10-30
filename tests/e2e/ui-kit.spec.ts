import { expect, test, type Locator } from "@playwright/test";

async function expectContrast(control: Locator, minimum = 4.5) {
  await expect.poll(() => control.evaluate(element => {
    const luminance = (color: string) => {
      const rgb = color.match(/[\d.]+/g)!.slice(0, 3).map(Number).map(n => n / 255).map(n => n <= .04045 ? n / 12.92 : ((n + .055) / 1.055) ** 2.4);
      return .2126 * rgb[0] + .7152 * rgb[1] + .0722 * rgb[2];
    };
    const style = getComputedStyle(element);
    const a = luminance(style.color), b = luminance(style.backgroundColor);
    return (Math.max(a, b) + .05) / (Math.min(a, b) + .05);
  })).toBeGreaterThanOrEqual(minimum);
}

for (const theme of ["beauty-clean", "classic-gold", "barber-pole"]) {
  test(`kit controls, keyboard and portal theme: ${theme}`, async ({ page }, testInfo) => {
    await page.goto("/__ui");
    await page.getByRole("combobox", { name: "Tema", exact: true }).click();
    await page.getByRole("option", { name: { "beauty-clean": "Beauty clean", "classic-gold": "Classic gold", "barber-pole": "Barber pole" }[theme], exact: true }).click();
    await expect(page.locator("html")).toHaveAttribute("data-brand-theme", theme);
    const primary = page.getByRole("button", { name: "primary", exact: true });
    await expect(primary).toHaveCSS("border-radius", "6px");
    await expect(page.getByRole("button", { name: "brand", exact: true })).toHaveCSS("border-radius", "9999px");
    await expectContrast(primary);
    await primary.hover();
    await expectContrast(primary);
    await expectContrast(page.getByRole("button", { name: "destructive", exact: true }));
    await expect(page.getByRole("button", { name: "Guardar alterações" })).toBeDisabled();
    await expect(page.getByRole("button", { name: "Guardar alterações" })).toHaveAttribute("aria-busy", "true");
    const disabledLink = page.getByRole("link", { name: "Ligação desativada", exact: true });
    await expect(disabledLink).toHaveAttribute("aria-disabled", "true");
    await disabledLink.evaluate(element => (element as HTMLElement).click());
    await expect(page).toHaveURL(/\/__ui$/);

    await page.getByRole("button", { name: "Validar exemplo" }).click();
    const name = page.getByRole("textbox", { name: "Nome de exemplo" });
    await expect(name).toHaveAttribute("aria-invalid", "true");
    await expect(name).toHaveAccessibleDescription(/formulário.*Introduza um nome/);
    await name.focus();
    await expect(name).toHaveCSS("outline-style", "solid");
    await name.fill("Maria");
    await page.getByRole("button", { name: "Validar exemplo" }).click();
    await expect(page.getByRole("status").filter({ hasText: "Exemplo validado" })).toBeVisible();
    await expect(name).not.toHaveAttribute("aria-invalid", "true");
    const language = page.getByRole("combobox", { name: "Idioma" });
    await language.focus();
    await page.keyboard.press("Enter");
    await expect(page.getByRole("option", { name: "Português", exact: true })).toBeFocused();
    await page.keyboard.press("ArrowDown");
    await expect(page.getByRole("option", { name: "English", exact: true })).toBeFocused();
    await page.keyboard.press("Enter");
    await expect(language).toContainText("English");
    await expect(language).toBeFocused();
    const mixed = page.getByRole("checkbox", { name: "Seleção parcial" });
    await expect(mixed).toHaveAttribute("aria-checked", "mixed");
    await mixed.press("Space");
    await expect(mixed).toBeChecked();
    await page.getByRole("radio", { name: "Primeira opção" }).focus();
    await page.keyboard.down("ArrowDown");
    await expect(page.getByRole("radio", { name: "Segunda opção" })).toBeChecked();
    await page.keyboard.up("ArrowDown");

    const navigation = page.getByRole("tablist", { name: "Navegação de exemplo" });
    const summaryTab = navigation.getByRole("tab", { name: "Resumo", exact: true });
    const detailTab = navigation.getByRole("tab", { name: "Detalhes do exemplo", exact: true });
    await summaryTab.focus();
    await page.keyboard.down("ArrowRight");
    await expect(detailTab).toHaveAttribute("aria-selected", "true");
    await page.keyboard.up("ArrowRight");
    await expect(page.getByRole("tabpanel", { name: "Detalhes do exemplo" })).toHaveText("Painel de detalhes");
    await expect(navigation.getByRole("tab", { name: "Relatórios indisponíveis" })).toBeDisabled();
    await expect(detailTab).toHaveCSS("outline-width", "2px");
    await expect(detailTab).toHaveCSS("outline-offset", "2px");
    await expectContrast(detailTab);
    await page.keyboard.down("ArrowRight");
    await expect(summaryTab).toHaveAttribute("aria-selected", "true");
    await page.keyboard.up("ArrowRight");
    const segment = page.getByRole("radiogroup", { name: "Período de exemplo" });
    await segment.getByRole("radio", { name: "Dia", exact: true }).focus();
    await page.keyboard.down("ArrowRight");
    const upcoming = segment.getByRole("radio", { name: "Próximas", exact: true });
    await expect(upcoming).toBeChecked();
    await page.keyboard.up("ArrowRight");
    await expectContrast(upcoming);
    await upcoming.click();
    await expect(upcoming).toBeChecked();
    await expect(segment.getByRole("radio", { name: "Indisponível", exact: true })).toBeDisabled();

    const originalColor = await primary.evaluate(element => getComputedStyle(element).backgroundColor);
    await page.getByRole("switch", { name: "Personalizar ação, fonte e raio" }).click();
    await expect(primary).not.toHaveCSS("background-color", originalColor);
    await expect(name).toHaveCSS("border-radius", "16px");
    await expect(upcoming).toHaveCSS("border-radius", "16px");
    await expect.poll(async () => {
      const colors = await Promise.all([
        primary.evaluate(element => getComputedStyle(element).backgroundColor),
        upcoming.evaluate(element => getComputedStyle(element).backgroundColor),
        summaryTab.evaluate(element => getComputedStyle(element).borderColor),
      ]);
      return new Set(colors).size;
    }).toBe(1);
    await language.click();
    await expect(page.getByRole("listbox")).toHaveCSS("border-radius", "16px");
    await page.keyboard.press("Escape");
    await page.getByRole("switch", { name: "Personalizar ação, fonte e raio" }).click();
    await expect(name).toHaveCSS("border-radius", "6px");
    await page.getByRole("radio", { name: /Compacta/ }).focus();
    await page.keyboard.down("ArrowRight");
    await expect(page.getByRole("radio", { name: /Confortável/ })).toBeChecked();
    await page.keyboard.up("ArrowRight");
    const openDialog = page.getByRole("button", { name: "Abrir diálogo", exact: true });
    await openDialog.click();
    const dialog = page.getByRole("dialog", { name: "Exemplo de diálogo" });
    await expect(dialog.getByLabel("Campo no diálogo")).toBeFocused();
    const nestedSelect = dialog.getByRole("combobox", { name: "Escolha no diálogo" });
    await nestedSelect.click();
    await expect(page.getByRole("listbox")).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(nestedSelect).toBeFocused();
    await expect(dialog).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(dialog).toBeHidden();
    await expect(openDialog).toBeFocused();
    await page.getByRole("button", { name: "Pedir confirmação" }).click();
    const confirmation = page.getByRole("alertdialog", { name: "Confirmar exemplo" });
    await expect(confirmation.getByRole("button", { name: "Voltar" })).toBeFocused();
    await confirmation.evaluate(element => Promise.all(element.getAnimations().map(animation => animation.finished)));
    await page.keyboard.press("Escape");
    await expect(confirmation).toBeHidden();
    await expect(page.getByLabel("Número de confirmações")).toHaveText("0");
    await page.getByRole("button", { name: "Pedir confirmação" }).click();
    await confirmation.getByRole("button", { name: "Confirmar", exact: true }).click();
    await expect(confirmation).toBeHidden();
    await expect(page.getByLabel("Número de confirmações")).toHaveText("1");
    await page.getByRole("button", { name: "Mostrar notificação" }).click();
    await expect(page.getByText("Notificação de exemplo", { exact: true })).toBeVisible();
    await page.getByRole("button", { name: "Fechar notificação" }).click();
    await expect(page.getByText("Notificação de exemplo", { exact: true })).toBeHidden();
    await page.getByRole("switch", { name: "Simular operação pendente" }).click();
    await expect(page.getByRole("status", { name: "A processar exemplo…" })).toBeVisible();
    await expect(page.getByRole("button", { name: "Ação na região" })).toBeDisabled();
    await page.getByRole("switch", { name: "Simular operação pendente" }).click();
    await expect(page.getByRole("status", { name: "A processar exemplo…" })).toBeHidden();
    await page.emulateMedia({ reducedMotion: "reduce" });
    await expect(primary).toHaveCSS("transition-duration", "0s");
    await expect(summaryTab).toHaveCSS("transition-duration", "0s");
    await expect(upcoming).toHaveCSS("transition-duration", "0s");
    await expect(page.getByRole("status").filter({ hasText: "A carregar exemplo" }).locator("svg")).toHaveCSS("animation-name", "none");
    for (const width of [1440, 390, 320]) {
      await page.setViewportSize({ width, height: 900 });
      await page.evaluate(() => window.scrollTo(0, 0));
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
      await page.screenshot({ path: testInfo.outputPath(`${theme}-${width}.png`), fullPage: true, animations: "disabled" });
    }
  });
}

test("internal costs preserve money, pending guard, error recovery and editing", async ({ page }, testInfo) => {
  const login = await page.request.post("/api/admin/login", { data: { username: "admin", password: "Playwright-Test-Admin-2026!" } });
  expect(login.ok()).toBe(true);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/admin");
  await page.getByRole("tab", { name: "Consumos por Serviço", exact: true }).click();
  const trigger = page.getByRole("button", { name: "Novo custo", exact: true });
  await trigger.click();
  const dialog = page.getByRole("dialog", { name: "Novo custo/consumo" });
  await dialog.getByLabel("Nome", { exact: true }).fill("Consumo UI Kit");
  await dialog.getByLabel("Custo unitário (€)").fill("12,34");
  await dialog.getByLabel("Unidade").fill("dose");
  await expectContrast(dialog.getByLabel("Nome", { exact: true }), 7);
  await page.screenshot({ path: testInfo.outputPath("internal-cost-mobile.png"), fullPage: true, animations: "disabled" });
  let attempts = 0;
  let release: (() => void) | undefined;
  await page.route("**/api/admin/internal-costs", async route => {
    if (route.request().method() !== "POST") return route.continue();
    attempts++;
    expect(route.request().postDataJSON()).toMatchObject({ name: "Consumo UI Kit", defaultUnitCostCents: 1234, unitLabel: "dose" });
    if (attempts === 1) {
      await new Promise<void>(resolve => { release = resolve; });
      await route.fulfill({ status: 500, json: { message: "Falha de exemplo" } });
    } else await route.continue();
  });
  await dialog.getByRole("button", { name: "Criar", exact: true }).click();
  await expect(dialog.getByRole("button", { name: "Criar", exact: true })).toBeDisabled();
  await page.keyboard.press("Escape");
  await expect(dialog).toBeVisible();
  await expect.poll(() => Boolean(release)).toBe(true);
  release!();
  await expect(dialog.getByRole("alert")).toContainText("Falha de exemplo");
  await expect(dialog.getByLabel("Nome", { exact: true })).toHaveValue("Consumo UI Kit");
  await dialog.getByRole("button", { name: "Criar", exact: true }).click();
  await expect(dialog).toBeHidden();
  expect(attempts).toBe(2);
  const record = page.getByTestId("internal-costs-manager").locator("div.flex.flex-col").filter({ has: page.getByRole("heading", { name: "Consumo UI Kit", exact: true }) }).last();
  await record.getByRole("button", { name: "Editar", exact: true }).click();
  const edit = page.getByRole("dialog", { name: "Editar custo/consumo" });
  await expect(edit.getByLabel("Custo unitário (€)")).toHaveValue("12,34");
  await edit.getByRole("button", { name: "Cancelar", exact: true }).click();
  await expect(edit).toBeHidden();
});

test("blacklist uses a semantic table and preserves removal", async ({ page }, testInfo) => {
  const login = await page.request.post("/api/admin/login", { data: { username: "admin", password: "Playwright-Test-Admin-2026!" } });
  expect(login.ok()).toBe(true);
  let removed = false;
  await page.route("**/api/admin/blacklist", route => route.fulfill({ json: removed ? [] : [{ id: 9001, phone: "+351912345678", email: "kit@example.test", createdAt: "2026-10-28T10:00:00Z" }] }));
  await page.route("**/api/admin/blacklist/9001", route => { expect(route.request().method()).toBe("DELETE"); removed = true; return route.fulfill({ status: 204 }); });
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/admin");
  await page.getByRole("tab", { name: /Blacklist|Bloqueio|bloqueados/i }).click();
  const table = page.getByRole("table", { name: "Clientes bloqueados" });
  await expect(table.getByRole("columnheader")).toHaveCount(4);
  await expect(table.getByRole("cell", { name: "kit@example.test" })).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  await page.screenshot({ path: testInfo.outputPath("blacklist-mobile.png"), fullPage: true, animations: "disabled" });
  await table.getByRole("button", { name: "Remover" }).click();
  await expect(table.getByRole("cell", { name: "Nenhum cliente bloqueado." })).toBeVisible();
  expect(removed).toBe(true);
});
