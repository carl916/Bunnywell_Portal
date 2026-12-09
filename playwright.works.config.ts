import { defineConfig } from "@playwright/test";

// A fully intercepted synthetic browser suite: it has no database credentials
// and blocks every request outside the local app except mocked auth responses.
const port = process.env.WORKS_TEST_PORT || "3031";
const baseURL = `http://127.0.0.1:${port}`;
export default defineConfig({
  testDir: "./tests",
  testMatch: "works-ui.spec.ts",
  timeout: 90_000,
  expect: { timeout: 15_000 },
  workers: 1,
  retries: 0,
  reporter: "list",
  outputDir: "test-results/works",
  use: {
    baseURL,
    browserName: "chromium",
    serviceWorkers: "block",
    screenshot: "only-on-failure",
    trace: "retain-on-failure",
    launchOptions: {
      ...(process.env.WORKS_CHROMIUM_EXECUTABLE ? { executablePath: process.env.WORKS_CHROMIUM_EXECUTABLE } : {}),
      args: process.env.WORKS_CHROMIUM_ARGS ? JSON.parse(process.env.WORKS_CHROMIUM_ARGS) as string[] : [],
    },
  },
  webServer: {
    command: `node node_modules/next/dist/bin/next dev --webpack --hostname 127.0.0.1 --port ${port}`,
    url: baseURL,
    reuseExistingServer: false,
    timeout: 120_000,
    env: {
      NEXT_TELEMETRY_DISABLED: "1",
      NEXT_PUBLIC_WORKSPACE_STAGING: "1",
      NEXT_PUBLIC_SUPABASE_URL: "https://vxkpvdtrldwwqiddoyof.supabase.co",
      NEXT_PUBLIC_SUPABASE_ANON_KEY: "synthetic-browser-fixture-only",
      WORKSPACE_HOSTED_READS: "1",
      WORKSPACE_READ_GUARD: "1",
    },
  },
});
