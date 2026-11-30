import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { mkdtempSync, readFileSync } from "node:fs";
import { rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { TEST_OWNER_EMAIL, TEST_OWNER_PASSWORD } from "./auth";

export const SANDBOX_ACCESS_TOKEN = "sandbox-test-token";
export const SANDBOX_WEBHOOK_SECRET = "whsec_sandbox_test";

function killProcessTree(proc: ChildProcess): Promise<void> {
  return new Promise((resolve) => {
    if (proc.exitCode !== null || proc.killed) {
      resolve();
      return;
    }
    proc.once("exit", () => resolve());
    if (process.platform === "win32" && proc.pid) {
      spawnSync("taskkill", ["/pid", String(proc.pid), "/T", "/F"], {
        stdio: "ignore",
      });
    } else {
      proc.kill("SIGTERM");
    }
    setTimeout(resolve, 5000);
  });
}

function isolatedEnv(dataDir: string, port: number, extra: Record<string, string>) {
  const env: NodeJS.ProcessEnv = { ...process.env };
  for (const key of [
    "DATABASE_URL",
    "POSTGRES_URL",
    "QUOTE_TEST_DATABASE_URL",
    "QUOTE_LIVE_AI_TEST",
  ]) {
    delete env[key];
    env[key] = "";
  }
  env.QUOTE_SKIP_DOTENV = "1";
  env.VERCEL = "";
  env.QUOTE_DATA_DIR = dataDir;
  env.APP_ORIGIN = `http://127.0.0.1:${port}`;
  env.BETTER_AUTH_URL = `http://127.0.0.1:${port}`;
  env.BETTER_AUTH_SECRET = "sandbox-test-better-auth-secret-0123456789abcdef";
  env.EMAIL_TEST_MAILBOX_DIR = join(dataDir, "mailbox");
  env.MS_CLIENT_ID = "";
  env.MS_CLIENT_SECRET = "";
  env.SANDBOX_MODE = "1";
  env.SANDBOX_ACCESS_TOKEN = SANDBOX_ACCESS_TOKEN;
  env.STRIPE_SECRET_KEY = "sk_test_sandbox_local_only";
  env.STRIPE_WEBHOOK_SECRET = SANDBOX_WEBHOOK_SECRET;
  env.QUOTE_LLM_BASE_URL = "http://127.0.0.1:3188/v1";
  env.QUOTE_MODEL = "quote-fixture";
  env.QUOTE_LLM_API_KEY = "fixture-key";
  env.QUOTE_LLM_INPUT = "text";
  env.STANDARD_MARKUP_PERCENT = "25";
  env.COPILOTKIT_TELEMETRY_DISABLED = "true";
  env.NEXT_TELEMETRY_DISABLED = "1";
  for (const [key, value] of Object.entries(extra)) env[key] = value;
  return env;
}

export type SandboxServer = {
  url: string;
  dataDir: string;
  logs: string[];
  stop: () => Promise<void>;
};

export async function startSandboxServer(options: {
  port: number;
  extraEnv?: Record<string, string>;
}): Promise<SandboxServer> {
  const dataDir = mkdtempSync(join(tmpdir(), "quote-desk-sandbox-"));
  const env = isolatedEnv(dataDir, options.port, options.extraEnv || {});
  const provision = spawnSync(
    process.execPath,
    [
      join(process.cwd(), "scripts", "provision-owner.mjs"),
      "--email",
      TEST_OWNER_EMAIL,
      "--name",
      "Test Owner",
      "--password",
      TEST_OWNER_PASSWORD,
    ],
    { cwd: process.cwd(), env, encoding: "utf8" },
  );
  const provisionText = `${provision.stdout || ""}\n${provision.stderr || ""}`;
  if (
    provision.status !== 0 ||
    !/SQLite/.test(provision.stdout || "") ||
    /Postgres/.test(provisionText)
  ) {
    await rm(dataDir, { recursive: true, force: true }).catch(() => {});
    throw new Error(
      "Sandbox owner setup did not stay on SQLite. Stopped before the app started.",
    );
  }

  const logs: string[] = [];
  const proc = spawn(
    process.execPath,
    [
      "scripts/run.mjs",
      "next",
      "start",
      "--hostname",
      "127.0.0.1",
      "--port",
      String(options.port),
    ],
    { cwd: process.cwd(), env, stdio: ["ignore", "pipe", "pipe"] },
  );
  proc.stdout?.on("data", (chunk) => logs.push(String(chunk)));
  proc.stderr?.on("data", (chunk) => logs.push(String(chunk)));

  const url = `http://127.0.0.1:${options.port}`;
  const deadline = Date.now() + 90000;
  let health: { storage?: string; postgresConfigured?: boolean } | null = null;
  let lastStatus = 0;
  while (Date.now() < deadline) {
    if (proc.exitCode !== null) break;
    try {
      const response = await fetch(`${url}/api/sandbox/health`, {
        headers: { "x-sandbox-access": SANDBOX_ACCESS_TOKEN },
      });
      lastStatus = response.status;
      if (response.ok) {
        health = (await response.json()) as {
          storage?: string;
          postgresConfigured?: boolean;
        };
        break;
      }
    } catch {
      lastStatus = 0;
    }
    await new Promise((resolve) => setTimeout(resolve, 400));
  }

  const header = (() => {
    try {
      return readFileSync(join(dataDir, "sandbox.sqlite")).subarray(0, 15).toString("utf8");
    } catch {
      return "";
    }
  })();
  if (
    !health ||
    health.storage !== "sqlite" ||
    health.postgresConfigured !== false ||
    !header.startsWith("SQLite format 3")
  ) {
    await killProcessTree(proc);
    await rm(dataDir, { recursive: true, force: true }).catch(() => {});
    throw new Error(
      `Sandbox isolation check failed (HTTP ${lastStatus}, storage ${health?.storage ?? "missing"}, header ${JSON.stringify(header)}). Stopped before tests.`,
    );
  }

  return {
    url,
    dataDir,
    logs,
    stop: async () => {
      await killProcessTree(proc);
      await rm(dataDir, { recursive: true, force: true }).catch(() => {});
    },
  };
}
