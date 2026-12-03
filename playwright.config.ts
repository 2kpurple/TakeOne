import { defineConfig } from "@playwright/test";

const localChrome = "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const staticDistURL = process.env.TAKEONE_E2E_URL;

export default defineConfig({
  testDir: "./e2e",
  outputDir: "/tmp/takeone-pw-results",
  fullyParallel: false,
  retries: 0,
  reporter: [["list"]],
  use: {
    baseURL: staticDistURL || "http://127.0.0.1:1420",
    headless: true,
    viewport: { width: 1440, height: 900 },
    launchOptions: {
      executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH || localChrome,
      args: ["--no-sandbox", "--disable-gpu"],
    },
  },
  ...(staticDistURL
    ? {}
    : {
        webServer: {
          command: "./node_modules/.bin/vite --config vite.config.mjs --configLoader native --port 1420 --strictPort",
          url: "http://127.0.0.1:1420",
          reuseExistingServer: !process.env.CI,
          timeout: 30_000,
        },
      }),
});
