import "server-only";
import { AsyncLocalStorage } from "node:async_hooks";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import nodemailer from "nodemailer";
import { isHostedSandboxPreview } from "./sandbox/access";

export class EmailDeliveryError extends Error {
  constructor(
    message: string,
    public readonly causeError?: unknown,
  ) {
    super(message);
    this.name = "EmailDeliveryError";
  }
}

type EmailTrackerState = {
  attempted: boolean;
  sent: boolean;
  error: EmailDeliveryError | null;
};

const emailTrackerStorage = new AsyncLocalStorage<EmailTrackerState>();

export async function runWithEmailDeliveryTracker<T>(
  fn: () => Promise<T>,
): Promise<{ result: T; email: EmailTrackerState }> {
  const state: EmailTrackerState = {
    attempted: false,
    sent: false,
    error: null,
  };
  const result = await emailTrackerStorage.run(state, fn);
  return { result, email: state };
}

export type OutgoingEmail = {
  to: string;
  subject: string;
  text: string;
  html: string;
  kind?: "verification" | "password_reset" | "general";
  meta?: Record<string, string>;
};

export type StoredMailboxMessage = {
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

function isHosted(): boolean {
  return process.env.VERCEL === "1";
}

function defaultFromAddress(): string {
  return (
    process.env.EMAIL_FROM?.trim() ||
    "Heaters & Controls Quote Desk <no-reply@quote-desk.local>"
  );
}

function extractLinks(text: string): string[] {
  const matches = text.match(/https?:\/\/[^\s<>")']+/gi) ?? [];
  return [...new Set(matches)];
}

function hasConfiguredEmailProvider(): boolean {
  return Boolean(
    process.env.SMTP_HOST?.trim() ||
      process.env.SENDGRID_API_KEY?.trim() ||
      process.env.RESEND_API_KEY?.trim(),
  );
}

function localMailboxDir(): string | null {
  const explicit = process.env.EMAIL_TEST_MAILBOX_DIR?.trim();
  if (explicit) return explicit;
  if (process.env.SANDBOX_MODE?.trim() === "1") {
    const baseDir =
      process.env.QUOTE_DATA_DIR?.trim() || join(process.cwd(), ".quote-desk-sandbox");
    return join(baseDir, "mailbox");
  }
  if (!isHosted() && !hasConfiguredEmailProvider()) {
    const baseDir =
      process.env.QUOTE_DATA_DIR?.trim() || join(process.cwd(), ".quote-desk");
    return join(baseDir, "mailbox");
  }
  return null;
}

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

async function sendViaResend(msg: OutgoingEmail, from: string): Promise<void> {
  const apiKey = process.env.RESEND_API_KEY?.trim();
  if (!apiKey) {
    throw new EmailDeliveryError("RESEND_API_KEY is not configured.");
  }
  let res: Response;
  try {
    res = await fetch("https://api.resend.com/emails", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${apiKey}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        from,
        to: [msg.to],
        subject: msg.subject,
        text: msg.text,
        html: msg.html,
      }),
      signal: AbortSignal.timeout(15000),
    });
  } catch (err) {
    throw new EmailDeliveryError("Could not reach transactional email service.", err);
  }
  if (!res.ok) {
    const detail = await res.text().catch(() => "");
    throw new EmailDeliveryError(
      `Email delivery failed (${res.status}).${detail ? " " + detail.slice(0, 160) : ""}`,
    );
  }
}

function resolveSmtpConfig(): {
  host: string;
  port: number;
  secure: boolean;
  user: string;
  pass: string;
} | null {
  const sendgridKey = process.env.SENDGRID_API_KEY?.trim() || "";
  const explicitHost = process.env.SMTP_HOST?.trim() || "";
  const host = explicitHost || (sendgridKey ? "smtp.sendgrid.net" : "");
  if (!host) return null;

  const isSendGrid = host.toLowerCase() === "smtp.sendgrid.net";
  const port = Number(process.env.SMTP_PORT || 587);
  const secure =
    process.env.SMTP_SECURE?.trim().toLowerCase() === "true" || port === 465;
  const user =
    process.env.SMTP_USER?.trim() || (isSendGrid ? "apikey" : "");
  const pass =
    process.env.SMTP_PASS?.trim() || (isSendGrid ? sendgridKey : "");

  return {
    host,
    port: Number.isFinite(port) ? port : 587,
    secure,
    user,
    pass,
  };
}

async function sendViaSmtp(msg: OutgoingEmail, from: string): Promise<void> {
  const cfg = resolveSmtpConfig();
  if (!cfg) {
    throw new EmailDeliveryError("SMTP_HOST or SENDGRID_API_KEY is not configured.");
  }

  const transport = nodemailer.createTransport({
    host: cfg.host,
    port: cfg.port,
    secure: cfg.secure,
    ...(cfg.user ? { auth: { user: cfg.user, pass: cfg.pass } } : {}),
    connectionTimeout: 10000,
    greetingTimeout: 10000,
    socketTimeout: 15000,
  });

  try {
    await transport.sendMail({
      from,
      to: msg.to,
      subject: msg.subject,
      text: msg.text,
      html: msg.html,
    });
  } catch (err) {
    console.error(
      "SMTP email delivery error:",
      err instanceof Error ? err.message : "Unexpected error",
    );
    throw new EmailDeliveryError("SMTP email delivery failed.", err);
  } finally {
    try {
      transport.close();
    } catch {}
  }
}

