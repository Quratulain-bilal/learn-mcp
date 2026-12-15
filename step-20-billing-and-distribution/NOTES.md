# Step 20 notes: plans, usage limits, billing and distribution

Built on step 19 (the dashboard), deployed as `learn-mcp-step-20` at `https://learn-mcp-step-20.learn-mcp-step-01.workers.dev/mcp`, reusing step 13's D1 and Hyperdrive config because the free account is at its quota. Migrations **0013** and **0014** are applied to both Neon databases (new tables, columns and billing lookup functions; no destructive changes). Step 20 uses its own `step20_jwks` D1 table so its `BETTER_AUTH_SECRET` cannot conflict with the shared `jwks` row from earlier steps.

## What I built

- **Plans** (`db/migrations/0013_billing.sql`):
  - `plans` holds Free, Team and Business, each with monthly tool-call and AI-search limits.
  - `company_plans` records which plan a company is on. It has forced RLS on `org_id`, and **no row means Free**.
   - `stripe_events` records the Stripe events already handled, so a retried webhook is applied once.
   - **0014** adds `stripe_checkout_sessions` and server-side lookup functions, so Stripe metadata can never choose the tenant or plan; `last_event_created` stops an older event overwriting a newer state.
- **Usage counted per company** (`src/billing.ts` `meterToolCalls`):
  - Every tool call first counts against the company's monthly allowance, in a Durable Object named **`org:<orgId>`** (the same `UserState` class, named from the verified company only).
  - AI-backed tools (search) also count against the AI allowance.
  - Over the limit, the call is refused with a clear message: what ran out, when it resets, and how to upgrade (admins get links, members are told to ask an admin).
  - `get_my_plan` and `list_my_companies` always work, so a blocked user can see why.
  - The order of wrappers is rate limit → plan allowance → audit, so refused calls are still audited.
- **`get_my_plan`** + **plan widget**: plan, usage meters, and for admins upgrade buttons that call the standard `app.openLink`.
- **Checkout outside the chat**:
  - `/billing/checkout?t=…` takes a 30-minute HMAC-signed link (company, admin, plan) and creates a Stripe Checkout Session (**test keys only**, refuses `sk_live_`).
  - `/billing/done` and `/billing/cancelled` are the pages Stripe returns to.
- **Webhook** `/stripe/webhook`:
  - Verifies the Stripe signature (HMAC-SHA256, timestamp no more than 5 minutes old, constant-time compare).
   - Records the event id (a duplicate is ignored), resolves the company and plan from server-side records, sets `app.tenant_id` for that transaction, then upserts the plan under RLS.
  - Clears the KV plan cache. It is the only code that can change a plan.
- **`DISTRIBUTION.md`**: how customers connect, the plan table, Stripe test-mode setup, why no payment happens in the chat, and the directory checklist.

## Staying free

- **Stripe**: test mode only, free, and optional. Without the four secrets, billing is simply off and everyone is on Free.
- **No paid domain**, and the ChatGPT developer mode test is skipped because it needs a paid plan.
- **Directory listing**: a free form, but it needs screenshots, a privacy policy and a support contact, so it is a manual step.

## Tests (`test/billing.test.ts`, `test/billing-hardening.test.ts`)

- **Upgrade links**: a link round-trips; a different secret, a forged company or an expired link is refused; checkout refuses a live key; a checkout carries an opaque `jti` and no org/plan metadata.
- **Webhook signatures**: a correct one is accepted; a wrong secret, a changed body, an old timestamp or an empty header is refused; an unsigned request returns 400 before touching data.
- **Allowance**: after 50 AI searches, `search_sales_policy` is refused with a clear message while `get_my_plan` still works. The meter is per company, so another company is unaffected.
- **With Neon**:
  - `get_my_plan` shows Free, and only admins get upgrade links.
   - A verified checkout event upgrades **only that company**, a repeat is ignored, and a cancellation downgrades it to Free.
- **Hermetic hardening tests** (no Stripe or Neon): non-admin refusal before Stripe, demoted-link refusal, spoofed metadata, duplicate/out-of-order events, signature rejection, wrong-org/user requestState retries, and 20 concurrent confirmed upgrades with one checkout session.

## Tenant isolation

The company and plan come only from the verified token and from server-side records, never from anything the client sends. RLS is forced on `company_plans` and `stripe_checkout_sessions`, and the meter is named from the verified company (`org:<orgId>`). The webhook first verifies the Stripe signature, then resolves the company and plan with SECURITY DEFINER functions over the **server-side checkout-session/subscription mapping** created at checkout time; Stripe metadata and any client-supplied reference are **untrusted** and must never decide the tenant or plan. It then sets `app.tenant_id` for that transaction before writing, so plan changes are applied only inside the matching company's RLS transaction. No tool, resource or prompt takes a company or plan as input, so no tool can set either one.

## Pending verification

The Worker is deployed and `GET /mcp` returns `401` as expected, so unauthenticated access is blocked. Claude and ChatGPT both answered `get_my_plan` correctly on the Free plan; no paid upgrade result is claimed here:

- **Live client tests**: Claude and ChatGPT custom MCP server both returned the Free plan, `0/300` tool calls, `0/50` AI searches and admin upgrade links. `claude.png` and `chatgpt.png` still need to be saved in this folder from those screens.
- **Stripe test-mode secrets**: all four (`STRIPE_SECRET_KEY`, `STRIPE_WEBHOOK_SECRET`, `STRIPE_PRICE_TEAM`, `STRIPE_PRICE_BUSINESS`) are set on the deployed Worker. Checkout uses test prices of `$49/month` and `$199/month`.
- **Remote billing migrations**: `db/migrations/0013_billing.sql` and `db/migrations/0014_billing_sessions.sql` are applied to both Neon databases.
- **Stripe webhook verification in test mode**: **pending**. A real test-mode upgrade, limit hit and resulting plan change still need to be exercised end to end in both clients.
- **Submission checklist**: **pending** until screenshots are saved and the remaining items are completed in GitHub Desktop by hand.

## Reflection

- What I learned: Stripe plans, per-company usage limits, and a webhook that has no tenant.
- What was hard, and how I got past it: resolving the company for a webhook safely, without a SECURITY DEFINER shortcut.
- What I will learn next on my own: the capstone.
