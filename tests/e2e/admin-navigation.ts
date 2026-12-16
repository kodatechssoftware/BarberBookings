import { expect, type Page } from "@playwright/test";

export async function openAdminArea(page: Page, name: string) {
  const navigation = page.getByRole("tablist", { name: "Áreas da administração" });
  await expect(navigation).toBeVisible();
  const tab = navigation.getByRole("tab", { name, exact: true });
  const menu = page.getByRole("button", { name: "Menu", exact: true });
  if (await menu.isVisible() && await menu.getAttribute("aria-expanded") === "false" && !(await tab.isVisible())) await menu.click();
  await tab.click();
}
