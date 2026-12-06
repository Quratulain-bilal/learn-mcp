import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { type Db, type ForTenant, safeDbErrorForLog } from "./db";
import { type TenantContext } from "./tenant";
import { READ_ONLY, dbError, toolError, markdownTable, untrusted } from "./tool-helpers";

/**
 * CORE TRADING-JOURNAL TOOLS (capstone core).
 *
 *   log_trade            one closed trade; resolves the setup name to its row (3NF)
 *   list_trades          recent trades, newest first, paginated
 *   get_performance      headline stats: trades, win rate, total PnL, best/worst
 *   get_equity_curve     cumulative PnL over time (small, for the equity widget)
 *   get_trade_calendar   one month as a day grid: trade count + PnL per day
 *   analyze_setup        per-setup stats, so the trader learns which setup works
 *
 * Every query goes through forTenant(), which sets app.tenant_id for ONE transaction,
 * so row-level security applies even if a WHERE org_id = $1 were forgotten — and no tool
 * ever takes a company or user id as input.
 */

const symbolSchema = z
  .string()
  .min(1)
  .max(24)
  .regex(/^[A-Za-z0-9.\-/:]+$/, "symbol may contain letters, digits and . - / : only.")
  .describe("Ticker or instrument, e.g. AAPL or EURUSD.");

const priceSchema = z.number().positive().finite();

/** PnL of a closed trade in account currency: long profits when price rises, short when it falls. */
export function tradePnl(side: string, entry: number, exit: number, quantity: number): number {
  const raw = side === "sell" || side === "short" ? (entry - exit) * quantity : (exit - entry) * quantity;
  return Math.round(raw * 100) / 100;
}

/** The company's first account, created on first use — shared by log_trade and the CSV consumer. */
export async function ensureDefaultAccount(db: Db, orgId: string): Promise<string> {
  const [existing] = await db.query<{ account_id: string }>(
    `SELECT account_id FROM accounts WHERE org_id = $1 ORDER BY created_at LIMIT 1`,
    [orgId],
  );
  if (existing) return existing.account_id;
  const accountId = crypto.randomUUID();
  await db.query(`INSERT INTO accounts (org_id, account_id, name, broker, currency) VALUES ($1, $2, 'Main account', NULL, 'USD')`, [orgId, accountId]);
  return accountId;
}

/** 3NF lookup: setup names live in `setups`; trades store only the id. Creates it on first use. */
export async function resolveSetup(db: Db, orgId: string, name: string): Promise<string | null> {
  const [found] = await db.query<{ setup_id: string }>(`SELECT setup_id FROM setups WHERE org_id = $1 AND lower(name) = lower($2)`, [orgId, name]);
  if (found) return found.setup_id;
  const newId = crypto.randomUUID();
  await db.query(`INSERT INTO setups (org_id, setup_id, name) VALUES ($1, $2, $3) ON CONFLICT DO NOTHING`, [orgId, newId, name]);
  const [after] = await db.query<{ setup_id: string }>(`SELECT setup_id FROM setups WHERE org_id = $1 AND lower(name) = lower($2)`, [orgId, name]);
  return after?.setup_id ?? null;
}

