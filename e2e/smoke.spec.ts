import { expect, test } from "@playwright/test";
import { mountDistOrigin } from "./staticServer";

test("TakeOne workbench boots cleanly in Playwright", async ({ page }) => {
  const distDir = process.env.TAKEONE_DIST_DIR;
  const url = distDir ? await mountDistOrigin(page, distDir) : "/";
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(url);
  await expect(page.getByTestId("sidebar")).toBeVisible();
  await expect(page.getByTestId("workbench-view")).toBeVisible();
  await expect(page.getByTestId("floating-dock")).toBeVisible();
});
