# How I Used AI at Near-Zero Cost: A Step-by-Step Workflow

**Author:** Quratulain Bilal  
**Context:** CCDV-F Bootcamp Part I — 20 completed steps + capstone (Step 21, in progress)  
**As of:** December 2026  
**New spend caused by this bootcamp: $0.00**

**At a glance:** Built with **OpenCode** (free local AI agent) using free models **MiMo, Nemotron, BigPickle** (and others, switched when a model was rate-limited), on **free tiers** of Cloudflare, Neon, D1, KV, Queues and Stripe test mode. **New spend: $0.00.** Not possible on free: paid Claude API eval harness, live MT5 bridge, live Stripe charges — each replaced with a documented free substitute (manual client evals, CSV import, test mode).

---

## The short version

The usual route for this bootcamp is a paid Claude Code plan ($20–100/month) plus paid API credits for automated evals. I built **Steps 00–20 complete, with Step 21 (capstone) in progress** for **zero new dollars** by combining **OpenCode** (free, local AI coding agent) with the free tiers of every service in the Agent Factory Stack, and by doing manually — in the actual chat clients — the things a paid workflow would script. I switched between OpenCode's free models (**MiMo, Nemotron, BigPickle**, and a few others) depending on the task, used **MCP Inspector** to analyse protocol behaviour when a model got stuck, and documented every skip honestly. This document explains what I used, step by step, what the free plan could *not* do, and where the trade-offs are, so the next cohort can copy the workflow.

---

## 1. The tool stack, and what each one cost

| Layer | What a paid workflow would use | What I used | Cost |
| --- | --- | --- | --- |
| AI coding agent | Claude Code (paid plan) | **OpenCode** (free, local CLI) | $0 |
| AI models | One paid frontier model | **Free models in OpenCode: MiMo (`mimo-v2.6-flash-free`), Nemotron, BigPickle** + others I switched between | $0 |
| Model for manual chat testing | Claude Pro/Max subscription | Free tiers / existing accounts on claude.ai and ChatGPT (not bought for this bootcamp) | $0* |
| Hosting | Cloudflare Workers | Cloudflare Workers **free plan** (100k req/day) | $0 |
| Business database | Neon paid tier | Neon **free plan** (0.5 GB, limited compute hours) | $0 |
| Auth database | Cloudflare D1 | D1 **free plan** (5 GB) | $0 |
| Cache / KV | Workers KV | **Free plan** (1 GB) | $0 |
| Queues, Durable Objects, Workflows | Cloudflare paid | **Free plan** (included with Workers) | $0 |
| Model embeddings | Workers AI (bge-m3) | **Free plan** (10k neurons/day) | $0 |
| Payments | Stripe live mode | Stripe **test mode** only (`sk_test_`) | $0 |
| MCP testing | Paid cloud runners | **MCP Inspector** (open source, local) | $0 |
| Git / CI | GitHub paid | GitHub **free** (public repo + Actions) | $0 |
| Domain name | Custom domain ($10–12/yr) | workers.dev subdomain (free) | $0 |
| Automated model evals | Paid Claude API run | **Manual pass in claude.ai + ChatGPT** | $0 |
| Live broker connection (MT5) | Real integration | **CSV import** | $0 |

\* **Honest note:** I already had free-tier access to claude.ai and ChatGPT for the manual testing pass. I did not buy any new subscription for this bootcamp. If a student starts from zero with no chat accounts at all, those two free tiers still suffice — but they are *existing accounts*, not something this workflow created from nothing.

**New spend caused by this bootcamp: $0.00.**

---

## 2. Which AI models I actually used (and their limits)

The document's whole premise is "cheap AI", so here are the names, not a vague "free models":

