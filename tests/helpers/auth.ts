import { expect, type APIRequestContext, type Page } from "@playwright/test";
import { spawnSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

export const TEST_OWNER_EMAIL =
  process.env.TEST_OWNER_EMAIL?.trim() || "owner@heaters-test.example";
export const TEST_OWNER_PASSWORD =
  process.env.TEST_OWNER_PASSWORD?.trim() || "OwnerTestPass123!";
export const TEST_OWNER_NAME = "Test Owner";

export type TestMailboxEmail = {
  id: string;
  sentAt: string;
  from: string;
  to: string;
  subject: string;
  text: string;
  html: string;
  links: string[];
  kind: "verification" | "password_reset" | "general";
  meta?: Record<string, string>;
};

export function provisionTestOwner(options: {
  dataDir?: string;
  databaseUrl?: string;
  email?: string;
  password?: string;
  name?: string;
}): void {
  const email = options.email ?? TEST_OWNER_EMAIL;
  const password = options.password ?? TEST_OWNER_PASSWORD;
  const name = options.name ?? TEST_OWNER_NAME;

  const env: NodeJS.ProcessEnv = {
    ...process.env,
    QUOTE_SKIP_DOTENV: "1",
    POSTGRES_URL: "",
    QUOTE_TEST_DATABASE_URL: "",
    QUOTE_LIVE_AI_TEST: "",
  };
  delete env.DATABASE_URL;
  delete env.POSTGRES_URL;
  delete env.QUOTE_TEST_DATABASE_URL;
  delete env.QUOTE_LIVE_AI_TEST;
  delete env.VERCEL;
  env.POSTGRES_URL = "";
  env.QUOTE_TEST_DATABASE_URL = "";
  env.QUOTE_LIVE_AI_TEST = "";
  env.DATABASE_URL = options.databaseUrl || "";
  if (options.dataDir) {
    env.QUOTE_DATA_DIR = options.dataDir;
  }

  const res = spawnSync(
    process.execPath,
    [
      join(process.cwd(), "scripts", "provision-owner.mjs"),
      "--email",
      email,
      "--name",
      name,
      "--password",
      password,
    ],
    {
      cwd: process.cwd(),
      env,
      encoding: "utf8",
    },
  );
  if (res.status !== 0) {
    throw new Error(
      `Failed to provision test owner (${email}): ${res.stderr || res.stdout}`,
    );
  }
}

export async function signInAsOwner(
  page: Page,
  options?: {
    baseUrl?: string;
    email?: string;
    password?: string;
  },
): Promise<void> {
  const base = options?.baseUrl ? options.baseUrl.replace(/\/+$/, "") : "";
  const email = options?.email ?? TEST_OWNER_EMAIL;
  const password = options?.password ?? TEST_OWNER_PASSWORD;

  await page.goto(`${base}/sign-in`);
  if (new URL(page.url()).pathname !== "/owner") {
    await page.getByLabel("Email address").fill(email);
    await page.getByLabel("Password").fill(password);
    await page.getByRole("button", { name: "Sign in" }).click();
    await page.waitForURL((url) => url.pathname === "/owner", { timeout: 25000 });
  }
  await expect(
    page.getByRole("navigation", { name: "Workspace" }),
  ).toBeVisible({ timeout: 20000 });
}

export async function signInUserUi(
  page: Page,
  input: {
    email: string;
    password: string;
    baseUrl?: string;
    expectedPath?: string | RegExp;
  },
): Promise<void> {
  const base = input.baseUrl ? input.baseUrl.replace(/\/+$/, "") : "";
  await page.goto(`${base}/sign-in`);
  await page.getByLabel("Email address").fill(input.email);
  await page.getByLabel("Password").fill(input.password);
  await page.getByRole("button", { name: "Sign in" }).click();
  if (input.expectedPath) {
    const matcher = input.expectedPath;
    await page.waitForURL(
      (url) =>
        typeof matcher === "string"
          ? url.pathname === matcher
          : matcher.test(url.pathname + url.search),
      { timeout: 25000 },
    );
  }
}

/**
 * Signs in the Playwright APIRequestContext as the provisioned owner so subsequent
 * API requests (e.g. GET/POST /api/desk) carry a verified owner session cookie.
 */
export async function signInOwnerApi(
  request: APIRequestContext,
  options?: {
    baseUrl?: string;
    email?: string;
    password?: string;
  },
): Promise<void> {
  const base = options?.baseUrl ? options.baseUrl.replace(/\/+$/, "") : "";
  const origin = base || "http://localhost:3187";
  const email = options?.email ?? TEST_OWNER_EMAIL;
  const password = options?.password ?? TEST_OWNER_PASSWORD;
  const res = await request.post(`${base}/api/auth/sign-in/email`, {
    headers: { origin },
    data: { email, password },
  });
  expect(res.ok(), `Owner API sign-in failed: ${res.status()} ${await res.text()}`).toBe(
    true,
  );
}

/**
 * Signs in via Node `fetch` and returns a `Cookie` header string for raw HTTP requests.
 */
export async function getOwnerCookieHeader(
  baseUrl: string,
  email = TEST_OWNER_EMAIL,
  password = TEST_OWNER_PASSWORD,
): Promise<string> {
  const normalizedBase = baseUrl.replace(/\/+$/, "");
  const res = await fetch(`${normalizedBase}/api/auth/sign-in/email`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      origin: normalizedBase,
    },
    body: JSON.stringify({ email, password }),
  });
  if (!res.ok) {
    throw new Error(`Owner fetch sign-in failed (${res.status}): ${await res.text()}`);
  }
  const setCookies = res.headers.getSetCookie?.() ?? [];
  return setCookies.map((c) => c.split(";")[0]).join("; ");
}

export function readTestMailbox(mailboxDir: string): TestMailboxEmail[] {
  if (!mailboxDir || !existsSync(mailboxDir)) return [];
  const files = readdirSync(mailboxDir)
    .filter((f) => f.endsWith(".json"))
    .sort();
  const out: TestMailboxEmail[] = [];
  for (const file of files) {
    try {
      const parsed = JSON.parse(
        readFileSync(join(mailboxDir, file), "utf8"),
      ) as TestMailboxEmail;
      out.push(parsed);
    } catch {}
  }
  return out;
}

export async function waitForTestEmail(
  mailboxDir: string,
  predicate: (email: TestMailboxEmail) => boolean,
  timeoutMs = 15000,
): Promise<TestMailboxEmail> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const messages = readTestMailbox(mailboxDir);
    for (let i = messages.length - 1; i >= 0; i--) {
      if (predicate(messages[i])) return messages[i];
    }
    await new Promise((r) => setTimeout(r, 150));
  }
  const all = readTestMailbox(mailboxDir);
  throw new Error(
    `Timed out waiting for matching test email in ${mailboxDir}. Found ${all.length} email(s): ${all.map((m) => `${m.kind}:${m.to}`).join(", ")}`,
  );
}
