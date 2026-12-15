import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { lookupRole } from "./auth";
import { type ConfirmationGate } from "./confirmation";
import { type Db, type ForTenant, safeDbErrorForLog } from "./db";
import { type TenantContext, type TenantEnvelope, envelope, lookupPlacement } from "./tenant";
import { createTenantRouter } from "./tenant-router";
import { ensureDefaultAccount, resolveSetup, tradePnl } from "./trades";
import { READ_ONLY, dbError, toolError, untrusted } from "./tool-helpers";

/**
 * BULK TRADE IMPORTS with Cloudflare Queues.
 *
 *   bulk_import_trades (tool)  checks the CSV, records the import, sends the rows to the
 *                              trade-imports queue in batches of 50, answers at once
 *   queue consumer (Worker)    handles each batch in the background, retrying on failure;
 *                              a message that keeps failing goes to the DLQ
 *   get_import_status (tool)   rows done, rows failed and why, finished or not
 *
 * Every message carries the TENANT ENVELOPE (company, user, request id). The consumer
 * runs long after the tool call, so it trusts nothing: it re-checks that the user is
 * still a member, that the import belongs to that company, and writes through the tenant
 * router, so row-level security applies exactly as in a tool call.
 */

export const CSV_HEADER = ["closed_at", "symbol", "side", "quantity", "entry_price", "exit_price", "setup"] as const;
export const MAX_ROWS = 2000;
export const MAX_CSV_CHARS = 200_000;
export const BATCH_ROWS = 50;

export interface ImportRow {
  row: number;
  closed_at: string;
  symbol: string;
  side: string;
  quantity: string;
  entry_price: string;
  exit_price: string;
  setup: string;
}
export interface ImportMessage {
  envelope: TenantEnvelope;
  importId: string;
  rows: ImportRow[];
}

/** A small CSV reader: commas, double-quoted fields ("a, b" and "" for a quote), CRLF or LF. */
export function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let field = "";
  let row: string[] = [];
  let quoted = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i]!;
    if (quoted) {
      if (c === '"' && text[i + 1] === '"') {
        field += '"';
        i++;
      } else if (c === '"') quoted = false;
      else field += c;
    } else if (c === '"') quoted = true;
    else if (c === ",") {
      row.push(field);
      field = "";
    } else if (c === "\n" || c === "\r") {
      if (c === "\r" && text[i + 1] === "\n") i++;
      row.push(field);
      field = "";
      if (row.some((f) => f.trim() !== "")) rows.push(row);
      row = [];
    } else field += c;
  }
  row.push(field);
  if (row.some((f) => f.trim() !== "")) rows.push(row);
  return rows;
}

/** Checks one row's fields; returns the problem, or null if it can be tried. */
function checkRow(r: ImportRow): string | null {
  if (!/^\d{4}-\d{2}-\d{2}/.test(r.closed_at) || Number.isNaN(Date.parse(r.closed_at))) return `closed_at "${r.closed_at}" isn't a date.`;
  if (!r.symbol || r.symbol.length > 20) return "symbol is empty or too long.";
  const side = r.side.toLowerCase();
  if (!["buy", "sell", "long", "short"].includes(side)) return `side "${r.side}" must be buy, sell, long or short.`;
  const q = Number(r.quantity);
  if (!Number.isFinite(q) || q <= 0) return `quantity "${r.quantity}" must be a positive number.`;
  const entry = Number(r.entry_price);
  if (!Number.isFinite(entry) || entry <= 0) return `entry_price "${r.entry_price}" must be a positive number.`;
  const exit = Number(r.exit_price);
  if (!Number.isFinite(exit) || exit <= 0) return `exit_price "${r.exit_price}" must be a positive number.`;
  if (r.setup && r.setup.length > 60) return "setup is too long (max 60 characters).";
  return null;
}

