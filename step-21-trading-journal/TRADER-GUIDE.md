# TradeLens — The AI Trading Journal

**Your trading, in plain English. Just talk to it.**

TradeLens is an AI-powered trading journal that lives inside the chat apps you already use — Claude and ChatGPT. You don't open spreadsheets, you don't type formulas. You just *ask*.

> "Log a winning trade on AAPL."
> "What's my win rate this month?"
> "Which setup makes me the most money?"

...and it answers instantly — from **your** data, in **your** private journal.

---

## The problem it solves

Every trader knows they should keep a journal. Almost nobody does, because:

- **Spreadsheets are a chore.** Logging a trade takes 5 minutes; by week 3 you've stopped.
- **Stats are painful.** Profit factor, win rate by setup, expectancy — doing that by hand in Excel is slow and easy to get wrong.
- **You never review.** The numbers sit in a file you never open, so the same mistakes repeat.

TradeLens removes all three barriers. Logging takes one sentence. Analysis takes one question. Reviewing is a conversation.

---

## What you get

### 1. Instant trade logging
Tell it a trade in your own words — it fills in the rest.

```
Log a trade: AAPL long, 100 shares at $185.50, sold at $192.25 today,
setup: breakout, risk was $200, entered because it broke the morning high.
```

It records: symbol, side, quantity, entry/exit, dates, P&L, your setup, risk, and your reason. No forms.

### 2. Performance analytics on demand
Ask in plain English, get professional-grade stats:

```
What's my win rate and profit factor this month?
```
```
Compare my average win vs average loss.
```
```
How am I doing since October? Show total P&L.
```

### 3. Equity curve
```
Show my equity curve — am I actually growing or just lucky?
```
See your balance journey over time: steady climbs, drawdowns, and recovery.

### 4. Trade calendar
```
Show my December trade calendar with daily P&L.
```
A day-by-day view: which days you traded, which days you were flat, and what each day earned or lost. Great for spotting patterns ("I lose every Friday").

### 5. Setup analysis — find your edge
This is where journals pay for themselves:

```
Analyze my "breakout" setup — is it actually working?
```
```
Compare breakout vs pullback — which one should I trade more?
```

It tells you, per setup: how often you take it, win rate, total P&L, average R — so you double down on what works and kill what doesn't.

### 6. Market news, on tap
```
What's in the news today? Any forex or crypto headlines?
```
Live headlines pulled into your chat — no tab-switching while you plan entries.

### 7. Bulk import (from your broker or MT5 export)
Already have trades in a CSV? One prompt imports them all:

```
Import these trades from my broker export:
[paste CSV]
```

Then check what happened:
```
How did the import go — how many rows succeeded, any errors?
```

### 8. Team support (companies & members)
TradeLens works per company. You can invite people and manage roles:

```
Who are the members of my company?
```
```
Invite trader@example.com as a trader.
```
Everyone gets their **own** journal — one trader's data is never visible to another company.

### 9. Weekly review — your coach
The built-in **weekly-review** skill turns your week into a lesson:

```
Review my trading week — what went well, what didn't, and what should
I change next week?
```

It reads your actual trades and gives you a straight answer: best setup, worst habit, rule violations, and one concrete goal for next week.

### 10. Plans that grow with you
```
What plan am I on? How many tool calls do I have left this month?
```

Free to start. Upgrade any time:

```
I want to upgrade to the Team plan.
```

It opens a secure Stripe checkout — payment is always confirmed by you, never automatic.

---

## How to talk to it — complete conversation flows

**You don't need to know any tool names or technical terms.** Just talk like you're talking to a trading assistant. Claude reads the tools available to it and picks the right one itself. Your only job: answer its questions in plain words.

Below are real conversations, start to finish. Copy the trader's lines if you like — or just say it your own way.

---

### Flow 1: Your very first conversation (2 minutes)

**You:** Hi! I just connected my trading journal. What can you do for me?

**Claude:** *(lists what it can do — log trades, show stats, review your week, news, etc.)* You can start by telling me about a trade, or ask me anything about your trading history.

**You:** Okay, let's start. What's in my journal right now?

**Claude:** *(calls the schema tool)* Right now your journal has: 0 trades, 1 account, no setups yet. Want me to log your first trade?

**You:** Yes please.

---

### Flow 2: Logging a trade (the most important flow)

You have two options — **say it all at once**, or **let it ask you**.

#### Option A — one sentence (fastest)

**You:** Log a trade: AAPL long, 100 shares at $185.50, sold at $192.25, today. Setup was breakout, risk $200, I entered because it broke the morning high.

**Claude:** ✅ Logged. AAPL long 100 shares, entry $185.50 → exit $192.25, **+$675.00 P&L**, setup: breakout. Anything else?

#### Option B — guided, one answer at a time (if you don't remember all details)

**You:** I want to log a trade.

**Claude:** Sure. What symbol, and did you go long or short?

**You:** TSLA, short.

**Claude:** Got it. How many shares, and your entry price?

**You:** 50 shares at $340.

**Claude:** And the exit price and date?

**You:** Closed at $348.60 on December 2nd.

**Claude:** That's a **-$430 loss**. Do you have a setup name for it (like "pullback" or "breakout") and a risk amount?

**You:** Setup: pullback, risk was $150.

**Claude:** ✅ Logged: TSLA short 50 @ $340 → $348.60, **-$430**, setup: pullback. Want to log another, or see your performance?

---

### Flow 3: Asking for stats (any time, any wording)

You never need exact commands. Just ask like a human:

**You:** How am I doing overall?

**Claude:** *(calls performance tool)* You have 3 trades: 1 win, 2 losses. Win rate 33%, total P&L **+$245**, average win $675, average loss $430.