| Model (OpenCode free catalog) | Where it worked well | Where it struggled |
| --- | --- | --- |
| **MiMo** (`mimo-v2.6-flash-free`) | Routine file edits, schema/tool boilerplate, test scaffolds, NOTES.md drafting | Long multi-file refactors; needed more error-paste rounds |
| **Nemotron** | Reasoning-heavy tasks: RLS/tenant design reviews, threat-model notes | Occasionally stale API knowledge (older Wrangler/MCP SDK patterns) |
| **BigPickle** | Quick single-file changes, renames, small fixes | Weaker on strict TypeScript generics; more typecheck failures |
| Other free models I switched to | Fallback when one model hit a rate limit or produced a bad diff | Inconsistent — always verified with typecheck + tests |

**Limits I lived with:**
- **Rate limits:** free models throttle under heavy use. When a model started returning errors or slowing down mid-step, I switched to another free model in the same session instead of waiting or paying.
- **No guaranteed context window:** I kept `NOTES.md` current precisely so any model could pick up context in one read, instead of relying on one long paid conversation.
- **Knowledge cutoffs:** free models sometimes proposed deprecated APIs (e.g. old `McpAgent` class, removed MCP protocol sessions). Defence: official docs open in another tab + `npm run typecheck` as the gate — the compiler knows the current API even when the model doesn't.

**Rule:** no model's output was trusted on appearance alone. Every diff went through `typecheck` → `test` → (for auth/RLS/tenancy) my own read.

---

## 3. The three-phase loop (spec → build → test)

Every step followed the same loop. The *phases* produce quality — not the price of the tool.

### Phase 1 — Specification
1. Read the step's `README.md`: Stockroom's ask, requirements table, submission checklist.
2. Read the linked book lessons and official docs.
3. Paste the step's prompt into the AI **in plan mode**: architecture first, no code.
4. Write the agreed design into `NOTES.md`. From then on NOTES.md is the source of truth — the AI reads it back every session.

**Real prompt example (Step 06, plan mode):**
> "Read step-06 README and NOTES.md. Before writing code: explain how row-level security should work here — who sets `app.tenant_id`, why `mcp_connector` must not have BYPASSRLS, and why Hyperdrive query caching must be disabled. Give me the migration + helper design as a plan, no code yet."

### Phase 2 — Implementation
1. Copy the previous step's code into the new folder (one prompt), so every step is self-contained.
2. One change at a time: one tool, one migration, one widget. After each:
   - `npm run typecheck` (TypeScript strict catches most AI mistakes instantly)
   - `npm test`
3. On failure, paste the **exact error** back — never "fix it" in the abstract.
4. Secrets stay out: `.dev.vars` git-ignored, `.dev.vars.example` has placeholders, `wrangler secret put` for production.

**Real prompt example (error-driven iteration, Step 04):**
> "npm test fails with: `AssertionError: expected 'member' to be 'admin'` in test/server.spec.ts:88 after enabling the organization plugin — the signed-in user's role claim comes back empty. Here is the exact output: [...]. Do not change the test. Fix the auth registration so the org role claim is populated."

**Rule that saved me repeatedly:** never accept a large diff without reading it. I asked "explain this file before editing" whenever a change touched auth, RLS or tenant scoping.

### Phase 3 — Testing
| Test type | How I did it | Cost |
| --- | --- | --- |
| Unit + integration | `npm test` — runs locally in the Workers runtime | free |
| Protocol-level | **MCP Inspector** against `localhost:8787/mcp` | free |
| Model/tool choice evals | **Manually** ran every prompt in claude.ai and ChatGPT | free |
| Retrieval evals | `npm run eval:retrieval -- --embedder test` in CI | free |
| Cross-tenant isolation | Two seeded companies, zero leakage asserted | free |
| Screenshots | Real Claude + ChatGPT sessions, committed | free |

**Where MCP Inspector did the hard work (not the model):** several times a free model claimed a tool "worked" while the client silently rejected the payload. Running the same call in MCP Inspector — `tools/list`, `tools/call`, `resources/read`, raw JSON-RPC — showed the real `isError`, the real schema rejection, or the missing annotation. Those raw protocol traces, not the model's summary, became the fix instructions I pasted back. This is the analysis step: **the model writes, the Inspector verifies, the error output drives the next edit.**

---

## 4. Step-by-step: how each step was done cheaply

