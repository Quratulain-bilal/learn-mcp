# CLIENT.md - TradeLens

> Draft: sections marked **TODO** need the real client conversation and demo results.
> Fill them in with what actually happened; do not invent feedback.

## The client

Retail traders and trading coaches who review their trades every week. Today they
journal in spreadsheets and lose the thread between broker CSVs, notes and rules.

## Discovery notes

- Pain: trades arrive as broker CSV files, the journal is inconsistent, and rule
  checks happen weeks late or never.
- They want the review where they already work: an AI assistant (Claude or ChatGPT),
  not another dashboard.
- A coach serves several clients, so one login can belong to several companies with
  different roles (admin, member).
- They need to see the week: performance, equity curve, calendar, and a written review.
- Payments should be self-serve, with a free tier to try.

## Proposal

An MCP app on Cloudflare Workers: trades in Neon Postgres with row-level security,
screens chosen from intent as MCP Apps widgets, background CSV imports through a
queue, a `weekly-review` skill, and Stripe (test mode) billing per company.

## Price

From `src/billing.ts`:

| Plan | Price | Tool calls / month | AI searches / month |
| --- | --- | --- | --- |
| Free | $0 | 300 | 50 |
| Team | $49 | 3,000 | 500 |
| Business | $199 | 15,000 | 2,500 |

Why this price: it is far below one hour of a trading coach's time, and the limits
match what a single trader or a small coaching roster uses in a month.

## Demo feedback

**TODO:** date, who attended, what they asked for, what they liked, what they want
changed. (One or two honest paragraphs.)

## Acceptance tests

| Test | Expected | Result |
| --- | --- | --- |
| Import a broker CSV | Valid rows are stored, invalid rows are reported with reasons | **TODO** (run it with the client) |
| Ask for performance | The performance widget appears from intent | **TODO** |
| Weekly review | The skill produces the review from real trades | **TODO** |
| Another company's data | Never visible, in any tool or screen | Proved in the fork: `test/isolation.test.ts`, `tests/tenancy/cross-tenant.test.ts` |
| Free plan limit | Further calls are refused after the limit, with an upgrade path | Proved in the fork: billing tests |
| Upgrade | Stripe test-mode checkout changes the company's plan | Test-mode only; **TODO** for the client demo |

## Handover

- `TRADER-GUIDE.md` (how to use it), `SECURITY.md` (threat model), `DISTRIBUTION.md` (plans and listing).
- Live server and screenshots: see `NOTES.md`.
