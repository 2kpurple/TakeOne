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

    await expect(page.getByTestId("topbar").locator(".accent-swatch-pill")).toHaveCount(0);
    await expect(page.getByTestId("topbar").getByTestId("toggle-appearance")).toHaveCount(0);
    await expect(page.getByTestId("floating-dock").locator('button[title*="项目目录"]')).toHaveCount(0);

    await page.getByTestId("sidebar-engine-anchor").click();
    await expect(page.getByTestId("settings-modal")).toBeVisible();
    await page.getByTestId("accent-things").click();
    await expect(page.locator("html")).toHaveAttribute("data-accent", "things");
    await page.getByTestId("settings-close-btn").click();
    await saveShot(page, "02-light-things.png");

    await page.getByTestId("sidebar-engine-anchor").click();
    await page.getByTestId("accent-bear").click();
    await expect(page.locator("html")).toHaveAttribute("data-accent", "bear");
    await page.getByTestId("settings-close-btn").click();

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

  test("3. Continuous queue playback keeps active word highlight while paused with zero layout shift", async ({ page }) => {
    await bootApp(page, 1440, 900);

    const seg1 = page.getByTestId("segment-row-seg-001");
    const seg2 = page.getByTestId("segment-row-seg-002");
    const box1Before = await seg1.boundingBox();
    const box2Before = await seg2.boundingBox();

    const playBtn = page.getByTestId("dock-play-btn");
    await playBtn.click();

    // Wait briefly for timer tick so activeTimeMs > 0 and word highlight renders
    await page.waitForTimeout(260);
    await expect(page.getByTestId("word-active-seg-001")).toBeVisible();

    // Zero layout shift while playing
    const box1Playing = await seg1.boundingBox();
    const box2Playing = await seg2.boundingBox();
    expect(Math.abs(box1Playing!.height - box1Before!.height)).toBeLessThan(0.5);
    expect(Math.abs(box2Playing!.y - box2Before!.y)).toBeLessThan(0.5);

    // Pause playback and verify word highlight persists on the current card
    await playBtn.click();
    await page.waitForTimeout(120);
    await expect(page.getByTestId("word-active-seg-001")).toBeVisible();

    // Selecting another card while paused clears stale playback highlight AND causes 0px layout shift
    await seg2.click();
    await expect(page.locator(".segment-row.elevated")).toHaveCount(1);
    await expect(page.getByTestId("word-active-seg-001")).toHaveCount(0);

    const box1Unselected = await seg1.boundingBox();
    const box2Selected = await seg2.boundingBox();
    expect(Math.abs(box1Unselected!.height - box1Before!.height)).toBeLessThan(0.5);
    expect(Math.abs(box2Selected!.height - box2Before!.height)).toBeLessThan(0.5);
    expect(Math.abs(box2Selected!.y - box2Before!.y)).toBeLessThan(0.5);
  });

  test("4. Filter triage, top-surfaced QC alert card in Dark mode, and Take switching in Inspector", async ({ page }) => {
    await bootApp(page, 1440, 900);

    // Verify thin studio waveform bars (<= 2.5px wide) inside the right Inspector
    const firstWaveBar = page.getByTestId("inspector").locator(".waveform-bar").first();
    const waveBarBox = await firstWaveBar.boundingBox();
    expect(waveBarBox).not.toBeNull();
    expect(waveBarBox!.width).toBeLessThanOrEqual(2.5);

    // Switch takes on seg-001 via right Inspector & keyboard ']'
    await page.getByTestId("inspector-take-take-01").click();
    await expect(page.getByTestId("inspector-take-take-01")).toHaveClass(/selected/);
    await page.keyboard.press("]");
    await expect(page.getByTestId("inspector-take-take-02")).toHaveClass(/selected/);
    await saveShot(page, "04a-light-workbench-waves-takes.png");

    // Delete take-02 from right Inspector -> removes take-02 and falls back to take-01
    await page.getByTestId("inspector-take-delete-take-02").click();
    await expect(page.getByTestId("inspector-take-take-02")).toHaveCount(0);
    await expect(page.getByTestId("inspector-take-take-01")).toHaveClass(/selected/);

    await page.getByTestId("sidebar-engine-anchor").click();
    await page.getByTestId("toggle-appearance").click();
    await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
    await page.getByTestId("settings-close-btn").click();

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

  test("5. Voice Bank card grid, inline card audition, drawer, and Design Workshop", async ({ page }) => {
    await bootApp(page, 1440, 900);

    await page.getByTestId("sidebar-voice-bank").click();
    await expect(page.getByTestId("voicebank-view")).toBeVisible();
    await expect(page.getByTestId("voicebank-view").locator(".accent-swatch-pill")).toHaveCount(0);
    await expect(page.getByTestId("voicebank-view").getByTestId("toggle-appearance")).toHaveCount(0);
    await expect(page.getByTestId("voicebank-grid")).toBeVisible();
    await expect(page.getByTestId("voicebank-drawer")).toHaveCount(0);

    await expect(page.getByTestId("voicebank-filter-all")).toBeVisible();
    await expect(page.getByTestId("voicebank-filter-cloned")).toBeVisible();
    await expect(page.getByTestId("voicebank-filter-preset")).toBeVisible();
    await expect(page.getByTestId("voicebank-filter-designed")).toHaveCount(0);

    // Card-level direct audition: cloned voice plays stored reference audio without opening drawer
    const hostCardPlay = page.getByTestId("voice-card-play-host-lin");
    await hostCardPlay.click();
    await expect(hostCardPlay).toHaveClass(/active/);
    await expect(page.getByTestId("voicebank-drawer")).toHaveCount(0);
    await hostCardPlay.click();
    await expect(hostCardPlay).not.toHaveClass(/active/);

    // Card-level direct audition: preset voice synthesizes on demand and auto-plays without opening drawer
    const presetCardPlay = page.getByTestId("voice-card-play-serena-studio");
    await presetCardPlay.click();
    await expect(presetCardPlay).toHaveClass(/active/);
    await expect(page.getByTestId("voicebank-drawer")).toHaveCount(0);
    await presetCardPlay.click();
    await expect(presetCardPlay).not.toHaveClass(/active/);
    await saveShot(page, "06-voicebank-cards.png");

    // Category filter pills filter visible cards
    await page.getByTestId("voicebank-filter-preset").click();
    await expect(page.getByTestId("voice-item-serena-studio")).toBeVisible();
    await expect(page.getByTestId("voice-item-ryan-narrator")).toBeVisible();
    await expect(page.getByTestId("voice-item-host-lin")).toHaveCount(0);
    await page.getByTestId("voicebank-filter-all").click();

    await expect(page.getByTestId("voice-item-narrator-warm")).toContainText("设计生成");
    await page.getByTestId("voice-item-narrator-warm").click();
    await expect(page.getByTestId("voicebank-drawer")).toBeVisible();
    await expect(page.getByTestId("voicebank-redesign-btn")).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(page.getByTestId("voicebank-drawer")).toHaveCount(0);

    // Clicking a cloned voice card opens the slide-over drawer with stored master reference player
    await page.getByTestId("voice-item-host-lin").click();
    await expect(page.getByTestId("voicebank-drawer")).toBeVisible();
    await expect(page.getByTestId("voicebank-ref-player")).toBeVisible();
    await page.getByTestId("voicebank-ref-play-btn").click();
    await expect(page.getByTestId("voicebank-ref-play-btn")).toHaveClass(/active/);
    await page.getByTestId("voicebank-ref-play-btn").click();

    // Escape closes the drawer
    await page.keyboard.press("Escape");
    await expect(page.getByTestId("voicebank-drawer")).toHaveCount(0);

    await page.getByTestId("voicebank-design-btn").click();
    await expect(page.getByTestId("voice-design-workshop-modal")).toBeVisible();
    await expect(page.getByTestId("workshop-missing-voicedesign")).toBeVisible();
    await expect(page.getByTestId("workshop-generate-btn")).toBeDisabled();

    const draftInstruct = "温柔理性、吐字清晰、节奏稳健的中文播客女声";
    await page.getByTestId("workshop-instruct-input").fill(draftInstruct);

    await page.getByTestId("workshop-goto-models-btn").click();
    await expect(page.getByTestId("settings-modal")).toBeVisible();
    await expect(page.getByTestId("model-family-row-qwen3_tts")).toBeVisible();
    await page.getByTestId("model-family-row-qwen3_tts").click();
    await page.getByTestId("model-download-qwen3_tts_1_7b_voicedesign_q8_0").click();
    await expect(page.getByTestId("model-delete-qwen3_tts_1_7b_voicedesign_q8_0")).toBeVisible();
    await page.keyboard.press("Escape");
    await page.keyboard.press("Escape");
    await expect(page.getByTestId("settings-modal")).toHaveCount(0);

    await expect(page.getByTestId("voice-design-workshop-modal")).toBeVisible();
    await expect(page.getByTestId("workshop-missing-voicedesign")).toHaveCount(0);
    await expect(page.getByTestId("workshop-instruct-input")).toHaveValue(draftInstruct);
    await expect(page.getByTestId("workshop-generate-btn")).toBeEnabled();

    await page.getByTestId("workshop-generate-btn").click();
    await expect(page.getByTestId("workshop-take-0")).toBeVisible();
    await page.getByTestId("workshop-generate-btn").click();
    await expect(page.getByTestId("workshop-take-1")).toBeVisible();
    await expect(page.getByTestId("workshop-take-1")).toHaveClass(/selected/);

    await page.getByTestId("workshop-take-select-0").click();
    await expect(page.getByTestId("workshop-take-0")).toHaveClass(/selected/);
    const take0Play = page.getByTestId("workshop-take-play-0");
    await take0Play.click();
    await expect(take0Play).toHaveClass(/active/);
    await take0Play.click();
    await expect(take0Play).not.toHaveClass(/active/);
    await saveShot(page, "06-voicebank-workshop.png");

    await page.getByTestId("workshop-save-name-input").fill("工坊定制女声");
    await page.getByTestId("workshop-save-btn").click();
    await expect(page.getByTestId("voice-design-workshop-modal")).toHaveCount(0);

    await expect(page.getByTestId("sidebar-voice-bank")).toContainText("5");
    await expect(page.getByTestId("voicebank-drawer")).toBeVisible();
    await expect(page.getByTestId("voicebank-redesign-btn")).toBeVisible();

    await page.getByTestId("voicebank-redesign-btn").click();
    await expect(page.getByTestId("voice-design-workshop-modal")).toBeVisible();
    await expect(page.getByTestId("workshop-instruct-input")).toHaveValue(draftInstruct);
    await expect(page.getByTestId("workshop-save-name-input")).toHaveValue("工坊定制女声 (再设计)");
    await page.keyboard.press("Escape");
    await expect(page.getByTestId("voice-design-workshop-modal")).toHaveCount(0);

    await page.getByTestId("voicebank-drawer-close").click();
    await expect(page.getByTestId("voicebank-drawer")).toHaveCount(0);
    await expect(page.locator('[data-testid^="voice-item-"]').filter({ hasText: "工坊定制女声" })).toContainText("设计生成");

    // Test importing a master audio file for voice cloning + one-click ASR
    await page.getByTestId("voicebank-import-clone-btn").click();
    await expect(page.getByTestId("clone-import-modal")).toBeVisible();
    await page.getByTestId("clone-pick-audio-btn").click();
    await expect(page.getByTestId("clone-audio-preview")).toBeVisible();
    await expect(page.getByTestId("clone-name-input")).toHaveValue("播客母带_主理人");

    await page.getByTestId("clone-asr-btn").click();
    await expect(page.getByTestId("clone-reftext-input")).toContainText("欢迎回到本期播客");
    await saveShot(page, "08-voicebank-import-clone.png");

    await page.getByTestId("clone-submit-btn").click();
    await expect(page.getByTestId("clone-import-modal")).toHaveCount(0);
    await expect(page.getByTestId("sidebar-voice-bank")).toContainText("6");
  });

  test("6. Settings modal (Engine + Pronunciation Dictionary live preview)", async ({ page }) => {
    await bootApp(page, 1440, 900);

    await page.getByTestId("sidebar-engine-anchor").click();
    await expect(page.getByTestId("settings-modal")).toBeVisible();
    await expect(page.getByTestId("settings-sidebar")).toBeVisible();
    await expect(page.getByText("audio.cpp 本地推理引擎")).toBeVisible();

    // Verify fixed-size modal geometry across every left-sidebar tab & level-2 drill-down (0px jump)
    const modalCard = page.getByTestId("settings-modal-card");
    const initialBox = await modalCard.boundingBox();
    expect(initialBox).not.toBeNull();
    expect(Math.round(initialBox!.width)).toBe(860);
    expect(Math.round(initialBox!.height)).toBe(640);

    // Click dedicated 模型管理 tab -> shows level-1 model family picker list
    await page.getByTestId("settings-tab-models").click();
    await expect(page.getByTestId("model-family-row-qwen3_tts")).toBeVisible();
    await expect(page.getByTestId("model-family-row-qwen3_asr")).toBeVisible();
    await expect(page.getByTestId("model-family-row-qwen3_forced_aligner")).toBeVisible();
    await expect(page.getByTestId("model-family-row-silero_vad")).toBeVisible();
    const modelsListBox = await modalCard.boundingBox();
    expect(Math.round(modelsListBox!.width)).toBe(860);
    expect(Math.round(modelsListBox!.height)).toBe(640);
    await saveShot(page, "07a-settings-models-tab-list.png");

    // Click Qwen3-TTS row -> drills down into level-2 detail subpage at identical fixed size
    await page.getByTestId("model-family-row-qwen3_tts").click();
    await expect(page.getByTestId("family-detail-view-qwen3_tts")).toBeVisible();
    await expect(page.getByTestId("family-params-panel-qwen3_tts")).toBeVisible();
    const ttsBox = await modalCard.boundingBox();
    expect(Math.round(ttsBox!.width)).toBe(860);
    expect(Math.round(ttsBox!.height)).toBe(640);

    await expect(page.getByTestId("family-preset-badge-qwen3_tts")).toHaveText("稳态克隆（推荐）");
    await expect(page.getByTestId("param-qwen3_tts-temperature")).toHaveValue("0.85");

    // Model file management: download an uninstalled package and then delete it with 2-step confirmation
    await page.getByTestId("model-download-qwen3_tts_1_7b_voicedesign_q8_0").click();
    await expect(page.getByTestId("model-delete-qwen3_tts_1_7b_voicedesign_q8_0")).toBeVisible();
    await page.getByTestId("model-delete-qwen3_tts_1_7b_voicedesign_q8_0").click();
    await page.getByTestId("model-delete-confirm-qwen3_tts_1_7b_voicedesign_q8_0").click();
    await expect(page.getByTestId("model-download-qwen3_tts_1_7b_voicedesign_q8_0")).toBeVisible();

    // Switching request-level preset updates values hot with zero restart banner
    await page.getByTestId("param-preset-qwen3_tts-strict_lock").click();
    await expect(page.getByTestId("param-qwen3_tts-temperature")).toHaveValue("0.75");
    await expect(page.getByTestId("param-qwen3_tts-top_k")).toHaveValue("15");
    await expect(page.getByTestId("family-preset-badge-qwen3_tts")).toHaveText("极稳锁音");
    await expect(page.getByTestId("family-restart-banner-qwen3_tts")).toHaveCount(0);

    // Customizing a request param flips badge to 自定义参数 without triggering restart banner
    await page.getByTestId("param-qwen3_tts-temperature").fill("0.78");
    await expect(page.getByTestId("family-preset-badge-qwen3_tts")).toHaveText("自定义参数");
    await expect(page.getByTestId("family-restart-banner-qwen3_tts")).toHaveCount(0);

    // Expanding advanced options reveals spec-driven advanced controls
    await page.getByTestId("family-advanced-toggle-qwen3_tts").click();
    await expect(page.getByTestId("family-advanced-list-qwen3_tts")).toBeVisible();
    await expect(page.getByTestId("param-qwen3_tts-stitch_decode")).toBeVisible();
    await expect(page.getByTestId("param-qwen3_tts-attention")).toBeVisible();

    // Toggling a session option shows the restart banner, and clicking restart clears it
    await page.getByTestId("param-qwen3_tts-mem_saver").click();
    await expect(page.getByTestId("family-restart-banner-qwen3_tts")).toBeVisible();
    await saveShot(page, "07b-settings-models-tab-qwen3tts.png");
    await page.getByTestId("family-restart-engine-btn-qwen3_tts").click();
    await expect(page.getByTestId("family-restart-banner-qwen3_tts")).toHaveCount(0);

    // Reset restores recommended defaults
    await page.getByTestId("param-reset-qwen3_tts").click();
    await expect(page.getByTestId("param-qwen3_tts-temperature")).toHaveValue("0.85");
    await expect(page.getByTestId("family-preset-badge-qwen3_tts")).toHaveText("稳态克隆（推荐）");

    // Back to 模型管理 level-1 -> open Qwen3-ASR -> verify no TTS parameter panel and identical modal size
    await page.getByTestId("family-detail-back-btn").click();
    await expect(page.getByTestId("model-family-row-qwen3_asr")).toBeVisible();
    await page.getByTestId("model-family-row-qwen3_asr").click();
    await expect(page.getByTestId("family-detail-view-qwen3_asr")).toBeVisible();
    await expect(page.getByTestId("family-params-panel-qwen3_asr")).toHaveCount(0);
    const asrBox = await modalCard.boundingBox();
    expect(Math.round(asrBox!.width)).toBe(860);
    expect(Math.round(asrBox!.height)).toBe(640);

    await page.getByTestId("settings-tab-pronunciation").click();
    const pronBox = await modalCard.boundingBox();
    expect(Math.round(pronBox!.width)).toBe(860);
    expect(Math.round(pronBox!.height)).toBe(640);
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

  test("7. Serial render queue order, zero-shift card status, locks, cancel, pending-align QC, and stop", async ({
    page,
  }) => {
    await page.addInitScript(() => {
      (window as unknown as { __TAKEONE_QUEUE_DELAY_MS__?: number }).__TAKEONE_QUEUE_DELAY_MS__ = 800;
    });
    await bootApp(page, 1440, 900);

    await page.getByTestId("topbar-import-text-btn").click();
    await page
      .getByTestId("import-raw-textarea")
      .fill(
        `[@主持人] 第五句克隆音色队列测试。\n\n` +
          `[@嘉宾] 第六句预设音色归桶验证。\n\n` +
          `[@主持人] 第七句克隆音色取消验证。\n`,
      );
    await page.getByTestId("import-preview-btn").click();
    await page.getByTestId("import-mode-append").click();
    await page.getByTestId("import-confirm-btn").click();
    await expect(page.getByTestId("text-import-modal")).toHaveCount(0);

    const seg4 = page.getByTestId("segment-row-seg-004");
    const seg5 = page.getByTestId("segment-row-seg-005");
    const seg4IdleBox = await seg4.boundingBox();
    const seg5IdleBox = await seg5.boundingBox();
    expect(seg4IdleBox).not.toBeNull();
    expect(seg5IdleBox).not.toBeNull();
    expect(seg4IdleBox!.height).toBeLessThanOrEqual(96);
    expect(seg5IdleBox!.height).toBeLessThanOrEqual(96);

    await page.getByTestId("topbar-render-btn").click();
    await page.getByTestId("topbar-queue-btn").click();

    const queuePopover = page.getByTestId("queue-popover");
    await expect(queuePopover).toBeVisible();

    const orderedIds = await queuePopover
      .locator('[data-testid^="queue-item-"]')
      .evaluateAll((els) => els.map((el) => el.getAttribute("data-testid")));
    expect(orderedIds).toEqual([
      "queue-item-seg-004",
      "queue-item-seg-006",
      "queue-item-seg-005",
      "queue-item-seg-007",
    ]);

    await expect(page.getByTestId("seg-queue-status-seg-004")).toHaveText("配音中");
    await expect(page.getByTestId("seg-queue-status-seg-006")).toHaveText("排队中");
    await expect(page.getByTestId("seg-elapsed-seg-004")).toHaveText(/^\d+\.\ds$/);

    const seg4ActiveBox = await seg4.boundingBox();
    const seg5QueuedBox = await seg5.boundingBox();
    expect(seg4ActiveBox!.height).toBeLessThanOrEqual(96);
    expect(seg5QueuedBox!.height).toBeLessThanOrEqual(96);
    expect(Math.abs(seg4ActiveBox!.height - seg4IdleBox!.height)).toBeLessThan(0.5);
    expect(Math.abs(seg5QueuedBox!.height - seg5IdleBox!.height)).toBeLessThan(0.5);
    expect(Math.abs(seg5QueuedBox!.y - seg5IdleBox!.y)).toBeLessThan(0.5);

    const seg7 = page.getByTestId("segment-row-seg-007");
    await seg7.click();
    await expect(page.getByTestId("edit-seg-seg-007")).toBeDisabled();
    await expect(seg7.getByTestId("card-speaker-chip")).toBeDisabled();
    await expect(page.getByTestId("inspector-retake-btn")).toBeDisabled();
    await expect(page.getByTestId("inspector-speed-slider")).toBeDisabled();
    await expect(page.getByTestId("inspector-delete-seg-btn")).toBeDisabled();

    await page.getByTestId("topbar-queue-btn").click();
    await expect(queuePopover).toBeVisible();
    await page.getByTestId("queue-cancel-seg-007").click();
    await expect(page.getByTestId("queue-item-seg-007")).toHaveCount(0);
    await expect(page.getByTestId("seg-queue-status-seg-007")).toHaveCount(0);
    await expect(page.getByTestId("edit-seg-seg-007")).toBeEnabled();
    await expect(page.getByTestId("inspector-speed-slider")).toBeEnabled();

    await expect(page.getByTestId("seg-queue-status-seg-006")).toHaveText("配音中", { timeout: 3000 });
    await expect(page.getByTestId("queue-item-seg-004")).toHaveAttribute("data-stage", "align");
    await seg4.click();
    await expect(page.getByTestId("inspector-pending-align")).toContainText("音频已就绪（待对齐）");
    const seg4DoneTtsBox = await seg4.boundingBox();
    expect(Math.abs(seg4DoneTtsBox!.height - seg4IdleBox!.height)).toBeLessThan(0.5);

    await page.getByTestId("topbar-queue-btn").click();
    await expect(queuePopover).toBeVisible();
    await page.getByTestId("queue-stop-btn").click();
    await expect(page.getByTestId("queue-item-seg-005")).toHaveCount(0);

    await expect(page.getByTestId("topbar-queue-count")).toHaveCount(0, { timeout: 5000 });
    await expect(page.getByTestId("inspector-pending-align")).toHaveCount(0);
    await expect(page.getByTestId("seg-play-seg-004")).toBeVisible();
    await expect(seg4.locator(".pill-badge")).toHaveCount(0);
    const seg4FinalBox = await seg4.boundingBox();
    expect(Math.abs(seg4FinalBox!.height - seg4IdleBox!.height)).toBeLessThan(0.5);
  });
});