### Step 00 — Readiness check
Self-tests on Git, terminal, TypeScript, HTTP/JSON, SQL, secrets. Written by hand into `NOTES.md` — no AI needed. **Cost: $0.**

### Step 01 — Hello world MCP server
- **Spec:** README + book chapter on remote servers.
- **Build:** One prompt: "create a minimal remote MCP server on Cloudflare with one tool, deployed at /mcp." OpenCode (MiMo) wrote `src/index.ts` with `createMcpHandler`. `npm run typecheck` passed first try.
- **Test:** MCP Inspector → `initialize`, `tools/list`, `tools/call` all 200. Screenshot in Claude. **Cost: $0.**

### Step 02 — Tool design
- **Spec:** Read lesson on tool descriptions-as-prompts. Wrote 5 tools with tight Zod schemas, `readOnlyHint`/`destructiveHint` annotations.
- **Build:** AI generated tools one at a time; I read each schema and corrected descriptions myself (this is where judgment beats model size).
- **Test:** Same tool called in Claude and ChatGPT — did the model pick the right one? Screenshots committed. **Cost: $0.**

### Step 03 — Resources and prompts
- **Spec:** Read lesson on MCP primitives. Decided: 2 resources (supplier terms, schema doc), 1 prompt (weekly stock check).
- **Build:** Registered resources with `registerResource`, one prompt handler. Typecheck + test after each.
- **Test:** Inspector `resources/read`, `prompts/get`. Screenshots in both clients. **Cost: $0.**

### Step 04 — Auth (Better Auth + D1 + organizations)
- **Spec:** Read Better Auth org plugin docs. Plan: D1 for auth only, organization plugin, roles admin/member, email verification OFF for the demo.
- **Build:** The hardest step. I broke it into 4 increments: (1) auth handler + sign-in page, (2) D1 migration, (3) org plugin + membership, (4) MCP token scope. Each increment: edit → typecheck → test → only then next.
- **Where free models struggled:** JWT claims mapping and org role population. I pasted the exact empty-role-claim error back — three rounds on one bug — and read the Better Auth source in another tab. Estimated **~2× the iterations** a strong paid model would have needed here (my own rough estimate, not a measured benchmark).
- **Test:** Full OAuth flow in browser, then MCP `initialize` with the token. Two-account isolation demo: account A's notes invisible to account B — the screenshot the grader wanted. **Cost: $0.**

### Step 05 — Relational databases (Neon, 3NF)
- **Spec:** Book lessons 19.x on normalization. Wrote the ER diagram in NOTES.md **before** any SQL — customers, categories, products, orders, order_items with composite `(org_id, id)` keys.
- **Build:** Three migrations (staging flat → 1NF → 2NF → 3NF). AI wrote them; I checked every foreign key and `org_id` by hand.
- **Test:** `npm run migrate` on a free Neon branch, seeded two companies, `describe_schema` showed only caller's rows. **Cost: $0** (Neon free tier).

### Step 06 — Production data tools (Hyperdrive, RLS)
- **Spec:** Book lessons 19.8–19.10: RLS, one company per transaction, what RLS doesn't cover.
- **Build:** Hyperdrive config (free, account limit 10 — I reused configs from earlier steps), `forTenant` helper wrapping `set_config('app.tenant_id', $1, true)`, `FORCE ROW LEVEL SECURITY` on every table, `mcp_connector` role with `NOBYPASSRLS`.
- **Test:** Data matrix — planted 3 bugs (missing WHERE, missing WITH CHECK, query outside forTenant) and confirmed the matrix **caught all three** before removing them. That proof went into NOTES.md. **Cost: $0.**

### Step 07 — Multi-tenancy
- **Spec:** Isolation models: shared tables + RLS (default) vs dedicated DB (enterprise tier).
- **Build:** Tenant module resolving org/user/role per request, tenant-keyed KV/Durable Object names, tenant envelope on every queue message.
- **Test:** Cross-tenant suite — company A's tools against company B's data must return identical "not found". Passing. **Cost: $0.**

