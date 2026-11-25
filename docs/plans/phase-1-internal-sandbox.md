# HCC Phase 1 Internal Sandbox Plan

**Prepared for:** Brian Frerichs (Overture System Solutions)  
**Date:** November 25, 2026 (ET)  
**Status:** Planning only — Draft PR on `gadsdencode/heater-quote-desk` (`demo1` → `main`)  
**Scope guardrail:** No application code changes, no deployments, no supplier outreach, no purchases, no live charges, no QuickBooks writes, and nothing installed on Dennis Frerichs’s computer.  
**Tag:** `FINAL-APPROVAL: people` (gate review receipt: **PENDING** — independent second-AI review required per `ops/gate/GATE.md` before formal gate pass; self-review is not counted).

---

## 1. Two Buyer Journeys — Side by Side

These two journeys define the Phase 1 internal sandbox. Journey A proves automated self-serve quoting for an eligible, part-numbered MPI item using server-enforced pricing rules. Journey B proves assisted identification and owner review for an ambiguous repeat request using Quote Desk’s existing workflow.

| Dimension | Journey A — Known MPI Part (Automatic Sandbox Quote) | Journey B — Worn Watlow Nameplate (Assisted Identification) |
|---|---|---|
| **Buyer’s exact words** | *“Please quote two PT4625-5M-6/18-MPI transmitters, shipping to 01453.”* | *“Can you quote me two more of the Watlow cartridge heaters we bought for our molding press last year? I think they were 240V. The part number’s worn off, but I attached a photo.”* |
| **What the app does** | 1. AI extracts intent (`sku = PT4625-5M-6/18-MPI`, `qty = 2`, `shipToZip = 01453`).<br>2. Deterministic server-side code looks up `PT4625-5M-6/18-MPI` in the new sandbox catalog store, confirms it is **not** in the 26-SKU hold list (`held_known_skus.json`), and validates its historical list price (`$870.00`, `price_verified = 1`).<br>3. Server computes `list × 0.85 = $739.50` each (`$1,479.00` subtotal), verifies `sell ≥ floor ($696.00)`, records internal modeled cost (`$435.00`) in the server audit log only, and issues a 30-day sandbox quote ID. | 1. Guest submits immediately on `/` (no sign-in required); a signed-in verified customer also gets read-only lookup of **only their own** prior quote requests (distinguished from verified purchases).<br>2. App preserves `qty = 2`, `manufacturer = Watlow`, `machine = Molding press`, `partNumberUnknown = true`, `voltage = 240 V (customer_uncertain)`, and attached photo.<br>3. App surfaces the two Watlow catalog candidates (`G4A87-L12` 4 in; `G6A92-L12` 6 in; both `0.375 in` dia., 240 V, 250 W) and asks one distinguishing question.<br>4. Submission hands structured evidence + attachment to `/owner` with part confirmation and current price left blank. |
| **What the buyer sees** | An instant **Sandbox Demo Quote** showing part `PT4625-5M-6/18-MPI`, Qty `2`, Unit Price `$739.50`, Subtotal `$1,479.00`, Ship-to `01453`, Tax `Pending`, Freight `Pending`, Quote ID, 30-day expiry, and a test-mode Stripe Checkout button. Historical demo disclaimer shown. **Cost (`$435.00`) and floor (`$696.00`) are never shown.** | Side-by-side cards for `G4A87-L12` (4 in) and `G6A92-L12` (6 in) with Watlow catalog links (pp. 37–38) and the exact prompt: **“Was it the 4-inch or the 6-inch heater?”** with buttons **`4-inch`**, **`6-inch`**, and **`I’m not sure`**. After submitting, a receipt reference (`Q-xxxx`) listing confirmed details, uncertain clues, unresolved items, and an optional account-save offer. No invented price. |
| **When Dennis gets involved** | **Not involved** for a routine eligible MPI quote and test checkout. Dennis is involved **only** if the buyer asks for a held SKU, requests below-floor pricing, has an unpriced/custom item, or hits an order exception (e.g., RMA or AR hold in later phases). | **Always involved before quoting:** Dennis (in `/owner`) inspects the buyer’s `6-inch` choice (or `I’m not sure` / photo), verifies source evidence (`NLM-1086` / Watlow p. 38), confirms `G6A92-L12`, enters current supplier cost (treating prior `$180.00` strictly as reference), approves the new price, and sends the Outlook draft. |

---

### Journey A Walkthrough — Known MPI Part (`PT4625-5M-6/18-MPI`)

#### 1. Catalog trace & hold-list verification
- **Staged catalog evidence:** `erp/staging/OVERNIGHT_REPORT_20261101.md` (GitLab commit `7bcd70cc`) records `PT4625-5M-6/18-MPI` as an exact match between `hcc_catalog_items` and `hcc_catalog_staging` (3,976 MPI rows historically captured from `mpimorheat.store/wp-json/wc/store/v1/products`) with a historical list price of **`$870.00`**.
- **Sandbox prototype entry:** `catalog-site/build_hcc_sandbox.py` (lines 687–693) likewise documents `PT4625-5M-6/18-MPI` (*“MPI Melt Pressure Transmitter — 0–5,000 PSI (0–5 VDC Output)”*, Dynisco `PT4625-5M-6/18` drop-in replacement) at `listPrice: 870.00`.
- **Hold-list check:** Checked against all 26 entries in `erp/failure_shield/held_known_skus.json`. **`PT4625-5M-6/18-MPI` is NOT held.** (All 26 holds are HCC-invented or price-mismatched `MPI-T*`, `MPI-RD-*`, `MPI-C6-*`, `MPI-MG*`, `MPI-MB-*`, `MPI-TK-*`, and `MP-CAB-*` SKUs.)
- **Data provenance notice:** The underlying SQLite database (`/workspace/hcc-erp/hcc_erp.sqlite3`) and CSV (`/workspace/hcc-erp/staging/catalog_staging_20261101.csv`) are intentionally held back from GitLab (`erp/schema/SCHEMA.md`). The `$870.00` list price is therefore verified from the November staging report and sandbox builder and is treated strictly as **historical demonstration data**. Current inventory, lead time, and MPI written catalog/image/reseller permission require their own evidence in Phase 2 (`design/VENDOR_ORDERING_PATHS_PUBLIC_RESEARCH_20261120.md`).

