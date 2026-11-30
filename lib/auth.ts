import "server-only";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { randomBytes } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import { headers } from "next/headers";
import { Pool } from "pg";
import { betterAuth } from "better-auth";
import { getSessionCookie } from "better-auth/cookies";
import { nextCookies } from "better-auth/next-js";
import { getMigrations } from "better-auth/db/migration";
import { CompatNodeSqliteDialect } from "./sqlite-dialect";
import {
  sendPasswordResetEmailMessage,
  sendVerificationEmailMessage,
} from "./email";
import {
  isHostedSandboxPreview,
  sandboxPreviewDatabaseUrl,
} from "./sandbox/access";
import { Problem } from "./store";

export type UserRole = "owner" | "customer";

export type AuthUser = {
  id: string;
  email: string;
  name: string;
  role: UserRole;
  emailVerified: boolean;
};

export function normalizeEmail(email: string): string {
  return email.trim().toLowerCase();
}

function isHosted(): boolean {
  return process.env.VERCEL === "1";
}

function postgresUrl(): string {
  if (isHostedSandboxPreview()) {
    return sandboxPreviewDatabaseUrl() || "";
  }
  return process.env.DATABASE_URL?.trim() || process.env.POSTGRES_URL?.trim() || "";
}

function localDataDir(): string {
  return process.env.QUOTE_DATA_DIR?.trim() || join(process.cwd(), ".quote-desk");
}

function resolveAuthSecret(): string {
  const configured = process.env.BETTER_AUTH_SECRET?.trim();
  if (configured && configured.length >= 16) {
    return configured;
  }
  if (isHosted()) {
    throw new Problem(
      "Authentication secret is not configured. Set BETTER_AUTH_SECRET in server environment variables.",
      503,
    );
  }
  const dir = localDataDir();
  mkdirSync(dir, { recursive: true });
  const secretFile = join(dir, ".auth-secret");
  if (existsSync(secretFile)) {
    const stored = readFileSync(secretFile, "utf8").trim();
    if (stored.length >= 32) return stored;
  }
  const generated = randomBytes(32).toString("base64url");
  writeFileSync(secretFile, generated, { encoding: "utf8", mode: 0o600 });
  return generated;
}

function isLocalOriginUrl(url: string): boolean {
  try {
    const host = new URL(url).hostname.toLowerCase();
    return host === "localhost" || host === "127.0.0.1" || host === "::1";
  } catch {
    return false;
  }
}

export function resolveAuthBaseUrl(): string | undefined {
  const explicit = process.env.BETTER_AUTH_URL?.trim();
  if (explicit && !(isHosted() && isLocalOriginUrl(explicit))) {
    return explicit.replace(/\/+$/, "");
  }
  const appOrigin = process.env.APP_ORIGIN?.trim();
  if (appOrigin && !(isHosted() && isLocalOriginUrl(appOrigin))) {
    return appOrigin.replace(/\/+$/, "");
  }
  if (process.env.VERCEL_ENV === "production" && process.env.VERCEL_PROJECT_PRODUCTION_URL) {
    return `https://${process.env.VERCEL_PROJECT_PRODUCTION_URL.trim()}`;
  }
  if (isHosted()) {
    // Let Better Auth infer preview deployment URL from incoming request.
    return undefined;
  }
  return "http://localhost:3000";
}

function resolveTrustedOrigins(): string[] {
  const origins = new Set<string>();
  const base = resolveAuthBaseUrl();
  if (base) origins.add(base);
  const appOrigin = process.env.APP_ORIGIN?.trim();
  if (appOrigin && !(isHosted() && isLocalOriginUrl(appOrigin))) {
    origins.add(appOrigin.replace(/\/+$/, ""));
  }
  if (process.env.VERCEL_PROJECT_PRODUCTION_URL) {
    origins.add(`https://${process.env.VERCEL_PROJECT_PRODUCTION_URL.trim()}`);
  }
  if (process.env.VERCEL_BRANCH_URL) {
    origins.add(`https://${process.env.VERCEL_BRANCH_URL.trim()}`);
  }
  if (process.env.VERCEL_URL) {
    origins.add(`https://${process.env.VERCEL_URL.trim()}`);
  }
  if (isHosted()) {
    origins.add("https://*.vercel.app");
  } else {
    origins.add("http://localhost:3000");
    origins.add("http://127.0.0.1:3000");
    origins.add("http://localhost:3187");
  }
  return [...origins];
}

