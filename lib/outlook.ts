import "server-only";
import {
  ConfidentialClientApplication,
  CryptoProvider,
} from "@azure/msal-node";
import { randomUUID } from "node:crypto";
import { cookies } from "next/headers";
import { Problem, getDraft, saveFile, setDraft } from "./store";
import { quoteNo, type Draft, type Quote } from "./domain";

const scopes = ["Mail.ReadWrite"];
const appOrigin = () =>
  process.env.APP_ORIGIN ||
  (process.env.VERCEL_PROJECT_PRODUCTION_URL
    ? "https://" + process.env.VERCEL_PROJECT_PRODUCTION_URL
    : "http://localhost:3000");
const callback = () => appOrigin() + "/api/outlook/callback";
export const outlookConfigured = () =>
  Boolean(process.env.MS_CLIENT_ID && process.env.MS_CLIENT_SECRET);
type Session = {
  client: ConfidentialClientApplication;
  verifier: string;
  state: string;
  expires: number;
  account?: string;
};
const globals = globalThis as typeof globalThis & {
  quoteSessions?: Map<string, Session>;
};
const sessions = (globals.quoteSessions ??= new Map());
async function session() {
  const id = (await cookies()).get("quote_session")?.value;
  const s = id ? sessions.get(id) : null;
  return s && s.expires > Date.now() ? s : null;
}
export async function account() {
  return (await session())?.account ?? null;
}
export async function signIn() {
  if (!outlookConfigured())
    throw new Problem(
      "Configure the Microsoft app registration in .env.local first.",
      503,
    );
  const client = new ConfidentialClientApplication({
    auth: {
      clientId: process.env.MS_CLIENT_ID!,
      clientSecret: process.env.MS_CLIENT_SECRET!,
      authority:
        "https://login.microsoftonline.com/" +
        (process.env.MS_TENANT_ID || "common"),
    },
  });
  const pkce = await new CryptoProvider().generatePkceCodes();
  const id = randomUUID(),
    state = randomUUID();
  for (const [k, s] of sessions) if (s.expires < Date.now()) sessions.delete(k);
  sessions.set(id, {
    client,
    state,
    verifier: pkce.verifier,
    expires: Date.now() + 10 * 60 * 1000,
  });
  (await cookies()).set("quote_session", id, {
    httpOnly: true,
    sameSite: "lax",
    path: "/",
    maxAge: 28800,
  });
  return client.getAuthCodeUrl({
    scopes,
    redirectUri: callback(),
    state,
    codeChallenge: pkce.challenge,
    codeChallengeMethod: "S256",
  });
}
export async function finishSignIn(url: URL) {
  const s = await session();
  if (!s || !s.state || s.state !== url.searchParams.get("state"))
    throw new Problem("Microsoft sign-in expired. Start again.");
  s.state = "";
  if (!url.searchParams.get("code"))
    throw new Problem("Microsoft sign-in was cancelled.");
  const tokens = await s.client.acquireTokenByCode({
    code: url.searchParams.get("code")!,
    scopes,
    redirectUri: callback(),
    codeVerifier: s.verifier,
  });
  s.verifier = "";
  s.account = tokens.account?.homeAccountId;
  s.expires = Date.now() + 8 * 3600000;
}
async function graph(path: string, method = "GET", data?: unknown) {
  const s = await session();
  const user = s?.account
    ? await s.client.getTokenCache().getAccountByHomeId(s.account)
    : null;
  if (!s || !user) throw new Problem("Connect Outlook to continue.", 401);
  const { accessToken } = await s.client.acquireTokenSilent({
    account: user,
    scopes,
  });
  const res = await fetch("https://graph.microsoft.com/v1.0/me/" + path, {
    method,
    cache: "no-store",
    headers: {
      Authorization: "Bearer " + accessToken,
      "Content-Type": "application/json",
      Prefer: 'IdType="ImmutableId", outlook.body-content-type="text"',
    },
    body: data ? JSON.stringify(data) : undefined,
    signal: AbortSignal.timeout(30000),
  });
  if (!res.ok)
    throw new Problem(
      "Outlook returned " + res.status + ". Check the mailbox and try again.",
      res.status === 401 ? 401 : 502,
    );
  return res.status === 204 ? {} : res.json();
}
export type Mail = {
  id: string;
  subject: string;
  body: { content: string };
  from: { emailAddress: { name: string; address: string } };
  conversationId: string;
  receivedDateTime: string;
};
export async function inbox() {
  return (
    await graph(
      "mailFolders/inbox/messages?$top=40&$select=id,subject,from,receivedDateTime&$orderby=receivedDateTime desc",
    )
  ).value as Mail[];
}
export async function readMail(id: string) {
  const base = "messages/" + encodeURIComponent(id);
  const m = (await graph(
    base + "?$select=id,subject,body,from,conversationId,receivedDateTime",
  )) as Mail;
  const metadata = await graph(
    base + "/attachments?$select=id,name,contentType,size",
  );
  const files = [];
  for (const a of metadata.value.slice(0, 12)) {
    if (
      !["image/jpeg", "image/png", "image/webp", "application/pdf"].includes(
        a.contentType,
      ) ||
      a.size > 8 * 1024 * 1024
    )
      continue;
    const full = await graph(base + "/attachments/" + encodeURIComponent(a.id));
    if (full.contentBytes)
      files.push(
        await saveFile(
          a.name,
          a.contentType,
          Buffer.from(full.contentBytes, "base64"),
        ),
      );
  }
  return { m, files };
}
export async function threadReplies(q: Quote) {
  if (q.mailbox !== (await account()))
    throw new Problem("Reconnect the mailbox used for this quote.", 403);
  const original = await graph(
    "messages/" + encodeURIComponent(q.sourceId!) + "?$select=receivedDateTime",
  );
  const filter =
    "conversationId eq '" +
    String(q.conversationId).replaceAll("'", "''") +
    "'";
  const msgs = (
    await graph(
      "messages?$top=100&$filter=" +
        encodeURIComponent(filter) +
        "&$select=id,from,body,receivedDateTime,isDraft",
    )
  ).value as Mail[];
  return msgs
    .filter(
      (m) =>
        m.id !== q.sourceId &&
        m.receivedDateTime > original.receivedDateTime &&
        m.from?.emailAddress.address.toLowerCase() === q.email.toLowerCase(),
    )
    .sort((a, b) => a.receivedDateTime.localeCompare(b.receivedDateTime))
    .map((m) => ({ id: m.id, text: m.body.content.slice(0, 16000) }));
}
const draftProperty =
  "String {6A2E37A8-95C1-4F01-AB02-088D6F600642} Name QuoteDeskDraft";
