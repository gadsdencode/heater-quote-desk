import { defineConfig } from "@playwright/test";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { randomUUID } from "node:crypto";
const port = 3187;
export default defineConfig({
  testDir: "./tests",
  workers: 1,
  timeout: 60000,
  expect: { timeout: 12000 },
  use: {
    baseURL: "http://localhost:" + port,
    channel:
      process.env.PLAYWRIGHT_CHANNEL ||
      (process.platform === "win32" ? "msedge" : undefined),
    trace: "retain-on-failure",
  },
  webServer: [
    ...(process.env.QUOTE_LIVE_AI_TEST === "1"
      ? []
      : [
          {
            command: "node tests/model-fixture.mjs",
            url: "http://127.0.0.1:3188/health",
          },
        ]),
    {
      command: "npm run start -- --port " + port,
      url: "http://localhost:" + port,
      timeout: 120000,
      env: {
        QUOTE_DATA_DIR: join(tmpdir(), "quote-desk-test-" + randomUUID()),
        APP_ORIGIN: "http://localhost:" + port,
        MS_CLIENT_ID: "",
        MS_CLIENT_SECRET: "",
        STANDARD_MARKUP_PERCENT: "25",
        ...(process.env.QUOTE_LIVE_AI_TEST === "1"
          ? {}
          : {
              QUOTE_LLM_BASE_URL: "http://127.0.0.1:3188/v1",
              QUOTE_MODEL: "quote-fixture",
              QUOTE_LLM_API_KEY: "fixture-key",
              QUOTE_LLM_INPUT: "text",
            }),
        COPILOTKIT_TELEMETRY_DISABLED: "true",
        NEXT_TELEMETRY_DISABLED: "1",
      },
    },
  ],
});
