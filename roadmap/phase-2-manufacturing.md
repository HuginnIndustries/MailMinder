# Phase 2 — Manufacturing front office: RFQ / PO / invoice extraction

Turn MailMinder into quote-desk software for job shops: the agent recognizes
commercial documents arriving by email (RFQs, purchase orders, invoices, quotes,
shipping notices), extracts their key fields into structured local data, and the UI
surfaces a work queue ("3 open RFQs, oldest is 2 days"). Everything stays local — no
cloud parsing of customer POs, which is the whole point.

Read the **Global guardrails** in `ROADMAP.md`. Requires Phase 1 merged (extractions
should also be reachable over MCP). Branch: `phase-2-manufacturing`.

**Dogfood input (required):** before implementing, read `roadmap/dogfood-notes.md`
(produced by Milestone D) and reconcile the extraction schema below against the real
RFQ/PO patterns recorded there — field additions/changes go in this spec first, then
code. The Phase 2 review will verify this reconciliation happened.

## Design principles

- **Extraction is the model's job; storage and validation are ours.** The LLM reads the
  email through the existing tools and calls a save-extraction tool with structured
  fields. We validate with zod, store, and render. No regex-parser pipeline, no new ML.
- **Extractions are annotations, not truth.** Original email is untouched; extraction
  rows carry a confidence and are editable/deletable by the user.
- **Opt-in feature.** Hidden in the UI unless enabled in Settings (a plain
  `frontoffice_enabled` toggle); the API and tools work regardless.

## Data model

`packages/shared/src/extraction.ts` (new, exported from index):

```ts
export const DOC_TYPES = ['rfq', 'po', 'invoice', 'quote', 'shipping', 'other'] as const
export type DocType = (typeof DOC_TYPES)[number]

export interface LineItem {
  partNumber: string | null   // customer's PN or description-derived
  description: string
  quantity: number | null
  unitPrice: number | null    // null when the doc doesn't state it (typical RFQ)
  dueDate: string | null      // ISO date
}

export interface DocExtraction {
  emailId: string
  docType: DocType
  customer: string | null       // company name as stated in the doc
  reference: string | null      // RFQ#/PO#/invoice# — the doc's own identifier
  lineItems: LineItem[]
  totalAmount: number | null
  currency: string | null       // ISO 4217 when stated
  dueDate: string | null        // doc-level due/need-by date
  notes: string | null          // model's short caveats ("qty ambiguous", ≤ 500 chars)
  confidence: 'high' | 'medium' | 'low'
  status: 'open' | 'quoted' | 'won' | 'lost' | 'done' | 'ignored'
  extractedAt: string
  updatedAt: string
}
```

zod schemas for all of it (`docExtractionSchema`, `lineItemSchema`), plus an input shape
(`DocExtractionInput` = everything except status/timestamps). Cap `lineItems` at 100,
strings at sane lengths. Money as numbers, never floats-in-strings.

