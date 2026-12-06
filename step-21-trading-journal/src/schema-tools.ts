import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { type ForTenant } from "./db";
import type { TenantContext } from "./tenant";
import { READ_ONLY, dbError, toolError } from "./tool-helpers";

/**
 * describe_schema: the trading journal's own data dictionary, READ-ONLY. It answers
 * "how is my data organized, what does each table hold, how do the tables link" from
 * information_schema itself (never a copy that can drift), plus how many rows the
 * caller's company has in each table. The company comes from the verified tenant;
 * no tool argument can name another one.
 */

const TRADING_TABLES = ["accounts", "setups", "rules", "trades"] as const;

/** What each table is for, written for the model. */
const TABLE_NOTES: Record<(typeof TRADING_TABLES)[number], string> = {
  accounts: "One row per broker account of this company. A trade names its account by id, so the account name and broker are stored once.",
  setups: "One row per trading setup (e.g. \"breakout\"). A trade stores the setup id, never a repeated setup name (3NF).",
  rules: "One row per rule of the trader's playbook: a title and the rule text. The weekly-review skill reads the active ones.",
  trades:
    "One row per CLOSED trade: instrument, side, quantity, entry and exit price, close time and PnL. " +
    "It references its account and (optionally) its setup by id, so no names are duplicated.",
};

export function registerSchemaTool(server: McpServer, deps: { forTenant: ForTenant; tenant: TenantContext }): void {
  const { forTenant, tenant } = deps;
  const orgId = tenant.orgId;

  server.registerTool(
    "describe_schema",
    {
      title: "Describe the trading journal database",
      description:
        "Describe the normalized trading-journal schema: its tables, columns, primary keys, foreign keys and constraints, " +
        "plus how many rows the signed-in company has in each table. " +
        "Use it when the user asks how the journal is organized, what a table holds, or how trades link to accounts and setups, " +
        "before explaining an answer that comes from these tables, or to find the company id for npm run db:seed. " +
        "Pass `table` to describe just one table.",
      inputSchema: z.object({
        table: z.enum(TRADING_TABLES).optional().describe("Describe only this table. Omit it to describe all four."),
      }),
      outputSchema: z.object({
        tables: z.array(
          z.object({
            name: z.string(),
            purpose: z.string(),
            rowsInYourCompany: z.number(),
            columns: z.array(z.object({ name: z.string(), type: z.string(), nullable: z.boolean() })),
            constraints: z.array(z.object({ kind: z.string(), definition: z.string() })),
          }),
        ),
      }),
      annotations: READ_ONLY,
    },
    async ({ table }) => {
      const names = table ? [table] : [...TRADING_TABLES];
      try {
        const { columns, constraints, counts } = await forTenant(tenant, async (db) => {
          // The catalog describes the schema; it holds no company data.
          const columns = await db.query<{ table: string; name: string; type: string; nullable: boolean }>(
            `SELECT table_name AS table, column_name AS name, data_type AS type, is_nullable = 'YES' AS nullable
             FROM information_schema.columns
             WHERE table_schema = 'public' AND table_name = ANY($1::text[])
             ORDER BY table_name, ordinal_position`,
            [names],
          );
          const constraints = await db.query<{ table: string; kind: string; definition: string }>(
            `SELECT rel.relname AS table,
                    CASE con.contype WHEN 'p' THEN 'primary key' WHEN 'f' THEN 'foreign key'
                                     WHEN 'u' THEN 'unique' ELSE 'check' END AS kind,
                    pg_get_constraintdef(con.oid) AS definition
             FROM pg_constraint con
             JOIN pg_class rel     ON rel.oid = con.conrelid
             JOIN pg_namespace nsp ON nsp.oid = rel.relnamespace
             WHERE nsp.nspname = 'public' AND rel.relname = ANY($1::text[]) AND con.contype IN ('p', 'f', 'u', 'c')
             ORDER BY rel.relname, con.contype DESC, con.conname`,
            [names],
          );
          // Row counts for THIS company only. The table names are written here, not taken from input.
          const [counts] = await db.query<Record<string, number>>(
            `SELECT (SELECT count(*) FROM accounts WHERE org_id = $1)::int AS accounts,
                    (SELECT count(*) FROM setups  WHERE org_id = $1)::int AS setups,
                    (SELECT count(*) FROM rules   WHERE org_id = $1)::int AS rules,
                    (SELECT count(*) FROM trades  WHERE org_id = $1)::int AS trades`,
            [orgId],
          );
          return { columns, constraints, counts: counts ?? {} };
        });

        const tables = names.map((name) => ({
          name,
          purpose: TABLE_NOTES[name],
          rowsInYourCompany: counts[name] ?? 0,
          columns: columns.filter((c) => c.table === name).map(({ name, type, nullable }) => ({ name, type, nullable })),
          constraints: constraints.filter((c) => c.table === name).map(({ kind, definition }) => ({ kind, definition })),
        }));
        if (tables.every((t) => t.columns.length === 0)) {
          return toolError(
            "The trading tables don't exist yet. The server's owner needs to run the migrations (npm run db:migrate).",
          );
        }

        const empty = tables.every((t) => t.rowsInYourCompany === 0);
        const text =
          tables
            .map(
              (t) =>
                `## ${t.name} (${t.rowsInYourCompany} rows in your company)\n${t.purpose}\n` +
                `Columns: ${t.columns.map((c) => `${c.name} ${c.type}${c.nullable ? "" : " not null"}`).join(", ")}\n` +
                t.constraints.map((c) => `- ${c.kind}: ${c.definition}`).join("\n"),
            )
            .join("\n\n") +
          (empty
            ? `\n\nYour company has no data yet. The server's owner can load the sample data into it with \`npm run db:seed -- --org ${orgId}\`.`
            : "");
        return { content: [{ type: "text", text }], structuredContent: { tables } };
      } catch (error) {
        return dbError(error);
      }
    },
  );
}