type AuthRuntimeCache = {
  key: string;
  auth: ReturnType<typeof createAuthInstance>;
  readyPromise?: Promise<void>;
  pgPool?: Pool;
  sqliteDb?: DatabaseSync;
};

const authGlobals = globalThis as typeof globalThis & {
  quoteDeskAuthCache?: AuthRuntimeCache;
};

function createAuthInstance(input: {
  database:
    | Pool
    | {
        dialect: CompatNodeSqliteDialect;
        type: "sqlite";
      };
  secret: string;
  baseURL?: string;
  trustedOrigins: string[];
}) {
  const baseUrl = input.baseURL;
  const isHttps = Boolean(baseUrl?.startsWith("https://")) || isHosted();

  return betterAuth({
    database: input.database,
    secret: input.secret,
    ...(baseUrl ? { baseURL: baseUrl } : {}),
    trustedOrigins: input.trustedOrigins,
    emailAndPassword: {
      enabled: true,
      requireEmailVerification: true,
      minPasswordLength: 8,
      maxPasswordLength: 128,
      async sendResetPassword({ user, url }) {
        await sendPasswordResetEmailMessage({
          to: user.email,
          name: user.name,
          url,
        });
      },
    },
    emailVerification: {
      sendOnSignUp: true,
      autoSignInAfterVerification: true,
      async sendVerificationEmail({ user, url }) {
        await sendVerificationEmailMessage({
          to: user.email,
          name: user.name,
          url,
        });
      },
    },
    user: {
      additionalFields: {
        role: {
          type: "string",
          required: false,
          defaultValue: "customer",
          input: false,
        },
      },
    },
    session: {
      expiresIn: 60 * 60 * 24 * 14, // 14 days
      updateAge: 60 * 60 * 24, // 1 day
    },
    advanced: {
      useSecureCookies: isHttps,
    },
    rateLimit: isHosted()
      ? {
          enabled: true,
          window: 60,
          max: 30,
        }
      : {
          enabled: false,
        },
    plugins: [nextCookies()],
  });
}

async function getAuthRuntime(): Promise<AuthRuntimeCache> {
  const pgUrl = postgresUrl();
  const baseURL = resolveAuthBaseUrl();
  const key = pgUrl
    ? `pg:${pgUrl}|${baseURL ?? ""}`
    : `sqlite:${localDataDir()}|${baseURL ?? ""}`;

  if (authGlobals.quoteDeskAuthCache?.key === key) {
    return authGlobals.quoteDeskAuthCache;
  }

  // Close previous handles if target changed (e.g. test isolation)
  if (authGlobals.quoteDeskAuthCache?.pgPool) {
    await authGlobals.quoteDeskAuthCache.pgPool.end().catch(() => {});
  }
  if (authGlobals.quoteDeskAuthCache?.sqliteDb) {
    try {
      authGlobals.quoteDeskAuthCache.sqliteDb.close();
    } catch {}
  }

  const secret = resolveAuthSecret();
  const trustedOrigins = resolveTrustedOrigins();

  if (pgUrl) {
    const pgPool = new Pool({
      connectionString: pgUrl,
      max: 5,
      idleTimeoutMillis: 20000,
      connectionTimeoutMillis: 15000,
    });
    const auth = createAuthInstance({
      database: pgPool,
      secret,
      baseURL,
      trustedOrigins,
    });
    const cache: AuthRuntimeCache = { key, auth, pgPool };
    authGlobals.quoteDeskAuthCache = cache;
    return cache;
  }

  if (isHosted()) {
    throw new Problem(
      "Hosted authentication storage is unavailable. Configure DATABASE_URL or POSTGRES_URL and retry.",
      503,
    );
  }

  const { DatabaseSync: SqliteDatabase } = await import("node:sqlite");
  const dir = localDataDir();
  mkdirSync(dir, { recursive: true });
  const sqliteDb = new SqliteDatabase(join(dir, "quotes.sqlite"));
  sqliteDb.exec("PRAGMA journal_mode=WAL; PRAGMA busy_timeout=5000;");
  const auth = createAuthInstance({
    database: {
      dialect: new CompatNodeSqliteDialect(sqliteDb),
      type: "sqlite",
    },
    secret,
    baseURL,
    trustedOrigins,
  });
  const cache: AuthRuntimeCache = { key, auth, sqliteDb };
  authGlobals.quoteDeskAuthCache = cache;
  return cache;
}

