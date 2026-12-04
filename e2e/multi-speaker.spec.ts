import { expect, test, type Page } from "@playwright/test";
import { mountDistOrigin } from "./staticServer";

async function bootApp(page: Page) {
  await page.setViewportSize({ width: 1440, height: 900 });
  const distDir = process.env.TAKEONE_DIST_DIR;
  const url = distDir ? await mountDistOrigin(page, distDir) : "/";
  await page.goto(url);
  await expect(page.getByTestId("workbench-view")).toBeVisible();
}

test.describe("Multi-speaker voiceover control", () => {
  test("Cast Manager modal manages voice binding, cast overrides, cloned instruct hiding, rename, create and delete", async ({
    page,
  }) => {
    await bootApp(page);

    const castStrip = page.getByTestId("cast-strip");
    await expect(castStrip).toBeVisible();
    await expect(page.getByTestId("cast-manager-btn")).toContainText("角色阵容");
    await expect(page.getByTestId("cast-manager-btn")).toContainText("2");

    await expect(page.getByTestId("inspector-voice-select")).toHaveCount(0);
    await expect(page.getByTestId("inspector-speaker-name")).toHaveText("@主持人");
    await expect(page.getByTestId("inspector-emotion-input")).toHaveCount(0);
    await expect(page.getByTestId("inspector-emotion-cloned-note")).toContainText("克隆音色不支持情绪提示词");

    await page.getByTestId("inspector-open-cast-btn").click();
    const modal = page.getByTestId("cast-manager-modal");
    await expect(modal).toBeVisible();
    await expect(page.getByTestId("cast-row-主持人")).toBeVisible();
    await expect(page.getByTestId("cast-row-嘉宾")).toBeVisible();
    await expect(page.getByTestId("cast-drawer-主持人")).toBeVisible();
    await expect(page.getByTestId("cast-row-instruct-主持人")).toHaveCount(0);
    await expect(page.getByTestId("cast-row-delete-主持人")).toBeDisabled();
    await expect(page.getByTestId("cast-row-delete-嘉宾")).toBeDisabled();

    await page.getByTestId("cast-row-tune-嘉宾").click();
    await expect(page.getByTestId("cast-drawer-嘉宾")).toBeVisible();
    await expect(page.getByTestId("cast-row-instruct-嘉宾")).toBeVisible();

    await page.getByTestId("cast-row-voice-嘉宾").selectOption("narrator-warm");
    await expect(page.getByTestId("cast-row-instruct-嘉宾")).toHaveCount(0);

    await page.getByTestId("cast-row-voice-嘉宾").selectOption("ryan-narrator");
    await expect(page.getByTestId("cast-row-instruct-嘉宾")).toBeVisible();
    await expect(page.getByTestId("segment-row-seg-002")).toContainText("已修改");

    await page.getByTestId("cast-row-speed-嘉宾").fill("1.12");
    await page.getByTestId("cast-row-speed-嘉宾").blur();
    await page.getByTestId("cast-row-instruct-嘉宾").fill("轻快自然");
    await page.getByTestId("cast-row-instruct-嘉宾").blur();

    await page.getByTestId("cast-manager-new-name").fill("旁白员");
    await page.getByTestId("cast-manager-new-voice").selectOption("serena-studio");
    await page.getByTestId("cast-manager-new-submit").click();
    await expect(page.getByTestId("cast-row-旁白员")).toBeVisible();
    await expect(page.getByTestId("cast-row-delete-旁白员")).toBeEnabled();
    await page.getByTestId("cast-row-delete-旁白员").click();
    await expect(page.getByTestId("cast-row-旁白员")).toHaveCount(0);

    await page.getByTestId("cast-row-rename-主持人").click();
    const renameInput = page.getByTestId("cast-row-主持人").locator("input").first();
    await renameInput.fill("主播");
    await renameInput.press("Enter");
    await expect(page.getByTestId("cast-row-主播")).toBeVisible();
    await page.keyboard.press("Escape");

    await expect(
      page.getByTestId("segment-row-seg-001").getByTestId("card-speaker-chip"),
    ).toContainText("@主播");
    await expect(page.getByTestId("segment-row-seg-001")).not.toContainText("已修改");
    await expect(page.getByTestId("segment-row-seg-001")).not.toContainText("待合成");

    await page.getByTestId("segment-row-seg-004").click();
    await expect(page.getByTestId("inspector-speed-value")).toHaveText("1.12x");
    await expect(page.getByTestId("inspector-emotion-input")).toBeVisible();
  });

  test("Card speaker chip switches speaker directly", async ({ page }) => {
    await bootApp(page);

    const seg2Chip = page.getByTestId("segment-row-seg-002").getByTestId("card-speaker-chip");
    await expect(seg2Chip).toContainText("@嘉宾");

    await seg2Chip.click();
    const menu = page.getByTestId("card-speaker-menu");
    await expect(menu).toBeVisible();
    await page.getByTestId("speaker-menu-option-主持人").click();
    await expect(menu).toHaveCount(0);

    await expect(seg2Chip).toContainText("@主持人");
    await expect(page.getByTestId("inspector-speaker-name")).toHaveText("@主持人");
    await expect(page.getByTestId("inspector-emotion-cloned-note")).toBeVisible();

    await seg2Chip.click();
    await page.getByTestId("card-speaker-new-input").fill("解说");
    await page.getByTestId("card-speaker-new-submit").click();
    await expect(seg2Chip).toContainText("@解说");
    await expect(page.getByTestId("cast-manager-btn")).toContainText("1 未绑定");
  });

  test("Unmapped speaker blocks only its own card while mapped cards and incremental render succeed", async ({
    page,
  }) => {
    await bootApp(page);

    await page.getByTestId("add-segment-btn").click();
    const cameoRow = page.getByTestId("segment-row-seg-005");
    await cameoRow.getByTestId("card-speaker-chip").click();
    await page.getByTestId("card-speaker-new-input").fill("客串");
    await page.getByTestId("card-speaker-new-submit").click();

    await expect(page.getByTestId("unmapped-banner")).toHaveCount(0);
    await expect(page.getByTestId("cast-manager-btn")).toContainText("1 未绑定");
    await expect(cameoRow).toContainText("未绑定音色");
    await expect(page.getByTestId("seg-render-single-seg-005")).toBeDisabled();

    await cameoRow.click();
    await expect(page.getByTestId("inspector-retake-btn")).toBeDisabled();

    await expect(page.getByTestId("seg-render-single-seg-004")).toBeEnabled();
    await expect(page.getByTestId("topbar-render-btn")).toBeEnabled();

    await page.getByTestId("topbar-render-btn").click();
    await expect(page.getByTestId("notice-banner")).toContainText("客串");
    await expect(page.getByTestId("segment-row-seg-004").locator(".pill-badge")).toHaveCount(0);
    await expect(page.getByTestId("seg-play-seg-004")).toBeVisible();
    await expect(cameoRow).toContainText("未绑定音色");

    await page.getByTestId("cast-manager-btn").click();
    await page.getByTestId("cast-row-voice-客串").selectOption("ryan-narrator");
    await page.keyboard.press("Escape");

    await expect(cameoRow).not.toContainText("未绑定音色");
    await expect(page.getByTestId("seg-render-single-seg-005")).toBeEnabled();
    await page.getByTestId("topbar-render-btn").click();
    await expect(page.getByTestId("seg-play-seg-005")).toBeVisible();
  });
});
