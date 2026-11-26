# HCC Phase 1 Internal Sandbox Plan

- **Prepared for:** Brian Frerichs (Overture System Solutions)
- **Date:** November 25, 2026 (ET) *(Revised following independent review of GitHub `6208c8e` and GitLab `9adb8d40`)*
- **Status:** Planning only — Draft PR [#17](https://github.com/gadsdencode/heater-quote-desk/pull/17) on `gadsdencode/heater-quote-desk` (`demo1` → `main`)
- **Scope guardrail:** Markdown planning only. No application code changes, no deployments, no supplier outreach, no purchases, no live charges, no QuickBooks writes, and nothing installed on Dennis Frerichs’s computer.
- **Tag:** `FINAL-APPROVAL: people` (independent re-review receipt on this revision: **PENDING** per `ops/gate/GATE.md`; self-review is not counted).

---

## 1. Two Buyer Journeys — Side by Side

These two journeys define the Phase 1 internal sandbox. **Journey A** is a **proposed Phase 1 demonstration** (not yet built) proving automated self-serve quoting for an eligible, part-numbered MPI item using server-enforced pricing rules. **Journey B** is the **existing Quote Desk workflow** (verified on `demo1` `1638bf8`) proving assisted identification and owner review for an ambiguous repeat request, paired with a **proposed** isolated demo fixture (`DEMO-ORD-2025-1086`) and a **proposed** repeat-request reorder fix.

| Dimension | Journey A — Known MPI Part *(Proposed Phase 1 Demonstration)* | Journey B — Worn Watlow Nameplate *(Existing Quote Desk Workflow + Proposed Demo Fixture)* |
|---|---|---|
| **Buyer’s exact words** | *“Please quote two PT4625-5M-6/18-MPI transmitters, shipping to 01453.”* | *“Can you quote me two more of the Watlow cartridge heaters we bought for our molding press last year? I think they were 240V. The part number’s worn off, but I attached a photo.”* |
| **What the app does** | *(Proposed Phase 1)*<br>1. AI extracts intent (`sku = PT4625-5M-6/18-MPI`, `qty = 2`, `shipToZip = 01453`).<br>2. Deterministic server-side code looks up `PT4625-5M-6/18-MPI` in the new sandbox catalog store, confirms it is **not** in the 26-SKU hold list (`held_known_skus.json`), and validates its historical demo list price (`$870.00`, `price_verified = 1`).<br>3. Server computes `list × 0.85 = $739.50` each (`$1,479.00` subtotal), enforces `sell ≥ floor ($696.00)`, stores internal floor (`$696.00`) and modeled cost (`$435.00`) in the server audit log only, and returns a 30-day sandbox quote using an opaque rule ID (`mpi-list-v1`). | *(Existing on `demo1` `1638bf8`, with proposed non-sample demo fixture)*<br>1. Inside the sandbox’s outer OSS reviewer gate, a reviewer remains signed out of the HCC app and submits immediately as a guest on `/` (no HCC account required); a signed-in verified customer also gets read-only lookup of **only their own** prior quote requests (distinguished from verified purchases).<br>2. App preserves `qty = 2`, `manufacturer = Watlow`, `machine = Molding press`, `partNumberUnknown = true`, `voltage = 240 V (customer_uncertain)`, and attached photo.<br>3. App surfaces the two Watlow catalog candidates (`G4A87-L12` 4 in; `G6A92-L12` 6 in; both `0.375 in` dia., 240 V, 250 W) and asks one distinguishing question.<br>4. Submission creates a non-sample (`sample: false`) owner quote in `/owner` with part confirmation and current price left blank. |
| **What the buyer sees** | An instant **Sandbox Demo Quote** showing part `PT4625-5M-6/18-MPI`, Qty `2`, Unit Price `$739.50`, Subtotal `$1,479.00`, Ship-to `01453`, Tax `Pending`, Freight `Pending`, Quote ID, 30-day expiry, historical-demo disclaimer, and a test-mode Stripe Checkout button. **Floor (`$696.00`), cost (`$435.00`), margin, discount cap, and pricing formulas are never exposed on any buyer surface.** | Side-by-side cards for `G4A87-L12` (4 in) and `G6A92-L12` (6 in) with Watlow catalog links (pp. 37–38) and the exact prompt: **“Was it the 4-inch or the 6-inch heater?”** with buttons **`4-inch`**, **`6-inch`**, and **`I’m not sure`**. After submitting, a receipt reference (`Q-xxxx`) listing confirmed details, uncertain clues, unresolved items, and an optional account-save offer. No historical order numbers or prices are exposed to a guest. |
| **When Dennis gets involved** | **Not involved** for a routine eligible MPI quote and test checkout. Dennis is involved **only** if the buyer asks for a held SKU (at quote or checkout time), requests below-floor pricing, has an unpriced/custom item, or hits an order exception in later phases. | **Always involved before quoting:** Dennis (in `/owner`) inspects the buyer’s `6-inch` choice (or `I’m not sure` / photo), reviews the matched non-sample demo prior order (`DEMO-ORD-2025-1086`, planned fixture) and Watlow catalog p. 38, confirms `G6A92-L12`, enters current supplier cost (treating prior `$180.00` strictly as reference), approves the new selling price, and **reviews a local draft preview** (sandbox keeps Outlook disconnected; no email is sent). |

---

### Journey A Walkthrough — Known MPI Part (`PT4625-5M-6/18-MPI`) *(Proposed Phase 1 Demonstration)*

#### 1. Catalog trace & hold-list verification
- **Staged catalog evidence:** `erp/staging/OVERNIGHT_REPORT_20261101.md` (GitLab commit `7bcd70cc`) records `PT4625-5M-6/18-MPI` as an exact match between `hcc_catalog_items` and `hcc_catalog_staging` (3,976 MPI rows historically captured from `mpimorheat.store/wp-json/wc/store/v1/products`) with a historical list price of **`$870.00`**.
- **Sandbox prototype entry:** `catalog-site/build_hcc_sandbox.py` (lines 687–693) likewise documents `PT4625-5M-6/18-MPI` (*“MPI Melt Pressure Transmitter — 0–5,000 PSI (0–5 VDC Output)”*, Dynisco `PT4625-5M-6/18` drop-in replacement) at `listPrice: 870.00`.
- **Hold-list check:** Checked against all 26 entries in `erp/failure_shield/held_known_skus.json`. **`PT4625-5M-6/18-MPI` is NOT held.** (All 26 holds are HCC-invented or price-mismatched `MPI-T*`, `MPI-RD-*`, `MPI-C6-*`, `MPI-MG*`, `MPI-MB-*`, `MPI-TK-*`, and `MP-CAB-*` SKUs.)
- **Data provenance notice:** The underlying SQLite database (`/workspace/hcc-erp/hcc_erp.sqlite3`) and CSV (`/workspace/hcc-erp/staging/catalog_staging_20261101.csv`) are intentionally held back from GitLab (`erp/schema/SCHEMA.md`). The `$870.00` list price is therefore verified from the November staging report and sandbox builder and is treated strictly as **historical demonstration data**. Current inventory, lead time, and MPI written catalog/image/reseller permission require their own evidence in Phase 2 (`design/VENDOR_ORDERING_PATHS_PUBLIC_RESEARCH_20261120.md`).

#### 2. Internal pricing arithmetic (Dennis’s Oct 26, 2026 MPI/ITC rule — internal explanation only)
Source rule: `START-HERE.md` §3, `design/AI_FIRST_RESELL_SITE_DESIGN_20261119.md` §2, and `erp/staging/build_staging.py:42`.

| Line | Internal Formula | Per Unit | Two Units (Qty 2) | Visibility |
|---|---|---:|---:|---|
| Historical list price (demo data) | Staged `list_price_usd` | `$870.00` | `$1,740.00` | Internal / audit only |
| **Standard MPI sell price (15% off list)** | `$870.00 × 0.85` | **`$739.50`** | **`$1,479.00`** | **Buyer-facing** |
| **Internal floor (20% max discount)** | `$870.00 × 0.80` | `$696.00` | `$1,392.00` | **Internal only (never shown to buyer)** |
| **Internal modeled cost (50% of list)** | `$870.00 × 0.50` | `$435.00` | `$870.00` | **Internal only (never shown to buyer)** |
| Modeled gross profit before Stripe/freight | `$739.50 − $435.00` | `$304.50` (`41.2%` of sell) | `$609.00` | Internal only |
| Modeled net after Stripe card fee (`2.9% + $0.30`) | `$1,479.00 − $870.00 − $43.19` | `~$282.91` (`~38.3%` of sell) | `~$565.81` | Internal only (CFO note) |

#### 3. Buyer-facing sandbox quote preview *(no cost, floor, margin, discount cap, or formula)*

> **SANDBOX DEMONSTRATION QUOTE — NOT A LIVE OFFER**
>
> **Quote ID:** `SBX-Q-20261125-0001` · **Issued:** `2026-11-25` · **Valid Until:** `2026-12-25` (30-day expiry) · **Ship-To:** `01453` (Leominster, MA, US)
>
> | Part Number | Description | Qty | Unit Price | Extended |
> |---|---|---:|---:|---:|
> | `PT4625-5M-6/18-MPI` | MPI Melt Pressure Transmitter, 0–5,000 PSI (0–5 VDC, 6" rigid + 18" flex, 1/2"-20 UNF) | 2 | `$739.50` | `$1,479.00` |
>
> - **Subtotal (before tax & freight):** **`$1,479.00`**
> - **Tax estimate:** **Pending** *(MA 6.25% applies to MA ship-tos unless a valid ST-4 or ST-12 certificate is on file; freight taxability pending CPA confirmation — not charged in Phase 1 sandbox)*
> - **Freight estimate:** **Pending** *(drop-ship carrier rates and Toronto cross-border brokerage/duties require supplier terms in Phase 2)*
> - **Inventory & lead time:** **Pending verification** *(historical list price demonstration data; current stock, ship date, and MPI commercial rights unverified)*
> - **Next action (sandbox):** `Proceed to Stripe Test-Mode Checkout` *(test mode only; no real charge; no vendor PO sent)*

#### 4. Why this case prices automatically — and how the pricing floor stays private and enforced
- **Strict AI / server boundary:** The AI assistant (CopilotKit or a future buyer MCP agent) only parses buyer intent (`PT4625-5M-6/18-MPI`, qty `2`, ZIP `01453`) and explains the quote returned by the server. The AI never computes money, never reads cost/floor fields, and cannot waive holds.
- **Deterministic server calculation:** Server code will verify exact SKU match, `held = false`, `price_verified = 1`, and `list_price_usd > 0` from the active sandbox catalog snapshot, compute integer cents (`Math.round(87000 * 0.85) = 73950`), and enforce `unitPriceCents >= floorPriceCents` (`69600`).
- **Buyer-facing pricing-privacy boundary (traced across every surface):**
  - **Proposed Quote API (`POST /api/sandbox/quotes`, `GET /api/sandbox/quotes/:id`):** returns an opaque `pricingRuleVersion` (e.g., `"mpi-list-v1"`) and offered net prices (`unitPriceCents`, `extendedPriceCents`, `subtotalCents`). Never serializes `listPriceCents`, `floorPriceCents`, `modeledCostCents`, margin, discount cap, or any formula encoding them.
  - **Buyer quote preview & CopilotKit chat card:** renders only the buyer-safe projection (`$739.50` each, `$1,479.00` subtotal, tax/freight `Pending`, expiry, disclaimers). Neither the UI DOM nor the chat model prompt receives cost, floor, margin, discount limit, or multiplier formulas.
  - **Future buyer-AI MCP tools (`hcc_search_catalog`, `hcc_create_quote`, `hcc_get_quote`, `hcc_start_rfq_handoff`):** expose only the opaque rule identifier and offered net price; internal cost, floor, margin, discount limits, and pricing formulas are never returned.
  - **Below-floor error response (`422`):** tells the buyer only that automated pricing cannot meet the requested price, re-states the standard offered price (`$739.50`), and offers a formal pricing-review escalation — never returning `$696.00`, `20%`, `0.80`, cost, margin, or formula text.
- **Protection against Quote Desk’s existing markup workflow *(proposed Phase 1 guard)*:** On `demo1`, Quote Desk’s owner pricing panel (`lib/store.ts:80–85`, `lib/domain.ts:179–180`, `app/api/desk/route.ts:342–354`, `components/workspace.tsx:1369–1461`) applies an owner-adjustable `STANDARD_MARKUP_PERCENT` (default `25%`, editable `0–1000%`) over manual `costCents` and lets the owner override `priceCents` to any positive cent value. For any MPI catalog-backed quote, Phase 1 server-side validation will enforce a hard floor check (`priceCents >= floorPriceCents`) so neither the default 25% markup (which on `$435` cost would suggest `$543.75` — `$152.25` **below** the `$696.00` floor) nor a manual owner override can emit a below-floor MPI price.

---

### Journey B Walkthrough — Worn Watlow Nameplate *(Existing Quote Desk Workflow on `demo1` `1638bf8` + Proposed Demo Fixture)*

#### 1. Verified sample-data boundary on `demo1` (`1638bf8`)
Code inspection confirms a strict server-side separation between built-in sample data (`sample: true`) and live/web quotes (`sample: false`):
- `lib/customer-rfq.ts:1555`: `buildOwnerQuoteFromDraft()` always stamps every submitted Web RFQ with **`sample: false`**.
- `lib/store.ts:109–144`: Built-in `seedRecords()` (`NLM-1041`, `NLM-1086` at `$180.00` / `lastCents: 18000`) and `seedSampleQuote()` are all stamped **`sample: true`**.
- `lib/domain.ts:502–503` (`matchesFor`) and `lib/search.ts:1234` (`searchQuoteSources`): both strictly require **`r.sample === q.sample`** (and `sameAccount(q, r)`).

Because of this verified boundary, a fresh Web RFQ (`sample: false`) **cannot** match the built-in `NLM-1086` sample record (`sample: true`). The built-in `NLM-1086` record therefore remains strictly the **existing owner Outlook sample walkthrough** (`sample: true`), separate from the Web guest walkthrough below.

#### 2. Planned Phase 1 isolated demo fixture setup *(Proposed)*
To make the end-to-end guest Web RFQ → owner historical-reference walkthrough reproducible without weakening Quote Desk’s `sample` isolation boundary, Phase 1 proposes a dedicated sandbox seed fixture:
- **Seeded non-sample historical record (`sample: false`):** Insert one fictional reviewed order in the isolated sandbox `records` table with:
  - `company` / `customer`: **`Northline Molding Demo`** (matches the guest’s submitted company field via `sameAccount()`)
  - `reference`: **`DEMO-ORD-2025-1086`** *(distinct from built-in sample `NLM-1086`)*
  - `manufacturer`: `Watlow` · `part`: **`G6A92-L12`** · `description`: `Watlow FIREROD cartridge heater`
  - `machine`: `Molding press` · `specs`: `6 in long · 240 V · 250 W · 0.375 in dia.`
  - `lastCents`: **`18000`** (`$180.00` historical reference unit price)
  - `sample`: **`false`** (with an attached synthetic demo PDF `DEMO-ORD-2025-1086.pdf` in the sandbox file store)

#### 3. Step-by-step walkthrough & who sees what
1. **Guest intake & clue preservation (`components/customer-copilot.tsx:165–237`, `lib/customer-rfq.ts:504–585`):**
   - An OSS reviewer admitted through the outer sandbox access gate (§4E) stays signed **out** of Quote Desk (guest session) and submits immediately on `/` with `company: "Northline Molding Demo"`.
   - First-message extraction and `update_request_draft` preserve `quantity = 2`, `manufacturer = "Watlow"`, `machine = "Molding press"`, `partNumberUnknown = true`, `earlierOrderRef = "Previous order referenced by customer"`, `voltage = { value: "240 V", provenance: "customer_uncertain" }`, and the uploaded photo (`heater-photo.png`).
   - **Visibility (guest):** Guest sees **zero** prior historical orders (`DEMO-ORD-2025-1086` and `NLM-1086` are invisible) and **zero** historical prices (`$180.00` is never shown). `lookup_customer_requests` is **not registered** (`app/api/public/rfq/copilot/[[...slug]]/route.ts:368–381`).
2. **Signed-in verified customer visibility (`lib/customer-history.ts:59, 360, 487`):**
   - If a buyer signs in with a verified customer account (`role === "customer"`, `emailVerified === true`), the server registers `lookup_customer_requests` scoped strictly to `customer_rfq_links.user_id = verifiedCustomer.id`.
   - Returned items carry `recordKind: "previous_quote_request"` and UI label `Prior requests (not purchase history)` — distinguishing a prior quote request from a verified completed purchase. Another customer at the same company cannot see this user’s requests, and no customer sees owner-side `records` (`DEMO-ORD-2025-1086`), supplier cost, or markup.
3. **Catalog candidates & exact buyer question (`data/watlow.json`, `lib/customer-rfq.ts:1677–1680`, `components/customer-copilot.tsx:639–676`):**
   - `lookup_public_catalog` returns the two pilot Watlow FIREROD candidates:
     - **`G4A87-L12`** — `4 in long · 240 V · 250 W · 0.375 in dia.` (Watlow catalog p. 37)
     - **`G6A92-L12`** — `6 in long · 240 V · 250 W · 0.375 in dia.` (Watlow catalog p. 38)
   - The buyer sees the exact prompt: **`Was it the 4-inch or the 6-inch heater?`** with three buttons: **`4-inch`**, **`6-inch`**, and **`I’m not sure`**.
   - Choosing **`I’m not sure`** records `lengthValue.provenance = "unknown"` and `customerSelection.kind = "withdrawal"`, allowing submission for owner follow-up without guessing.
4. **If the buyer chooses `6-inch` → owner review, reference price & local draft preview (`components/workspace.tsx:1099–1474`, `lib/domain.ts:720–1088`, `lib/outlook.ts:196–203`):**
   - Selecting `6-inch` records `lengthValue = 6 in (customer_provided)` and `customerSelection = { kind: "explicit_choice", part: "G6A92-L12", wording: "Selected 6-inch heater (G6A92-L12)", source: "Watlow catalog · p. 38" }`.
   - Submitting creates a non-sample (`sample: false`) owner quote in `/owner` with `confirmed: null`, `costCents: null`, `priceCents: null`, `approved: null`.
   - **Visibility (owner in `/owner`):** Because both the submitted Web RFQ and the planned demo fixture `DEMO-ORD-2025-1086` have `sample: false` and `company = "Northline Molding Demo"`, `matchesFor()` matches **`DEMO-ORD-2025-1086`** alongside Watlow catalog p. 38. `confirmationDecision()` displays `"Customer selected G6A92-L12 · Selected 6-inch heater (G6A92-L12) · Watlow catalog · p. 38 · Unconfirmed until you click Confirm below"` (and blocks confirmation if an unresolved OCR reading conflicts). Dennis inspects the buyer’s photo, `DEMO-ORD-2025-1086.pdf`, and Watlow p. 38, then clicks **`Confirm G6A92-L12`** (or confirms via CopilotKit’s `review_part` HITL card).
   - Historical price **`$180.00`** from `DEMO-ORD-2025-1086` displays strictly as **`Last quoted price (reference) $180.00`**. The new selling price stays **blank** (`Awaiting cost`) until the owner enters current supplier unit cost, reviews/overrides the selling price, and clicks **`Approve quote`**.
   - **Sandbox draft preview (no email sent):** In the sandbox, `MS_CLIENT_ID`/`MS_CLIENT_SECRET` remain unset, so clicking **Prepare draft** calls `prepareDraft()` (`lib/outlook.ts:196–203`) and returns a **local workspace draft preview** (`id: "web-<quoteId>-quote"`, `url: null`) plus the generated branded PDF for on-screen review — **no Outlook mailbox is connected and no email is sent**. (Even in future non-sandbox Outlook use, `lib/outlook.ts:12` requests only `Mail.ReadWrite`, never `Mail.Send`, so Quote Desk never sends emails automatically.)
5. **Known repeat-request regression — VERIFIED STILL PRESENT on `demo1` (`1638bf8`):**
   - **Code-verified bug in `lib/customer-history.ts:276–321` (`buildReorderDraftPatchForCustomer`):**
     1. Lines 300–305 evaluate `if (draft.partNumber.trim())` **before** `else if (detail.confirmedPartNumber)`. If the original draft carried `partNumber = "G4A87-L12"` (entered manually or accepted from OCR) and the owner later confirmed a correction to `G6A92-L12` (`6-inch`), clicking **Start new request** (`POST /api/customer/requests/[id]/reorder`) silently restores `G4A87-L12` instead of `G6A92-L12`.
     2. Line 312 unconditionally copies `if (draft.lengthValue) patch.lengthValue = { ...draft.lengthValue }` from the frozen original `customer_drafts` row. Even when `draft.partNumber` was empty (so line 305 sets `suggestedCatalogPart = "G6A92-L12"`), the new draft silently restores the superseded `4 in` length alongside `G6A92-L12`. (`specsFromLinkedRequest` at `lib/customer-history.ts:98–148` also continues displaying the frozen `draft.lengthValue`.)
     3. `tests/auth-and-accounts.spec.ts` Test 3 (`lines 723–738`) exercises **Start new request** only on an uncorrected draft and does not catch this regression.
   - **Proposed Phase 1 fix & test:** Update `buildReorderDraftPatchForCustomer` (and `specsFromLinkedRequest`) so an owner-confirmed correction from 4 in → 6 in supersedes the old part and length on reorder, verified by proposed acceptance test `AT-3` (§5).

---

## 2. Source Audit & Evidence Map (Verified vs. Documentation-Only)

### A. GitHub Quote Desk Repository Reviewed
- **Repository:** `gadsdencode/heater-quote-desk`
- **Code baseline reviewed:** `demo1` at **`1638bf871e96829f8095df08fedb774b564960c3`** (`1638bf8`, 2026-11-25)
- **Comparison with `origin/main`:** `origin/main` is at `ddf1cfc` (PR #16 merging `dev` commit `1638bf8`). Prior to commit `6208c8e`, `demo1` and `origin/main` had identical file trees and no `docs/plans/` directory.

| Subsystem | Verified in Code (`1638bf8`) | Described in Docs / Not Executed in This Phase |
|---|---|---|
| **Customer intake & OCR** | `/`, `/request-quote`, `app/api/public/rfq/*`, `lib/customer-rfq.ts`, `components/customer-intake.tsx` — guest-first intake, attachments (JPG/PNG/WebP/PDF ≤ 8 MB, max 6), `tesseract.js` / `pdf-parse` local extraction, provenance tracking (`customer_provided`, `customer_confirmed`, `customer_uncertain`, `ocr_suggested`, `unknown`). Web submissions always set `sample: false` (`lib/customer-rfq.ts:1555`). | Full Playwright suite (`npm test`) was **not executed** in this planning-only turn; test assertions were verified by reading `tests/*.spec.ts`. |
| **CopilotKit tools & persistence** | Owner runtime `/api/copilotkit` (`default`): server `search_quote_sources`; frontend `compare_parts`, `open_review`; HITL `review_part`. Customer runtime `/api/public/rfq/copilot` (`customer_rfq`): server `lookup_public_catalog`, `inspect_customer_uploads`, verified-customer-only `lookup_customer_requests`; frontend `update_request_draft`, `open_intake_control`. Durable `chat_threads` / `chat_runs` in `lib/chat-runner.ts` + `lib/store.ts`. | Live AI behavior against Mac mini ICDU (`tests/*-live-icdu.spec.ts`, gated by `QUOTE_LIVE_AI_TEST=1`) was not executed here; documented in `README.md`. |
| **Mac mini / ICDU model config** | `lib/model-server.ts` reads `QUOTE_LLM_BASE_URL`, `QUOTE_MODEL`, `QUOTE_LLM_API_KEY`; `modelLabel()` maps `https://icdu-api.uterpi.com/v1` to `"ICDU · Mac mini (<model>)"`. `.env.example` sets `QUOTE_LLM_INPUT=text` for text-only gateways. | Live connectivity/latency to `icdu-api.uterpi.com` is unverified in this planning turn. |
| **Auth, customer history & isolation** | Better Auth (`lib/auth.ts`, `lib/owner-auth.ts`, `lib/customer-session.ts`, `lib/customer-history.ts`): server-enforced `role: "customer"` (`input: false`), `/owner` & owner APIs require verified `owner`, `PUBLIC_INTAKE_ONLY=1` returns `403` on all owner APIs, `customer_rfq_links` strictly scoped to `user_id`, cross-device claim via `rfq_claim_tokens`. **Verified bug:** `buildReorderDraftPatchForCustomer` (`lib/customer-history.ts:299–315`) can restore superseded 4-inch part/length after owner correction. | Production Vercel + Neon Postgres deployment state is unverified from local repo alone. |
| **Owner confirmation, sample isolation & pricing** | `confirmationDecision()` (`lib/domain.ts:720–1088`), `r.sample === q.sample` boundary (`lib/domain.ts:502`, `lib/search.ts:1234`, `lib/store.ts:128,142`), optimistic concurrency `rev` + per-quote lock (`app/api/desk/route.ts`), `STANDARD_MARKUP_PERCENT=25` (`lib/store.ts:80–85`), `unitSuggestion()` (`lib/domain.ts:179–180`), branded PDF (`lib/pdf.ts`), Outlook `Mail.ReadWrite` draft-only (`lib/outlook.ts:12`, local draft fallback at `lib/outlook.ts:196–203`). | No MPI catalog store, no 20% discount floor guard, no quote expiry (`expiresAt`), no outer OSS sandbox gate, and no Stripe integration exist yet. |
| **Transactional email** | `lib/email.ts` (commit `1638bf8`) supports local JSON sink (`EMAIL_TEST_MAILBOX_DIR` or `.quote-desk/mailbox` when `!VERCEL` and no provider env vars), SendGrid SMTP (`SMTP_HOST=smtp.sendgrid.net` / `SENDGRID_API_KEY`), Resend (`RESEND_API_KEY`), and `EMAIL_FORCE_FAILURE=1`. | `.env.example` pre-populates `SMTP_HOST=smtp.sendgrid.net`; hosted sandbox (`VERCEL=1`) must explicitly trap/sink emails (see §4F). |

### B. OSS GitLab Repository Reviewed (`overture-system-solutions/internal/hcc-heat-control-co`)
- **Base commit reviewed:** `main` at **`7bcd70cc51e64df0bf48a7231181a00634acb513`** (`7bcd70cc`, 2026-11-25 11:08 ET).
- **Unavailable underlying artifacts (explicitly noted):** `/workspace/hcc-erp/hcc_erp.sqlite3` (held back per `erp/schema/SCHEMA.md` because it contains customer, contact, transaction, and call data), `/workspace/hcc-erp/staging/catalog_staging_20261101.csv`, `/workspace/mpicat/*.json`, and `/workspace/best-way/reviews/...` are not stored in GitLab and were not directly inspected. Consequently, `python3 erp/failure_shield/run_all.py` was not executed against the private ERP SQLite file.

| Claim / Rule / Price | Supporting GitLab / Official Source(s) | Status |
|---|---|---|
| Goal, hard rules, vendor order (MPI → ITC → Unitherm), reuse `hccsystems.com`, never touch `heatersandcontrols.com` or Dennis’s PC | `START-HERE.md`, `docs/STANDARD_PROCESS.md`, `docs/00_PURPOSE_CHARTER.md`, `design/HCC_RESELL_SITE_WEEKEND_BRIEF_20261120.md` | Verified in GitLab docs |
| MPI/ITC pricing rule: sell `list × 0.85`, floor `list × 0.80`, cost `list × 0.50`; no 15% rule assumed for Unitherm | `START-HERE.md` §3, `design/AI_FIRST_RESELL_SITE_DESIGN_20261119.md` §2, `erp/staging/build_staging.py:42`, `erp/failure_shield/tests/test_pricing_and_held.py` | Verified in docs & scripts |
| `PT4625-5M-6/18-MPI` historical list `$870.00`, not held | `erp/staging/OVERNIGHT_REPORT_20261101.md`, `catalog-site/build_hcc_sandbox.py:687–693`, `erp/failure_shield/held_known_skus.json` | Verified in report/code; raw DB/CSV held back; **demo data only** |
| 3,991 staged rows (3,976 MPI price-verified; 15 ITC/Tempco/Watlow reseller-only with NULL list); 48 frozen rows in `hcc_catalog_items` | `erp/staging/OVERNIGHT_REPORT_20261101.md`, `erp/schema/SCHEMA.md`, `erp/failure_shield/tests/test_catalog_guard.py` | Verified in report/schema/tests; live DB held back |
| All 26 held SKUs (14 public MPN+list proposed, 6 official MPI# no public list, 6 not found) | `erp/failure_shield/held_known_skus.json`, `erp/staging/HELD_SKU_CORRECTION_PROPOSAL_2026-11-15.md` | Verified in GitLab |
| Read-only supplier-feed diff workflow (`catalog_diff.py` writes only to scratch SQLite, opens live DB `mode=ro`) | `erp/staging/catalog_diff.py` | Verified in code |
| No public vendor API/EDI; MPI store ToS bans bots & commercial content reuse; UniTherm TURN bars "UniTherm" domains/keywords | `design/VENDOR_ORDERING_PATHS_PUBLIC_RESEARCH_20261120.md` | Verified in research memo; supplier terms still unconfirmed in writing |
| Existing `catalog-site/` prototype findings (client-side pricing, leaks held SKUs `MP-CAB-6B-PN20`/`MP-CAB-8S-PN20` in `build_hcc_sandbox.py`, and `hcc_ai_to_ai_engine.py` simulates auto-POs/QB writes and self-tests held SKUs `MPI-T402-5M-6/18`, `MPI-RD-5000-6`) | `catalog-site/build_hcc_sandbox.py`, `catalog-site/sandbox/hcc_ai_to_ai_engine.py`, `catalog-site/sandbox/.well-known/ai-plugin.json` | Verified in code — **do not reuse prototype code directly** |
| Stripe Checkout fulfillment events (`checkout.session.completed`, `checkout.session.async_payment_succeeded`, `checkout.session.async_payment_failed`, `checkout.session.expired`) and `payment_status` (`paid` vs `unpaid`) semantics | Official Stripe docs: [Checkout Fulfillment](https://docs.stripe.com/checkout/fulfillment), [ACH Direct Debit Webhooks](https://docs.stripe.com/billing/subscriptions/ach-debit) | Verified in official Stripe docs |
| Independent review gate (`REVIEW:` receipt, `ASSUMED:` labeling, `FINAL-APPROVAL: <class>`, max 1 question) & results-back loop | `ops/gate/GATE.md`, `ops/gate/brian_gate.py`, `RESULTS-BACK.md`, `results/RESULTS_LOG.md`, `AGENTS.md` | Verified in GitLab |

---

## 3. Architecture Recommendation: Smallest Sandbox That Proves Both Journeys

### Option Comparison

| Criterion | Option 1 (Recommended): Extend Quote Desk with a Shared Catalog/Pricing Service Module | Option 2: Run a Separate Catalog Prototype Alongside Quote Desk |
|---|---|---|
| **How it looks to Dennis & buyers** | Hosted as a **separate** sandbox web app (later `hccsystems.com`), completely off Dennis’s PC and legacy brochure site. Buyers use one entry point for both instant MPI quotes and ambiguous/photo RFQs. | Two separate hosted apps (`catalog-site/` or a new storefront + Quote Desk), requiring cross-app redirects, duplicated branding, and a bridge API to hand off exceptions. |
| **Reuse of proven controls** | Reuses Better Auth, Neon Postgres/SQLite storage, guest-first + verified-account privacy isolation, OCR/photo intake, CopilotKit runtime, owner confirmation (`/owner`), and Playwright test harness already verified on `demo1`. | Must rebuild or wire cross-app auth, file uploads, OCR, and exception handoff from scratch. Existing `catalog-site/` prototype has client-side pricing, leaked held SKUs, and unsafe simulated auto-PO/QB writes. |
| **Engineering effort (Phase 1)** | Smallest build (~8–12 AI work days, matching `HCC_RESELL_SITE_WEEKEND_BRIEF_20261120.md`): add an isolated `lib/catalog-pricing.ts` + `sandbox_*` tables + `/api/sandbox/quotes` + outer OSS access gate + Stripe test-mode checkout + demo fixture + reorder bug fix. | Higher effort and dual deployment/test surface; risk of subtle state drift between storefront cart and Quote Desk owner queue. |
| **Future separation & MCP readiness** | Clean internal HTTP contract (`POST /api/sandbox/quotes`, `POST /api/sandbox/mcp`) allows splitting the catalog/pricing service or fronting it with a dedicated `hccsystems.com` storefront later without rewriting pricing rules. | Separate from day one, but duplicates plumbing before supplier terms or Dennis’s go-ahead are even secured. |
| **Main tradeoff / risk** | Must enforce strict code separation so Quote Desk’s editable cost-plus markup (`STANDARD_MARKUP_PERCENT`) can never override the MPI `list × 0.80` floor, buyer payloads never leak pricing rules, and sandbox catalog tables stay strictly isolated from live `hcc_catalog_items`. | Operational overhead for Brian (two deployments, two databases/bridges) and potential confusion for Dennis if exceptions arrive from multiple disconnected tools. |

### Recommendation (in Brian & Dennis terms)
**Recommend Option 1 — extend Quote Desk with a cleanly bounded, server-side catalog & pricing service module**, deployed on its own internal sandbox URL (and later `hccsystems.com` if approved).

- **Why Dennis will prefer it:** Nothing is installed on his Leominster shop PC, his QuickBooks stays untouched, routine MPI quotes run without bothering him, and every exception (worn Watlow photos, held SKUs, custom heaters) lands in **one** clean owner queue with the buyer’s exact words, photo, and source links already attached.
- **Why Brian will prefer it:** It is the smallest, safest Phase 1 proof — no wasted time rebuilding auth, photo OCR, or owner handoff across two apps, while still honoring the “separate AI-first catalog site” strategy (separate hosting/domain, separate catalog tables, separate pricing engine, zero impact on InMotion or Dennis’s PC).

- **ASSUMED:** Hosting stays on Brian’s existing Vercel + Neon Postgres preview/sandbox setup at `$0` incremental spend for Phase 1 (`HCC_RESELL_SITE_WEEKEND_BRIEF_20261120.md`).
- **ASSUMED:** Phase 1 sandbox runs in internal demo mode behind an OSS reviewer access gate only (no public DNS cutover on `hccsystems.com` and no supplier outreach).

---

## 4. Detailed Phase 1 Sandbox Design *(Proposed)*

### A. Routing Decision Table

Every buyer request is classified deterministically on the server before any price is returned. Whenever a request cannot be auto-priced, all captured buyer notes, structured specs/uncertainties, and uploaded attachments carry directly into the Quote Desk owner review queue (`/owner`) so the buyer never repeats themselves.

| # | Case / Trigger Condition | Auto-Price Allowed? | Buyer-Facing Result & Useful Next Action | Carried into Owner Review (`/owner`) | Dennis Involvement |
|---|---|---|---|---|---|
| 1 | **Exact eligible MPI SKU** (active in `sandbox_catalog_items`, `vendor = 'MPI Morheat'`, NOT in 26 holds, `price_verified = 1`, `list_price_usd > 0`, `qty >= 1`) | **Yes** (server computes standard sell price and enforces internal floor) | Instant sandbox quote with unit price (`$739.50`), subtotal (`$1,479.00`), tax/freight `Pending`, quote ID, opaque `pricingRuleVersion`, 30-day expiry, and Stripe test-mode Checkout button. | Stored in `sandbox_quotes` internal audit log only; **not** added to Dennis’s exception queue. | None (routine) |
| 2 | **Held SKU** (matches any of the 26 SKUs in `held_known_skus.json` or invented MPI pattern `MPI-T*`, `MPI-RD-*`, `MPI-C6-*`, `MPI-MG*`, `MPI-MB-*`, `MPI-TK-*`, `MP-CAB-*`, at **either** quote time **or** checkout time) | **No** (hard block at quote and checkout) | Buyer told: *“This part number requires part-number and current-price verification before quoting.”* Useful next action: one-click **Submit for team verification** (pre-filled with SKU, qty, ZIP, notes, attachments). | Full RFQ draft + original SKU text + hold reason (`held_known_sku` or `sku_held_after_quote`) + any attachments/notes. | Required (verify MPN & current price) |
| 3 | **Missing or unusable list price** (`list_price_usd IS NULL`, `<= 0`, or `price_verified = 0` — e.g., ITC, Tempco, Watlow reseller-observed rows) | **No** | Buyer told: *“Online pricing isn’t published for this item yet — submit your request and our team will confirm current supplier pricing.”* Useful next action: **Review & submit RFQ**. | Full RFQ draft + part/description + `unpriced_catalog_item` flag + attachments/notes. | Required (confirm supplier cost) |
| 4 | **Below-floor price** (any buyer counter-offer, discount request, or owner override resulting in `unitPrice < internal floor`) | **No** (server rejects `422`) | **Buyer-safe error (`pricing_review_required`):** *“We can’t issue an automated quote at that target price. You can accept the standard offered price (`$739.50`) or submit a formal pricing review request.”* **Never discloses the floor (`$696.00`), cost, margin, discount limit, or formula.** Owner UI blocks any below-floor save. | If buyer requests review: RFQ + requested target price + internal floor (owner-only field) + notes/attachments. | Required (explicit exception decision; charter rule #5) |
| 5 | **Ambiguous photo / worn nameplate** (unreadable OCR, multiple catalog candidates like `G4A87-L12` vs `G6A92-L12`, or OCR conflict) | **No** | Buyer sees candidate comparison cards + single distinguishing question (`4-inch` / `6-inch` / `I’m not sure`) + **Submit quote request**. No invented price. | Full `CustomerDraft` → `Quote` (`sample: false`) with original photo, OCR provenance, `partEvidence`, uncertain clues, and attachments. | Required (confirm part, enter cost, approve, review local draft preview) |
| 6 | **Custom engineering request** (custom dimensions/watt density, lead orientation, non-standard voltage, custom UniVest blanket, multi-item build) | **No** | Buyer told: *“This looks like a custom or engineered item. Add any dimensions, voltage, or drawings and submit — our engineer will review a written summary.”* Useful next action: **Add photo/drawing** + **Submit quote request**. | Full RFQ + `custom_engineering` tag + dimensions/units + original notes & attachments. (No auto-dial, no AI speaking as Dennis.) | Required (written summary first; Phase 4 click-to-call deferred) |

---

### B. Proposed Quote API Contract & Future MCP Integration

#### Request — `POST /api/sandbox/quotes`
```http
POST /api/sandbox/quotes HTTP/1.1
Content-Type: application/json
Idempotency-Key: 9b2f5c3e-6d41-4c9a-9f8e-2a7c1b3d4e5f
```
```json
{
  "lineItems": [
    {
      "sku": "PT4625-5M-6/18-MPI",
      "quantity": 2
    }
  ],
  "shipTo": {
    "postalCode": "01453",
    "state": "MA",
    "country": "US"
  },
  "taxExemptionCertRef": null,
  "buyerContext": {
    "sourceChannel": "web_sandbox",
    "freeTextIntent": "Please quote two PT4625-5M-6/18-MPI transmitters, shipping to 01453."
  }
}
```

#### Response — `201 Created` (Buyer-Safe Payload)
```json
{
  "quoteId": "SBX-Q-20261125-0001",
  "mode": "sandbox",
  "status": "quoted",
  "catalogSnapshotId": "mpi-staging-20261101-demo",
  "catalogDataBasis": "historical_demo_data_unverified_stock",
  "pricingRuleVersion": "mpi-list-v1",
  "currency": "USD",
  "lineItems": [
    {
      "sku": "PT4625-5M-6/18-MPI",
      "vendor": "MPI Morheat",
      "title": "MPI Melt Pressure Transmitter — 0–5,000 PSI (0–5 VDC Output)",
      "quantity": 2,
      "unitPriceCents": 73950,
      "extendedPriceCents": 147900,
      "availabilityStatus": "pending_verification",
      "estimatedShipDate": null
    }
  ],
  "subtotalCents": 147900,
  "taxEstimate": {
    "status": "pending",
    "jurisdiction": "MA",
    "note": "MA 6.25% tax applies unless a valid ST-4 or ST-12 certificate is on file; freight taxability pending CPA sign-off. Not collected in sandbox."
  },
  "freightEstimate": {
    "status": "pending",
    "shipToPostalCode": "01453",
    "note": "Drop-ship freight and Toronto cross-border brokerage/duties require supplier terms in Phase 2."
  },
  "issuedAt": "2026-11-25T18:00:00Z",
  "expiresAt": "2026-12-25T18:00:00Z",
  "ttlDays": 30,
  "idempotencyKey": "9b2f5c3e-6d41-4c9a-9f8e-2a7c1b3d4e5f",
  "disclaimers": [
    "Sandbox demonstration quote based on historical list price data.",
    "Current stock, lead time, and MPI supplier permission are unverified."
  ],
  "nextActions": {
    "checkoutEndpoint": "/api/sandbox/quotes/SBX-Q-20261125-0001/checkout",
    "escalateToRfqEndpoint": "/api/public/rfq/draft"
  }
}
```

#### Server-Side Internal Audit Record *(stored in `sandbox_quotes`, NEVER serialized to any buyer response, chat context, or buyer-AI tool)*
```json
{
  "quoteId": "SBX-Q-20261125-0001",
  "catalogSnapshotId": "mpi-staging-20261101-demo",
  "snapshotChecksum": "<sha256>",
  "pricingRuleVersion": "mpi-list-v1",
  "internalRuleDefinition": "MPI standard sell = list * 0.85; hard floor = list * 0.80; modeled cost = list * 0.50",
  "listPriceCents": 87000,
  "unitPriceCents": 73950,
  "floorPriceCents": 69600,
  "modeledCostCents": 43500,
  "heldCheckPassedAtQuote": true
}
```

#### Below-Floor Error Response — `422 Unprocessable Entity` *(Buyer-Safe)*
```json
{
  "error": {
    "code": "pricing_review_required",
    "message": "We cannot issue an automated quote at that target price. You can accept the standard offered price or submit a formal pricing review request.",
    "offeredUnitPriceCents": 73950,
    "offeredSubtotalCents": 147900,
    "nextActions": {
      "escalateToRfqEndpoint": "/api/public/rfq/draft"
    }
  }
}
```
*Notice: no floor (`69600`), no cost (`43500`), no discount cap (`20%`/`0.80`), and no pricing formula appear in the error response.*

#### Idempotency, Snapshot Pinning, Expiry & Retry Behavior
- **Retry with same `Idempotency-Key` + identical body** (within 24 hours): returns `200 OK` with the original `quoteId`, `issuedAt`, and `expiresAt` (no duplicate quote created).
- **Same `Idempotency-Key` + different body**: returns `409 Conflict` (`idempotency_key_mismatch`).
- **30-day price & snapshot pinning:** A valid quote pins its offered `unitPriceCents`, `catalogSnapshotId`, and `pricingRuleVersion` for 30 days. **However, checkout still re-checks the current live hold list (`sandbox_catalog_holds`) before creating or reusing a Stripe Checkout Session** (see §4D).
- **Expired quote (`now > expiresAt`, 30-day TTL)**: `GET /api/sandbox/quotes/:id` marks `status: "expired"`; `POST .../checkout` returns `410 Gone` with `code: "quote_expired"` and a one-click requote prompt against the latest active `catalogSnapshotId`.
- **Transient server / DB failure (`503`)**: safe to retry with the same `Idempotency-Key`; no partial quote or Stripe session is left open.

#### How a Buyer’s AI Uses This Service Later Through MCP
- Expose a thin **MCP server** (Streamable HTTP JSON-RPC at `/api/sandbox/mcp`) backed by the **exact same server-side catalog/pricing service** — replacing the unsafe prototype `catalog-site/sandbox/hcc_ai_to_ai_engine.py`:
  1. `hcc_search_catalog` — read-only search over eligible, non-held SKUs returning specs, cross-references, opaque `pricingRuleVersion`, and offered net price; omits held SKUs, list price, cost, floor, margin, discount limits, and pricing formulas.
  2. `hcc_create_quote` — wraps `POST /api/sandbox/quotes` with required `idempotency_key`; returns buyer-safe 30-day quote JSON or structured escalation instructions when a part is held, unpriced, below floor, or custom.
  3. `hcc_get_quote` — checks quote validity, expiry, and sandbox checkout/payment status using the buyer-safe projection.
  4. `hcc_start_rfq_handoff` — converts ambiguous, custom, held, or pricing-review requests into a structured Quote Desk RFQ draft for owner review.
- **Safety invariant:** An external buyer AI can *discover, quote, and hand off*, never read internal cost/floor/margin/formulas, never override the internal floor, never bypass the checkout-time hold check, never trigger a live charge without Stripe Checkout, and never dispatch a vendor PO.

---

### C. Sandbox Catalog Store, Supplier-Feed Diff Review & 26-Hold Enforcement

1. **New isolated sandbox store (preserving `hcc_catalog_items`):**
   - Create dedicated tables in Quote Desk’s sandbox database (Neon Postgres branch or local SQLite; zero connection to `/workspace/hcc-erp/hcc_erp.sqlite3`):
     - `sandbox_catalog_snapshots (snapshot_id PK, vendor, source_label, source_sha256, imported_at, approved_by, status)`
     - `sandbox_catalog_items (snapshot_id, vendor, sku, title, category, xref, specs_json, list_price_cents, price_verified, price_basis, sell_price_cents, floor_price_cents, modeled_cost_cents, is_held, hold_reason, eligible_for_auto_quote, PRIMARY KEY (snapshot_id, vendor, sku))`
     - `sandbox_catalog_holds (sku PK, reason, source_file, active, added_at)`
     - `sandbox_catalog_diff_runs (run_id PK, incoming_source, baseline_snapshot_id, report_json, report_md, status, created_at, reviewed_at)`
   - **`hcc_catalog_items` is never read-write mounted or edited.** Its frozen 48-row invariant (`erp/failure_shield/tests/test_catalog_guard.py`) remains completely untouched.

2. **Approved inputs only — no scraping:**
   - Phase 1 will seed the initial sandbox snapshot strictly from **Brian/Dennis-approved staging exports** (e.g., an approved export of the November staged MPI rows or a curated MPI demo subset verified against `OVERNIGHT_REPORT_20261101.md`).
   - Future refreshes will accept only **supplier-provided CSV/XLSX price sheets** or sanctioned, credentialed feeds (e.g., MPI-issued read-only WooCommerce `wc/v3` keys). Automated scraping of `mpimorheat.store` or `shop.unitherm.com` is prohibited (`design/VENDOR_ORDERING_PATHS_PUBLIC_RESEARCH_20261120.md`).

3. **Supplier-feed change review workflow:**
   - Reuse the diff classification design from `erp/staging/catalog_diff.py`: every incoming supplier file loads into a staging diff run and generates an **issues-only report** (new parts, missing SKUs, list price deltas > `$0.02`, description/MPN mismatches, and affected held SKUs).
   - A new `snapshot_id` remains `status = 'pending_review'` until Brian/owner reviews the diff report and explicitly activates it. Existing unexpired quotes remain pinned to the `catalogSnapshotId` and price recorded at issue time, subject to the current hold-list check at checkout (§4D).

4. **Hard enforcement of all 26 held SKUs:**
   - Seed `sandbox_catalog_holds` directly from `erp/failure_shield/held_known_skus.json` (all 26 SKUs: `MP-CAB-6B-PN20`, `MP-CAB-8S-PN20`, `MPI-C6-10FT/20FT/30FT`, `MPI-MB-J-6`, `MPI-TK-1220`, `MPI-MG100-5M-6`, `MPI-MG200-10M-6/18`, `MPI-RD-1500/3000/5000/7500/10000-6`, `MPI-RD-5000-3`, `MPI-T401-3M/5M/10M-6`, `MPI-T402-3M/5M/10M-6/18`, `MPI-T402-5M-12/18`, `MPI-T403-5M/10M-6/18-J`, `MPI-T412-5M/10M-6/18-420`) **plus** the pattern guard from `test_pricing_and_held.py` (`MPI-T*`, `MPI-RD-*`, `MPI-C6-*`, `MPI-MG*`, `MPI-MB-*`, `MPI-TK-*`, `MP-CAB-*`).
   - Enforced at **three** gates: (a) import sets `is_held = true, eligible_for_auto_quote = false`, (b) `POST /api/sandbox/quotes` checks `sandbox_catalog_holds` at quote issuance, and (c) `POST /api/sandbox/quotes/:id/checkout` re-checks `sandbox_catalog_holds` before creating or reusing any Checkout Session.
   - Explicitly exclude `MP-CAB-6B-PN20` and `MP-CAB-8S-PN20`, which were inadvertently included in the old `catalog-site/build_hcc_sandbox.py` prototype.

---

### D. Stripe Test-Mode Checkout, Post-Quote Hold Checks & Payment-State Semantics

1. **Checkout pre-flight checks (`POST /api/sandbox/quotes/:id/checkout`):**
   - Although the 30-day quote pins its offered price and `catalogSnapshotId`, `POST /api/sandbox/quotes/:id/checkout` **must** verify all of the following before creating or reusing a Stripe test-mode Checkout Session:
     1. Quote exists, `mode === "sandbox"`, `status` is eligible for payment (`quoted` or `payment_failed` retry), and `now <= expiresAt` (if expired → `410 Gone`, `code: "quote_expired"`).
     2. **Live hold-list re-check:** Re-query current `sandbox_catalog_holds` (and the invented-SKU pattern guard) for every line item. If any SKU became held **after** quote issuance, block checkout with `409 Conflict` (`code: "sku_currently_held"`), do **not** create or reuse a Stripe Checkout Session, preserve all existing quote/RFQ details (SKU, qty, ship-to, notes, attachments), and return a one-click **Submit for team review** escalation link to `/api/public/rfq/draft`.
     3. Internal floor invariant still holds (`unitPriceCents >= floorPriceCents` in server audit record).
   - Creates (or safely reuses an open unpaid) Stripe **test-mode** Checkout Session using a deterministic Stripe idempotency key (`sbx-checkout:<quoteId>:<attempt>:v1`). Card data never touches HCC servers; no card surcharge (MA M.G.L. c.140D §28A(a)(2)). Tax and freight remain `$0.00 / Pending` in Phase 1 test checkout with metadata `sandbox_demo: "true"`, `quote_id`, `tax_status: "pending"`, `freight_status: "pending"`.

2. **Separating “Checkout completed” from “Payment confirmed” (verified against official Stripe docs):**
   Per Stripe’s official Checkout fulfillment guidance ([Fulfill orders](https://docs.stripe.com/checkout/fulfillment), [ACH Direct Debit webhooks](https://docs.stripe.com/billing/subscriptions/ach-debit)), `checkout.session.completed` indicates that the customer submitted Checkout — **not necessarily that funds have settled** (delayed-notification payment methods such as ACH Direct Debit complete Checkout with `session.payment_status === "unpaid"` while processing). Phase 1 therefore separates checkout completion from confirmed payment across `sandbox_checkout_sessions`, `sandbox_stripe_events (event_id TEXT PRIMARY KEY)`, and `sandbox_orders (quote_id TEXT UNIQUE)`:

   | Signed Test-Mode Webhook Event | Stripe `session.payment_status` | Quote / Payment State Transition | `sandbox_orders` Count | Local Mock PO Count | External Send Count |
   |---|---|---|---:|---:|---:|
   | `checkout.session.completed` | `"unpaid"` *(delayed method, e.g. ACH processing)* | `quoted` → **`checkout_completed_unpaid`** (tracked on `sandbox_checkout_sessions`; buyer sees *“Checkout submitted — payment pending confirmation”*) | **0** *(not paid)* | **0** *(not generated)* | **0** |
   | `checkout.session.completed` | `"paid"` *(instant test card)* | `quoted` → **`paid_sandbox`** via idempotent `fulfillSandboxCheckout()` | **1** *(created once)* | **1** *(local JSON only)* | **0** |
   | `checkout.session.async_payment_succeeded` | `"paid"` *(delayed payment confirmed)* | `checkout_completed_unpaid` → **`paid_sandbox`** via idempotent `fulfillSandboxCheckout()` | **1** *(created once)* | **1** *(local JSON only)* | **0** |
   | `checkout.session.async_payment_failed` | `"unpaid"` *(delayed payment failed)* | `checkout_completed_unpaid` → **`payment_failed`** (buyer sees failure notice and can start a new payment attempt if quote is unexpired and still unheld) | **0** | **0** | **0** |
   | `checkout.session.expired` | `"unpaid"` *(session timed out)* | Session marked `expired`; quote stays `quoted` (if unexpired) | **0** | **0** | **0** |
   | **Duplicate / replayed delivery** of any processed `event.id` or duplicate fulfillment call for the same `checkout_session_id` / `quote_id` | Any | Atomic `INSERT INTO sandbox_stripe_events ... ON CONFLICT DO NOTHING` + `UNIQUE (quote_id)` on `sandbox_orders` → HTTP `200 OK` (`{ "duplicate": true }`), **no state change** | Unchanged (`0` or `1`) | Unchanged (`0` or `1`) | **0** |

   - **Webhook verification & live-mode rejection:** `POST /api/sandbox/stripe/webhook` verifies `Stripe-Signature` against `STRIPE_TEST_WEBHOOK_SECRET` (invalid/missing signature → `400`), rejects any event with `livemode === true` (`403`), and confirms `session.payment_status === "paid"` (never fulfilling when `payment_status === "unpaid"`; `no_payment_required` is disallowed for positive-value quotes).
   - **Mock PO storage:** When payment is confirmed (`paid_sandbox`), exactly one local mock PO JSON preview is stored in the sandbox database (`sandbox_mock_pos`, `UNIQUE (order_id)`). No vendor email is ever sent.

---

### E. Internal Sandbox Access Boundary & Scoped Stripe Webhook Routing *(Proposed)*

Phase 1 must remain strictly **internal to approved OSS reviewers** (never publicly exposing staged MPI catalog rows or quote endpoints before Phase 2 supplier rights) **while still allowing reviewers to test the real unauthenticated guest RFQ journey**.

1. **Two separate access layers (outer OSS perimeter vs. inner HCC app auth):**
   - **Outer layer — OSS Reviewer Perimeter Gate:** Covers the **entire hosted sandbox** — custom sandbox hostname, direct Vercel deployment URLs (`*.vercel.app`), all UI pages (`/`, `/request-quote`, `/my-requests`, `/owner`), and all buyer-facing API routes (`/api/public/rfq/*`, `/api/sandbox/quotes*`, `/api/sandbox/mcp`). Recommended implementation: **Vercel Deployment Protection (Vercel Authentication)** restricted to approved OSS team members (or an equivalent edge middleware perimeter gate requiring an approved OSS reviewer token/cookie). Any outside visitor with the direct URL is blocked at the outer perimeter (`401`/`403` or platform auth wall) before any catalog or quote handler runs.
   - **Inner layer — Quote Desk Better Auth (unchanged guest-first design):** Completely independent from the outer perimeter gate. Once admitted through the outer OSS gate, a reviewer remains **signed out of the HCC Quote Desk app** (no Better Auth session cookie) and exercises the entire guest-first RFQ workflow on `/` without creating an HCC account. When the future public customer site launches (Phase 3+, after supplier rights and Dennis’s go-ahead), the outer OSS perimeter gate is removed and the app’s real guest-first behavior works identically with zero application-logic changes.
2. **Narrowly scoped path for signed Stripe test webhooks (`POST /api/sandbox/stripe/webhook`):**
   - Stripe’s webhook delivery servers do not hold an OSS reviewer browser session. Rather than weakening protection on the site, catalog, or quote APIs, **only the single route `POST /api/sandbox/stripe/webhook`** is reachable by Stripe:
     - *If using Vercel Deployment Protection:* configure the **test-mode** Stripe webhook endpoint with a dedicated non-committed `x-vercel-protection-bypass` header (or path-scoped protection exception restricted solely to `POST /api/sandbox/stripe/webhook`), or use `stripe listen --forward-to` during local development.
     - *If using an edge middleware outer gate:* exempt **only** `POST /api/sandbox/stripe/webhook` from the OSS reviewer cookie check.
   - **Fail-closed security on the webhook route:** The route accepts `POST` only, requires a valid `Stripe-Signature` verified against `STRIPE_TEST_WEBHOOK_SECRET`, rejects `livemode: true`, writes only to sandbox checkout/event tables, and never serves catalog, quote, or customer data. All catalog, quote, and RFQ routes remain behind the outer OSS gate.

---

### F. Sandbox Isolation Controls (Preventing Live Charges, Emails, Production Writes & QB Postings)

| Risk Surface | Sandbox Prevention Mechanism *(Proposed Phase 1 unless noted)* | Accounts for Existing Quote Desk Config? |
|---|---|---|
| **Public access to staged MPI catalog** | Outer OSS reviewer perimeter gate (§4E) blocks outside visitors on all sandbox URLs, direct deployment URLs, UI routes, and buyer-facing catalog/quote/RFQ APIs. Only `POST /api/sandbox/stripe/webhook` accepts signed Stripe test-mode events. | New for Phase 1; preserves Quote Desk’s inner guest-first flow cleanly. |
| **Real card / ACH charges** | Startup assertion rejects any `STRIPE_SECRET_KEY` not starting with `sk_test_` or `NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY` not starting with `pk_test_`. Fail-closed (`503`) if live keys are ever detected when `SANDBOX_MODE=1`; webhook rejects `livemode: true`. | New for Phase 1; Stripe is not yet installed on `demo1`. |
| **Vendor & external customer emails** | 1. Phase 1 has **no** vendor PO email dispatch code (mock POs render only as stored local JSON previews).<br>2. **Existing Quote Desk transactional email (`lib/email.ts`, commit `1638bf8`):** Currently supports `EMAIL_TEST_MAILBOX_DIR` (local JSON sink), SendGrid SMTP (`SMTP_HOST=smtp.sendgrid.net` / `SENDGRID_API_KEY`), and Resend (`RESEND_API_KEY`). Because `.env.example` sets `SMTP_HOST=smtp.sendgrid.net` and hosted Vercel skips the automatic local mailbox fallback when `VERCEL=1`, Phase 1 adds a mandatory `SANDBOX_EMAIL_MODE=sink` (or explicit `SANDBOX_EMAIL_ALLOWLIST` for Brian/Jordan OSS test addresses only) inside `lib/email.ts` that **hard-blocks** SMTP/SendGrid/Resend sends to any non-allowlisted address.<br>3. **Existing Outlook integration (`lib/outlook.ts`):** Requests only `Mail.ReadWrite` (draft-only, no `Mail.Send`); keep `MS_CLIENT_ID`/`MS_CLIENT_SECRET` unset in sandbox so `/owner` produces a local workspace draft preview (`lib/outlook.ts:196–203`) with zero outbound mail. | **Yes** — explicitly closes the `lib/email.ts` SendGrid/Resend hosted-send gap and keeps `lib/outlook.ts` disconnected in local draft-preview mode. |
| **Production writes (`hcc_catalog_items` & live DB)** | Dedicated Neon sandbox branch (`DATABASE_URL`) or isolated local SQLite file (`QUOTE_DATA_DIR`). Zero network or filesystem access to `/workspace/hcc-erp/hcc_erp.sqlite3` or production Quote Desk DB. | **Yes** — uses Quote Desk’s existing `DATABASE_URL` / `QUOTE_DATA_DIR` isolation pattern. |
| **QuickBooks postings** | Zero QBO OAuth tokens, zero Right Networks access, zero QBO API calls. Optional IIF/CSV export button generates a downloadable preview file labeled `SANDBOX-DO-NOT-IMPORT`. | **Yes** — aligns with `docs/00_PURPOSE_CHARTER.md` rule #4 & `qb_dry_run.py`. |
| **DNS, phone & Dennis’s PC** | No GoDaddy DNS changes (`hccsystems.com` stays on placeholder; `heatersandcontrols.com` untouched), no Twilio number or SMS/voice calls, no recording, and nothing installed on Dennis’s computer. | **Yes** — aligns with `START-HERE.md` hard rules. |

---

## 5. Phase 1 Acceptance Table

*Every row below is clearly labeled as either a **Proposed Phase 1 test** (to be built after Brian clears Q1 and Dennis is tentatively open) or an **Existing test (code-verified on `demo1` `1638bf8`, not executed in this planning turn)**.*

| ID & Type | Scenario | Action | Expected Result | Evidence Brian Can Inspect |
|---|---|---|---|---|
| **AT-1**<br>*(Proposed Phase 1 test)* | **Journey A: Known MPI automatic quote & floor privacy** | Submit *“Please quote two PT4625-5M-6/18-MPI transmitters, shipping to 01453.”* via UI and `POST /api/sandbox/quotes`; inspect serialized JSON, buyer quote card, chat card, and `422` below-floor buyer error; also attempt an owner override to `$695.00`. | Buyer receives `$739.50` ea / `$1,479.00` subtotal, opaque `pricingRuleVersion: "mpi-list-v1"`, tax & freight `Pending`, quote ID, 30-day expiry. Serialized buyer JSON, chat, error payload, and DOM contain **zero** floor (`696`/`69600`), cost (`435`/`43500`), margin, discount cap (`0.80`/`20%`), or formula text (`sell=`, `floor=`). Internal server audit record holds `$696.00` floor and `$435.00` modeled cost; below-floor `$695.00` override is rejected (`422`). | Playwright test log, captured buyer JSON & `422` JSON responses, DOM/chat assertion output, screenshot of buyer quote card, internal server audit row. |
| **AT-2**<br>*(Existing tests + Proposed Phase 1 demo fixture & E2E test)* | **Journey B: Worn Watlow nameplate (reproducible guest → owner flow)** | Seed planned non-sample demo fixture (`DEMO-ORD-2025-1086`, `Northline Molding Demo`, `G6A92-L12`, `$180.00`, `sample: false`). Submit exact Watlow molding-press prompt + photo as guest (and test `I’m not sure` + signed-in `previous_quote_request`); choose `6-inch` → review in `/owner`. | Qty `2` & uncertain `240 V` preserved; guest sees no historical orders/prices; buyer sees `G4A87-L12` (4 in) & `G6A92-L12` (6 in) and `Was it the 4-inch or the 6-inch heater?` + `I’m not sure`; owner sees matched `DEMO-ORD-2025-1086` (`$180.00` reference only); new price stays blank until current cost is confirmed; ends with **local draft preview** (0 emails sent). | Existing specs (`tests/customer-rfq.spec.ts`, `tests/watlow.spec.ts`, `tests/handoff-fixes.spec.ts`) + proposed Phase 1 E2E test output & local draft preview screenshot. |
| **AT-3**<br>*(Proposed Phase 1 fix & test — bug confirmed on `demo1`)* | **Repeat-request regression (4 in → 6 in correction)** | Signed-in customer submits a 4-inch (`G4A87-L12`) Watlow request; owner records customer correction to 6-inch and confirms `G6A92-L12`; customer clicks **Start new request** from `/my-requests`. | New draft suggests `G6A92-L12` (6 in) and does **not** silently restore `G4A87-L12` or `4 in` length; uncertain voltage remains uncertain; original request remains intact. | Failing-before / passing-after Playwright regression test (`tests/auth-and-accounts.spec.ts` extension) + diff in `lib/customer-history.ts`. |
| **AT-4**<br>*(Proposed Phase 1 test)* | **Expired MPI quote** | Issue quote for `PT4625-5M-6/18-MPI`, advance test clock past `expiresAt` (> 30 days), and invoke `POST /api/sandbox/quotes/:id/checkout`. | Server returns `410 Gone` (`quote_expired`), creates zero Stripe Checkout Sessions, and prompts buyer to generate a fresh quote. | Automated API/Playwright test output + DB check showing 0 checkout sessions for expired quote. |
| **AT-5**<br>*(Proposed Phase 1 test)* | **Held MPI part at quote time (all 26 holds)** | Request quote for held SKUs (`MPI-T402-5M-6/18` and `MP-CAB-6B-PN20`) with notes and attachment; run hold-list sweep across all 26 SKUs in `held_known_skus.json`. | All 26 held SKUs are blocked from auto-quoting; buyer gets clear verification next step; notes & attachment carry cleanly into `/owner` queue. | Automated 26-SKU hold sweep test output + owner queue record showing preserved notes/attachment. |
| **AT-6**<br>*(Proposed Phase 1 test)* | **Stripe test-mode async payment, failure & duplicate webhook delivery** | Execute 4 test-mode webhook steps (all `livemode: false`, signed with `STRIPE_TEST_WEBHOOK_SECRET`):<br>1. Deliver `checkout.session.completed` with `payment_status = "unpaid"` (Quote 1).<br>2. Deliver `checkout.session.async_payment_failed` (Quote 2, previously `checkout_completed_unpaid`).<br>3. Deliver `checkout.session.async_payment_succeeded` (`payment_status = "paid"`) for Quote 1.<br>4. Replay the exact same `checkout.session.async_payment_succeeded` event ID (and replay Step 1’s event ID) for Quote 1. | Exact state counts at each step:<br>1. Quote 1: `orders = 0`, `payment_state = checkout_completed_unpaid`, `mock_po = 0`, `external_sends = 0`.<br>2. Quote 2: `orders = 0`, `payment_state = payment_failed`, `mock_po = 0`, `external_sends = 0` (retryable if unexpired/unheld).<br>3. Quote 1: `orders = 1`, `payment_state = paid_sandbox`, `mock_po = 1` (local JSON), `external_sends = 0`.<br>4. Quote 1: HTTP `200 OK` (`duplicate: true`), `orders = 1`, `payment_state = paid_sandbox`, `mock_po = 1`, `external_sends = 0`. | Webhook integration test log, DB row-count assertions (`sandbox_stripe_events`, `sandbox_orders`, `sandbox_mock_pos`), email-sink count (= 0), Stripe test-mode event IDs. |
| **AT-7**<br>*(Existing test `tests/auth-and-accounts.spec.ts` Test 4 + Proposed sandbox extension)* | **Same-company customer history privacy** | Two verified customers at `"Northline Molding"` (Alice and Bob) each submit RFQs and sandbox quotes; test `/my-requests`, direct `/my-requests/:id`, API routes, `lookup_customer_requests`, and shared-device sign-out/switch. | Alice and Bob each see **only** their own requests/quotes; cross-user direct URL/API returns `404`; AI tool context never leaks the other user’s items or owner cost/markup; sign-out clears chat state. | Playwright test run (`tests/auth-and-accounts.spec.ts` Test 4 + sandbox quote privacy assertion) & fixture payload audit. |
| **AT-8**<br>*(Proposed Phase 1 test)* | **Sandbox isolation, live-key fail-closed & email sink** | Attempt boot with `sk_live_dummy`; deliver a webhook payload with `livemode: true`; trigger customer signup verification & sandbox checkout with `SANDBOX_EMAIL_MODE=sink`. | Boot fails closed on `sk_live_`; `livemode: true` webhook rejected (`403`); verification email lands in local sink only (0 SMTP/SendGrid/Resend calls); 0 vendor emails; `hcc_catalog_items` untouched. | Automated guard test output + `EMAIL_TEST_MAILBOX_DIR` JSON inspection + secret scan output. |
| **AT-9**<br>*(Proposed Phase 1 test)* | **Outer sandbox gate blocks outside visitors** | From an unauthenticated external client without OSS reviewer credentials, request the sandbox homepage, direct deployment URL, catalog search, and `POST /api/sandbox/quotes`. | Outer access gate blocks every UI, catalog, and quote route (`401`/`403` or auth wall); zero catalog SKUs or quote responses returned; signed webhook route remains the sole narrowly scoped Stripe ingress and rejects unsigned requests (`400`). | HTTP/Playwright test log from an unauthenticated context against the protected sandbox deployment URL. |
| **AT-10**<br>*(Proposed Phase 1 test)* | **Admitted reviewer runs full guest RFQ without HCC account** | Pass the outer OSS reviewer access gate while remaining signed **out** of Quote Desk (no Better Auth session); complete and submit a guest Watlow RFQ on `/`. | Guest RFQ completes and returns a receipt reference (`Q-xxxx`) with zero HCC account creation; `lookup_customer_requests` is not registered; owner sees the submitted RFQ in `/owner`. | Playwright test log confirming outer gate passed, zero Better Auth session cookie, receipt rendered, and 1 owner RFQ created. |
| **AT-11**<br>*(Proposed Phase 1 test)* | **Post-quote hold blocks checkout** | Issue a valid 30-day sandbox quote for `PT4625-5M-6/18-MPI`, then add `PT4625-5M-6/18-MPI` to `sandbox_catalog_holds` before checkout; invoke `POST /api/sandbox/quotes/:id/checkout`. | Checkout returns `409 Conflict` (`sku_currently_held`), creates **0** Stripe Checkout Sessions, preserves SKU/qty/ship-to/notes/attachments, and offers a one-click escalation into `/owner` review. | Automated API/Playwright test output + Stripe test-mode session count (= 0) + owner queue record showing preserved RFQ details. |

---

## 6. Review Gate Status & Single Decision for Brian

- **Independent review (`ops/gate/GATE.md`):** Prior independent review on GitHub `6208c8e` and GitLab `9adb8d40` identified five documentation fixes, all addressed in this revision. **Independent re-review verdict on this revised draft is PENDING** (self-review does not count).
- **Failure Shield (`erp/failure_shield/run_all.py`):** **Not run** in this planning turn because `/workspace/hcc-erp/hcc_erp.sqlite3` is held back from GitLab (`erp/schema/SCHEMA.md`). No live ERP file was touched.
- **Labeled assumptions:**
  - `ASSUMED:` Phase 1 internal sandbox runs on existing Vercel/Neon or local dev infrastructure at `$0` new spend.
  - `ASSUMED:` Historical `$870.00` list price for `PT4625-5M-6/18-MPI` is used strictly as internal sandbox demonstration data until MPI provides written catalog rights and a current distributor price sheet in Phase 2.
  - `ASSUMED:` Extending Quote Desk with a shared catalog/pricing module deployed as a separate sandbox site behind an outer OSS reviewer access gate satisfies Dennis’s “separate from my PC” boundary while keeping staged MPI data internal and preserving guest-first RFQ testing.

### `FINAL-APPROVAL: people` — One Decision for Brian

> **Do you want to take the separate catalog-site proposal to Dennis and, if he is tentatively open to it, proceed with the internal Phase 1 sandbox?**
