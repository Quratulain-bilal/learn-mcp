# Distribution: getting this MCP app to customers

How a company finds, connects and pays for this server, and what has to be true before listing it in a directory. Everything here works on free plans. The only "payment" is Stripe **test mode**, which never charges a real card.

## 1. How a customer connects (today, free)

1. An admin signs up at `https://learn-mcp-step-20.<you>.workers.dev/` and creates their company (step 4 organization plugin).
2. In **claude.ai → Settings → Connectors → Add custom connector**, they paste `https://learn-mcp-step-20.<you>.workers.dev/mcp`. Claude runs the OAuth flow, and the user signs in and picks the company.
3. In **Claude Desktop**, the same connector syncs from their claude.ai account.
4. **ChatGPT Plugins** (called developer mode in older docs; needs a paid ChatGPT plan, so skipped in this bootcamp to stay free) uses the same URL. ChatGPT Plugins does not render MCP Apps widgets in this bootcamp, so every tool must keep a plain-text fallback alongside the widget.

Teammates are invited from the company's admin. Every user's calls count against the **company's** allowance.

## 2. Plans

| Plan | Price | Tool calls / month | AI searches / month |
| --- | --- | --- | --- |
| Free | $0 | 300 | 50 |
| Team | $49 | 3,000 | 500 |
| Business | $199 | 15,000 | 2,500 |

The prices live in the `plans` table (migration 0013). Stripe holds the matching recurring **Prices**.

## 3. Turning on Stripe test mode (optional, free)

Without these secrets everything still works: companies stay on Free and upgrade links say billing isn't set up.

1. Create a free Stripe account and stay in **Test mode**. You don't need to activate payments.
2. Create two products, "Team" ($49/month) and "Business" ($199/month), and copy their **price IDs** (`price_...`).
3. In **Developers → Webhooks**, add an endpoint `https://learn-mcp-step-20.<you>.workers.dev/stripe/webhook` with the events `checkout.session.completed`, `checkout.session.expired`, `customer.subscription.updated`, `customer.subscription.deleted` and `invoice.payment_failed`. Copy its signing secret (`whsec_...`).
4. Set the secrets (the server **refuses any key that doesn't start with `sk_test_`**):

   ```bash
   npx wrangler secret put STRIPE_SECRET_KEY      # sk_test_...
   npx wrangler secret put STRIPE_WEBHOOK_SECRET  # whsec_...
   npx wrangler secret put STRIPE_PRICE_TEAM      # price_...
   npx wrangler secret put STRIPE_PRICE_BUSINESS  # price_...
   ```

5. In the chat, ask "what plan are we on?". As an admin, click **Team**, pay with Stripe's test card `4242 4242 4242 4242` (any future date, any CVC). A minute later `get_my_plan` shows Team.

## 4. Why payment never happens in the chat

- A tool or widget only hands out a **signed, 30-minute link**: HMAC with the server secret, naming the company, admin and plan. The browser opens it with the standard `app.openLink`.
- The link sends the browser to **Stripe Checkout**, so card details go to Stripe only and never pass through the model, the widget or this server.
- A company's plan changes **only** through the Stripe webhook. Its signature is verified and must be at most 5 minutes old, and its event id is recorded so a retry is applied once.
- The webhook must derive the tenant and plan from a **server-side checkout-session/subscription record** created at checkout time. Stripe metadata and any client-supplied reference are **untrusted** and must never decide which company or plan is updated. Event ordering and idempotency must be enforced (compare subscription status timestamps and record handled event ids) so an older event cannot overwrite a newer plan. No tool can set a company or a plan.
- Upgrade links must use **URL-mode elicitation** when the client declares support for it, with a plain link/button fallback (the standard `app.openLink` path) for clients that do not. Sensitive payment URLs, including the signed checkout link, must **not be logged** in invocation logs, traces or audit records.

## 5. Connector-directory checklist

Checked against `.claude/skills/build-mcp-app/references/directory-checklist.md`:

| Area | Status |
| --- | --- |
| Auth | OAuth 2.1 with Client ID Metadata Documents preferred; dynamic client registration only as a fallback (Better Auth, step 4) ✅ |
| Tool annotations | Every tool has `title` and `readOnlyHint` / `destructiveHint` / `idempotentHint`; `openWorldHint` stays off because no tool reaches an outside system (checkout runs in the browser) ✅ |
| Tool names | All snake_case and under 64 characters ✅ |
| Widget layout | Inline, auto-resized, no nested scroll except the wide orders table, 44 px buttons in the plan widget, host theme colours ✅ (re-check contrast in both themes before submitting) |
| Theming | Host CSS variables through `useHostStyles`, light and dark ✅ |
| External links | Upgrade buttons use `app.openLink`. Add the Worker's origin to the connector's *Allowed link URIs* ✅ |
| Screenshots | 3–5 PNGs of widget responses (dashboard, orders table, order form, plan): **to do by hand** |
| Privacy policy and support contact | **To do**: a page and an email the directory can show |
| Custom domain | Optional and **paid**, so skipped; `workers.dev` works for testing |

The listing itself is submitted by hand through Anthropic's connector directory form. It is free, but it needs the screenshots, a privacy policy and a support contact, so it is left as a manual step.
