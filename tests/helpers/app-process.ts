import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { provisionTestOwner } from "./auth";

export type ManagedProcess = {
  proc: ChildProcess;
  url: string;
  logs: string[];
  mailboxDir: string;
  stop: () => Promise<void>;
};

function killProcessTree(proc: ChildProcess): Promise<void> {
  return new Promise((resolve) => {
    if (proc.exitCode !== null || proc.killed) {
      resolve();
      return;
    }
    const done = () => resolve();
    proc.once("exit", done);
    proc.once("close", done);
    if (process.platform === "win32" && proc.pid) {
      spawnSync("taskkill", ["/pid", String(proc.pid), "/T", "/F"], {
        stdio: "ignore",
      });
    } else {
      proc.kill("SIGTERM");
      setTimeout(() => {
        if (proc.exitCode === null) proc.kill("SIGKILL");
      }, 4000);
    }
    setTimeout(resolve, 6000);
  });
}

async function waitForHttp(url: string, timeoutMs = 60000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  let lastError = "";
  while (Date.now() < deadline) {
    try {
      const res = await fetch(url);
      if (res.ok || res.status < 500) return;
      lastError = `HTTP ${res.status}`;
    } catch (e) {
      lastError = e instanceof Error ? e.message : String(e);
    }
    await new Promise((r) => setTimeout(r, 300));
  }
  throw new Error(`Timed out waiting for ${url} (${lastError})`);
}

export async function startFixtureServer(port: number): Promise<ManagedProcess> {
  const logs: string[] = [];
  const proc = spawn(process.execPath, ["tests/model-fixture.mjs"], {
    cwd: process.cwd(),
    env: {
      ...process.env,
      PORT: String(port),
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  proc.stdout?.on("data", (d) => logs.push(String(d)));
  proc.stderr?.on("data", (d) => logs.push(String(d)));

  const url = `http://127.0.0.1:${port}`;
  try {
    await waitForHttp(`${url}/health`, 20000);
  } catch (err) {
    await killProcessTree(proc);
    throw new Error(
      `Fixture server failed to start on ${port}: ${err instanceof Error ? err.message : String(err)}\n${logs.join("")}`,
    );
  }
  return {
    proc,
    url,
    logs,
    mailboxDir: "",
    stop: () => killProcessTree(proc),
  };
}

export type StorageTarget =
  | { kind: "neon"; databaseUrl: string; cleanup: () => Promise<void> }
  | { kind: "sqlite"; dataDir: string; cleanup: () => Promise<void> };

export function createIsolatedStorage(): StorageTarget {
  const testDbUrl = (process.env.QUOTE_TEST_DATABASE_URL || "").trim();
  if (testDbUrl) {
    return {
      kind: "neon",
      databaseUrl: testDbUrl,
      cleanup: async () => {},
    };
  }
  const dataDir = join(tmpdir(), "quote-desk-persist-" + randomUUID());
  return {
    kind: "sqlite",
    dataDir,
    cleanup: async () => {
      await rm(dataDir, { recursive: true, force: true }).catch(() => {});
    },
  };
}

export async function startAppProcess(options: {
  port: number;
  storage?: StorageTarget;
  fixtureUrl?: string;
  useLiveLlm?: boolean;
  extraEnv?: Record<string, string>;
  healthPath?: string;
  mailboxDir?: string;
  provisionOwner?: boolean | { email?: string; password?: string; name?: string };
}): Promise<ManagedProcess> {
  const logs: string[] = [];
  const url = `http://localhost:${options.port}`;
  const mailboxDir =
    options.mailboxDir ||
    (options.storage?.kind === "sqlite"
      ? join(options.storage.dataDir, "mailbox")
      : join(tmpdir(), "quote-desk-mailbox-" + randomUUID()));

  const env: NodeJS.ProcessEnv = {
    ...process.env,
    APP_ORIGIN: url,
    BETTER_AUTH_URL: url,
    BETTER_AUTH_SECRET:
      options.extraEnv?.BETTER_AUTH_SECRET ||
      "playwright-test-better-auth-secret-0123456789abcdef",
    EMAIL_TEST_MAILBOX_DIR: mailboxDir,
    MS_CLIENT_ID: "",
    MS_CLIENT_SECRET: "",
    STANDARD_MARKUP_PERCENT: "25",
    COPILOTKIT_TELEMETRY_DISABLED: "true",
    NEXT_TELEMETRY_DISABLED: "1",
  };

  // Avoid accidental production DB usage from ambient env unless explicitly passed.
  // Empty strings stay set so Next.js does not refill them from .env.local.
  delete env.DATABASE_URL;
  delete env.POSTGRES_URL;
  delete env.QUOTE_TEST_DATABASE_URL;
  delete env.QUOTE_LIVE_AI_TEST;
  delete env.VERCEL;
  env.DATABASE_URL = "";
  env.POSTGRES_URL = "";
  env.QUOTE_TEST_DATABASE_URL = "";
  env.QUOTE_LIVE_AI_TEST = "";
  env.QUOTE_SKIP_DOTENV = "1";
  env.VERCEL = "";

  if (options.storage?.kind === "neon") {
    env.DATABASE_URL = options.storage.databaseUrl;
  } else if (options.storage?.kind === "sqlite") {
    env.QUOTE_DATA_DIR = options.storage.dataDir;
  }

  if (!options.useLiveLlm && options.fixtureUrl) {
    env.QUOTE_LLM_BASE_URL = `${options.fixtureUrl}/v1`;
    env.QUOTE_MODEL = "quote-fixture";
    env.QUOTE_LLM_API_KEY = "fixture-key";
    env.QUOTE_LLM_INPUT = "text";
  }

  if (options.extraEnv) {
    for (const [k, v] of Object.entries(options.extraEnv)) {
      env[k] = v;
    }
  }

  if (options.provisionOwner !== false && options.storage) {
    const ownerOpts =
      typeof options.provisionOwner === "object" ? options.provisionOwner : {};
    provisionTestOwner({
      ...(options.storage.kind === "neon"
        ? { databaseUrl: options.storage.databaseUrl }
        : { dataDir: options.storage.dataDir }),
      ...ownerOpts,
    });
  }

  const proc = spawn(
    process.execPath,
    ["scripts/run.mjs", "next", "start", "--port", String(options.port)],
    {
      cwd: process.cwd(),
      env,
      stdio: ["ignore", "pipe", "pipe"],
    },
  );
  proc.stdout?.on("data", (d) => logs.push(String(d)));
  proc.stderr?.on("data", (d) => logs.push(String(d)));

  try {
    await waitForHttp(`${url}${options.healthPath ?? "/"}`, 60000);
  } catch (err) {
    await killProcessTree(proc);
    throw new Error(
      `App server failed to start on ${options.port}: ${err instanceof Error ? err.message : String(err)}\n${logs.join("")}`,
    );
  }
  return {
    proc,
    url,
    logs,
    mailboxDir,
    stop: () => killProcessTree(proc),
  };
}
