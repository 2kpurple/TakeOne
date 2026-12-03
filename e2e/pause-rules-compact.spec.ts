import { expect, test, type Page } from "@playwright/test";
import { mountDistOrigin } from "./staticServer";

async function bootApp(page: Page, width = 1440, height = 900) {
  await page.setViewportSize({ width, height });
  const distDir = process.env.TAKEONE_DIST_DIR;
  const url = distDir ? await mountDistOrigin(page, distDir) : "/";
  await page.goto(url);
  await expect(page.getByTestId("workbench-view")).toBeVisible();
}

async function selectPhraseInSegment(page: Page, segmentId: string, phrase: string) {
  const ok = await page.evaluate(
    ({ segId, target }) => {
      const container = document.querySelector(
        `[data-testid="segment-row-${segId}"] .segment-text`,
      );
      if (!container) return false;
      const walker = document.createTreeWalker(container, NodeFilter.SHOW_TEXT);
      let node = walker.nextNode();
      while (node) {
        const text = node.textContent ?? "";
        const idx = text.indexOf(target);
        if (idx !== -1) {
          const range = document.createRange();
          range.setStart(node, idx);
          range.setEnd(node, idx + target.length);
          const sel = window.getSelection();
          if (!sel) return false;
          sel.removeAllRanges();
          sel.addRange(range);
          container.dispatchEvent(new MouseEvent("mouseup", { bubbles: true }));
          return true;
        }
        node = walker.nextNode();
      }
      return false;
    },
    { segId: segmentId, target: phrase },
  );
  expect(ok).toBe(true);
}

async function openSelectionContextMenu(page: Page, segmentId: string) {
  const ok = await page.evaluate((segId) => {
    const container = document.querySelector(
      `[data-testid="segment-row-${segId}"] .segment-text`,
    );
    if (!container) return false;
    const sel = window.getSelection();
    const rect =
      sel && sel.rangeCount > 0
        ? sel.getRangeAt(0).getBoundingClientRect()
        : container.getBoundingClientRect();
    container.dispatchEvent(
      new MouseEvent("contextmenu", {
        bubbles: true,
        cancelable: true,
        clientX: Math.round(rect.left + rect.width / 2),
        clientY: Math.round(rect.top + rect.height / 2),
      }),
    );
    return true;
  }, segmentId);
  expect(ok).toBe(true);
}