/** Registers the import tools. The consumer lives in index.ts (the Worker's queue handler). */
export function registerImportTools(
  server: McpServer,
  deps: { forTenant: ForTenant; tenant: TenantContext; queue: Queue<ImportMessage>; confirmation?: ConfirmationGate },
): void {
  const { forTenant, tenant, queue, confirmation } = deps;

  server.registerTool(
    "bulk_import_trades",
    {
      title: "Import trades from CSV",
      description:
        `Import many closed trades at once from CSV text with the header ${CSV_HEADER.join(",")} (one trade per row, ` +
        `closed_at as YYYY-MM-DD, side as buy/sell or long/short, up to ${MAX_ROWS} rows). The import runs in the background: ` +
        "this returns an import_id at once, and get_import_status reports progress, finished rows and failed rows with reasons. " +
        "Confirm with the user before importing.",
      inputSchema: z.object({
        csv: z
          .string()
          .min(10)
          .max(MAX_CSV_CHARS, `CSV is limited to ${MAX_CSV_CHARS} characters; split it into several imports.`)
          .describe("The CSV text, header row first."),
        confirmationToken: z.string().min(1).max(2048).optional(),
      }),
      outputSchema: z.object({ import_id: z.string(), rows: z.number(), batches: z.number() }),
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    },
    async (args, ctx) => {
      const { csv } = args;
      const [header, ...lines] = parseCsv(csv);
      const got = (header ?? []).map((h) => h.trim().toLowerCase());
      if (got.join(",") !== CSV_HEADER.join(",")) {
        return toolError(`The first line must be exactly: ${CSV_HEADER.join(",")}. It was: ${got.join(",") || "(empty)"}. Fix the header and try again.`);
      }
      if (lines.length === 0) return toolError("The CSV has a header but no rows.");
      if (lines.length > MAX_ROWS) return toolError(`That's ${lines.length} rows; the limit is ${MAX_ROWS} per import.`);
      if (confirmation) {
        const gate = await confirmation.require(
          ctx,
          "bulk_import_trades",
          args as unknown as Record<string, unknown>,
          "IMPORT",
          `Import ${lines.length} trades into ${tenant.orgId}'s journal?`,
        );
        if (!gate.ok) return gate.result;
      }

      const rows: ImportRow[] = lines.map((f, i) => ({
        row: i + 1,
        closed_at: (f[0] ?? "").trim(),
        symbol: (f[1] ?? "").trim(),
        side: (f[2] ?? "").trim(),
        quantity: (f[3] ?? "").trim(),
        entry_price: (f[4] ?? "").trim(),
        exit_price: (f[5] ?? "").trim(),
        setup: (f[6] ?? "").trim(),
      }));
      // Validate every row up front so a bad file fails before anything is queued.
      for (const r of rows) {
        const problem = checkRow(r);
        if (problem) return toolError(`Row ${r.row}: ${problem}`);
      }
      const importId = crypto.randomUUID();
      try {
        await forTenant(tenant, (db) =>
          db.query(`INSERT INTO imports (org_id, import_id, created_by, total_rows) VALUES ($1, $2, $3, $4)`, [
            tenant.orgId,
            importId,
            tenant.userId,
            rows.length,
          ]),
        );
        const messages: { body: ImportMessage }[] = [];
        for (let i = 0; i < rows.length; i += BATCH_ROWS) {
          messages.push({ body: { envelope: envelope(tenant), importId, rows: rows.slice(i, i + BATCH_ROWS) } });
        }
        // sendBatch takes at most 100 messages; 2,000 rows / 50 = 40, well within it.
        await queue.sendBatch(messages);
        const text = `Import ${importId} started: ${rows.length} rows in ${messages.length} batch(es), running in the background. Check progress with get_import_status.`;
        return { content: [{ type: "text", text }], structuredContent: { import_id: importId, rows: rows.length, batches: messages.length } };
      } catch (error) {
        return dbError(error);
      }
    },
  );

  server.registerTool(
    "get_import_status",
    {
      title: "Import status",
      description:
        "How a bulk trade import is going: rows done, rows failed (with the first few reasons) and whether it has finished. " +
        "Use the import_id that bulk_import_trades returned.",
      inputSchema: z.object({ import_id: z.string().uuid().describe("The import_id from bulk_import_trades.") }),
      outputSchema: z.object({
        import_id: z.string(),
        total_rows: z.number(),
        done: z.number(),
        failed: z.number(),
        pending: z.number(),
        finished: z.boolean(),
        failures: z.array(z.object({ row: z.number(), error: z.string() })),
      }),
      annotations: READ_ONLY,
    },
    async ({ import_id }) => {
      try {
        const status = await forTenant(tenant, async (db) => {
          const [imp] = await db.query<{ total_rows: number }>(`SELECT total_rows FROM imports WHERE org_id = $1 AND import_id = $2`, [
            tenant.orgId,
            import_id,
          ]);
          if (!imp) return null;
          const [counts] = await db.query<{ done: number; failed: number }>(
            `SELECT count(*) FILTER (WHERE status = 'done')::int AS done, count(*) FILTER (WHERE status = 'failed')::int AS failed
             FROM import_rows WHERE org_id = $1 AND import_id = $2`,
            [tenant.orgId, import_id],
          );
          // Only the first 10 failures: enough to see the pattern, small enough for the context.
          const failures = await db.query<{ row: number; error: string }>(
            `SELECT row_no AS row, error FROM import_rows
             WHERE org_id = $1 AND import_id = $2 AND status = 'failed' ORDER BY row_no LIMIT 10`,
            [tenant.orgId, import_id],
          );
          return { total_rows: imp.total_rows, done: counts!.done, failed: counts!.failed, failures };
        });
        // The same answer for "no such import" and "another company's import".
        if (!status) return toolError(`No import ${import_id} was found in your company.`);
        const pending = status.total_rows - status.done - status.failed;
        const finished = pending === 0;
        const text =
          `Import ${import_id}: ${status.done} done, ${status.failed} failed, ${pending} pending of ${status.total_rows}` +
          (finished ? " (finished)." : " (still running).") +
          (status.failures.length
            ? `\nFirst failures:\n${untrusted("CSV import", status.failures.map((f) => `- row ${f.row}: ${f.error}`).join("\n"))}` +
              (status.failed > status.failures.length ? `\n…and ${status.failed - status.failures.length} more.` : "")
            : "");
        return {
          content: [{ type: "text", text }],
          structuredContent: { import_id, ...status, pending, finished },
        };
      } catch (error) {
        return dbError(error);
      }
    },
  );
}

