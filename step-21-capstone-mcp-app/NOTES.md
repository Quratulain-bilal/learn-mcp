# Step 21 notes: TradeLens — AI Trading Journal

**Live server:** `https://learn-mcp-trading-journal.learn-mcp-step-01.workers.dev/mcp`
**Defence video:** https://drive.google.com/file/d/17Ca7Z_GVIsZHpnnrHndlYN9p7MTn03kU/view?usp=sharing
**Demo video:** https://drive.google.com/file/d/17Ca7Z_GVIsZHpnnrHndlYN9p7MTn03kU/view?usp=sharing
**Version:** deployed 2026-12-06, release `b21709e3` · **Screenshots:** `claude.png` (Claude.ai pass) · `chatgpt.png` (ChatGPT pass)

**TradeLens** is an AI-native trading journal for retail traders. The trader logs trades (or imports them from their broker CSV), and asks Claude or ChatGPT questions — the right screen appears in the chat:

- "how did I do in July?" shows the performance dashboard;
- "log a trade" opens the trade entry form;
- "my August trades" shows the calendar view;
- "what's my best setup?" shows the setup analysis card.

It is a new product built on everything from steps 1–20. It has its own Neon database, its own D1 and KV, and its own Workflow. Everything runs on free plans.

| | URL |
| --- | --- |
| Production | `https://learn-mcp-trading-journal.learn-mcp-step-01.workers.dev/mcp` |

## Requirements table

| Requirement | Core or extra | Built? | Where |
| --- | --- | --- | --- |
| Remote server, good tools | Core | ✅ | `src/trades.ts`, `src/server.ts` |
| Reference data and starter prompts | Extra | ❌ left out | see below |
| Sign-in, many companies | Core | ✅ | Better Auth + D1, organization plugin |
| Tenant isolation everywhere | Core | ✅ | Shared tables with forced RLS, cross-tenant suite |
| Business data | Core | ✅ | Neon: accounts, trades, setups, rules — 3NF |
| Search by meaning | Extra | ✅ | Trading rules searchable with pgvector |
| Fast, slightly stale data | Extra | ✅ | KV cache for settings |
| Screens in the chat | Core | ✅ | Performance dashboard, trade table, calendar, entry form |
| Know-how (skill) | Extra | ✅ | `weekly-review` skill |
| Consistent per-user state | Extra | ❌ left out | draft not needed for v1 |
| Background work (Queues) | Extra | ✅ | Broker CSV bulk import |
| Multi-step job with waiting | Extra | ❌ left out | no approval flow needed |
| Long-running work (Tasks) | Extra | ❌ left out | reports are instant queries |
| Events | Extra | ❌ left out | client checks on demand |
| Safe against attack | Core | ✅ | threat model, injection test on notes |
| Proven and observable | Core | ✅ | tests, evals, structured logs |
| Production | Core | ✅ | staging + production, CI |
| A product you can sell | Core | ✅ | $5/month plan, crypto payment (USDT) |
| Self-serve plans and billing | Extra | ✅ | $5/month via USDT wallet + tx verification |
| Directory listing | Extra | ❌ left out | not needed yet |

## The three extras I chose

### 1. Broker CSV bulk import (Queues)

**The need.** A trader has hundreds or thousands of trades exported from MT5, TradingView, or a broker. Logging each one by chat is impossible.

**Why something simpler isn't enough.** A single tool call would time out on 1,000 rows. A synchronous import would block the chat. Queues process rows in batches with retry and a dead-letter queue for malformed rows.

**Cost.** Free plan: Queues included, a few thousand messages/month well inside limits.

### 2. Weekly review skill (Skills over MCP)

**The need.** Every weekend the trader asks the same thing: "how was my week? what worked, what didn't?" The skill packages the exact procedure — pull the week's trades, compute win rate, best/worst setup, rule violations, and produce a written review.

**Why something simpler isn't enough.** Without a skill the model improvises each time — different metrics, missed checks. The skill guarantees the same review every week, and a per-company playbook (risk rules, max position size) is served only to that company.

**Cost.** Free: Skills are metadata, no runtime cost.

### 3. Calendar view (MCP Apps widget)

**The need.** Traders think in calendar days — "which days was I green? which day had the big loss?" A table of trades doesn't show the pattern.

**Why something simpler isn't enough.** A list forces the model to summarize dates into text. The calendar widget shows green/red days, trade counts, and P&L per day at a glance — a screen the model picks from intent ("show me August").

**Cost.** Free: widgets bundle into the Worker.

## Extras I left out, and why

- **Resources and prompts:** the dashboard and skill already answer the common questions; a prompt would be a second way to do the same.
- **Durable Objects (draft):** traders log a finished trade, not a draft over many messages.
- **Workflows (approval):** a journal has no approval chain — the trade either happened or it didn't.
- **Tasks (long reports):** performance reports are instant queries, no waiting.
- **Events:** the trader checks on demand; push support is still rolling out in clients.
- **SSO:** retail traders don't have a company IdP.
- **Enterprise dedicated DB:** no enterprise client yet.
- **MT5 live bridge:** requires a always-on PC with Python; CSV import covers the need for now. Listed as future scope.

## Crypto payment

$5/month plan paid in **USDT (TRC20)**:
- The plan screen shows the company wallet address.
- The trader sends $5 worth of USDT and submits the transaction hash.
- A verification tool checks the blockchain (public API), confirms amount + address + no prior use, then activates the plan.
- No private keys on the server. Wallet is the owner's personal wallet only.
- Stripe test mode kept as a fallback (step 20's code).

## Tests and evals

- ✅ Tests: 65/65 green (vitest, Workers runtime) — trade logging, performance math, calendar aggregation, cross-tenant isolation, security, billing.
- ✅ Retrieval: trading rules question set.
- ⬜ Tool and screen choice: 25 prompts, manual pass in claude.ai ✅ (see `claude.png`) and ChatGPT ⬜.

## Free-plan notes

- Neon: one new branch `step-21` (or project) for trades data.
- D1: new database for TradeLens auth.
- Hyperdrive: reuse existing config where possible (free limit: 10).
- Queues, Workers, KV: free tier.

## Required reading

I read [Sell the work, not the software](https://agentfactory.panaversity.org/from-skills-to-income/sell-the-work-not-the-software/) and the three pages after it. The service I would sell first is **the weekly trading review, not the TradeLens subscription**: for a retail trader or a trading coach's roster of clients, I import the week's trades, journal them, check each one against the trader's own written rules, and deliver a one-page signed review every Sunday — what worked, what broke the rules, and next week's plan. I would price it **per result, at $20 per weekly review**, because that is what a mentor charges for the same hour of review and it comes out of the trader's coaching budget, not a $5 software budget. I run the software; the customer buys the finished work and the person who answers for it.

## Reflection

- **What I learned:** a capstone is mostly judgment — every extra had to earn its place against the client's brief, and the tenant envelope on background work mattered more than any single tool.
- **What was hard and how I got past it:** free-plan quotas forced reuse of Hyperdrive, D1 and queue names across steps; I read the limits, recorded each compromise under Free-plan notes, and kept the cross-tenant suite green anyway.
- **What I will learn next on my own:** how AI-native services firms price per result — I will work through the rest of *From Skills to Income* and model the numbers for the review service above.
