import { expect, test, type Page } from "@playwright/test";
import { mountDistOrigin } from "./staticServer";

async function bootApp(page: Page) {
  await page.setViewportSize({ width: 1440, height: 900 });
  const distDir = process.env.TAKEONE_DIST_DIR;
  const url = distDir ? await mountDistOrigin(page, distDir) : "/";
  await page.goto(url);
  await expect(page.getByTestId("workbench-view")).toBeVisible();
}

test.describe("Text import and global AI settings", () => {
  test("Global AI settings configure/test/save and unlock AI import in workbench", async ({
    page,
  }) => {
    await bootApp(page);

    await page.getByTestId("sidebar-engine-anchor").click();
    await page.getByTestId("settings-tab-ai").click();
    await expect(page.getByTestId("settings-ai-panel")).toBeVisible();

    await page.getByTestId("ai-base-url-input").fill("https://api.openai.com/v1");
    await page.getByTestId("ai-api-key-input").fill("sk-test-secret");
    await page.getByTestId("ai-model-input").fill("gpt-4o-mini");
    await page.getByTestId("ai-test-btn").click();
    await expect(page.getByTestId("ai-status-msg")).toContainText("连接测试成功");
    await page.getByTestId("ai-save-btn").click();
    await expect(page.getByTestId("ai-status-msg")).toContainText("已保存全局 AI 配置");
    await page.keyboard.press("Escape");

    await page.getByTestId("topbar-import-text-btn").click();
    await expect(page.getByTestId("text-import-modal")).toBeVisible();
    await expect(page.getByTestId("import-ai-format-btn")).toContainText("AI 智能解析");

    await page
      .getByTestId("import-raw-textarea")
      .fill("张三：大家好，欢迎收听。\n李四：很高兴来到这里。");
    await page.getByTestId("import-preview-btn").click();
    await expect(page.getByTestId("import-preview-panel")).toBeVisible();

    await page.getByTestId("import-speaker-map-李四").selectOption("主持人");
    await page.getByTestId("import-mode-replace").click();
    await page.getByTestId("import-confirm-btn").click();

    await expect(page.getByTestId("text-import-modal")).toHaveCount(0);
    await expect(page.getByTestId("cast-strip")).toContainText("@张三");
    await expect(page.getByTestId("segment-row-seg-001")).toContainText("大家好，欢迎收听。");
    await expect(page.getByTestId("segment-row-seg-002")).toContainText("很高兴来到这里。");
  });

  test("Create project from SRT subtitle import", async ({ page }) => {
    await bootApp(page);

    await page.getByTestId("sidebar-new-project-btn").click();
    await page.getByTestId("new-project-import-btn").click();
    await expect(page.getByTestId("text-import-modal")).toBeVisible();

    await page.getByTestId("import-project-name-input").fill("字幕导入测试");
    await page
      .getByTestId("import-raw-textarea")
      .fill("1\n00:00:01,000 --> 00:00:02,500\n第一条字幕。\n\n2\n00:00:03,000 --> 00:00:05,000\n第二条字幕。\n");
    await page.getByTestId("import-preview-btn").click();
    await expect(page.getByTestId("import-preview-panel")).toContainText("SRT");
    await expect(page.getByTestId("import-preview-panel")).toContainText("2 段");

    await page.getByTestId("import-confirm-btn").click();
    await expect(page.getByTestId("text-import-modal")).toHaveCount(0);
    await expect(page.getByTestId("segment-row-seg-001")).toContainText("第一条字幕。");
    await expect(page.getByTestId("segment-row-seg-002")).toContainText("第二条字幕。");
  });

  test("Inline structured script editor supports Enter split and inline speed chip", async ({
    page,
  }) => {
    await bootApp(page);

    const row1 = page.getByTestId("segment-row-seg-001");
    await row1.locator(".segment-text").click();
    const editor = page.getByTestId("edit-textarea-seg-001");
    await expect(editor).toBeVisible();
    await editor.fill("前半句内容，后半句内容。");
    await editor.evaluate((el: HTMLTextAreaElement) => {
      el.setSelectionRange(6, 6);
    });
    await editor.press("Enter");

    await expect(page.getByTestId("segment-row-seg-001")).toContainText("前半句内容，");
    await expect(page.getByTestId("segment-row-seg-002")).toContainText("后半句内容。");

    await page.getByTestId("segment-row-seg-002").getByTestId("card-speed-chip").click();
    await page.getByTestId("inline-speed-1.1").click();
    await expect(page.getByTestId("segment-row-seg-002").getByTestId("card-speed-chip")).toContainText("1.1x");
  });
});
