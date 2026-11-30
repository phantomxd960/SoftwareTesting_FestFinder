/**
 * Playwright configuration for the FestFinder test suite.
 *
 * - The app is built and started in production mode on PORT 5181 against a
 *   separate database (TEST_DATABASE_URL), so development data is never touched.
 * - tests/global-setup.ts recreates the schema and loads the seed data.
 * - Project "api" runs HTTP-level tests without a browser; the other three
 *   projects run the end-to-end tests in Chromium, Firefox and WebKit.
 * - Browsers use the Asia/Kolkata time zone, like the app's real users.
 */
import { defineConfig, devices } from "@playwright/test";
import { config as loadEnv } from "dotenv";

loadEnv({ quiet: true });

const PORT = 5181;
const BASE_URL = `http://localhost:${PORT}`;
process.env.TEST_DATABASE_URL ||= "postgresql://festfinder:festfinder@localhost:5433/festfinder_test";

export default defineConfig({
  testDir: "./tests",
  testMatch: /.*\.spec\.ts$/,
  testIgnore: /unit\//,
  fullyParallel: true,
  workers: process.env.CI ? 2 : 4,
  retries: 0,
  timeout: 30_000,
  expect: { timeout: 7_000 },
  globalSetup: "./tests/global-setup.ts",
  reporter: [
    ["list"],
    ["html", { open: "never", outputFolder: "playwright-report" }],
    ["json", { outputFile: "test-results/results.json" }],
    ["junit", { outputFile: "test-results/junit.xml" }],
  ],
  use: {
    baseURL: BASE_URL,
    timezoneId: "Asia/Kolkata",
    locale: "en-IN",
    trace: "retain-on-failure",
    screenshot: "only-on-failure",
    video: "retain-on-failure",
  },
  projects: [
    { name: "api", testMatch: /api\/.*\.spec\.ts$/ },
    { name: "chromium", testMatch: /e2e\/.*\.spec\.ts$/, use: { ...devices["Desktop Chrome"] } },
    { name: "firefox", testMatch: /e2e\/.*\.spec\.ts$/, use: { ...devices["Desktop Firefox"] } },
    { name: "webkit", testMatch: /e2e\/.*\.spec\.ts$/, use: { ...devices["Desktop Safari"] } },
  ],
  webServer: {
    command: "pnpm build && cd backend && node dist/index.cjs",
    url: `${BASE_URL}/api/healthz`,
    reuseExistingServer: !process.env.CI,
    timeout: 180_000,
    stdout: "ignore",
    stderr: "pipe",
    env: {
      PORT: String(PORT),
      DATABASE_URL: process.env.TEST_DATABASE_URL,
      GAS_WEBAPP_URL: "",
    },
  },
});