#### 2. Explicit pricing arithmetic (Dennis’s Oct 26, 2026 MPI/ITC rule)
Source rule: `START-HERE.md` §3, `design/AI_FIRST_RESELL_SITE_DESIGN_20261119.md` §2, and `erp/staging/build_staging.py:42`.

| Line | Formula | Per Unit | Two Units (Qty 2) | Visibility |
|---|---|---:|---:|---|
| Historical list price (demo data) | Staged `list_price_usd` | `$870.00` | `$1,740.00` | Reference / internal |
| **Standard MPI sell price (15% off list)** | `$870.00 × 0.85` | **`$739.50`** | **`$1,479.00`** | **Buyer-facing** |
| **Internal floor (20% max discount)** | `$870.00 × 0.80` | `$696.00` | `$1,392.00` | **Internal only (never shown to buyer)** |
| **Internal modeled cost (50% of list)** | `$870.00 × 0.50` | `$435.00` | `$870.00` | **Internal only (never shown to buyer)** |
| Modeled gross profit before Stripe/freight | `$739.50 − $435.00` | `$304.50` (`41.2%` of sell) | `$609.00` | Internal only |
| Modeled net after Stripe card fee (`2.9% + $0.30`) | `$1,479.00 − $870.00 − $43.19` | `~$282.91` (`~38.3%` of sell) | `~$565.81` | Internal only (CFO note) |

#### 3. Buyer-facing sandbox quote preview