function writeToLocalMailbox(
  dir: string,
  msg: OutgoingEmail,
  from: string,
): void {
  try {
    mkdirSync(dir, { recursive: true });
    const id = `${Date.now()}-${randomUUID().slice(0, 8)}`;
    const record: StoredMailboxMessage = {
      id,
      sentAt: new Date().toISOString(),
      from,
      to: msg.to,
      subject: msg.subject,
      text: msg.text,
      html: msg.html,
      links: extractLinks(msg.text + "\n" + msg.html),
      kind: msg.kind ?? "general",
      ...(msg.meta ? { meta: msg.meta } : {}),
    };
    writeFileSync(
      join(dir, `${id}.json`),
      JSON.stringify(record, null, 2),
      "utf8",
    );
  } catch (err) {
    throw new EmailDeliveryError("Could not write to local test mailbox.", err);
  }
}

export async function sendTransactionalEmail(msg: OutgoingEmail): Promise<void> {
  const tracker = emailTrackerStorage.getStore();
  if (tracker) tracker.attempted = true;

  try {
    if (isHostedSandboxPreview()) {
      throw new EmailDeliveryError(
        "Outbound email is disabled in this demo preview.",
      );
    }

    if (process.env.EMAIL_FORCE_FAILURE?.trim() === "1") {
      throw new EmailDeliveryError(
        "Transactional email delivery is temporarily unavailable.",
      );
    }

    const from = defaultFromAddress();
    const mailboxDir = localMailboxDir();
    if (mailboxDir) {
      writeToLocalMailbox(mailboxDir, msg, from);
      if (tracker) tracker.sent = true;
      return;
    }

    if (process.env.SMTP_HOST?.trim() || process.env.SENDGRID_API_KEY?.trim()) {
      await sendViaSmtp(msg, from);
      if (tracker) tracker.sent = true;
      return;
    }

    if (process.env.RESEND_API_KEY?.trim()) {
      await sendViaResend(msg, from);
      if (tracker) tracker.sent = true;
      return;
    }

    throw new EmailDeliveryError(
      "Transactional email delivery is not configured. Set SMTP_HOST / SENDGRID_API_KEY or RESEND_API_KEY.",
    );
  } catch (err) {
    const deliveryErr =
      err instanceof EmailDeliveryError
        ? err
        : new EmailDeliveryError("Transactional email delivery failed.", err);
    if (tracker) tracker.error = deliveryErr;
    throw deliveryErr;
  }
}

export async function sendVerificationEmailMessage(input: {
  to: string;
  name?: string | null;
  url: string;
}): Promise<void> {
  const greeting = input.name?.trim() ? `Hi ${input.name.trim()},` : "Hello,";
  const subject = "Verify your email — Heaters & Controls Quote Desk";
  const text = [
    greeting,
    "",
    "Verify your email address to activate your Heaters & Controls Quote Desk account and save any linked quote request:",
    "",
    input.url,
    "",
    "If you did not request this account, you can safely ignore this email.",
  ].join("\n");

  const html = `
    <div style="font-family:system-ui,-apple-system,sans-serif;max-width:560px;line-height:1.5;color:#1b1a17">
      <h2 style="margin:0 0 12px">Verify your email address</h2>
      <p>${escapeHtml(greeting)}</p>
      <p>Click the button below to verify your email address for Heaters &amp; Controls Quote Desk.</p>
      <p style="margin:20px 0">
        <a href="${escapeHtml(input.url)}" style="display:inline-block;padding:10px 18px;background:#b91c1c;color:#ffffff;text-decoration:none;border-radius:8px;font-weight:600">
          Verify email address
        </a>
      </p>
      <p style="font-size:13px;color:#57534e">Or paste this link into your browser:<br>${escapeHtml(input.url)}</p>
    </div>
  `.trim();

  await sendTransactionalEmail({
    to: input.to,
    subject,
    text,
    html,
    kind: "verification",
    meta: { actionUrl: input.url },
  });
}

export async function sendPasswordResetEmailMessage(input: {
  to: string;
  name?: string | null;
  url: string;
}): Promise<void> {
  const greeting = input.name?.trim() ? `Hi ${input.name.trim()},` : "Hello,";
  const subject = "Reset your password — Heaters & Controls Quote Desk";
  const text = [
    greeting,
    "",
    "Use the link below to reset your password for Heaters & Controls Quote Desk:",
    "",
    input.url,
    "",
    "If you did not request a password reset, you can safely ignore this email.",
  ].join("\n");

  const html = `
    <div style="font-family:system-ui,-apple-system,sans-serif;max-width:560px;line-height:1.5;color:#1b1a17">
      <h2 style="margin:0 0 12px">Reset your password</h2>
      <p>${escapeHtml(greeting)}</p>
      <p>Click the button below to choose a new password for Heaters &amp; Controls Quote Desk.</p>
      <p style="margin:20px 0">
        <a href="${escapeHtml(input.url)}" style="display:inline-block;padding:10px 18px;background:#b91c1c;color:#ffffff;text-decoration:none;border-radius:8px;font-weight:600">
          Reset password
        </a>
      </p>
      <p style="font-size:13px;color:#57534e">Or paste this link into your browser:<br>${escapeHtml(input.url)}</p>
    </div>
  `.trim();

  await sendTransactionalEmail({
    to: input.to,
    subject,
    text,
    html,
    kind: "password_reset",
    meta: { actionUrl: input.url },
  });
}