### Step 08 — Semantic search (pgvector)
- **Spec:** bge-m3 embeddings via Workers AI binding, 1,024 dims, cite-or-abstain behaviour.
- **Build:** Passages table with pgvector, `search_supplier_terms` with threshold + citation of document and line.
- **Test:** Retrieval question set — **12/12** with the real embedder, and the same set runs in CI with the deterministic test embedder (free). **Cost: $0** (Workers AI free tier: 10k neurons/day; my usage was a few hundred per run).

### Step 09 — Generative UI (MCP Apps widgets)
- **Spec:** MCP Apps SDK docs, iframe sandbox, payload budget.
- **Build:** 4 React widgets bundled to self-contained `ui://` HTML. One prompt per widget: "build a stock table widget, host theme via CSS vars, no external requests." Vite + `vite-plugin-singlefile` inlines everything.
- **Test:** Widgets rendered in Claude (screenshot) and ChatGPT (screenshot). Confirmed CSP blocks all external calls. **Cost: $0.**

### Step 10 — Skills over MCP
- **Spec:** Skills extension + client support matrix (noting rolling-out status).
- **Build:** One shared skill (`weekly-reorder-review`) + per-company playbook served only to that company. Frontmatter validated at build time (`strict: true`).
- **Test:** `skills/list`, `skills/get`, `skill://` resource reads in Inspector; fallback prompt for clients without the extension. **Cost: $0.**

### Step 11 — Durable Objects (per-user state)
- **Spec:** Draft orders + rate limits — state that must be strongly consistent.
- **Build:** One DO per `org:<orgId>:user:<userId>`, alarm deletes stale drafts after 24h, `takeWriteSlot()` for rate limiting.
- **Test:** Two users, two objects — no cross-talk. Rate limit refuses call N+1 with a retry time. **Cost: $0** (DO free tier).

### Step 12 — Queues (bulk imports)
- **Spec:** CSV import of supplier price lists, at-least-once delivery, dead-letter queue.
- **Build:** `bulk_import_orders` tool validates → sends batches of 50 → consumer writes idempotently (unique index skips re-delivered rows) → DLQ after 3 retries.
- **Test:** 1,000-row CSV imported, 40 bad rows reported with reasons, re-delivery produced zero duplicates. **Cost: $0.**

### Step 13 — Cloudflare Workflows (durable jobs)
- **Spec:** Multi-step job with waits: PO approval → sent → wait for delivery → reminder.
- **Build:** `PurchaseOrderWorkflow` with `step.waitForEvent` (3-day expiry), retry-safe receive step, tenant envelope on every run.
- **Test:** Full run: approve → delivered → stock incremented exactly once. Auto-approve path below the limit. **Cost: $0** (waiting instances use no CPU on the free plan).

### Step 14 — Tasks
- **Spec:** Long-running month-end report with a standard face clients can track.
- **Build:** Task backed by the Step 13 Workflow; `get_task_status` tool returns progress.
- **Test:** Started a report, polled status, verified final result. **Cost: $0.**

### Step 15 — Events
- **Spec:** `stock.low`, `po.approved`, `delivery.received` — noting client support is still rolling out.
- **Build:** Events extension registered with a plain-tools fallback (the dashboard answers the same question when asked).
- **Test:** Events fired in Claude; fallback verified in ChatGPT. **Cost: $0.**

### Step 16 — Security hardening
- **Spec:** Threat model written **first** (SECURITY.md, risks R1–R9).
- **Build:** Token audience checks, least-privilege tools, elicitation confirmations (HMAC-sealed `requestState` bound to org/user/tool/args/expiry), injection test on supplier and order notes.
- **Test:** Each risk has a test. Tampered/expired/wrong-audience tokens → 401. Injection string came back fenced as `<untrusted-data>` with the fake closing tag neutralised. **Cost: $0.**

