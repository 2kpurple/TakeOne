import fs from "node:fs";
import path from "node:path";
import { expect, test, type Page } from "@playwright/test";
import { mountDistOrigin } from "./staticServer";

const SHOT_DIR = process.env.TAKEONE_SHOT_DIR || "";

async function bootApp(page: Page, width = 1440, height = 900) {
  await page.setViewportSize({ width, height });
  const distDir = process.env.TAKEONE_DIST_DIR;
  const url = distDir ? await mountDistOrigin(page, distDir) : "/";
  await page.goto(url);
  await expect(page.getByTestId("workbench-view")).toBeVisible();
}

async function saveShot(page: Page, filename: string) {
  if (!SHOT_DIR) return;
  fs.mkdirSync(SHOT_DIR, { recursive: true });
  await page.waitForTimeout(220);
  await page.screenshot({ path: path.join(SHOT_DIR, filename) });
}

test.describe("TakeOne Tauri v2 Workbench E2E", () => {
  test("1. Layout geometry non-overlap at 1440x900 and 1180x760 + Bear/Things themes", async ({ page }) => {
    await bootApp(page, 1440, 900);

    const sidebarBox = await page.getByTestId("sidebar").boundingBox();
    const topbarBox = await page.getByTestId("topbar").boundingBox();
    const dockBox = await page.getByTestId("floating-dock").boundingBox();
    const inspectorBox = await page.getByTestId("inspector").boundingBox();

    expect(sidebarBox).not.toBeNull();
    expect(topbarBox).not.toBeNull();
    expect(dockBox).not.toBeNull();
    expect(inspectorBox).not.toBeNull();

    // Mathematical non-overlap checks: sidebar | center+dock | inspector
    expect(sidebarBox!.x + sidebarBox!.width).toBeLessThanOrEqual(topbarBox!.x + 1);
    expect(dockBox!.x).toBeGreaterThanOrEqual(sidebarBox!.x + sidebarBox!.width);
    expect(dockBox!.x + dockBox!.width).toBeLessThanOrEqual(inspectorBox!.x);
    expect(dockBox!.y + dockBox!.height).toBeLessThanOrEqual(900);

    await saveShot(page, "01-light-bear.png");

    // Switch accent to Things 蔚蓝 and back
    await page.getByTestId("accent-things").click();
    await expect(page.locator("html")).toHaveAttribute("data-accent", "things");
    await saveShot(page, "02-light-things.png");

    await page.getByTestId("accent-bear").click();
    await expect(page.locator("html")).toHaveAttribute("data-accent", "bear");

    // Verify compact laptop viewport 1180x760 also maintains strict non-overlap
    await page.setViewportSize({ width: 1180, height: 760 });
    const dockCompact = await page.getByTestId("floating-dock").boundingBox();
    const inspectorCompact = await page.getByTestId("inspector").boundingBox();
    expect(dockCompact!.x + dockCompact!.width).toBeLessThanOrEqual(inspectorCompact!.x);
    expect(dockCompact!.y + dockCompact!.height).toBeLessThanOrEqual(760);
    await saveShot(page, "05-compact-1180.png");
  });

  test("2. Pronunciation popover edits inline override without changing display text", async ({ page }) => {
    await bootApp(page, 1440, 900);

    const token = page.locator('[data-testid^="pron-token-seg-001-"]').filter({ hasText: "5.20" });
    await expect(token).toBeVisible();
    await token.click();

    const popover = page.getByTestId("pron-popover");
    await expect(popover).toBeVisible();
    await saveShot(page, "03-pronunciation-popover.png");

    // Pick candidate 五点二十 and apply only to current sentence
    await page.getByTestId("pron-cand-五点二十").click();
    await page.getByTestId("pron-apply-inline").click();
    await expect(popover).toBeHidden();

    // Display text stays 5.20 while TTS quote block updates to 五点二十
    await expect(page.getByTestId("segment-row-seg-001")).toContainText("5.20");
    await expect(page.getByTestId("inspector-tts-text")).toContainText("五点二十");
  });

  test("3. Continuous queue playback keeps active word highlight while paused", async ({ page }) => {
    await bootApp(page, 1440, 900);

    const playBtn = page.getByTestId("dock-play-btn");
    await playBtn.click();

    // Wait briefly for timer tick so activeTimeMs > 0 and word highlight renders
    await page.waitForTimeout(260);
    await expect(page.getByTestId("word-active-seg-001")).toBeVisible();

    // Pause playback and verify word highlight persists
    await playBtn.click();
    await page.waitForTimeout(120);
    await expect(page.getByTestId("word-active-seg-001")).toBeVisible();
  });

  test("4. Filter triage, top-surfaced QC alert card in Dark mode, and Take A/B compare", async ({ page }) => {
    await bootApp(page, 1440, 900);

    // Quick A/B switch on seg-001 via buttons & keyboard '['
    await page.getByTestId("quick-take-seg-001-A").click();
    await expect(page.getByTestId("quick-take-seg-001-A")).toHaveClass(/active/);
    await page.keyboard.press("]");
    await expect(page.getByTestId("quick-take-seg-001-B")).toHaveClass(/active/);

    // Switch to Dark mode, filter QC warnings, select seg-003
    await page.getByTestId("toggle-appearance").click();
    await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");

    await page.getByTestId("filter-qc").click();
    await expect(page.getByTestId("segment-row-seg-003")).toBeVisible();
    await expect(page.getByTestId("segment-row-seg-001")).toHaveCount(0);

    await page.getByTestId("segment-row-seg-003").click();
    const qcCard = page.getByTestId("inspector-qc-card");
    await expect(qcCard).toBeVisible();

    // Verify QC card is at the very top of the right inspector
    const inspectorBox = await page.getByTestId("inspector").boundingBox();
    const qcBox = await qcCard.boundingBox();
    expect(qcBox!.y - inspectorBox!.y).toBeLessThan(32);
    await saveShot(page, "04-dark-qc-inspector.png");

    // Toggle inspector closed and back open
    await page.getByTestId("toggle-inspector").click();
    await expect(page.getByTestId("inspector")).toHaveCount(0);
    await page.getByTestId("toggle-inspector").click();
    await expect(page.getByTestId("inspector")).toBeVisible();
  });

  test("5. Voice Bank instant audition and one-click VoiceDesign freeze", async ({ page }) => {
    await bootApp(page, 1440, 900);

    await page.getByTestId("sidebar-voice-bank").click();
    await expect(page.getByTestId("voicebank-view")).toBeVisible();

    await page.getByTestId("voice-item-narrator-warm").click();
    await expect(page.getByTestId("voicebank-freeze-callout")).toBeVisible();

    await page.getByTestId("voicebank-audition-btn").click();
    await expect(page.getByTestId("voicebank-audition-player")).toBeVisible();
    await saveShot(page, "06-voicebank-freeze.png");

    const freezeBtn = page.getByTestId("voicebank-freeze-btn");
    await expect(freezeBtn).toBeEnabled();
    await freezeBtn.click();

    // New frozen cloned voice appears and sidebar badge increments from 3 to 4
    await expect(page.getByTestId("sidebar-voice-bank")).toContainText("4");
  });

  test("6. Settings modal (Engine + Pronunciation Dictionary live preview)", async ({ page }) => {
    await bootApp(page, 1440, 900);

    await page.getByTestId("sidebar-engine-anchor").click();
    await expect(page.getByTestId("settings-modal")).toBeVisible();
    await expect(page.getByText("audio.cpp 本地推理引擎")).toBeVisible();

    await page.getByTestId("settings-tab-pronunciation").click();
    await page.getByTestId("pron-preview-input").fill("2026 年实测 Kimi 与 Qwen3 表现。");
    await page.getByTestId("dict-term-input").fill("Kimi");
    await page.getByTestId("dict-spoken-input").fill("奇米");
    await page.getByTestId("dict-add-btn").click();

    await expect(page.getByTestId("pron-preview-output")).toContainText("奇米");
    await expect(page.getByTestId("pron-preview-output")).toContainText("千问三");
    await saveShot(page, "07-settings-dictionary.png");

    await page.getByTestId("settings-close-btn").click();
    await expect(page.getByTestId("settings-modal")).toHaveCount(0);
  });
});
