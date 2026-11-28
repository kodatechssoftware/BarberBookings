import { expect, test, type Page } from "@playwright/test";

async function expectTeamImagesToFillCards(page: Page, width: number) {
  await page.setViewportSize({ width, height: 900 });
  await page.goto("/");

  const cards = page.locator("#team article");
  await expect(cards.first()).toBeVisible();
  // Each photo is lazy-loaded; scroll its own card into view before measuring.
  for (const card of await cards.all()) {
    await card.scrollIntoViewIfNeeded();
    await expect.poll(() => card.locator("img").evaluate((image) =>
      image instanceof HTMLImageElement && image.complete && image.naturalWidth > 0,
    )).toBe(true);
    await expect.poll(() => card.evaluate((element) => {
      const image = element.querySelector("img");
      if (!(image instanceof HTMLImageElement)) return Number.POSITIVE_INFINITY;
      return Math.abs(element.getBoundingClientRect().bottom - image.getBoundingClientRect().bottom);
    })).toBeLessThanOrEqual(1);
  }
}

test("barber photos fill equal-height team cards on desktop", async ({ page }) => {
  await expectTeamImagesToFillCards(page, 1280);
});

test("barber photos continue to fill team cards on mobile", async ({ page }) => {
  await expectTeamImagesToFillCards(page, 390);
});
