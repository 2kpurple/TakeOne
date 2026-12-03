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
  test("Cast Strip manages voice binding, cast overrides, cloned instruct hiding, rename, create and delete", async ({
    page,
  }) => {
    await bootApp(page);

    const castStrip = page.getByTestId("cast-strip");
    await expect(castStrip).toBeVisible();

    const hostPill = castStrip.locator('[data-testid="cast-pill"][data-speaker="主持人"]');
    const guestPill = castStrip.locator('[data-testid="cast-pill"][data-speaker="嘉宾"]');
    await expect(hostPill).toBeVisible();
    await expect(guestPill).toBeVisible();

    await expect(page.getByTestId("inspector-voice-select")).toHaveCount(0);
    await expect(page.getByTestId("inspector-speaker-name")).toHaveText("@主持人");
    await expect(page.getByTestId("inspector-emotion-input")).toHaveCount(0);
    await expect(page.getByTestId("inspector-emotion-cloned-note")).toContainText("克隆音色不支持情绪提示词");

    const openCastBtn = page.getByTestId("inspector-open-cast-btn");
    const openBtnBox = await openCastBtn.boundingBox();
    expect(openBtnBox).not.toBeNull();
    await openCastBtn.click();
    const castPopover = page.getByTestId("cast-popover");
    await expect(castPopover).toBeVisible();
    const inspectorPopoverBox = await castPopover.boundingBox();
    expect(inspectorPopoverBox).not.toBeNull();
    expect(
      Math.abs(inspectorPopoverBox!.x + inspectorPopoverBox!.width - (openBtnBox!.x + openBtnBox!.width)),
    ).toBeLessThanOrEqual(4);
    expect(Math.abs(inspectorPopoverBox!.y - (openBtnBox!.y + openBtnBox!.height + 8))).toBeLessThanOrEqual(4);
    await expect(page.getByTestId("cast-instruct-input")).toHaveCount(0);
    await expect(page.getByTestId("cast-instruct-cloned-note")).toContainText("克隆音色不支持情绪提示词");
    await expect(page.getByTestId("cast-delete-btn")).toBeDisabled();

    const guestPillBox = await guestPill.boundingBox();
    expect(guestPillBox).not.toBeNull();
    await guestPill.click();
    await expect(castPopover).toHaveAttribute("data-speaker", "嘉宾");
    const pillPopoverBox = await castPopover.boundingBox();
    expect(pillPopoverBox).not.toBeNull();
    expect(Math.abs(pillPopoverBox!.x - guestPillBox!.x)).toBeLessThanOrEqual(4);
    expect(Math.abs(pillPopoverBox!.y - (guestPillBox!.y + guestPillBox!.height + 8))).toBeLessThanOrEqual(4);
    await expect(page.getByTestId("cast-delete-btn")).toBeDisabled();
    await expect(page.getByTestId("cast-instruct-input")).toBeVisible();

    await page.getByTestId("cast-voice-select").selectOption("narrator-warm");
    await expect(guestPill).toContainText("知性纪录片女声");
    await expect(page.getByTestId("cast-instruct-input")).toHaveCount(0);
    await expect(page.getByTestId("cast-instruct-cloned-note")).toContainText("克隆音色不支持情绪提示词");

    await page.getByTestId("cast-voice-select").selectOption("ryan-narrator");
    await expect(guestPill).toContainText("Ryan · 沉稳男声");
    await expect(page.getByTestId("cast-instruct-input")).toBeVisible();
    await expect(page.getByTestId("segment-row-seg-002")).toContainText("已修改");

    await page.getByTestId("cast-speed-input").fill("1.12");
    await page.getByTestId("cast-instruct-input").fill("轻快自然");
    await page.getByTestId("cast-save-btn").click();
    await expect(guestPill).toContainText("1.12x");
    await expect(guestPill).toContainText("人设");

    await page.getByTestId("segment-row-seg-004").click();
    await expect(page.getByTestId("inspector-speed-value")).toHaveText("1.12x");
    await expect(page.getByTestId("inspector-emotion-input")).toBeVisible();

    await hostPill.click();
    await expect(castPopover).toHaveAttribute("data-speaker", "主持人");
    await page.getByTestId("cast-rename-input").fill("主播");
    await page.getByTestId("cast-rename-btn").click();

    const renamedPill = castStrip.locator('[data-testid="cast-pill"][data-speaker="主播"]');
    await expect(renamedPill).toBeVisible();
    await expect(hostPill).toHaveCount(0);
    await expect(
      page.getByTestId("segment-row-seg-001").getByTestId("card-speaker-chip"),
    ).toContainText("@主播");
    await expect(page.getByTestId("segment-row-seg-001")).not.toContainText("已修改");
    await expect(page.getByTestId("segment-row-seg-001")).not.toContainText("待合成");
    await page.keyboard.press("Escape");

    await page.getByTestId("cast-add-btn").click();
    await expect(page.getByTestId("cast-add-popover")).toBeVisible();
    await page.getByTestId("cast-new-name-input").fill("旁白员");
    await page.getByTestId("cast-new-voice-select").selectOption("serena-studio");
    await page.getByTestId("cast-new-submit-btn").click();
    await expect(page.getByTestId("cast-add-popover")).toHaveCount(0);

    const newPill = castStrip.locator('[data-testid="cast-pill"][data-speaker="旁白员"]');
    await expect(newPill).toBeVisible();
    await newPill.click();
    await expect(page.getByTestId("cast-delete-btn")).toBeEnabled();
    await page.getByTestId("cast-delete-btn").click();
    await expect(newPill).toHaveCount(0);
  });

  test("Card speaker chip switches speaker directly without opening script.md", async ({ page }) => {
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
    const newUnmappedPill = page
      .getByTestId("cast-strip")
      .locator('[data-testid="cast-pill"][data-speaker="解说"]');
    await expect(newUnmappedPill).toHaveAttribute("data-unmapped", "true");
  });

  test("Unmapped speaker blocks only its own card while mapped cards and incremental render succeed", async ({
    page,
  }) => {
    await bootApp(page);

    await page.getByTestId("mode-markdown-btn").click();
    await expect(page.getByTestId("raw-script-syntax-hint")).toContainText("[@角色名]");

    const textarea = page.getByTestId("raw-script-textarea");
    const current = await textarea.inputValue();
    await textarea.fill(`${current}\n[@客串] 这是一句未绑定角色台词。\n`);
    await page.getByTestId("save-raw-script-btn").click();

    await page.getByTestId("mode-script-btn").click();
    await expect(page.getByTestId("unmapped-banner")).toHaveCount(0);

    const guestCameoPill = page
      .getByTestId("cast-strip")
      .locator('[data-testid="cast-pill"][data-speaker="客串"]');
    await expect(guestCameoPill).toBeVisible();
    await expect(guestCameoPill).toHaveAttribute("data-unmapped", "true");
    await expect(guestCameoPill).toContainText("未绑定");

    const cameoRow = page.getByTestId("segment-row-seg-005");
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

    await guestCameoPill.click();
    const voiceSelect = page.getByTestId("cast-voice-select");
    await expect(voiceSelect).toHaveValue("");
    await voiceSelect.selectOption("serena-studio");

    await expect(guestCameoPill).toHaveAttribute("data-unmapped", "false");
    await expect(guestCameoPill).toContainText("Serena · 清晰旁白");
    await expect(cameoRow).not.toContainText("未绑定音色");
    await expect(page.getByTestId("seg-render-single-seg-005")).toBeEnabled();
    await page.getByTestId("seg-render-single-seg-005").click();
    await expect(page.getByTestId("seg-play-seg-005")).toBeVisible();
  });
});