// ---------------------------------------------------------------------------------------
// Queue consumer
// ---------------------------------------------------------------------------------------

/**
 * Handles one row inside the batch's transaction. Returns what happened, for the log.
 *
 * Idempotent: a row already in import_rows was handled by an earlier delivery, so it's
 * skipped. Otherwise the trade (if the row is valid) and the row's result are written in
 * the same transaction, so they're kept or lost together. If two deliveries race, the
 * second one's INSERT hits the primary key, its message is retried, and on the retry the
 * row is skipped.
 */
async function handleRow(db: Db, orgId: string, importId: string, r: ImportRow): Promise<"done" | "failed" | "skipped"> {
  const [seen] = await db.query(`SELECT 1 FROM import_rows WHERE org_id = $1 AND import_id = $2 AND row_no = $3`, [orgId, importId, r.row]);
  if (seen) return "skipped";

  // A savepoint per row: a row whose insert fails rolls back only itself.
  await db.query("SAVEPOINT row_start");
  const problem = checkRow(r);
  if (problem) {
    await db.query("ROLLBACK TO SAVEPOINT row_start");
    await db.query(`INSERT INTO import_rows (org_id, import_id, row_no, status, error) VALUES ($1, $2, $3, 'failed', $4)`, [
      orgId,
      importId,
      r.row,
      problem.slice(0, 500),
    ]);
    return "failed";
  }
  try {
    const raw = r.side.toLowerCase();
    const side = raw === "long" ? "buy" : raw === "short" ? "sell" : raw;
    const accountId = await ensureDefaultAccount(db, orgId);
    const setupId = r.setup ? await resolveSetup(db, orgId, r.setup) : null;
    await db.query(
      `INSERT INTO trades (org_id, trade_id, account_id, setup_id, symbol, side, quantity, entry_price, exit_price, closed_at, pnl)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)`,
      [
        orgId,
        crypto.randomUUID(),
        accountId,
        setupId,
        r.symbol.toUpperCase(),
        side,
        Number(r.quantity),
        Number(r.entry_price),
        Number(r.exit_price),
        r.closed_at,
        tradePnl(side, Number(r.entry_price), Number(r.exit_price), Number(r.quantity)),
      ],
    );
    await db.query("RELEASE SAVEPOINT row_start");
    await db.query(`INSERT INTO import_rows (org_id, import_id, row_no, status) VALUES ($1, $2, $3, 'done')`, [orgId, importId, r.row]);
    return "done";
  } catch (error) {
    await db.query("ROLLBACK TO SAVEPOINT row_start");
    const message = error instanceof Error ? error.message.slice(0, 500) : "database error";
    await db.query(`INSERT INTO import_rows (org_id, import_id, row_no, status, error) VALUES ($1, $2, $3, 'failed', $4)`, [
      orgId,
      importId,
      r.row,
      message,
    ]);
    return "failed";
  }
}