> **SANDBOX DEMONSTRATION QUOTE — NOT A LIVE OFFER**  
> **Quote ID:** `SBX-Q-20261125-0001` · **Issued:** `2026-11-25` · **Valid Until:** `2026-12-25` (30-day expiry)  
> **Ship-To:** `01453` (Leominster, MA, US)
>
> | Part Number | Description | Qty | Unit Price | Extended |
> |---|---|---:|---:|---:|
> | `PT4625-5M-6/18-MPI` | MPI Melt Pressure Transmitter, 0–5,000 PSI (0–5 VDC, 6" rigid + 18" flex, 1/2"-20 UNF) | 2 | `$739.50` | `$1,479.00` |
>
> - **Subtotal (before tax & freight):** **`$1,479.00`**
> - **Tax estimate:** **Pending** *(MA 6.25% applies to MA ship-tos unless a valid ST-4 or ST-12 certificate is on file; freight taxability pending CPA confirmation — not charged in Phase 1 sandbox)*
> - **Freight estimate:** **Pending** *(drop-ship carrier rates and Toronto cross-border brokerage/duties require supplier terms in Phase 2)*
> - **Inventory & lead time:** **Pending verification** *(historical list price demonstration data; current stock, ship date, and MPI commercial rights unverified)*
> - **Next action (sandbox):** `Proceed to Stripe Test-Mode Checkout` *(test card only; no real charge; no vendor PO sent)*

#### 4. Why this case prices automatically — and how the floor is protected
- **Strict AI / server boundary:** The AI assistant (CopilotKit or a future buyer MCP agent) only parses buyer intent (`PT4625-5M-6/18-MPI`, qty `2`, ZIP `01453`) and explains the quote returned by the server. The AI never computes money, never reads cost/floor fields, and cannot waive holds.
- **Deterministic server calculation:** Server code verifies exact SKU match, `held = false`, `price_verified = 1`, and `list_price_usd > 0` from the active sandbox catalog snapshot, computes integer cents (`Math.round(87000 * 0.85) = 73950`), and enforces `unitPriceCents >= floorPriceCents` (`69600`).
- **Protection against Quote Desk’s existing markup workflow:** On `demo1`, Quote Desk’s owner pricing panel (`lib/store.ts:80–85`, `lib/domain.ts:179–180`, `app/api/desk/route.ts:342–354`, `components/workspace.tsx:1369–1461`) applies an owner-adjustable `STANDARD_MARKUP_PERCENT` (default `25%`, editable `0–1000%`) over manual `costCents` and lets the owner override `priceCents` to any positive cent value. For any MPI catalog-backed quote, server-side pricing validation **must enforce a hard floor check (`priceCents >= floorPriceCents`)** so neither the default 25% markup (which on `$435` cost would suggest `$543.75` — `$152.25` **below** the `$696.00` floor!) nor a manual owner override can ever emit a below-floor MPI price.

---

### Journey B Walkthrough — Worn Watlow Nameplate (Verified on `demo1` `1638bf8`)

1. **Intake & clue preservation (`components/customer-copilot.tsx:165–237`, `lib/customer-rfq.ts:504–585`):**
   - A guest visits `/` (or `/request-quote`) and submits immediately with no sign-in required.
   - First-message extraction and `update_request_draft` preserve `quantity = 2`, `manufacturer = "Watlow"`, `machine = "Molding press"`, `partNumberUnknown = true`, `earlierOrderRef = "Previous order referenced by customer"`, `voltage = { value: "240 V", provenance: "customer_uncertain" }`, and the uploaded photo (`heater-photo.png`).
2. **Guest vs. signed-in history & request-vs-purchase honesty (`app/api/public/rfq/copilot/[[...slug]]/route.ts:368–381`, `lib/customer-history.ts:59, 360, 487`):**
   - **Guest:** `lookup_customer_requests` is **not registered**. The assistant never claims to look up past orders and states that HCC will check prior records after submission.
   - **Signed-in verified customer (`role === "customer"`, `emailVerified === true`):** Server registers `lookup_customer_requests` scoped strictly to `customer_rfq_links.user_id = verifiedCustomer.id`. Results carry `recordKind: "previous_quote_request"` and UI label `Prior requests (not purchase history)` — distinguishing a prior quote request from a verified completed purchase. Another employee at the same company cannot see this customer’s requests.
3. **Catalog candidates & exact buyer question (`data/watlow.json`, `lib/customer-rfq.ts:1677–1680`, `components/customer-copilot.tsx:639–676`):**
   - `lookup_public_catalog` returns the two pilot Watlow FIREROD candidates:
     - **`G4A87-L12`** — `4 in long · 240 V · 250 W · 0.375 in dia.` (Watlow catalog p. 37)
     - **`G6A92-L12`** — `6 in long · 240 V · 250 W · 0.375 in dia.` (Watlow catalog p. 38)
   - The buyer sees the exact prompt: **`Was it the 4-inch or the 6-inch heater?`** with three buttons: **`4-inch`**, **`6-inch`**, and **`I’m not sure`**.
   - Choosing **`I’m not sure`** records `lengthValue.provenance = "unknown"` and `customerSelection.kind = "withdrawal"`, allowing submission for owner follow-up without guessing.
4. **If the buyer chooses `6-inch` → owner review & blank new price (`components/workspace.tsx:1099–1461`, `lib/domain.ts:720–1088`):**
   - Selecting `6-inch` records `lengthValue = 6 in (customer_provided)` and `customerSelection = { kind: "explicit_choice", part: "G6A92-L12", wording: "Selected 6-inch heater (G6A92-L12)", source: "Watlow catalog · p. 38" }`.
   - Submitting creates an owner quote in `/owner` via `buildOwnerQuoteFromDraft` with `confirmed: null`, `costCents: null`, `priceCents: null`, `approved: null`.
   - In `/owner`, `confirmationDecision()` validates the buyer’s choice against source-backed `matchesFor()` (prior history `NLM-1086` + Watlow p. 38) and blocks confirmation if an unresolved OCR reading contradicts it. Dennis sees `"Customer selected G6A92-L12 · Selected 6-inch heater (G6A92-L12) · Watlow catalog · p. 38 · Unconfirmed until you click Confirm below"`, inspects the source links (`NLM-1086.pdf`, Watlow p. 38, photo), and clicks **`Confirm G6A92-L12`** (or confirms via CopilotKit’s `review_part` human-in-the-loop card).
   - Historical price **`$180.00`** (`NLM-1086`, `lastCents: 18000` in `lib/store.ts:122`) displays strictly as **`Last quoted price (reference) $180.00`**. The new price stays **blank** (`Awaiting cost`) until the owner enters current supplier unit cost, reviews/overrides the selling price, and clicks **`Approve quote`**. Outlook (`lib/outlook.ts:12`) requests only `Mail.ReadWrite` (draft-only, no `Mail.Send`).
5. **Known repeat-request regression — VERIFIED STILL PRESENT on `demo1` (`1638bf8`):**
   - **Code-verified bug in `lib/customer-history.ts:276–321` (`buildReorderDraftPatchForCustomer`):**
     1. Lines 300–305 evaluate `if (draft.partNumber.trim())` **before** `else if (detail.confirmedPartNumber)`. If the customer’s original draft carried `partNumber = "G4A87-L12"` (entered manually or accepted from OCR) and the owner later confirmed a correction to `G6A92-L12` (`6-inch`), clicking **Start new request** (`POST /api/customer/requests/[id]/reorder`) silently restores `G4A87-L12` instead of `G6A92-L12`.
     2. Line 312 unconditionally copies `if (draft.lengthValue) patch.lengthValue = { ...draft.lengthValue }` from the frozen original `customer_drafts` row. Even when `draft.partNumber` was empty (so line 305 sets `suggestedCatalogPart = "G6A92-L12"`), the new draft silently restores the superseded `4 in` length alongside `G6A92-L12`. (Similarly, `specsFromLinkedRequest` at `lib/customer-history.ts:98–148` still displays the frozen `draft.lengthValue`.)
     3. `tests/auth-and-accounts.spec.ts` Test 3 (`lines 723–738`) exercises **Start new request** only on an uncorrected draft and does not catch this regression.
   - **Phase 1 requirement:** Fix `buildReorderDraftPatchForCustomer` (and `specsFromLinkedRequest` display consistency) so an owner-confirmed correction from 4 in → 6 in supersedes the old part and length on reorder, and add an automated acceptance test (`AT-3` in §6).

---

## 2. Source Audit & Evidence Map (Verified vs. Documentation-Only)

### A. GitHub Quote Desk Repository Reviewed
- **Repository:** `gadsdencode/heater-quote-desk`
- **Branch & commit reviewed:** `demo1` at **`1638bf871e96829f8095df08fedb774b564960c3`** (`1638bf8`, 2026-11-25)
- **Comparison with `origin/main`:** `origin/main` is at `ddf1cfc` (PR #16 merging `dev` commit `1638bf8`). `git diff --stat demo1..origin/main` is empty — `demo1` and `origin/main` had identical file trees and no existing `docs/plans/` directory prior to this plan.

| Subsystem | Verified in Code (`1638bf8`) | Described in Docs / Not Executed in This Phase |
|---|---|---|
| **Customer intake & OCR** | `/`, `/request-quote`, `app/api/public/rfq/*`, `lib/customer-rfq.ts`, `components/customer-intake.tsx` — guest-first intake, attachments (JPG/PNG/WebP/PDF ≤ 8 MB, max 6), `tesseract.js` / `pdf-parse` local extraction, provenance tracking (`customer_provided`, `customer_confirmed`, `customer_uncertain`, `ocr_suggested`, `unknown`). | Full Playwright suite (`npm test`) was **not executed** in this planning-only turn; test assertions were verified by reading the spec files (`tests/*.spec.ts`). |
| **CopilotKit tools & persistence** | Owner runtime `/api/copilotkit` (`default`): server `search_quote_sources`; frontend `compare_parts`, `open_review`; HITL `review_part`. Customer runtime `/api/public/rfq/copilot` (`customer_rfq`): server `lookup_public_catalog`, `inspect_customer_uploads`, verified-customer-only `lookup_customer_requests`; frontend `update_request_draft`, `open_intake_control`. Durable `chat_threads` / `chat_runs` in `lib/chat-runner.ts` + `lib/store.ts`. | Live AI behavior against Mac mini ICDU (`tests/*-live-icdu.spec.ts`, gated by `QUOTE_LIVE_AI_TEST=1`) was not executed here; documented in `README.md`. |
| **Mac mini / ICDU model config** | `lib/model-server.ts` reads `QUOTE_LLM_BASE_URL`, `QUOTE_MODEL`, `QUOTE_LLM_API_KEY`; `modelLabel()` maps `https://icdu-api.uterpi.com/v1` to `"ICDU · Mac mini (<model>)"`. `.env.example` sets `QUOTE_LLM_INPUT=text` for text-only gateways. | Live connectivity/latency to `icdu-api.uterpi.com` is unverified in this planning turn. |
| **Auth, customer history & isolation** | Better Auth (`lib/auth.ts`, `lib/owner-auth.ts`, `lib/customer-session.ts`, `lib/customer-history.ts`): server-enforced `role: "customer"` (`input: false`), `/owner` & owner APIs require verified `owner`, `PUBLIC_INTAKE_ONLY=1` returns `403` on all owner APIs, `customer_rfq_links` strictly scoped to `user_id`, cross-device claim via `rfq_claim_tokens`. **Verified bug:** `buildReorderDraftPatchForCustomer` (`lib/customer-history.ts:299–315`) can restore superseded 4-inch part/length after owner correction. | Production Vercel + Neon Postgres deployment state is unverified from local repo alone. |
| **Owner confirmation & pricing** | `confirmationDecision()` (`lib/domain.ts:720–1088`), optimistic concurrency `rev` + per-quote lock (`app/api/desk/route.ts`), `STANDARD_MARKUP_PERCENT=25` (`lib/store.ts:80–85`), `unitSuggestion()` (`lib/domain.ts:179–180`), branded PDF (`lib/pdf.ts`), Outlook `Mail.ReadWrite` draft-only (`lib/outlook.ts:12`). | No MPI catalog store, no 20% discount floor guard, no quote expiry (`expiresAt`), and no Stripe integration exist yet. |
| **Transactional email** | `lib/email.ts` (commit `1638bf8`) supports local JSON sink (`EMAIL_TEST_MAILBOX_DIR` or `.quote-desk/mailbox` when `!VERCEL` and no provider env vars), SendGrid SMTP (`SMTP_HOST=smtp.sendgrid.net` / `SENDGRID_API_KEY`), Resend (`RESEND_API_KEY`), and `EMAIL_FORCE_FAILURE=1`. | Note: `.env.example` pre-populates `SMTP_HOST=smtp.sendgrid.net`; hosted sandbox (`VERCEL=1`) must explicitly trap/sink emails (see §4E). |

### B. OSS GitLab Repository Reviewed (`overture-system-solutions/internal/hcc-heat-control-co`)
- **Commit reviewed:** `main` at **`7bcd70cc51e64df0bf48a7231181a00634acb513`** (`7bcd70cc`, 2026-11-25 11:08 ET).
- **Unavailable underlying artifacts (explicitly noted):** `/workspace/hcc-erp/hcc_erp.sqlite3` (held back per `erp/schema/SCHEMA.md` because it contains customer, contact, transaction, and call data), `/workspace/hcc-erp/staging/catalog_staging_20261101.csv`, `/workspace/mpicat/*.json`, and `/workspace/best-way/reviews/...` are not stored in GitLab and were not directly inspected. Consequently, `python3 erp/failure_shield/run_all.py` was not executed against the private ERP SQLite file.

| Claim / Rule / Price | Supporting GitLab Source(s) | Status |
|---|---|---|
| Goal, hard rules, vendor order (MPI → ITC → Unitherm), reuse `hccsystems.com`, never touch `heatersandcontrols.com` or Dennis’s PC | `START-HERE.md`, `docs/STANDARD_PROCESS.md`, `docs/00_PURPOSE_CHARTER.md`, `design/HCC_RESELL_SITE_WEEKEND_BRIEF_20261120.md` | Verified in GitLab docs |
| MPI/ITC pricing rule: sell `list × 0.85`, floor `list × 0.80`, cost `list × 0.50`; no 15% rule assumed for Unitherm | `START-HERE.md` §3, `design/AI_FIRST_RESELL_SITE_DESIGN_20261119.md` §2, `erp/staging/build_staging.py:42`, `erp/failure_shield/tests/test_pricing_and_held.py` | Verified in docs & scripts |
| `PT4625-5M-6/18-MPI` historical list `$870.00`, not held | `erp/staging/OVERNIGHT_REPORT_20261101.md`, `catalog-site/build_hcc_sandbox.py:687–693`, `erp/failure_shield/held_known_skus.json` | Verified in report/code; raw DB/CSV held back; **demo data only** |
| 3,991 staged rows (3,976 MPI price-verified; 15 ITC/Tempco/Watlow reseller-only with NULL list); 48 frozen rows in `hcc_catalog_items` | `erp/staging/OVERNIGHT_REPORT_20261101.md`, `erp/schema/SCHEMA.md`, `erp/failure_shield/tests/test_catalog_guard.py` | Verified in report/schema/tests; live DB held back |
| All 26 held SKUs (14 public MPN+list proposed, 6 official MPI# no public list, 6 not found) | `erp/failure_shield/held_known_skus.json`, `erp/staging/HELD_SKU_CORRECTION_PROPOSAL_2026-11-15.md` | Verified in GitLab |
| Read-only supplier-feed diff workflow (`catalog_diff.py` writes only to scratch SQLite, opens live DB `mode=ro`) | `erp/staging/catalog_diff.py` | Verified in code |
| No public vendor API/EDI; MPI store ToS bans bots & commercial content reuse; UniTherm TURN bars "UniTherm" domains/keywords | `design/VENDOR_ORDERING_PATHS_PUBLIC_RESEARCH_20261120.md` | Verified in research memo; supplier terms still unconfirmed in writing |
| Existing `catalog-site/` prototype findings (client-side pricing, leaks held SKUs `MP-CAB-6B-PN20`/`MP-CAB-8S-PN20` in `build_hcc_sandbox.py`, and `hcc_ai_to_ai_engine.py` simulates auto-POs/QB writes and self-tests held SKUs `MPI-T402-5M-6/18`, `MPI-RD-5000-6`) | `catalog-site/build_hcc_sandbox.py`, `catalog-site/sandbox/hcc_ai_to_ai_engine.py`, `catalog-site/sandbox/.well-known/ai-plugin.json` | Verified in code — **do not reuse prototype code directly** |
| Independent review gate (`REVIEW:` receipt, `ASSUMED:` labeling, `FINAL-APPROVAL: <class>`, max 1 question) & results-back loop | `ops/gate/GATE.md`, `ops/gate/brian_gate.py`, `RESULTS-BACK.md`, `results/RESULTS_LOG.md`, `AGENTS.md` | Verified in GitLab |

---

## 3. Architecture Recommendation: Smallest Sandbox That Proves Both Journeys

### Option Comparison

| Criterion | Option 1 (Recommended): Extend Quote Desk with a Shared Catalog/Pricing Service Module | Option 2: Run a Separate Catalog Prototype Alongside Quote Desk |
|---|---|---|
| **How it looks to Dennis & buyers** | Hosted as a **separate** sandbox web app (later `hccsystems.com`), completely off Dennis’s PC and legacy brochure site. Buyers use one entry point for both instant MPI quotes and ambiguous/photo RFQs. | Two separate hosted apps (`catalog-site/` or a new storefront + Quote Desk), requiring cross-app redirects, duplicated branding, and a bridge API to hand off exceptions. |
| **Reuse of proven controls** | Reuses Better Auth, Neon Postgres/SQLite storage, guest-first + verified-account privacy isolation, OCR/photo intake, CopilotKit runtime, owner confirmation (`/owner`), and Playwright test harness already verified on `demo1`. | Must rebuild or wire cross-app auth, file uploads, OCR, and exception handoff from scratch. Existing `catalog-site/` prototype has client-side pricing, leaked held SKUs, and unsafe simulated auto-PO/QB writes. |
| **Engineering effort (Phase 1)** | Smallest build (~8–12 AI work days, matching `HCC_RESELL_SITE_WEEKEND_BRIEF_20261120.md`): add an isolated `lib/catalog-pricing.ts` + `sandbox_*` tables + `/api/sandbox/quotes` + Stripe test-mode checkout + reorder bug fix. | Higher effort and dual deployment/test surface; risk of subtle state drift between storefront cart and Quote Desk owner queue. |
| **Future separation & MCP readiness** | Clean internal HTTP contract (`POST /api/sandbox/quotes`, `POST /api/sandbox/mcp`) allows splitting the catalog/pricing service or fronting it with a dedicated `hccsystems.com` storefront later without rewriting pricing rules. | Separate from day one, but duplicates plumbing before supplier terms or Dennis’s go-ahead are even secured. |
| **Main tradeoff / risk** | Must enforce strict code separation so Quote Desk’s editable cost-plus markup (`STANDARD_MARKUP_PERCENT`) can never override the MPI `list × 0.80` floor, and sandbox catalog tables stay strictly isolated from live `hcc_catalog_items`. | Operational overhead for Brian (two deployments, two databases/bridges) and potential confusion for Dennis if exceptions arrive from multiple disconnected tools. |

### Recommendation (in Brian & Dennis terms)
**Recommend Option 1 — extend Quote Desk with a cleanly bounded, server-side catalog & pricing service module**, deployed on its own sandbox URL (and later `hccsystems.com` if approved).

- **Why Dennis will prefer it:** Nothing is installed on his Leominster shop PC, his QuickBooks stays untouched, routine MPI quotes run without bothering him, and every exception (worn Watlow photos, held SKUs, custom heaters) lands in **one** clean owner queue with the buyer’s exact words, photo, and source links already attached.
- **Why Brian will prefer it:** It is the smallest, safest Phase 1 proof — no wasted time rebuilding auth, photo OCR, or owner handoff across two apps, while still honoring the “separate AI-first catalog site” strategy (separate hosting/domain, separate catalog tables, separate pricing engine, zero impact on InMotion or Dennis’s PC).

**ASSUMED:** Hosting stays on Brian’s existing Vercel + Neon Postgres preview/sandbox setup at `$0` incremental spend for Phase 1 (`HCC_RESELL_SITE_WEEKEND_BRIEF_20261120.md`).  
**ASSUMED:** Phase 1 sandbox runs in internal demo mode only (no public DNS cutover on `hccsystems.com` and no supplier outreach).

---

## 4. Detailed Phase 1 Sandbox Design

### A. Routing Decision Table

Every buyer request is classified deterministically on the server before any price is returned. Whenever a request cannot be auto-priced, all captured buyer notes, structured specs/uncertainties, and uploaded attachments carry directly into the Quote Desk owner review queue (`/owner`) so the buyer never repeats themselves.

| # | Case / Trigger Condition | Auto-Price Allowed? | Buyer-Facing Result & Useful Next Action | Carried into Owner Review (`/owner`) | Dennis Involvement |
|---|---|---|---|---|---|
| 1 | **Exact eligible MPI SKU** (active in `sandbox_catalog_items`, `vendor = 'MPI Morheat'`, NOT in 26 holds, `price_verified = 1`, `list_price_usd > 0`, `qty >= 1`) | **Yes** (`list × 0.85`, verified `≥ list × 0.80`) | Instant sandbox quote with unit price, subtotal, tax/freight `Pending`, quote ID, 30-day expiry, and Stripe test-mode Checkout button. | Stored in `sandbox_quotes` audit log only; **not** added to Dennis’s exception queue. | None (routine) |
| 2 | **Held SKU** (matches any of the 26 SKUs in `held_known_skus.json` or invented MPI pattern `MPI-T*`, `MPI-RD-*`, `MPI-C6-*`, `MPI-MG*`, `MPI-MB-*`, `MPI-TK-*`, `MP-CAB-*`) | **No** (hard block) | Buyer told: *“This part number requires part-number and current-price verification before quoting.”* Useful next action: one-click **Submit for team verification** (pre-filled with SKU, qty, ZIP, notes). | Full RFQ draft + original SKU text + hold reason (`held_known_sku`) + any attachments/notes. | Required (verify MPN & current price) |
| 3 | **Missing or unusable list price** (`list_price_usd IS NULL`, `<= 0`, or `price_verified = 0` — e.g., ITC, Tempco, Watlow reseller-observed rows) | **No** | Buyer told: *“Online pricing isn’t published for this item yet — submit your request and our team will confirm current supplier pricing.”* Useful next action: **Review & submit RFQ**. | Full RFQ draft + part/description + `unpriced_catalog_item` flag + attachments/notes. | Required (confirm supplier cost) |
| 4 | **Below-floor price** (any buyer counter-offer, discount request, or owner override resulting in `unitPrice < round(list × 0.80, 2)`) | **No** (server rejects `422`) | Buyer told: *“We can’t issue an automated quote at that price. You can accept the standard online price (`$739.50`) or submit a formal pricing review request.”* Owner UI blocks any save below floor. | If buyer requests exception: RFQ + requested target price + calculated floor (`$696.00`) + notes. | Required (explicit exception decision; charter rule #5) |
| 5 | **Ambiguous photo / worn nameplate** (unreadable OCR, multiple catalog candidates like `G4A87-L12` vs `G6A92-L12`, or OCR conflict) | **No** | Buyer sees candidate comparison cards + single distinguishing question (`4-inch` / `6-inch` / `I’m not sure`) + **Submit quote request**. No invented price. | Full `CustomerDraft` → `Quote` with original photo, OCR provenance, `partEvidence`, uncertain clues, and attachments. | Required (confirm part, enter cost, approve) |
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
  "pricingRuleVersion": "mpi-list-v1:sell=0.85,floor=0.80",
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
*Server-side audit record (stored in `sandbox_quotes`, **never** serialized to buyer responses):* `listPriceCents = 87000`, `floorPriceCents = 69600`, `modeledCostCents = 43500`, `heldCheckPassed = true`, `snapshotChecksum = "<sha256>"`.

#### Idempotency, Expiry & Retry Behavior
- **Retry with same `Idempotency-Key` + identical body** (within 24 hours): returns `200 OK` with the original `quoteId`, `issuedAt`, and `expiresAt` (no duplicate quote created).
- **Same `Idempotency-Key` + different body**: returns `409 Conflict` (`idempotency_key_mismatch`).
- **Expired quote (`now > expiresAt`, 30-day TTL)**: `GET /api/sandbox/quotes/:id` marks `status: "expired"`; `POST .../checkout` returns `410 Gone` with `code: "quote_expired"` and a one-click requote prompt against the latest active `catalogSnapshotId`.
- **Transient server / DB failure (`503`)**: safe to retry with the same `Idempotency-Key`; no partial quote or Stripe session is left open.

#### How a Buyer’s AI Uses This Service Later Through MCP
- Expose a thin **MCP server** (Streamable HTTP JSON-RPC at `/api/sandbox/mcp`) backed by the **exact same server-side catalog/pricing service** — replacing the unsafe prototype `catalog-site/sandbox/hcc_ai_to_ai_engine.py`:
  1. `hcc_search_catalog` — read-only search over eligible, non-held SKUs (returns specs, cross-references, and `list × 0.85` indicative price; omits held SKUs, cost, and floor).
  2. `hcc_create_quote` — wraps `POST /api/sandbox/quotes` with required `idempotency_key`; returns firm 30-day quote JSON or structured escalation instructions when a part is held/unpriced/custom.
  3. `hcc_get_quote` — checks quote validity, expiry, and sandbox checkout status.
  4. `hcc_start_rfq_handoff` — converts ambiguous/custom/held requests into a structured Quote Desk RFQ draft for owner review.
- **Safety invariant:** An external buyer AI can *discover, quote, and hand off*, never override the `0.80` floor, never read internal cost/margin, never trigger a live charge without Stripe Checkout, and never dispatch a vendor PO.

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
   - Phase 1 seeds the initial sandbox snapshot strictly from **Brian/Dennis-approved staging exports** (e.g., an approved export of the November staged MPI rows or a curated MPI demo subset verified against `OVERNIGHT_REPORT_20261101.md`).
   - Future refreshes accept only **supplier-provided CSV/XLSX price sheets** or sanctioned, credentialed feeds (e.g., MPI-issued read-only WooCommerce `wc/v3` keys). Automated scraping of `mpimorheat.store` or `shop.unitherm.com` is prohibited (`design/VENDOR_ORDERING_PATHS_PUBLIC_RESEARCH_20261120.md`).

3. **Supplier-feed change review workflow:**
   - Reuse the diff classification design from `erp/staging/catalog_diff.py`: every incoming supplier file loads into a staging diff run and generates an **issues-only report** (new parts, missing SKUs, list price deltas > `$0.02`, description/MPN mismatches, and affected held SKUs).
   - A new `snapshot_id` remains `status = 'pending_review'` until Brian/owner reviews the diff report and explicitly activates it. Active quotes remain pinned to the `catalogSnapshotId` recorded at issue time until their 30-day expiry.

4. **Hard enforcement of all 26 held SKUs:**
   - Seed `sandbox_catalog_holds` directly from `erp/failure_shield/held_known_skus.json` (all 26 SKUs: `MP-CAB-6B-PN20`, `MP-CAB-8S-PN20`, `MPI-C6-10FT/20FT/30FT`, `MPI-MB-J-6`, `MPI-TK-1220`, `MPI-MG100-5M-6`, `MPI-MG200-10M-6/18`, `MPI-RD-1500/3000/5000/7500/10000-6`, `MPI-RD-5000-3`, `MPI-T401-3M/5M/10M-6`, `MPI-T402-3M/5M/10M-6/18`, `MPI-T402-5M-12/18`, `MPI-T403-5M/10M-6/18-J`, `MPI-T412-5M/10M-6/18-420`) **plus** the pattern guard from `test_pricing_and_held.py` (`MPI-T*`, `MPI-RD-*`, `MPI-C6-*`, `MPI-MG*`, `MPI-MB-*`, `MPI-TK-*`, `MP-CAB-*`).
   - Enforced at **two** gates: (a) import sets `is_held = true, eligible_for_auto_quote = false`, and (b) `/api/sandbox/quotes` checks `sandbox_catalog_holds` at runtime before pricing.
   - Explicitly exclude `MP-CAB-6B-PN20` and `MP-CAB-8S-PN20`, which were inadvertently included in the old `catalog-site/build_hcc_sandbox.py` prototype.

---

### D. Stripe Test-Mode Checkout & Duplicate-Event Handling

1. **Hosted Stripe Checkout (test mode only):**
   - `POST /api/sandbox/quotes/:id/checkout` verifies:
     - Quote exists, `mode === "sandbox"`, `status === "quoted"`, `now <= expiresAt`, and `unitPriceCents >= floorPriceCents` for every line item.
     - Creates a Stripe Checkout Session in **test mode** using `Idempotency-Key: sbx-checkout:<quoteId>:v1` (card data never touches HCC servers; no card surcharge per MA M.G.L. c.140D §28A(a)(2)).
     - Tax and freight remain `$0.00 / Pending` in Phase 1 test checkout with explicit line-item metadata `sandbox_demo: "true"`, `tax_status: "pending"`, `freight_status: "pending"`.
2. **Webhook idempotency & duplicate-event handling (`POST /api/sandbox/stripe/webhook`):**
   - Verifies `Stripe-Signature` against `STRIPE_TEST_WEBHOOK_SECRET` (rejects invalid signatures with `400`).
   - Runs an atomic DB transaction inserting `(event_id, event_type, quote_id, received_at)` into `sandbox_stripe_events (event_id TEXT PRIMARY KEY)` with `ON CONFLICT DO NOTHING`.
   - If `event_id` already exists (Stripe retry or replayed webhook): returns `200 OK` (`{ "duplicate": true }`) with **zero** duplicate `sandbox_orders` rows, zero duplicate ledger entries, and zero duplicate notifications.
   - If new `checkout.session.completed`: transitions `sandbox_quotes.status` from `quoted` → `paid_sandbox` (using optimistic concurrency / conditional `WHERE status = 'quoted'`), writes one `sandbox_orders` row and one mock PO preview JSON (stored locally, never emailed).

---

### E. Sandbox Isolation Controls (Preventing Live Charges, Emails, Production Writes & QB Postings)

| Risk Surface | Sandbox Prevention Mechanism | Accounts for Existing Quote Desk Config? |
|---|---|---|
| **Real card / ACH charges** | Startup assertion rejects any `STRIPE_SECRET_KEY` not starting with `sk_test_` or `NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY` not starting with `pk_test_`. Fail-closed (`503`) if live keys are ever detected when `SANDBOX_MODE=1`. | New for Phase 1; Stripe is not yet installed on `demo1`. |
| **Vendor & external customer emails** | 1. Phase 1 has **no** vendor PO email dispatch code (POs render only as stored JSON previews).<br>2. **Existing Quote Desk transactional email (`lib/email.ts`, commit `1638bf8`):** Currently supports `EMAIL_TEST_MAILBOX_DIR` (local JSON sink), SendGrid SMTP (`SMTP_HOST=smtp.sendgrid.net` / `SENDGRID_API_KEY`), and Resend (`RESEND_API_KEY`). Because `.env.example` sets `SMTP_HOST=smtp.sendgrid.net` and hosted Vercel skips the automatic local mailbox fallback when `VERCEL=1`, Phase 1 adds a mandatory `SANDBOX_EMAIL_MODE=sink` (or explicit `SANDBOX_EMAIL_ALLOWLIST` for Brian/Jordan OSS test addresses only) inside `lib/email.ts` that **hard-blocks** SMTP/SendGrid/Resend sends to any non-allowlisted address.<br>3. **Existing Outlook integration (`lib/outlook.ts`):** Already requests only `Mail.ReadWrite` (draft-only, no `Mail.Send`); keep `MS_CLIENT_ID`/`MS_CLIENT_SECRET` unset in sandbox so drafts stay local. | **Yes** — explicitly closes the `lib/email.ts` SendGrid/Resend hosted-send gap and preserves `lib/outlook.ts` draft-only posture. |
| **Production writes (`hcc_catalog_items` & live DB)** | Dedicated Neon sandbox branch (`DATABASE_URL`) or isolated local SQLite file (`QUOTE_DATA_DIR`). Zero network or filesystem access to `/workspace/hcc-erp/hcc_erp.sqlite3` or production Quote Desk DB. | **Yes** — uses Quote Desk’s existing `DATABASE_URL` / `QUOTE_DATA_DIR` isolation pattern. |
| **QuickBooks postings** | Zero QBO OAuth tokens, zero Right Networks access, zero QBO API calls. Optional IIF/CSV export button generates a downloadable preview file labeled `SANDBOX-DO-NOT-IMPORT`. | **Yes** — aligns with `docs/00_PURPOSE_CHARTER.md` rule #4 & `qb_dry_run.py`. |
| **DNS, phone & Dennis’s PC** | No GoDaddy DNS changes (`hccsystems.com` stays on placeholder; `heatersandcontrols.com` untouched), no Twilio number or SMS/voice calls, no recording, and nothing installed on Dennis’s computer. | **Yes** — aligns with `START-HERE.md` hard rules. |

---

## 5. Phase 1 Acceptance Table

*Every row below is labeled as either a **Proposed Phase 1 test** (to be built after Brian clears Q1 and Dennis is tentatively open) or an **Existing test (code-verified on `demo1` `1638bf8`, not executed in this planning turn)**.*

| ID & Type | Scenario | Action | Expected Result | Evidence Brian Can Inspect |
|---|---|---|---|---|
| **AT-1**<br>*(Proposed Phase 1 test)* | **Journey A: Known MPI automatic quote** | Submit *“Please quote two PT4625-5M-6/18-MPI transmitters, shipping to 01453.”* via UI and `POST /api/sandbox/quotes`; also attempt an owner markup/override to `$695.00`. | Buyer receives `$739.50` ea / `$1,479.00` subtotal, tax & freight `Pending`, quote ID, 30-day expiry; `$435.00` cost & `$696.00` floor absent from response/DOM. Below-floor `$695.00` override is rejected (`422`). | Playwright test log, captured API JSON response, screenshot of buyer sandbox quote card, server audit row. |
| **AT-2**<br>*(Existing tests + Proposed Phase 1 extension)* | **Journey B: Worn Watlow nameplate** | Submit the exact Watlow molding-press prompt with photo as guest and as signed-in customer; verify `G4A87-L12` (4 in) & `G6A92-L12` (6 in) cards, `Was it the 4-inch or the 6-inch heater?` + `I’m not sure`; choose `6-inch` → confirm in `/owner`. | Qty `2` & uncertain `240 V` preserved; guest submits without sign-in; signed-in history labeled `previous_quote_request`; owner reviews choice & evidence; `$180.00` shown as reference only; new price remains blank until current cost is confirmed. | Existing specs (`tests/customer-rfq.spec.ts`, `tests/watlow.spec.ts`, `tests/handoff-fixes.spec.ts`) + Phase 1 E2E screenshot & receipt JSON. |
| **AT-3**<br>*(Proposed Phase 1 fix & test — bug confirmed on `demo1`)* | **Repeat-request regression (4 in → 6 in correction)** | Signed-in customer submits a 4-inch (`G4A87-L12`) Watlow request; owner records customer correction to 6-inch and confirms `G6A92-L12`; customer clicks **Start new request** from `/my-requests`. | New draft suggests `G6A92-L12` (6 in) and does **not** silently restore `G4A87-L12` or `4 in` length; uncertain voltage remains uncertain; original request remains intact. | Failing-before / passing-after Playwright regression test (`tests/auth-and-accounts.spec.ts` extension) + diff in `lib/customer-history.ts`. |
| **AT-4**<br>*(Proposed Phase 1 test)* | **Expired MPI quote** | Issue quote for `PT4625-5M-6/18-MPI`, advance test clock past `expiresAt` (> 30 days), and invoke `POST /api/sandbox/quotes/:id/checkout`. | Server returns `410 Gone` (`quote_expired`), creates zero Stripe Checkout sessions, and prompts buyer to generate a fresh quote. | Automated API/Playwright test output + DB check showing 0 checkout sessions for expired quote. |
| **AT-5**<br>*(Proposed Phase 1 test)* | **Held MPI part (all 26 holds)** | Request quote for held SKUs (`MPI-T402-5M-6/18` and `MP-CAB-6B-PN20`) with notes and attachment; run hold-list sweep across all 26 SKUs in `held_known_skus.json`. | All 26 held SKUs are blocked from auto-quoting; buyer gets clear verification next step; notes & attachment carry cleanly into `/owner` queue. | Automated 26-SKU hold sweep test output + owner queue record showing preserved notes/attachment. |
| **AT-6**<br>*(Proposed Phase 1 test)* | **Repeated Stripe test-mode checkout event** | Complete a Stripe test-mode Checkout for `SBX-Q-...`, then deliver the identical signed `checkout.session.completed` webhook event twice. | First delivery creates 1 `sandbox_orders` row and transitions quote to `paid_sandbox`; second returns `200 OK` (`duplicate: true`) with no second order, no live charge, and 0 external emails. | Webhook test log, `sandbox_stripe_events` & `sandbox_orders` row counts (= 1), Stripe test-mode dashboard event ID. |
| **AT-7**<br>*(Existing test `tests/auth-and-accounts.spec.ts` Test 4 + Proposed sandbox extension)* | **Same-company customer history privacy** | Two verified customers at `"Northline Molding"` (Alice and Bob) each submit RFQs and sandbox quotes; test `/my-requests`, direct `/my-requests/:id`, API routes, `lookup_customer_requests`, and shared-device sign-out/switch. | Alice and Bob each see **only** their own requests/quotes; cross-user direct URL/API returns `404`; AI tool context never leaks the other user’s items or owner cost/markup; sign-out clears chat state. | Playwright test run (`tests/auth-and-accounts.spec.ts` Test 4 + sandbox quote privacy assertion) & fixture payload audit. |
| **AT-8**<br>*(Proposed Phase 1 test)* | **Sandbox isolation & email sink** | Attempt boot with `sk_live_dummy`; trigger customer signup verification & sandbox checkout with `SANDBOX_EMAIL_MODE=sink`. | Boot fails closed on `sk_live_`; verification email lands in local sink only (0 SMTP/SendGrid/Resend calls); 0 vendor emails; `hcc_catalog_items` untouched. | Automated guard test output + `EMAIL_TEST_MAILBOX_DIR` JSON inspection + secret scan output. |

---

## 6. Review Gate Status & Single Decision for Brian

- **Independent review (`ops/gate/GATE.md`):** **PENDING.** Per OSS gate rules, self-review does not count. Before formal presentation to Brian as gate-passed, a separate AI reviewer (e.g., Best Way Advisor / peer reviewer) should verify this plan and log a `REVIEW:` receipt.
- **Failure Shield (`erp/failure_shield/run_all.py`):** **Not run** in this planning turn because `/workspace/hcc-erp/hcc_erp.sqlite3` is held back from GitLab (`erp/schema/SCHEMA.md`). No live ERP file was touched.
- **Labeled assumptions:**
  - `ASSUMED:` Phase 1 internal sandbox runs on existing Vercel/Neon or local dev infrastructure at `$0` new spend.
  - `ASSUMED:` Historical `$870.00` list price for `PT4625-5M-6/18-MPI` is used strictly as internal sandbox demonstration data until MPI provides written catalog rights and a current distributor price sheet in Phase 2.
  - `ASSUMED:` Extending Quote Desk with a shared catalog/pricing module deployed as a separate sandbox site satisfies Dennis’s “separate from my PC” boundary while minimizing Phase 1 build and maintenance risk.

### `FINAL-APPROVAL: people` — One Decision for Brian

> **Do you want to take the separate catalog-site proposal to Dennis and, if he is tentatively open to it, proceed with the internal Phase 1 sandbox?**