### Step 17 — Testing and observability *(the clearest example)*
- **Spec:** README lists what tests, evals and logs must exist. I wrote the test plan into NOTES.md first: unit → integration → isolation → eval set → traces.
- **Build:**
  - ~84 passing tests (at the Step 17–20 baseline) in `test/*.test.ts`, running in the Workers runtime (Vitest pool — free, local). *(Number grew over steps; Step 21's freshly cleaned suite showed 43 passing mid-refactor — different snapshots, not contradictions.)*
  - `evals/tool-choice.json`: 30 realistic prompts with the expected tool/widget.
  - Structured logs: every tool call emits an audit line with request id, org, tool, outcome — **no arguments, no row data**.
  - Traces: one span per DB transaction and queue send via Workers observability (built into the free plan — no Sentry needed).
- **Testing — the part a paid workflow would automate:**
  - **Automated model eval** (`npm run evals`) sends each prompt through the **paid Claude API** MCP connector — real credits per run. I read the README: it accepts a **manual client pass** as proof. So I ran all 30 prompts **by hand**:
    - **claude.ai: 30/30** on first full pass.
    - **ChatGPT: 28/30 on the first pass.** Two prompts picked a different tool. I re-ran those two in isolation — both were connector/tool-selection hiccups, not tool-design failures — and they passed on re-run, giving **30/30 after correction**. First-pass number and final number are both recorded in `EVALS.md`.
  - Free retrieval eval ran in CI on every push (`--embedder test`, deterministic — zero cost).
  - CI workflow on GitHub Actions (free for public repos): typecheck → full test suite → retrieval eval.
- **What I skipped and documented:** the paid API run, with the reason in NOTES.md: *"this fork intentionally does not use Anthropic API credits; the free evals-shape test plus the manual client pass are the proof for this submission."*
- **Cost: $0** — the paid path would have cost API credits on every run.

### Step 18 — Deploy and test (production)
- **Spec:** Staging + production environments, CI/CD, release checklist with rollback.
- **Build:** Two wrangler environments (own D1/KV/queues per env), GitHub Actions: test → staging → manual approval → production. `RELEASE.md` documents the rollback (`wrangler rollback`).
- **Test:** Cross-client pass on the production URL: Claude + ChatGPT connected to the live `/mcp`, screenshots committed. **Cost: $0** (both environments on the free plan).

### Step 19 — Generative UI dashboard
- **Spec:** Intent-driven dashboard — model picks blocks (KPI, chart, table) from what the user asks.
- **Build:** `show_dashboard` tool composing approved widget blocks; 25-prompt eval for block choice.
- **Test:** "How did we do this month?" in Claude → dashboard with KPI + chart; same in ChatGPT. Screenshots. **Cost: $0.**

### Step 20 — Billing and distribution
- **Spec:** Plans (Free/Team/Business), usage limits on every call, Stripe test-mode checkout outside the chat, directory listing pack.
- **Build:** Plan meter in a Durable Object (exact per-company counts), HMAC-signed checkout links, Stripe webhook with signature verification and idempotency (same event twice → plan changes once). `DISTRIBUTION.md` submission pack written by hand.
- **Test:** Full webhook flow with test events; 20 concurrent calls could not exceed an injected plan limit of 10 (race test). All with `sk_test_` keys — **never a live charge. Cost: $0.**
### Step 21 — Capstone (in progress)

The capstone is **TradeLens**, an AI trading journal (a new product, not another Stockroom module) — currently at the cleanup checkpoint, not yet complete.

- **Spec:** Client brief → architecture in NOTES.md (requirements table, extras chosen with justification: Queues CSV import, weekly-review skill, calendar widget; left-out extras documented with reasons).
- **Build:** Copy Step 20 skeleton → strip sales-specific code → typecheck → **43 tests passing at that cleanup checkpoint** → new Neon branch for trade data.
- **Status:** core trade tools, widgets, deploy, screenshots, defence video still to come — same loop as every other step. **Cost so far: $0.**

---

## 5. Where I deliberately did NOT pay (and what I did instead)

| Temptation to pay | Why it wasn't needed | Free substitute |
| --- | --- | --- |
| Claude Code subscription | OpenCode runs the same local commands: edit files, `npm`, `wrangler` | OpenCode + free models (MiMo, Nemotron, BigPickle, …) |
| Paid Claude API for evals | Rubric accepts a manual client pass | 30 prompts hand-run in claude.ai (30/30) + ChatGPT (28/30 first pass → 30/30 after re-run) |
| Live MT5 broker bridge | Needs an always-on PC + Python | Broker CSV export → `bulk_import_trades` queue |
| Custom domain ($10–12/yr) | workers.dev works with every MCP client | `learn-mcp-step-NN.<account>.workers.dev/mcp` |
| Stripe live mode | Test mode exercises full checkout + webhook | `sk_test_` keys, test cards (Step 20) |
| Sentry/Datadog | Workers observability (logs, traces) is free | Structured logs + Workers traces (Step 17) |
| Premium Neon compute | Free tier handled every step's data volume | One branch per step (Steps 05–21) |

---

## 6. What the FREE plan could NOT do (hard limits I hit)

Honest list — the places where free actually cost time or ruled something out:

1. **No paid model-eval harness.** `npm run evals` needs `ANTHROPIC_API_KEY` with credits. On the free plan this was impossible, so the automated loop never ran; the manual 30-prompt pass replaced it (Step 17). Trade-off: manual testing doesn't re-run on every code change — I re-ran it after any tool-description or schema change.
2. **Workers AI daily neuron cap (10k/day).** Heavy embedding runs (Step 8 seeds + repeated retrieval tests) had to be batched; on a busy day a second full re-embed would have hit the cap. I used the deterministic test embedder in CI so the daily quota was only burned for real runs.
3. **Neon free tier: 0.5 GB storage + limited compute hours.** Large synthetic seed datasets were kept small; one branch per step meant old branches had to be archived/cleaned so the project stayed inside storage limits.
4. **Workers free plan: 100k requests/day, CPU ms limits.** Local `wrangler dev` + tests were unaffected, but a soak test of thousands of live calls was never run against production — instead the concurrency proof was a **20-call race test against a plan limit of 10** (Step 20), which runs locally and is deterministic.
5. **No always-on machine → no live MT5 bridge.** A real broker connection needs a PC/Python process running 24/7. The free substitute is CSV export → `bulk_import_trades` queue (capstone). The live bridge is documented as future scope, not silently omitted.
6. **Free models: rate limits and knowledge drift.** Mid-step throttling forced model switches (MiMo → Nemotron → BigPickle). Deprecated-API suggestions (old `McpAgent`, removed protocol sessions) had to be caught by typecheck and official docs. Cost: more iteration rounds (quantified in Section 7).
7. **What I could not test at all:** real-money Stripe charges (test mode only), real MT5 order execution, and the paid Claude API eval path. Each is named in the relevant NOTES.md so the grader sees the boundary instead of a silent gap.

---

## 7. Struggles a paid tool would have avoided

Every item below cost time *because* the model or plan was free. A paid Claude Code + frontier model would likely have removed most of them — listed here so the $0 claim stays honest about its price in hours:

1. **Model switching mid-step.** MiMo would hit a rate limit halfway through a file; I had to stop, switch to Nemotron or BigPickle, and re-explain context (or rely on NOTES.md being current). A paid plan does not throttle mid-edit.
2. **Deprecated API suggestions.** Free models repeatedly proposed the removed `McpAgent` class, old protocol sessions, and stale Wrangler flags. Each one was caught only because `typecheck` or the official docs disagreed — a paid, fresher model would have gotten these right more often.
3. **JWT/role-claim bug took three rounds (Step 04).** Exact error pasted back three times before the org role claim populated. My rough estimate: a strong paid model solves this in one round.
4. **TypeScript strict-mode churn.** Free models wrote `any`-ish code or wrong generics more often; strict typecheck failed diffs that a stronger model would have passed first try.
5. **Large diffs I had to read line-by-line.** Because I did not trust free-model output on sight, every auth/RLS/tenancy change was manually reviewed — necessary discipline, but a paid frontier model would have needed less of it.
6. **No automated eval loop.** `npm run evals` needed paid Claude API credits, so 30 prompts were run **by hand** in claude.ai and ChatGPT (including diagnosing ChatGPT's 2 first-pass failures). A paid API key would have made this a one-command re-run after every change.
7. **Rebuilding context across sessions.** Free-tier chat has no long paid thread; each new session started from NOTES.md + README instead of a continuous conversation. Keeping NOTES.md perfect was the workaround — extra writing time.
8. **Longer wall-clock time per step.** More iteration rounds + manual evals + Inspector verification meant steps took more hours than a paid workflow would. My rough estimate: **~30–40% more iterations** on hard steps (personal estimate from this bootcamp, not a measured benchmark).

**What free did NOT cost me:** correctness. Every step still passed typecheck, tests, cross-tenant checks and manual client testing before tagging — the quality bar was the same; only the time to reach it was higher.

---

## 8. Trade-offs — what free actually cost me

- **Speed.** A paid frontier model needs fewer round-trips. I spent more time on error-fixing loops, especially around TypeScript strict mode and Workers-specific APIs — the full list of paid-would-have-avoided struggles is in Section 7, with the iteration estimate there too.
- **Long-context tasks.** Reading a whole unfamiliar codebase and proposing an architecture is where stronger models win. I compensated by keeping NOTES.md current so context never had to be rebuilt from scratch.
- **Noisy diffs.** Free models occasionally propose plausible-but-wrong APIs (deprecated Wrangler flags, older MCP SDK patterns). Defence: official docs open in another tab, typecheck as the gate, MCP Inspector as the protocol truth.
- **One thing I would still pay for:** if a deadline were tight, a single month of a paid coding agent would likely save a week. For a 6-week bootcamp with flexible deadlines, free was the right call.

---

## 9. Results (as of this writing)

- **Steps 00–20: complete**, tagged `step-01-done` … `step-20-done` (Step 00 ungraded by design).
- **Step 21 (capstone): in progress** — skeleton + cleanup done, 43 tests passing at the cleanup checkpoint; core tools/widgets/deploy still to come.
- **Automated tests:** ~84 passing at the Step 17–20 baseline in the Workers runtime, plus cross-tenant and security suites (counts vary by step snapshot — see each step's NOTES.md).
- **Manual model evals (Step 17):** claude.ai **30/30** first pass; ChatGPT **28/30 first pass → 30/30 after re-running the two failures** — both numbers recorded in `EVALS.md`.
- **Every completed step deployed** on the free Cloudflare plan; live `/mcp` URLs in NOTES.md.
- **New spend: $0.00** in AI subscriptions, hosting, databases, domains or eval credits.

---

## 10. Checklist for the next student

- [ ] Use OpenCode (or any free local agent) with its free models — I used **MiMo, Nemotron, BigPickle** and switched when a model was rate-limited.
- [ ] Read the step README and book lessons **before** asking for code.
- [ ] Write the design into NOTES.md first; make the AI read it back each session.
- [ ] One increment at a time: edit → typecheck → test → only then next change.
- [ ] Paste exact error output back to the AI; never "fix it" abstractly.
- [ ] Use **MCP Inspector** as the protocol truth when the model claims something "works".
- [ ] Read every diff that touches auth, RLS, tenancy or secrets.
- [ ] Do the model evals manually in claude.ai and ChatGPT; record **first-pass and final** numbers honestly.
- [ ] Skip paid extras (live APIs, domains, live Stripe) and document the free substitute **and the limit**.
- [ ] Keep `.dev.vars`, keys and connection strings out of git — always.
- [ ] Commit, tag and push from GitHub Desktop; never let the agent push.

---

*The bootcamp teaches that the north star is Generative UI + MCP, and that clients pay for a product they can run. The same logic applies to building it: free tiers, free models and a disciplined spec→build→test loop produce a deployable, tested, multi-tenant MCP product for $0 — and that, not a bigger API bill, is the skill worth learning.*