/**
 * The Worker's queue handler for trade-imports. Per message:
 *   - membership revoked, or the import isn't this company's -> ack (retrying won't help)
 *   - a database or network error -> retry the message (up to max_retries, then the DLQ);
 *     rows that were already committed are skipped on the retry
 *   - bad rows are recorded as failed and are NOT a reason to retry
 */
export async function consumeImports(batch: MessageBatch<ImportMessage>, env: Env): Promise<void> {
  const router = createTenantRouter(env);
  for (const message of batch.messages) {
    const { envelope: who, importId, rows } = message.body;
    try {
      const role = await lookupRole(env.AUTH_DB, who.orgId, who.userId);
      if (!role) {
        console.warn("import dropped: user no longer a member", { org: who.orgId, requestId: who.requestId });
        message.ack();
        continue;
      }
      const placement = await lookupPlacement(env, who.orgId);
      const ctx = { orgId: who.orgId, ...placement };
      const outcome = await router(ctx, async (db) => {
        const [mine] = await db.query(`SELECT 1 FROM imports WHERE org_id = $1 AND import_id = $2`, [who.orgId, importId]);
        if (!mine) return null; // not this company's import: RLS hides it
        const tally = { done: 0, failed: 0, skipped: 0 };
        for (const r of rows) {
          const currentRole = await lookupRole(env.AUTH_DB, who.orgId, who.userId);
          if (!currentRole) return { cancelled: true as const };
          tally[await handleRow(db, who.orgId, importId, r)]++;
        }
        return tally;
      });
      if (!outcome) console.warn("import dropped: not this company's import", { org: who.orgId, requestId: who.requestId });
      else if ("cancelled" in outcome) console.warn("import stopped: user no longer a member", { org: who.orgId, requestId: who.requestId });
      else console.log("import batch", { org: who.orgId, requestId: who.requestId, ...outcome });
      message.ack();
    } catch (error) {
      console.error("import batch failed", { org: who.orgId, requestId: who.requestId, ...safeDbErrorForLog(error) });
      message.retry();
    }
  }
}

/**
 * The Worker's queue handler for trade-imports-dlq. A message lands here after its
 * retries ran out, so its rows will never be written: mark each one failed with a
 * reason, so get_import_status can finish instead of waiting forever. (A dead-letter
 * queue with no consumer keeps messages for four days, then deletes them.)
 *
 * No role check here on purpose: this only records a failure for rows the import
 * already owns (row-level security keeps it to that company), and finishing the
 * import's bookkeeping is right even if the user was removed since.
 */
export async function consumeDeadLetters(batch: MessageBatch<ImportMessage>, env: Env): Promise<void> {
  const router = createTenantRouter(env);
  for (const message of batch.messages) {
    const { envelope: who, importId, rows } = message.body;
    try {
      const placement = await lookupPlacement(env, who.orgId);
      await router({ orgId: who.orgId, ...placement }, async (db) => {
        for (const r of rows) {
          // INSERT only, never UPDATE (least privilege, as in handleRow); a row handled
          // by an earlier delivery keeps its real result.
          await db.query(
            `INSERT INTO import_rows (org_id, import_id, row_no, status, error)
             VALUES ($1, $2, $3, 'failed', $4)
             ON CONFLICT (org_id, import_id, row_no) DO NOTHING`,
            [who.orgId, importId, r.row, "This row ran out of retries. Check the row and import it again."],
          );
        }
      });
      message.ack();
    } catch (error) {
      console.error("dead-letter batch failed, will retry", { org: who.orgId, requestId: who.requestId, ...safeDbErrorForLog(error) });
      message.retry();
    }
  }
}