test.describe("Compact rows, pause wait, project pronunciation rules & text selection", () => {
  test("1. Compact minimal script rows have zero inline strips/ids, <=96px height, zero shift, and Inspector waveform", async ({
    page,
  }) => {
    await bootApp(page);

    const centerPane = page.getByTestId("center-pane");
    await expect(centerPane.locator(".inline-audio-strip")).toHaveCount(0);
    await expect(centerPane.locator(".seg-id-mono")).toHaveCount(0);
    await expect(centerPane.locator(".take-chip")).toHaveCount(0);

    const seg1 = page.getByTestId("segment-row-seg-001");
    const seg2 = page.getByTestId("segment-row-seg-002");
    const box1Idle = await seg1.boundingBox();
    const box2Idle = await seg2.boundingBox();
    expect(box1Idle).not.toBeNull();
    expect(box2Idle).not.toBeNull();
    expect(box1Idle!.height).toBeLessThanOrEqual(96);
    expect(box2Idle!.height).toBeLessThanOrEqual(96);

    const inspectorWaveBars = page.getByTestId("inspector").locator(".waveform-bar");
    expect(await inspectorWaveBars.count()).toBeGreaterThan(20);
    const barBox = await inspectorWaveBars.first().boundingBox();
    expect(barBox).not.toBeNull();
    expect(barBox!.width).toBeLessThanOrEqual(2.5);

    await page.getByTestId("seg-play-seg-001").click();
    await page.waitForTimeout(180);
    const box1Playing = await seg1.boundingBox();
    const box2Playing = await seg2.boundingBox();
    expect(Math.abs(box1Playing!.height - box1Idle!.height)).toBeLessThan(0.5);
    expect(Math.abs(box2Playing!.y - box2Idle!.y)).toBeLessThan(0.5);

    await page.getByTestId("seg-play-seg-001").click();
    await seg2.click();
    const box1After = await seg1.boundingBox();
    const box2Selected = await seg2.boundingBox();
    expect(Math.abs(box1After!.height - box1Idle!.height)).toBeLessThan(0.5);
    expect(Math.abs(box2Selected!.height - box2Idle!.height)).toBeLessThan(0.5);
    expect(Math.abs(box2Selected!.y - box2Idle!.y)).toBeLessThan(0.5);
  });

  test("2. Continuous playback waits real pause duration before advancing to next segment", async ({
    page,
  }) => {
    await bootApp(page);

    await page.getByTestId("segment-row-seg-001").click();
    await page.getByTestId("inspector").getByRole("button", { name: "800ms" }).click();
    await expect(page.getByTestId("segment-row-seg-001")).toContainText("停顿 800ms");

    const waveBars = page.getByTestId("inspector-waveform-bars");
    const waveBox = await waveBars.boundingBox();
    expect(waveBox).not.toBeNull();
    await page.mouse.click(waveBox!.x + waveBox!.width * 0.94, waveBox!.y + waveBox!.height / 2);

    const pauseIndicator = page.getByTestId("dock-pause-indicator");
    await expect(pauseIndicator).toBeVisible({ timeout: 1500 });
    await expect(pauseIndicator).toContainText("停顿中");
    await expect(page.getByTestId("floating-dock")).toContainText("seg-001");

    await expect(page.getByTestId("floating-dock")).toContainText("seg-002", { timeout: 2000 });
    await expect(pauseIndicator).toHaveCount(0);
    await expect(page.getByTestId("segment-row-seg-002")).toHaveClass(/playing-active/);
  });

  test("3. Project pronunciation dictionary, promote-to-global, and project auto-rules override", async ({
    page,
  }) => {
    await bootApp(page);

    await page.getByTestId("project-rules-btn").click();
    const rulesPop = page.getByTestId("project-rules-popover");
    await expect(rulesPop).toBeVisible();

    await page.getByTestId("proj-dict-term-input").fill("引擎");
    await page.getByTestId("proj-dict-spoken-input").fill("音频引擎");
    await page.getByTestId("proj-dict-add-btn").click();

    await expect(rulesPop.getByTestId("proj-dict-entry")).toHaveCount(1);
    const seg1ProjectToken = page
      .getByTestId("segment-row-seg-001")
      .locator('.pron-token[data-source="projectDictionary"]')
      .filter({ hasText: "引擎" });
    await expect(seg1ProjectToken).toBeVisible();
    await expect(page.getByTestId("inspector-tts-text")).toContainText("音频引擎");

    await rulesPop.locator('[data-testid="promote-proj-entry"][data-term="引擎"]').click();
    await expect(rulesPop.getByTestId("proj-dict-entry")).toHaveCount(0);
    await expect(page.getByTestId("inspector-tts-text")).toContainText("音频引擎");

    await page.keyboard.press("Escape");
    await page.getByTestId("sidebar-engine-anchor").click();
    await page.getByTestId("settings-tab-pronunciation").click();
    await expect(page.getByTestId("settings-modal")).toContainText("引擎");
    await expect(page.getByTestId("settings-modal")).toContainText("音频引擎");
    await page.getByTestId("settings-close-btn").click();

    const token520 = page
      .locator('[data-testid^="pron-token-seg-001-"]')
      .filter({ hasText: "5.20" });
    await token520.click();
    await page.getByTestId("pron-reset").click();
    await expect(page.getByTestId("inspector-tts-text")).toContainText("五点二零");

    await page.getByTestId("project-rules-btn").click();
    await page.getByTestId("proj-rule-override-toggle").check();
    await page.getByTestId("proj-rule-toggle-decimals").uncheck();

    await expect(page.getByTestId("inspector-tts-text")).toContainText("5.20");
    await expect(page.getByTestId("inspector-tts-text")).not.toContainText("五点二零");
  });

  test("4. Text-selection pronunciation override requires right-click context menu before editing", async ({
    page,
  }) => {
    await bootApp(page);

    const popover = page.getByTestId("pron-popover");
    const contextMenu = page.getByTestId("text-selection-menu");

    await selectPhraseInSegment(page, "seg-001", "欢迎回来");
    await expect(popover).toHaveCount(0);
    await expect(contextMenu).toHaveCount(0);

    await openSelectionContextMenu(page, "seg-001");
    await expect(contextMenu).toBeVisible();
    await expect(page.getByTestId("selection-menu-pronunciation")).toContainText("欢迎回来");
    await expect(page.getByTestId("selection-menu-copy")).toBeVisible();

    await page.getByTestId("selection-menu-pronunciation").click();
    await expect(contextMenu).toHaveCount(0);
    await expect(popover).toBeVisible();
    await expect(page.getByTestId("pron-popover-term")).toHaveText("欢迎回来");

    await page.getByTestId("pron-popover-input").fill("欢迎回家");
    await page.getByTestId("pron-apply-inline").click();
    await expect(popover).toHaveCount(0);

    await expect(page.getByTestId("segment-row-seg-001")).toContainText("欢迎回来");
    await expect(page.getByTestId("inspector-tts-text")).toContainText("欢迎回家");

    await selectPhraseInSegment(page, "seg-001", "推理速度");
    await expect(popover).toHaveCount(0);
    await openSelectionContextMenu(page, "seg-001");
    await expect(contextMenu).toBeVisible();
    await page.getByTestId("selection-menu-pronunciation").click();
    await expect(popover).toBeVisible();
    await expect(page.getByTestId("pron-popover-term")).toHaveText("推理速度");

    await page.getByTestId("pron-popover-input").fill("运算速度");
    await page.getByTestId("pron-save-project").click();
    await expect(popover).toHaveCount(0);

    await expect(page.getByTestId("segment-row-seg-001")).toContainText("推理速度");
    await expect(
      page
        .getByTestId("segment-row-seg-001")
        .locator('.pron-token[data-source="projectDictionary"]')
        .filter({ hasText: "推理速度" }),
    ).toBeVisible();
    await expect(page.getByTestId("inspector-tts-text")).toContainText("运算速度");
  });
});