Store (`packages/server/src/store.ts`): table `extractions`
(`email_id` PK REFERENCES emails ON DELETE CASCADE, `doc_type`, `customer`, `reference`,
`line_items_json`, `total_amount`, `currency`, `due_date`, `notes`, `confidence`,
`status` DEFAULT 'open', `extracted_at`, `updated_at`) with methods `saveExtraction`,
`extractionFor(id)`, `listExtractions({docType?, status?, limit?, offset?})`
(newest-first, joined with the email's subject/sender/receivedAt for list rendering),
`setExtractionStatus(id, status)`, `deleteExtraction(id)`. One extraction per email
(upsert on conflict).

## Work items

### 1. Backend + API

- `MailBackend` (`packages/agent-core/src/mail-backend.ts`): add `saveExtraction`,
  `listExtractions`, `extractionFor`. Server backend wires them to the store (no IMAP
  involvement — extractions are local-only).
- Routes in `app.ts` (zod-validated, tests required):
  - `GET /api/extractions?docType=&status=&limit=&offset=` → `{ items, total }`
  - `GET /api/mailbox/:id/extraction` → the extraction or 404
  - `PUT /api/extractions/:emailId` → upsert (manual edit from the UI)
  - `PATCH /api/extractions/:emailId/status` → `{ status }`
  - `DELETE /api/extractions/:emailId`

### 2. Agent tools (`packages/agent-core/src/tools.ts`)

- `save_doc_extraction` — parameters mirror `DocExtractionInput`; description teaches
  the model the field semantics (reference = *the document's own number*, quantities
  from the doc only, `confidence: low` when guessing, never invent prices). Renders a
  one-line receipt ("Saved RFQ extraction for e_… — 3 line items, due 2026-09-12").
- `list_doc_extractions` — filters by docType/status; renders a compact queue
  (reference, customer, due date, status, email id per line). Read-only,
  concurrency-safe.
- Add both to `MAILMINDER_TOOL_ORDER`. Extraction writes do **not** require approval
  (they're annotations, reversible, and the point of the feature).

### 3. Persona (`persona.ts`)

Add an "Industrial mailbox" paragraph: when an email is an RFQ/PO/invoice/quote/shipping
notice, extract after reading; use the doc's own numbers verbatim; flag missing
must-quote-by dates in `notes`; when the user asks "what needs quoting", answer from
`list_doc_extractions` with status `open`, oldest first. Keep it under 10 lines — the
persona is already long.

### 4. Web UI

- **`/app/frontoffice`** (new page; nav item hidden unless the front office is enabled):
  a queue table of extractions — doc type badge, reference, customer, line-item count,
  due date (highlight overdue), confidence, status dropdown (PATCH on change), link to
  the email. Filters: docType, status. Empty state explains the feature and shows the
  prompt to try ("Extract the RFQ in my inbox").
- **Message page** (`/app/inbox/[id]`): when an extraction exists, render a structured
  panel (fields + line-item table + edit affordance via `PUT`). An "Extract with AI"
  button reuses the existing summary-session pattern (`summarizePrompt` analogue:
  `extractPrompt(emailId)` in `lib/api.ts` instructing the agent to read then
  `save_doc_extraction`).
- All extraction values render as text nodes (guardrail — they are model-derived from
  untrusted email).

### 5. MCP (small)

Add `list_doc_extractions` and `get_doc_extraction` read-only tools to
`packages/mcp-server` (via the new routes). Extraction *writes* stay off MCP in this
phase.

### 6. Seed & docs

- `seed.ts`: add 3 demo commercial emails (an RFQ with 2 line items, a PO, an invoice)
  **and** their extractions, so the front-office page demos without an LLM.
- README: "For manufacturers" section (what it extracts, the local-only design, the
  enable toggle). `docs/architecture.md`: extractions table + tools.

## Testing requirements

- Shared: schema accepts a full RFQ, rejects >100 line items, rejects unknown docType.
- Store: upsert-per-email, cascade delete with email, list filters + total, status patch.
- Server: route validation (bad status 400, unknown email 404), `{items,total}` shape.
- Spine test (pattern from `spine.spec.ts`): scripted turn where the model calls
  `save_doc_extraction`; verify the backend received validated fields.

## Done when

- All tests green; typecheck green.
- Live smoke: boot server, `PUT` an extraction, see it in `GET /api/extractions`, in the
  front-office page, and via the MCP `list_doc_extractions` tool.
- Demo seed shows a working queue with zero LLM configured.

## Reviewer verification (in addition to REVIEW-PROTOCOL.md)

- Try to inject markup through extraction fields into the UI (must render inert).
- Confirm money/quantity fields reject strings and NaN at the zod boundary.
- Confirm deleting an email cascades its extraction (no orphans), and that extraction
  tools cannot reach the Store directly.
- Check the persona addition didn't balloon the system prompt (≤ 10 added lines).