export function registerTradeTools(
  server: McpServer,
  deps: { forTenant: ForTenant; tenant: TenantContext },
): void {
  const { forTenant, tenant } = deps;

  server.registerTool(
    "log_trade",
    {
      title: "Log a closed trade",
      description:
        "Record ONE closed trade in the journal: instrument, side, quantity, entry and exit price, close time and optional setup name. " +
        "PnL is calculated for you (long profits from a price rise, short from a price fall). " +
        "The setup name is created the first time it is used and reused afterwards, so stats per setup stay consistent. " +
        "For many trades at once use bulk_import_trades instead.",
      inputSchema: z.object({
        symbol: symbolSchema,
        side: z.enum(["buy", "sell", "long", "short"]).describe("buy/long = profits from a price rise; sell/short = profits from a price fall."),
        quantity: z.number().positive().finite().describe("Size of the position (> 0)."),
        entry_price: priceSchema,
        exit_price: priceSchema,
        closed_at: z
          .string()
          .regex(/^\d{4}-\d{2}-\d{2}([T ]\d{2}:\d{2}(:\d{2})?(Z|[+-]\d{2}:?\d{2})?)?$/, "closed_at must be YYYY-MM-DD or an ISO date-time.")
          .describe("When the trade closed, e.g. 2026-12-01 or 2026-12-01T15:30:00Z."),
        setup: z.string().min(1).max(60).optional().describe("Your setup name, e.g. breakout-retest. Optional but recommended."),
        note: z.string().max(1000).optional().describe("Short free-text note about the trade."),
      }),
      outputSchema: z.object({
        trade_id: z.string(),
        symbol: z.string(),
        side: z.string(),
        pnl: z.number(),
        setup: z.string().nullable(),
      }),
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    },
    async (args) => {
      const side = args.side === "long" ? "buy" : args.side === "short" ? "sell" : args.side;
      const pnl = tradePnl(side, args.entry_price, args.exit_price, args.quantity);
      const tradeId = crypto.randomUUID();
      try {
      const created = await forTenant(tenant, async (db) => {
        // One default account per company: CSV imports and log_trade share it unless
        // the trader adds more accounts later.
        const accountId = await ensureDefaultAccount(db, tenant.orgId);
        // 3NF: the setup is a row; trades store only its id.
        const setupId = args.setup ? await resolveSetup(db, tenant.orgId, args.setup) : null;
        await db.query(
          `INSERT INTO trades (org_id, trade_id, account_id, setup_id, symbol, side, quantity, entry_price, exit_price, closed_at, pnl, note)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)`,
          [
            tenant.orgId,
            tradeId,
            accountId,
            setupId,
            args.symbol.toUpperCase(),
            side,
            args.quantity,
            args.entry_price,
            args.exit_price,
            args.closed_at,
            pnl,
            args.note ?? null,
          ],
        );
        return { setup: setupId ? args.setup! : null };
      });
        const text = `Logged ${args.symbol.toUpperCase()} ${side}: PnL ${pnl >= 0 ? "+" : ""}${pnl}${created.setup ? `, setup ${created.setup}` : ""}.`;
        return {
          content: [{ type: "text", text }],
          structuredContent: { trade_id: tradeId, symbol: args.symbol.toUpperCase(), side, pnl, setup: created.setup },
        };
      } catch (error) {
        console.error("log_trade failed", safeDbErrorForLog(error));
        return dbError(error);
      }
    },
  );

  server.registerTool(
    "list_trades",
    {
      title: "List trades",
      description:
        "The company's most recent closed trades, newest first: symbol, side, size, prices, close time, PnL and setup. " +
        "Filter by symbol or setup, or page through with limit/offset. For headline numbers use get_performance.",
      inputSchema: z.object({
        symbol: z.string().min(1).max(24).optional().describe("Only this symbol (case-insensitive)."),
        setup: z.string().min(1).max(60).optional().describe("Only this setup name (case-insensitive)."),
        limit: z.number().int().min(1).max(100).default(25).describe("Page size, max 100."),
        offset: z.number().int().min(0).default(0),
      }),
      outputSchema: z.object({ trades: z.array(z.record(z.string(), z.unknown())), total: z.number(), returned: z.number() }),
      annotations: READ_ONLY,
    },
    async (args) => {
      try {
        const result = await forTenant(tenant, async (db) => {
          const where: string[] = [`t.org_id = $1`];
          const params: unknown[] = [tenant.orgId];
          if (args.symbol) where.push(`lower(t.symbol) = lower($${params.push(args.symbol)})`);
          if (args.setup) where.push(`lower(s.name) = lower($${params.push(args.setup)})`);
          const whereSql = where.join(" AND ");
          const [countRow] = await db.query<{ total: number }>(
            `SELECT count(*)::int AS total FROM trades t LEFT JOIN setups s ON s.org_id = t.org_id AND s.setup_id = t.setup_id WHERE ${whereSql}`,
            params,
          );
          const limitIdx = params.push(args.limit);
          const offsetIdx = params.push(args.offset);
          const rows = await db.query(
            `SELECT t.symbol, t.side, t.quantity, t.entry_price, t.exit_price, t.closed_at, t.pnl, s.name AS setup
             FROM trades t LEFT JOIN setups s ON s.org_id = t.org_id AND s.setup_id = t.setup_id
             WHERE ${whereSql}
             ORDER BY t.closed_at DESC LIMIT $${limitIdx} OFFSET $${offsetIdx}`,
            params,
          );
          return { rows, total: countRow?.total ?? 0 };
        });
        const text = result.rows.length
          ? `${result.total} trade(s) match; showing ${result.rows.length}:\n${markdownTable(result.rows)}`
          : "No trades match those filters yet.";
        return { content: [{ type: "text", text }], structuredContent: { trades: result.rows, total: result.total, returned: result.rows.length } };
      } catch (error) {
        return dbError(error);
      }
    },
  );

  server.registerTool(
    "get_performance",
    {
      title: "Trading performance summary",
      description:
        "Headline journal stats: number of trades, win rate, total PnL, average win, average loss, best and worst trade, " +
        "optionally for one symbol or setup or a date range. Use this before get_equity_curve for a trend.",
      inputSchema: z.object({
        symbol: z.string().min(1).max(24).optional(),
        setup: z.string().min(1).max(60).optional(),
        from: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "from must be YYYY-MM-DD").optional(),
        to: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "to must be YYYY-MM-DD").optional(),
      }),
      outputSchema: z.object({
        trades: z.number(),
        wins: z.number(),
        losses: z.number(),
        win_rate_pct: z.number(),
        total_pnl: z.number(),
        avg_win: z.number(),
        avg_loss: z.number(),
        best_trade: z.number(),
        worst_trade: z.number(),
      }),
      annotations: READ_ONLY,
    },
    async (args) => {
      try {
        const stats = await forTenant(tenant, async (db) => {
          const where: string[] = [`t.org_id = $1`];
          const params: unknown[] = [tenant.orgId];
          if (args.symbol) where.push(`lower(t.symbol) = lower($${params.push(args.symbol)})`);
          if (args.setup) where.push(`lower(s.name) = lower($${params.push(args.setup)})`);
          if (args.from) where.push(`t.closed_at >= $${params.push(args.from)}::date`);
          if (args.to) where.push(`t.closed_at < ($${params.push(args.to)}::date + interval '1 day')`);
          const [row] = await db.query<{
            trades: number;
            wins: number;
            losses: number;
            total_pnl: number | null;
            avg_win: number | null;
            avg_loss: number | null;
            best_trade: number | null;
            worst_trade: number | null;
          }>(
            `SELECT count(*)::int AS trades,
                    count(*) FILTER (WHERE t.pnl > 0)::int AS wins,
                    count(*) FILTER (WHERE t.pnl < 0)::int AS losses,
                    coalesce(sum(t.pnl), 0) AS total_pnl,
                    avg(t.pnl) FILTER (WHERE t.pnl > 0) AS avg_win,
                    avg(t.pnl) FILTER (WHERE t.pnl < 0) AS avg_loss,
                    max(t.pnl) AS best_trade,
                    min(t.pnl) AS worst_trade
             FROM trades t LEFT JOIN setups s ON s.org_id = t.org_id AND s.setup_id = t.setup_id
             WHERE ${where.join(" AND ")}`,
            params,
          );
          return row!;
        });
        const winRate = stats.trades ? Math.round((stats.wins / stats.trades) * 1000) / 10 : 0;
        const text =
          stats.trades === 0
            ? "No trades yet — log a trade or import a CSV first."
            : `${stats.trades} trades · win rate ${winRate}% · total PnL ${Number(stats.total_pnl)} · ` +
              `avg win ${Math.round(Number(stats.avg_win ?? 0) * 100) / 100} · avg loss ${Math.round(Number(stats.avg_loss ?? 0) * 100) / 100} · ` +
              `best ${stats.best_trade} · worst ${stats.worst_trade}.`;
        return {
          content: [{ type: "text", text }],
          structuredContent: {
            trades: stats.trades,
            wins: stats.wins,
            losses: stats.losses,
            win_rate_pct: winRate,
            total_pnl: Math.round(Number(stats.total_pnl) * 100) / 100,
            avg_win: Math.round(Number(stats.avg_win ?? 0) * 100) / 100,
            avg_loss: Math.round(Number(stats.avg_loss ?? 0) * 100) / 100,
            best_trade: Number(stats.best_trade ?? 0),
            worst_trade: Number(stats.worst_trade ?? 0),
          },
        };
      } catch (error) {
        return dbError(error);
      }
    },
  );

  server.registerTool(
    "get_equity_curve",
    {
      title: "Equity curve",
      description:
        "Cumulative PnL over time as a compact series (date, daily PnL, running balance), newest last. " +
        "Use it for 'how has my account been trending' questions and for the equity-curve widget. Limited to 180 points.",
      inputSchema: z.object({
        from: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "from must be YYYY-MM-DD").optional(),
        to: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "to must be YYYY-MM-DD").optional(),
      }),
      outputSchema: z.object({ points: z.array(z.object({ date: z.string(), day_pnl: z.number(), equity: z.number() })), capped: z.boolean() }),
      annotations: READ_ONLY,
    },
    async (args) => {
      try {
        const curve = await forTenant(tenant, async (db) => {
          const params: unknown[] = [tenant.orgId];
          let where = `org_id = $1`;
          if (args.from) where += ` AND closed_at >= $${params.push(args.from)}::date`;
          if (args.to) where += ` AND closed_at < ($${params.push(args.to)}::date + interval '1 day')`;
          const days = await db.query<{ date: string; day_pnl: number; equity: number }>(
            `WITH daily AS (
               SELECT date_trunc('day', closed_at)::date AS d, sum(pnl) AS day_pnl
               FROM trades WHERE ${where} GROUP BY 1 ORDER BY 1
             )
             SELECT d::text AS date, day_pnl, sum(day_pnl) OVER (ORDER BY d) AS equity FROM daily LIMIT 181`,
            params,
          );
          return days;
        });
        const capped = curve.length > 180;
        const points = (capped ? curve.slice(-180) : curve).map((p) => ({
          date: p.date,
          day_pnl: Math.round(Number(p.day_pnl) * 100) / 100,
          equity: Math.round(Number(p.equity) * 100) / 100,
        }));
        const text = points.length
          ? `${points.length} daily point(s)${capped ? " (capped to the most recent 180)" : ""}; latest equity ${points[points.length - 1]!.equity}.`
          : "No trades in that range — nothing to plot yet.";
        return { content: [{ type: "text", text }], structuredContent: { points, capped } };
      } catch (error) {
        return dbError(error);
      }
    },
  );

  server.registerTool(
    "get_trade_calendar",
    {
      title: "Trade calendar for a month",
      description:
        "One month as a calendar grid: for each day, how many trades were closed and the day's PnL (green ≥ 0, red < 0). " +
        "Used by the calendar widget. Defaults to the current month.",
      inputSchema: z.object({
        month: z
          .string()
          .regex(/^\d{4}-\d{2}$/, "month must be YYYY-MM, e.g. 2026-12.")
          .optional()
          .describe("YYYY-MM; defaults to the current month."),
      }),
      outputSchema: z.object({
        month: z.string(),
        days: z.array(z.object({ date: z.string(), trades: z.number(), pnl: z.number() })),
        total_trades: z.number(),
        total_pnl: z.number(),
      }),
      annotations: READ_ONLY,
    },
    async (args) => {
      const month = args.month ?? new Date().toISOString().slice(0, 7);
      try {
        const days = await forTenant(tenant, async (db) =>
          db.query<{ date: string; trades: number; pnl: number }>(
            `SELECT to_char(date_trunc('day', closed_at), 'YYYY-MM-DD') AS date,
                    count(*)::int AS trades, coalesce(sum(pnl), 0) AS pnl
             FROM trades
             WHERE org_id = $1 AND to_char(closed_at AT TIME ZONE 'UTC', 'YYYY-MM') = $2
             GROUP BY 1 ORDER BY 1`,
            [tenant.orgId, month],
          ),
        );
        const totalTrades = days.reduce((sum, d) => sum + d.trades, 0);
        const totalPnl = Math.round(days.reduce((sum, d) => sum + Number(d.pnl), 0) * 100) / 100;
        const text = days.length
          ? `${month}: ${totalTrades} trades, total PnL ${totalPnl}. Active days:\n${untrusted("calendar", days.map((d) => `- ${d.date}: ${d.trades} trade(s), ${Number(d.pnl)}`).join("\n"))}`
          : `No trades closed in ${month}.`;
        return {
          content: [{ type: "text", text }],
          structuredContent: {
            month,
            days: days.map((d) => ({ date: d.date, trades: d.trades, pnl: Math.round(Number(d.pnl) * 100) / 100 })),
            total_trades: totalTrades,
            total_pnl: totalPnl,
          },
        };
      } catch (error) {
        return dbError(error);
      }
    },
  );

  server.registerTool(
    "analyze_setup",
    {
      title: "Analyze a trading setup",
      description:
        "Per-setup statistics from your own journal: trades, win rate, total and average PnL, best and worst trade. " +
        "With no setup name, lists every setup ranked by total PnL — so you can see which setup actually makes money.",
      inputSchema: z.object({ setup: z.string().min(1).max(60).optional().describe("One setup name; omit to rank ALL setups.") }),
      outputSchema: z.object({ setups: z.array(z.record(z.string(), z.unknown())) }),
      annotations: READ_ONLY,
    },
    async (args) => {
      try {
        const rows = await forTenant(tenant, async (db) => {
          const params: unknown[] = [tenant.orgId];
          let filter = "";
          if (args.setup) filter = `AND lower(s.name) = lower($${params.push(args.setup)})`;
          return db.query(
            `SELECT s.name AS setup, count(*)::int AS trades,
                    count(*) FILTER (WHERE t.pnl > 0)::int AS wins,
                    round(count(*) FILTER (WHERE t.pnl > 0)::numeric / count(*) * 100, 1) AS win_rate_pct,
                    round(coalesce(sum(t.pnl), 0), 2) AS total_pnl,
                    round(coalesce(avg(t.pnl), 0), 2) AS avg_pnl,
                    round(coalesce(max(t.pnl), 0), 2) AS best_trade,
                    round(coalesce(min(t.pnl), 0), 2) AS worst_trade
             FROM setups s
             LEFT JOIN trades t ON t.org_id = s.org_id AND t.setup_id = s.setup_id
             WHERE s.org_id = $1 ${filter}
             GROUP BY s.name ORDER BY sum(t.pnl) NULLS LAST DESC, s.name`,
            params,
          );
        });
        const filtered = args.setup ? `Setup "${args.setup}":` : "Setups ranked by total PnL:";
        const text = rows.length
          ? `${filtered}\n${markdownTable(rows)}`
          : args.setup
            ? `No setup named "${args.setup}" exists yet. Log a trade with this setup first.`
            : "No setups yet — add a setup name when you log a trade.";
        return { content: [{ type: "text", text }], structuredContent: { setups: rows } };
      } catch (error) {
        return dbError(error);
      }
    },
  );

  server.registerTool(
    "get_news",
    {
      title: "Market news",
      description:
        "Latest market news headlines, optionally filtered by instrument symbol, from the Forex Factory news feed. " +
        "Use it to context the market around a trade, or to prepare a weekly review. Read-only.",
      inputSchema: z.object({
        symbol: symbolSchema.optional(),
        limit: z.number().int().min(1).max(50).default(20).describe("How many headlines to return, max 50."),
      }),
      outputSchema: z.object({
        items: z.array(
          z.object({
            title: z.string(),
            source: z.string(),
            url: z.string(),
            published_at: z.string(),
          }),
        ),
      }),
      annotations: READ_ONLY,
    },
    async (args) => {
      const url = "https://www.forex-factory.com/rss/news";
      const res = await fetch(url);
      const xml = await res.text();
      const items = [];
      const parts = xml.split("<item>").slice(1).map((x) => x.split("</item>")[0]);
      for (const it of parts) {
        if (!it) continue;
        const tStart = it.indexOf("<title>") + 7;
        const tEnd = it.indexOf("</title>");
        const t = tStart >= 0 && tEnd > tStart ? it.slice(tStart, tEnd) : "";
        const lStart = it.indexOf("<link>") + 6;
        const lEnd = it.indexOf("</link>");
        const l = lStart >= 0 && lEnd > lStart ? it.slice(lStart, lEnd) : "";
        const pStart = it.indexOf("<pubDate>") + 9;
        const pEnd = it.indexOf("</pubDate>");
        const pubDate = pStart >= 0 && pEnd > pStart ? it.slice(pStart, pEnd) : "";
        if (args.symbol && !it.toLowerCase().includes(args.symbol.toLowerCase())) continue;
        items.push({ title: t, source: new URL(l).hostname, url: l, published_at: pubDate });
        if (items.length >= (args.limit ?? 20)) break;
      }
      const text = items.length
        ? items.length + " headline(s):" + " | " + items.map((i) => "- " + i.published_at + ": " + i.title + " (" + i.source + ")").join(" | ")
        : "No news items were returned by that feed.";
      return { content: [{ type: "text", text }], structuredContent: { items } };
    },
  );
}
