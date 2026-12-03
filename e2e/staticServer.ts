import fs from "node:fs";
import path from "node:path";
import type { Page } from "@playwright/test";

const MIME: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".mjs": "application/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".wav": "audio/wav",
};

/**
 * Serves a built Vite dist directory over a virtual origin (`http://takeone.local/`)
 * using Playwright route interception so E2E tests run reliably even without loopback ports.
 */
export async function mountDistOrigin(page: Page, distDir: string): Promise<string> {
  const origin = "http://takeone.local";
  await page.route(`${origin}/**`, async (route) => {
    const reqUrl = new URL(route.request().url());
    let relPath = decodeURIComponent(reqUrl.pathname).replace(/^\/+/, "");
    if (!relPath || relPath.endsWith("/")) {
      relPath += "index.html";
    }
    const fullPath = path.join(distDir, relPath);
    if (!fs.existsSync(fullPath) || fs.statSync(fullPath).isDirectory()) {
      await route.fulfill({ status: 404, body: "Not found" });
      return;
    }
    const ext = path.extname(fullPath).toLowerCase();
    await route.fulfill({
      status: 200,
      contentType: MIME[ext] || "application/octet-stream",
      body: fs.readFileSync(fullPath),
    });
  });
  return `${origin}/`;
}
