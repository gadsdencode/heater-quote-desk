# Quote Desk

A local quoting workbench for the owner of Heaters & Controls Company. The first case is a repeat customer asking for two Watlow cartridge heaters for a molding press. The customer thinks the heaters were 240 V. Two previous orders fit, and the nameplate in the photo is unreadable.

## Start in Cursor

Open this directory as the project. The app runs on Node.js 22.14.0. `npm run dev`, `npm run build`, `npm test`, and `npm run typecheck` select that install even when another Node is first on PATH.

~~~powershell
npm ci
Copy-Item .env.example .env.local
npm run dev
~~~

Open http://localhost:3000. The sample workflow works with empty AI settings. For self-hosted inference, set QUOTE_LLM_BASE_URL to the server’s API base (including its /v1 prefix), QUOTE_MODEL to an ID advertised by that server, and QUOTE_LLM_API_KEY to its access token if required. Keep these values in .env.local and restart the app after changing them.

The quote copilot and document reader both call the configured server’s Chat Completions endpoint. CopilotKit uses streamed tool calls to show candidate comparisons and confirmation cards. For a text-only gateway such as ICDU, set QUOTE_LLM_INPUT=text. Quote Desk reads PDF text and runs English OCR locally on photos and scanned pages, then sends the transcription to the model for field extraction. The owner verifies the fields against the original. Leave QUOTE_LLM_INPUT unset for a model that accepts native image and PDF attachments. [CopilotKit model configuration](https://docs.copilotkit.ai/model-selection)

The hosted `demo1` sandbox uses the same server-side settings for both copilots and document extraction. Configure Vercel Preview with `QUOTE_LLM_BASE_URL=https://icdu-api.uterpi.com/v1`, the Mac mini's model ID in `QUOTE_MODEL`, its access token in `QUOTE_LLM_API_KEY`, and `QUOTE_LLM_INPUT=text`. The hosted sandbox accepts only the ICDU endpoint and requires its isolated preview database. Its health response reports model configuration. A completed chat turn verifies connectivity. Checkout and supplier purchase orders are simulated.

The server is a single-owner local scaffold. It binds to loopback. Quotes, original uploaded files, reviewed records, and draft receipts are stored in SQLite under .quote-desk in this folder. Use QUOTE_DATA_DIR to change the directory. Back up the directory with the app stopped. Microsoft login sessions are in server memory and expire on restart.

## Try the molding-press request

1. Open the preloaded quote or select **New quote → Outlook inbox → Import sample email**. The sample customer, correspondence, order scans, photograph and prices are fictional.
2. Inspect the source links for G4A87-L12 and G6A92-L12. Both are Watlow 240 V, 250 W cartridges. Compare the 4- and 6-inch lengths. Choose **Ask copilot about this quote** to compare sources in the conversation.
3. Choose **Draft clarification**. Review the text, save the sample draft, then **Check customer reply → Load sample reply**. The customer specifies the 6-inch heater.
4. Confirm G6A92-L12. The draft has quantity two, a historical unit price of $180, and an empty current price.
5. Confirm a sample current cost of $120. The configurable example markup of 25% suggests $150. Override to $155.50 and approve. The two-unit quote totals $311.
6. Choose **Prepare Outlook draft**. The sample mailbox shows the summary and the branded PDF. Live mailbox drafts have an **Edit in Outlook** link. Approved quotes enter searchable history for future requests.

## Intake and records

Phone intake supports customer details, notes and attachments. Outlook intake imports a selected message, its body, and supported attachments from the connected mailbox. Review the customer identity and extracted fields before creating the quote. The inbox picker initially lists the latest 40 messages. JPG, PNG, WebP and PDF attachments up to 8 MB are supported.

In **Source library → Import records**, select a single photo or a batch of files. Each review shows the original alongside editable fields. Click **Extract fields with AI** or transcribe manually. Review each original before saving. Each imported file currently represents one historical line. Split multi-order or multi-line scans before importing them. Customer matching uses the reviewed customer name.

The catalog excerpt covers two confirmed Watlow FIREROD parts for this pilot. Data and printed page references are in data/watlow.json. The catalog pages are [Watlow p. 37](https://watlow.cld.bz/Watlow-Heating-Solutions/41/) and [Watlow p. 38](https://watlow.cld.bz/Watlow-Heating-Solutions/42/). The reviewed customer history is searched first. A matching catalog entry can supply candidates where an earlier order is unavailable. No current price is sourced from the catalog fixture.

## Connect Outlook

1. Register a Microsoft Entra application for the account types the owner will use. Add a **Web** redirect URI of http://localhost:3000/api/outlook/callback.
2. Add the delegated Microsoft Graph permission **Mail.ReadWrite** and create a client secret. Set MS_CLIENT_ID, MS_CLIENT_SECRET, MS_TENANT_ID and APP_ORIGIN in .env.local. Use a tenant ID for a single-tenant registration. Use common only with a compatible registration.
3. Restart the app and choose **New quote → Outlook inbox → Connect Outlook**. Authorize the owner’s mailbox in Microsoft’s sign-in window.
4. Choose a message and review the intake. For email requests, clarification and quote drafts use createReply to preserve the conversation. For phone quotes, the draft is addressed to the contact entered by the owner. The owner edits and sends from Outlook. The application requests no Mail.Send scope.

Mailbox writes require an owner action. Draft receipts and message markers support retry after partial creation or attachment failure. The branded PDF is generated from the approved price and part. For the seeded sample, every draft is local even when Outlook is connected.

[Microsoft Graph reply drafts](https://learn.microsoft.com/en-us/graph/api/message-createreply) · [New draft messages](https://learn.microsoft.com/en-us/graph/api/user-post-messages) · [File attachments](https://learn.microsoft.com/en-us/graph/api/message-post-attachments)

## Extend CopilotKit

Consult the official guide for each feature and check the installed package types before changing the integration. Both runtime and React packages are pinned to the same release.

| Behavior | Implementation | Guide |
| --- | --- | --- |
| Stream quote conversations through the built-in agent | app/api/copilotkit/[[...slug]]/route.ts | [Next.js quickstart](https://docs.copilotkit.ai/quickstart) |
| Persist per-quote threads and runs across restarts | lib/chat-runner.ts, lib/store.ts | [Agent runner](https://docs.copilotkit.ai/backend/agent-runner) |
| Give the agent the active request, candidate sources, replies and owner-reviewed pricing | components/copilot.tsx, useAgentContext | [Read-only context](https://docs.copilotkit.ai/shared-state/agent-readonly) |
| Open the actual clarification, source or price review from conversation | open_review, useFrontendTool | [Frontend tools](https://docs.copilotkit.ai/frontend-tools) |
| Render cited matches with preserved historical snapshots | compare_parts, useFrontendTool | [Frontend tools](https://docs.copilotkit.ai/frontend-tools) |
| Search customer history and catalog server-side per quote | search_quote_sources, lib/search.ts | [Backend tools](https://docs.copilotkit.ai/backend/tools) |
| Ask the owner to confirm a sourced part in the conversation | review_part, useHumanInTheLoop | [Human in the loop](https://docs.copilotkit.ai/human-in-the-loop) |

## Durable per-quote chat history

Each quote uses its quote UUID as the CopilotKit `threadId`. Conversations are persisted automatically on the server via `DurableQuoteAgentRunner` (`lib/chat-runner.ts`) and restored read-only when a quote is reopened from the queue.

### Storage and configuration

- **Hosted (Vercel + Neon Postgres):** Uses `DATABASE_URL` or `POSTGRES_URL`. If hosted storage is missing or unreachable, `/api/desk` and `/api/copilotkit` return HTTP `503` with a recoverable error banner and preserve any unsent draft message in the composer (no silent filesystem or memory fallback).
- **Local development:** Uses durable SQLite under `QUOTE_DATA_DIR` (defaults to `.quote-desk/quotes.sqlite`). You can also set `DATABASE_URL` (or `POSTGRES_URL`) in `.env.local` to point a local app process at a dedicated Neon development database.
- **Dedicated Neon test database:** Set `QUOTE_TEST_DATABASE_URL` to a dedicated Neon test branch or database (never production) before running `npm test` or `npx playwright test tests/persistence.spec.ts`.

### Schema changes (`lib/store.ts`)

Both Postgres/Neon and SQLite automatically create two tables alongside `quotes`, `records`, `files`, and `drafts`:

- `chat_threads`:
  - `thread_id TEXT PRIMARY KEY` (quote UUID)
  - `owner_id TEXT NOT NULL`
  - `agent_id TEXT NOT NULL DEFAULT 'default'`
  - `messages_json TEXT NOT NULL` (ordered AG-UI message history including tool calls and tool results)
  - `version INTEGER NOT NULL DEFAULT 0` (optimistic concurrency lock for multi-tab safety)
  - `created_at TEXT NOT NULL`, `updated_at TEXT NOT NULL`
- `chat_runs`:
  - `seq SERIAL / INTEGER PRIMARY KEY AUTOINCREMENT`
  - `run_id TEXT NOT NULL`, `thread_id TEXT NOT NULL`, `parent_run_id TEXT`, `agent_id TEXT NOT NULL DEFAULT 'default'`
  - `status TEXT NOT NULL` (`completed` or `stopped`)
  - `events_json TEXT NOT NULL`
  - `created_at TEXT NOT NULL`
  - `UNIQUE (thread_id, run_id)` and index `idx_chat_runs_thread_seq (thread_id, seq)`

### Manual restart test

1. Start Quote Desk (`npm run dev` or a Vercel preview deployment backed by Neon) and open any quote from **Quote queue**.
2. In chat, send a unique nickname that is not in the quote title or notes, e.g.: `The internal job nickname for this quote is Copper Finch 7K42.` Wait for the copilot's reply to finish.
3. Stop the server completely (`Ctrl+C`) and close the browser tab (or redeploy on Vercel).
4. Start the server again against the same database, open a fresh browser tab, and reopen the same quote from **Quote queue**.
5. Confirm the earlier turns appear once in order without triggering a new model reply.
6. Ask: `What internal job nickname did I give you for this quote?` Confirm the copilot returns `Copper Finch 7K42`.
7. Open a different quote from the queue and confirm the nickname does not appear in its transcript or when asked.

The right panel also derives next steps directly from quote state, so owner review works offline. The agent can propose and open reviews. Current cost, selling price and approval stay in the domain workflow, with revision checks on every quote update. Extend the API and matching rules in lib/domain.ts and app/api/desk/route.ts. Use lib/outlook.ts for Graph, lib/pdf.ts for branding, and lib/extract.ts for source extraction.

Future iterations can use shared agent state for multi-step catalog research, rich threads for resumable conversations and broader catalog ingestion. Live QuickBooks is deferred.

## Authentication, Accounts & Production Setup

Quote Desk defaults to the **guest-first customer quote portal** at `/` (with `/request-quote` preserved for bookmarks and existing links). The internal owner quoting desk lives at `/owner`. Authenticated owners visiting `/` are redirected directly to `/owner`.

- **Identity provider:** [Better Auth](https://better-auth.com/docs) backed by Neon Postgres (`DATABASE_URL` / `POSTGRES_URL`) in hosted environments and local SQLite (`QUOTE_DATA_DIR/quotes.sqlite`) for offline development and tests.
- **Role separation:** Public registration always creates a `customer` account (`role` is server-controlled with `input: false`). No email domain rule, role picker, or browser-supplied field can grant owner access.
- **Owner protection:** `/owner`, `/api/desk`, `/api/copilotkit/*`, `/api/outlook/*`, `/api/files/*`, and `/api/quotes/*/pdf` all enforce the same server-verified owner session rule (no open fallback when credentials are missing). Outlook mailbox authorization (`MS_CLIENT_ID` / `MS_CLIENT_SECRET`, callback `/api/outlook/callback` → `/owner`) remains completely separate from website sign-in.
- **Public-only deployments (`PUBLIC_INTAKE_ONLY=1`):** Guest quoting and optional customer accounts remain active while `/owner` and all owner APIs return HTTP `403`.

### Migrating from `OWNER_ACCESS_TOKEN`

`OWNER_ACCESS_TOKEN` and `/api/owner-auth` are retired (`/api/owner-auth` returns `410 Gone`). Before rolling out:
1. Audit any external scripts or curl automations that previously sent `Authorization: Bearer <OWNER_ACCESS_TOKEN>` or `X-Owner-Token` to `/api/desk` or `/api/copilotkit/*` and migrate them to authenticated Better Auth sessions (or server-side scripts against the database).
2. Remove `OWNER_ACCESS_TOKEN` from Vercel / hosting environment variables after verifying the owner login below.

### Production Setup Sequence

1. **Configure environment variables** (see `.env.example`):
   - `DATABASE_URL` (or `POSTGRES_URL`) — Neon Postgres connection string.
   - `BETTER_AUTH_SECRET` — high-entropy secret (`openssl rand -base64 32`).
   - `BETTER_AUTH_URL` — canonical production origin (e.g., `https://quotes.example.com`). Leave unset on Vercel Preview deployments.
   - `APP_ORIGIN` — canonical app origin (for Outlook callback `/api/outlook/callback`).
   - Transactional email: set `EMAIL_FROM` plus either `RESEND_API_KEY` or SMTP settings (`SMTP_HOST`, `SMTP_PORT`, `SMTP_SECURE`, `SMTP_USER`, `SMTP_PASS`). For local development/tests, set `EMAIL_TEST_MAILBOX_DIR` (or leave email vars unset locally to write JSON emails into `.quote-desk/mailbox`).
2. **Run database migrations:**
   ```bash
   npm run db:migrate
   ```
   Creates/updates both Quote Desk tables (`quotes`, `records`, `files`, `drafts`, `chat_threads`, `chat_runs`, `customer_sessions`, `customer_drafts`, `customer_files`, `customer_rfq_links`, `rfq_claim_tokens`) and Better Auth tables (`user`, `session`, `account`, `verification`).
3. **Provision the verified owner account (server-side only):**
   ```bash
   npm run auth:provision-owner -- --email owner@yourcompany.com --name "Owner Name" --password "StrongPasswordHere"
   ```
   (Or pass `--promote-existing` to promote an already email-verified account.)
4. **Verify first sign-in:**
   - Open `/` → click **Sign in** → enter the provisioned owner email and password → confirm redirect to `/owner`.
   - Reopen `/` and confirm automatic redirect to `/owner`.
   - Click **Sign out** and confirm return to the guest customer intake at `/`.
   - Re-authorize Outlook from `/owner` (**New quote → Outlook inbox → Connect Outlook**) if using Microsoft Graph.

## Verify

~~~powershell
npm run typecheck
npm run build
npm test
~~~

Tests launch the production server on port 3187 with an isolated temporary database and sample mailbox. Windows uses installed Edge. On other platforms run npx playwright install chromium first. Set PLAYWRIGHT_CHANNEL to override the browser. To test CopilotKit with fictional data on the configured inference server, set QUOTE_LIVE_AI_TEST=1 before npm test. The live test uses the same model, URL and credentials as the app. Keep .env.local, .quote-desk and test output out of source control.

The default test suite uses a loopback-only model fixture on port 3188. The fixture requires the real CopilotKit request to contain both part numbers and the registered comparison tool before emitting its tool call.

The interface uses Tailwind CSS, the shadcn/ui Button source and the Magic UI Blur Fade component. Fonts are bundled locally. [shadcn/ui](https://ui.shadcn.com/docs/components/button) · [Magic UI](https://magicui.design/docs/components/blur-fade)
