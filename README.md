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
| Give the agent the active request, candidate sources, replies and owner-reviewed pricing | components/copilot.tsx, useAgentContext | [Read-only context](https://docs.copilotkit.ai/shared-state/agent-readonly) |
| Open the actual clarification, source or price review from conversation | open_review, useFrontendTool | [Frontend tools](https://docs.copilotkit.ai/frontend-tools) |
| Render cited matches inside a response | compare_parts, useComponent | [Components as tools](https://docs.copilotkit.ai/generative-ui/tool-based) |
| Ask the owner to confirm a sourced part in the conversation | review_part, useHumanInTheLoop | [Human in the loop](https://docs.copilotkit.ai/human-in-the-loop) |

The right panel also derives next steps directly from quote state, so owner review works offline. The agent can propose and open reviews. Current cost, selling price and approval stay in the domain workflow, with revision checks on every quote update. Extend the API and matching rules in lib/domain.ts and app/api/desk/route.ts. Use lib/outlook.ts for Graph, lib/pdf.ts for branding, and lib/extract.ts for source extraction.

Future iterations can use shared agent state for multi-step catalog research, rich threads for resumable conversations and broader catalog ingestion. Live QuickBooks is deferred.

## Verify

~~~powershell
npm run typecheck
npm run build
npm test
~~~

Tests launch the production server on port 3187 with an isolated temporary database and sample mailbox. Windows uses installed Edge. On other platforms run npx playwright install chromium first. Set PLAYWRIGHT_CHANNEL to override the browser. To test CopilotKit with fictional data on the configured inference server, set QUOTE_LIVE_AI_TEST=1 before npm test. The live test uses the same model, URL and credentials as the app. Keep .env.local, .quote-desk and test output out of source control.

The default test suite uses a loopback-only model fixture on port 3188. The fixture requires the real CopilotKit request to contain both part numbers and the registered comparison tool before emitting its tool call.

The interface uses Tailwind CSS, the shadcn/ui Button source and the Magic UI Blur Fade component. Fonts are bundled locally. [shadcn/ui](https://ui.shadcn.com/docs/components/button) · [Magic UI](https://magicui.design/docs/components/blur-fade)