export async function ensureAuthReady() {
  const cache = await getAuthRuntime();
  if (!cache.readyPromise) {
    cache.readyPromise = (async () => {
      const { toBeCreated, toBeAdded, runMigrations } = await getMigrations(
        cache.auth.options,
      );
      if (toBeCreated.length > 0 || toBeAdded.length > 0) {
        await runMigrations();
      }
    })().catch((err) => {
      cache.readyPromise = undefined;
      console.error(
        "Quote Desk auth migration error:",
        err instanceof Error ? err.message : "Unexpected error",
      );
      throw new Problem(
        "Authentication storage is unavailable. Check the database connection and retry.",
        503,
      );
    });
  }
  await cache.readyPromise;
  return cache.auth;
}

function toAuthUser(raw: Record<string, unknown> | null | undefined): AuthUser | null {
  if (!raw || typeof raw.id !== "string" || typeof raw.email !== "string") {
    return null;
  }
  const rawRole = String(raw.role ?? "customer").trim().toLowerCase();
  const role: UserRole = rawRole === "owner" ? "owner" : "customer";
  return {
    id: raw.id,
    email: normalizeEmail(raw.email),
    name: typeof raw.name === "string" ? raw.name : "",
    role,
    emailVerified: Boolean(raw.emailVerified),
  };
}

export async function getAuthUserFromHeaders(
  hdrs: Headers,
): Promise<AuthUser | null> {
  try {
    const auth = await ensureAuthReady();
    const session = await auth.api.getSession({ headers: hdrs });
    if (!session?.user) return null;
    return toAuthUser(session.user as unknown as Record<string, unknown>);
  } catch (err) {
    if (err instanceof Problem && err.status === 503) throw err;
    return null;
  }
}

/**
 * Fast-path session lookup for guest-capable intake routes (`/`, `/request-quote`, `/api/public/rfq/*`).
 * Returns `null` immediately when no Better Auth session cookie is present, avoiding unnecessary
 * auth DB queries and keeping guest quoting operational even if auth secrets are not yet configured.
 */
export async function getOptionalAuthUserFromHeaders(
  hdrs: Headers,
): Promise<AuthUser | null> {
  if (!getSessionCookie(hdrs)) {
    return null;
  }
  try {
    return await getAuthUserFromHeaders(hdrs);
  } catch {
    return null;
  }
}

export async function getServerAuthUser(): Promise<AuthUser | null> {
  return getAuthUserFromHeaders(await headers());
}

export async function getOptionalServerAuthUser(): Promise<AuthUser | null> {
  return getOptionalAuthUserFromHeaders(await headers());
}

export async function findAuthUserByEmail(
  email: string,
): Promise<AuthUser | null> {
  const normalized = normalizeEmail(email);
  await ensureAuthReady();
  const cache = await getAuthRuntime();

  if (cache.pgPool) {
    const res = await cache.pgPool.query(
      'SELECT id, email, name, role, "emailVerified" FROM "user" WHERE lower(email) = $1 LIMIT 1',
      [normalized],
    );
    if (!res.rows.length) return null;
    return toAuthUser(res.rows[0] as Record<string, unknown>);
  }

  if (cache.sqliteDb) {
    const row = cache.sqliteDb
      .prepare(
        'SELECT id, email, name, role, emailVerified FROM "user" WHERE lower(email) = ? LIMIT 1',
      )
      .get(normalized) as Record<string, unknown> | undefined;
    if (!row) return null;
    return toAuthUser(row);
  }

  return null;
}

export async function deleteUnverifiedAuthUser(userId: string): Promise<void> {
  await ensureAuthReady();
  const cache = await getAuthRuntime();

  if (cache.pgPool) {
    await cache.pgPool.query(
      'DELETE FROM "user" WHERE id = $1 AND "emailVerified" = false AND role != $2',
      [userId, "owner"],
    );
    return;
  }

  if (cache.sqliteDb) {
    cache.sqliteDb.exec("PRAGMA foreign_keys = ON;");
    const row = cache.sqliteDb
      .prepare(
        'SELECT id FROM "user" WHERE id = ? AND emailVerified = 0 AND role != ?',
      )
      .get(userId, "owner");
    if (row) {
      cache.sqliteDb.prepare('DELETE FROM "session" WHERE userId = ?').run(userId);
      cache.sqliteDb.prepare('DELETE FROM "account" WHERE userId = ?').run(userId);
      cache.sqliteDb.prepare('DELETE FROM "user" WHERE id = ?').run(userId);
    }
  }
}