type Receipt = {
  started?: number;
  phase: "creating" | "created" | "complete";
  id?: string;
  url?: string;
  body: string;
};
export async function prepareDraft(
  q: Quote,
  kind: Draft["kind"],
  body: string,
  pdf?: Uint8Array,
): Promise<Draft> {
  if (q.sample)
    return {
      id: "sample-" + q.id + "-" + kind,
      kind,
      body,
      url: null,
      sample: true,
    };
  const mailbox = await account();
  if (!mailbox || (q.mailbox && q.mailbox !== mailbox))
    throw new Problem(
      "Connect the owner’s Outlook mailbox to create this draft.",
      401,
    );
  const key = [mailbox, q.id, kind].join("/");
  const prior = await getDraft(key);
  const receipt: Receipt = prior
    ? JSON.parse(prior)
    : { phase: "creating", body };
  const persist = () => setDraft(key, JSON.stringify(receipt));
  const marker = q.id + "-" + kind;
  const properties = [{ id: draftProperty, value: marker }];
  if (prior && receipt.phase === "creating") {
    const filter =
      "singleValueExtendedProperties/Any(ep: ep/id eq '" +
      draftProperty +
      "' and ep/value eq '" +
      marker +
      "')";
    const existing = (
      await graph(
        "messages?$select=id,webLink,isDraft&$filter=" +
          encodeURIComponent(filter),
      )
    ).value[0];
    if (existing) {
      receipt.id = existing.id;
      receipt.url = existing.webLink;
      receipt.phase = "created";
      await persist();
    } else if (Date.now() - (receipt.started || 0) < 60000)
      throw new Problem(
        "Outlook is still reconciling this draft. Retry in a minute.",
        409,
      );
  }
  if (receipt.phase === "creating") {
    receipt.started = Date.now();
    await persist();
    const message = q.sourceId
      ? await graph(
          "messages/" + encodeURIComponent(q.sourceId) + "/createReply",
          "POST",
          {
            comment: body,
            message: { singleValueExtendedProperties: properties },
          },
        )
      : await graph("messages", "POST", {
          subject:
            (kind === "quote" ? "Quote " : "Product clarification ") +
            quoteNo(q) +
            " · " +
            q.title,
          singleValueExtendedProperties: properties,
          body: { contentType: "Text", content: body },
          toRecipients: [{ emailAddress: { address: q.email } }],
        });
    receipt.id = message.id;
    receipt.url = message.webLink;
    receipt.phase = "created";
    await persist();
  }
  if (receipt.phase === "created" && pdf) {
    const path = "messages/" + encodeURIComponent(receipt.id!) + "/attachments",
      name = quoteNo(q) + ".pdf";
    const attached = (await graph(path + "?$select=name,size")).value as {
      name: string;
      size: number;
    }[];
    if (!attached.some((a) => a.name === name))
      await graph(path, "POST", {
        "@odata.type": "#microsoft.graph.fileAttachment",
        name,
        contentType: "application/pdf",
        contentBytes: Buffer.from(pdf).toString("base64"),
      });
  }
  receipt.phase = "complete";
  await persist();
  return {
    id: receipt.id!,
    kind,
    url: receipt.url || "https://outlook.office.com/mail/drafts",
    body: receipt.body,
    sample: false,
  };
}