**You:** Which setup is actually working?

**Claude:** *(calls setup analysis)* Breakout: 2 trades, 50% win rate, +$245 total. Pullback: 1 trade, loss. Breakout is your better setup so far.

**You:** Show my equity curve.

**Claude:** *(returns the curve)* Here's your balance over time… [chart/table]

**You:** What happened on December 3rd?

**Claude:** *(checks calendar/trades)* You took one trade that day: NVDA long, lost $70.

**Plain-English cheat sheet:**

| You say | It does |
|---|---|
| "How am I doing?" | Win rate, P&L, profit factor |
| "Show my best/worst trades" | Sorted trade list |
| "Is my breakout setup working?" | Per-setup stats |
| "Show my equity curve" | Balance over time |
| "What did I trade this week?" | Calendar + list |
| "Any market news?" | Live headlines |

---

### Flow 4: Weekly review (your Friday habit)

**You:** Review my trading week.

**Claude:** *(reads all your trades, runs the weekly-review skill)* Here's your week:

- **Trades:** 5 | **P&L:** +$420 | **Win rate:** 60%
- **What went well:** You stuck to your $200 risk rule on every trade.
- **What didn't:** Your 2 pullback trades both lost — that setup is 0 for 2.
- **One goal for next week:** Skip pullback trades until you have 10 samples.

**You:** What rules did I break?

**Claude:** One trade on Dec 3 had no setup tag recorded, and one trade risked $250 (above your $200 rule).

---

### Flow 5: Importing your old trades (first-time setup)

**You:** I have 500 old trades in a CSV from my broker. How do I get them in?

**Claude:** Paste the CSV here (or upload the file) and I'll import it.

**You:** *(pastes the CSV)*

**Claude:** *(runs import)* Done — **487 imported, 13 skipped** (missing exit price). Want me to show you the failed rows so you can fix them?

**You:** Yes, show the failures.

---

### Flow 6: Team & account questions

**You:** Who else has access to my journal?

**Claude:** *(lists members)* You're the admin. One trader: sarah@fund.com.

**You:** Invite mike@fund.com as a trader.

**Claude:** ✅ Invitation sent to mike@fund.com as **trader**.

**You:** What plan am I on?

**Claude:** You're on the **Free** plan — 300 tool calls/month. Want to see the Team plan?

---

## The 3 rules that make it easy

1. **Talk normally.** "How did I do today?" works better than memorizing commands.
2. **Answer its questions.** When it asks "shares and price?" — just reply "100 at 185.50".
3. **Ask follow-ups freely.** "Why?" "Compare that with last month." "Show me the losers only." It keeps reading your journal.

That's the whole flow: **you speak like a human → it finds the right tool → your journal updates or your answer appears.**

---

## A day in the life with TradeLens

**Morning (2 min)**
> "Any market news I should know before the open?"

**During the session**
> "Log a trade: EURUSD long 0.5 lots at 1.0842, exited 1.0871, setup: pullback, risk $150."

**After close (1 min)**
> "How did I do today? Daily P&L and my running total."

**Friday evening (5 min)**
> "Review my trading week — what should I fix next week?"

**That's it.** Your journal is always up to date, your stats are always correct, and your review actually happens.

---

## Why traders trust it

| Concern | How TradeLens handles it |
|---|---|
| **"Is my data safe?"** | Your journal is private to your company. Row-level security means the server physically cannot return another company's rows. |
| **"Can AI mess up my numbers?"** | Every number comes from your logged trades, computed by the server — not guessed by the model. |
| **"What if I enter a bad trade?"** | It shows exactly what was recorded; you can log a correction. Nothing is hidden. |
| **"Do I need to know SQL/Excel?"** | No. If you can send a text message, you can use TradeLens. |
| **"Will it work in Claude AND ChatGPT?"** | Yes — it's a standard MCP server, portable across MCP clients. |

---

## Quick-start checklist

1. **Connect** the connector in Claude or ChatGPT (Settings → Connectors → add the server URL → sign in).
2. **Log your first trade** in your own words.
3. **Ask** "What's my performance?" — watch it work.
4. **Import** your older trades from CSV if you have them.
5. **Set a habit**: one log per trade, one review per week.

---

## Example questions to try

**Logging**
- "Log a trade: MSFT long 40 shares, bought $420.10, sold $431.00, breakout setup, risk $100."

**Analysis**
- "What's my profit factor?"
- "Show only my losing trades from December."
- "Which setup has the best win rate?"
- "What's my biggest win and biggest loss ever?"

**Discipline**
- "Did I break my $200 risk rule this week?"
- "How many trades did I take without a setup tag?"

**Planning**
- "Based on my history, what time of day do I perform best?"
- "Review my week and give me one goal."

**Account**
- "What plan am I on?"
- "Invite sarah@fund.com as a viewer."

---

## Troubleshooting

| Problem | Fix |
|---|---|
| "Your account was authorized, but… error when connecting" | Remove the connector, add it again, sign in fresh. |
| Tool says "you are no longer a member" | Your admin removed or demoted you — contact your company admin. |
| Import shows failures | Check the error column it returns — usually a missing date or bad price. |
| Nothing happens when I ask | Make sure the connector is **enabled** and you're signed in (Settings → Connectors). |

---

## The bottom line

**Before:** trades in a broker, stats in a spreadsheet you avoid, lessons never learned.
**After:** one sentence to log, one question to analyze, one prompt to review.

TradeLens turns your trading history from a file you *should* read into a conversation you *actually* have.

---

*TradeLens is the capstone project of the CCDV-F Bootcamp (Build and Sell MCP Apps, Part I) — a remote MCP server on Cloudflare Workers with multi-tenant isolation, OAuth, Neon Postgres, and MCP Apps.*
