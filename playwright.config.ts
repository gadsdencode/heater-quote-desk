import { defineConfig } from "@playwright/test";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { randomUUID } from "node:crypto";

const port = 3187;
const dataDir =
  process.env.QUOTE_TEST_DEFAULT_DATA_DIR ||
  join(tmpdir(), "quote-desk-test-" + randomUUID());
const mailboxDir =
  process.env.EMAIL_TEST_MAILBOX_DIR || join(dataDir, "mailbox");
const ownerEmail =
  process.env.TEST_OWNER_EMAIL || "owner@heaters-test.example";
const ownerPassword =
  process.env.TEST_OWNER_PASSWORD || "OwnerTestPass123!";

// Share paths with test worker processes in the same run
process.env.QUOTE_TEST_DEFAULT_DATA_DIR = dataDir;
process.env.EMAIL_TEST_MAILBOX_DIR = mailboxDir;
process.env.TEST_OWNER_EMAIL = ownerEmail;
process.env.TEST_OWNER_PASSWORD = ownerPassword;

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
      command:
        `node scripts/provision-owner.mjs --email "${ownerEmail}" --name "Test Owner" --password "${ownerPassword}" && npm run start -- --port ${port}`,
      url: "http://localhost:" + port,
      timeout: 120000,
      env: {
        QUOTE_DATA_DIR: dataDir,
        QUOTE_SKIP_DOTENV: "1",
        DATABASE_URL: "",
        POSTGRES_URL: "",
        QUOTE_TEST_DATABASE_URL: "",
        QUOTE_LIVE_AI_TEST: "",
        EMAIL_TEST_MAILBOX_DIR: mailboxDir,
        APP_ORIGIN: "http://localhost:" + port,
        BETTER_AUTH_URL: "http://localhost:" + port,
        BETTER_AUTH_SECRET: "playwright-default-better-auth-secret-0123456789abcdef",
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
