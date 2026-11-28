import { env } from "cloudflare:workers";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Db, ForTenant } from "../src/db";
import { APPROVAL_EVENT, type ReportParams } from "../src/sales-report";
import { asOwner, clientAs, fallbackToken, hasDatabase, LATEST_PROTOCOL, sealedToken, stubForTenant, tenantCtx } from "./helpers";

/** Adds a user and their membership to the local D1, so the Workflow's membership check passes. */
async function makeMember(orgId: string, userId: string, role = "admin") {
  const now = new Date().toISOString();
  await env.AUTH_DB.batch([
    env.AUTH_DB.prepare(
      `INSERT OR IGNORE INTO "user" (id, name, email, emailVerified, createdAt, updatedAt) VALUES (?, ?, ?, 0, ?, ?)`,
    ).bind(userId, userId, `${userId}@example.com`, now, now),
    env.AUTH_DB.prepare(`INSERT OR IGNORE INTO organization (id, name, slug, createdAt) VALUES (?, ?, ?, ?)`).bind(orgId, orgId, orgId, now),
    env.AUTH_DB.prepare(`INSERT INTO member (id, organizationId, userId, role, createdAt) VALUES (?, ?, ?, ?, ?)`).bind(
      crypto.randomUUID(),
      orgId,
      userId,
      role,
      now,
    ),
  ]);
}

const until = async <T>(read: () => Promise<T>, done: (v: T) => boolean, seconds = 60): Promise<T> => {
  for (let i = 0; i < seconds; i++) {
    const v = await read();
    if (done(v)) return v;
    await new Promise((r) => setTimeout(r, 1000));
  }
  throw new Error("timed out waiting for the report");
};

/** A fake Workflow records events so the confirmation gate can be tested without Neon. */
function fakeWorkflow(events: string[]) {
  return {
    create: async () => {},
    get: async () => ({
      status: async () => ({ status: "queued" }),
      sendEvent: async (event: { type: string }) => events.push(event.type),
    }),
  } as unknown as Workflow<ReportParams>;
}

const reportForTenant: ForTenant = (_ctx, fn) =>
  fn({
    query: async (sql: string) =>
      sql.includes("SELECT year, stage")
        ? [{ year: 2025, stage: "awaiting_approval", summary: null, approved_by: null }]
        : [],
  } as unknown as Db);

function reportClient(capabilities?: Record<string, unknown>) {
  const events: string[] = [];
  const client = clientAs(
    tenantCtx({ orgId: "confirm-report", userId: "admin-u" }),
    reportForTenant,
    capabilities,
    { reports: fakeWorkflow(events) },
  );
  return { client, events };
}

/** Existing database tests use the two-call fallback, which works in every client. */
async function confirmedReport(client: ReturnType<typeof clientAs>, tool: string, args: Record<string, unknown>, phrase: string) {
  const first = await client.callTool(tool, args);
  expect(first.resultType).toBeUndefined();
  const token = fallbackToken(first);
  expect((first.content?.[0]?.text ?? "").toLowerCase()).toContain(phrase.toLowerCase());
  return client.callTool(tool, { ...args, confirmationToken: token });
}

describe("report confirmations (no database needed)", () => {
  it("a modern client confirms starting a report with verified state", async () => {
    const { client } = reportClient({ elicitation: { form: {} } });
    const first = await client.callTool("start_sales_report", { year: 2025 }, LATEST_PROTOCOL);
    expect(first.resultType).toBe("input_required");
    expect(first.requestState).toEqual(expect.any(String));
    expect(JSON.stringify(first.inputRequests)).toContain("Type REPORT to confirm");
    const accepted = await client.callTool("start_sales_report", { year: 2025 }, LATEST_PROTOCOL, {
      requestState: sealedToken(first),
      inputResponses: { confirm: { action: "accept", content: { confirmation: "REPORT" } } },
    });
    expect(accepted.structuredContent).toMatchObject({ year: 2025 });
    expect(accepted.structuredContent.report_id).toEqual(expect.any(String));
  });

  it("a modern client confirms publishing with PUBLISH, and a member is refused before elicitation", async () => {
    const { client, events } = reportClient({ elicitation: { form: {} } });
    const first = await client.callTool("approve_report", { report_id: "12345678" }, LATEST_PROTOCOL);
    expect(first.resultType).toBe("input_required");
    const accepted = await client.callTool("approve_report", { report_id: "12345678" }, LATEST_PROTOCOL, {
      requestState: sealedToken(first),
      inputResponses: { confirm: { action: "accept", content: { confirmation: "PUBLISH" } } },
    });
    expect(accepted.isError).toBeFalsy();
    expect(events).toEqual([APPROVAL_EVENT]);

    const member = clientAs(
      tenantCtx({ orgId: "confirm-report", userId: "member-u", role: "member" }),
      stubForTenant,
      { elicitation: { form: {} } },
      { reports: fakeWorkflow(events) },
    );
    const denied = await member.callTool("approve_report", { report_id: "12345678" }, LATEST_PROTOCOL);
    expect(denied.resultType).not.toBe("input_required");
    expect(denied.isError).toBe(true);
    expect(denied.content[0].text).toContain("Forbidden (403)");
    expect(events).toHaveLength(1);
  });

  it("a client without elicitation uses a fallback token for both report tools", async () => {
    const { client } = reportClient();
    const started = await confirmedReport(client, "start_sales_report", { year: 2025 }, "Type REPORT");
    expect(started.structuredContent.year).toBe(2025);
    const approved = await confirmedReport(client, "approve_report", { report_id: "12345678" }, "Type PUBLISH");
    expect(approved.structuredContent).toMatchObject({ approved: true });
  });
});

describe.skipIf(!hasDatabase)("generate_sales_report Workflow (needs Neon)", () => {
  // The demo company: 145 orders in 2025, so the Workflow reads two pages (100 + 45).
  const userId = `reporter-${crypto.randomUUID().slice(0, 6)}`;
  const admin = clientAs(tenantCtx({ orgId: "demo", userId }));
  const member = clientAs(tenantCtx({ orgId: "demo", userId, role: "member" }));
  const started: string[] = [];
  beforeAll(() => makeMember("demo", userId));
  afterAll(async () => {
    if (started.length) await asOwner(`DELETE FROM reports WHERE report_id = ANY($1)`, [started]);
  });

  it("builds the report in durable steps, waits for approval, then publishes", { timeout: 180_000 }, async () => {
    const start = await confirmedReport(admin, "start_sales_report", { year: 2025 }, "Type REPORT");
    const id = start.structuredContent.report_id;
    started.push(id);

    const ready = await until(
      () => admin.callTool("get_report_status", { report_id: id }),
      (r) => r.structuredContent?.stage === "awaiting_approval",
      120,
    );
    const report = ready.structuredContent.report;
    expect(report.orders).toBe(145);
    expect(report.months).toHaveLength(12);
    // The report agrees with the live summary tool.
    const summary = await admin.callTool("get_sales_summary", { group_by: "month", from: "2025-01-01", to: "2025-12-31" });
    expect(report.revenue).toBe(summary.structuredContent.total.revenue);
    expect(report.topProducts).toHaveLength(5);

    // Only an admin may approve.
    const refused = await member.callTool("approve_report", { report_id: id });
    expect(refused.content[0].text).toContain("Forbidden (403)");

    expect((await confirmedReport(admin, "approve_report", { report_id: id }, "Type PUBLISH")).isError).toBeFalsy();
    const published = await until(
      () => admin.callTool("get_report_status", { report_id: id }),
      (r) => r.structuredContent?.stage === "published",
    );
    expect(published.structuredContent.run_status).toBe("complete");
    // Approving twice is refused politely: it's no longer awaiting approval.
    expect((await admin.callTool("approve_report", { report_id: id })).content[0].text).toContain("not awaiting approval");
  });

  it("another company can't see or approve this company's report", async () => {
    const start = await confirmedReport(admin, "start_sales_report", { year: 2024 }, "Type REPORT");
    const id = start.structuredContent.report_id;
    started.push(id);
    const nosy = clientAs(tenantCtx({ orgId: "someone-else", userId }));
    expect((await nosy.callTool("get_report_status", { report_id: id })).content[0].text).toContain("was found in your company");
    expect((await nosy.callTool("approve_report", { report_id: id })).content[0].text).toContain("was found in your company");
  });

  it("a run started by someone who's no longer a member stops without being marked failed", { timeout: 120_000 }, async () => {
    const ghost = clientAs(tenantCtx({ orgId: "demo", userId: "never-a-member" }));
    const start = await confirmedReport(ghost, "start_sales_report", { year: 2025 }, "Type REPORT");
    const id = start.structuredContent.report_id;
    started.push(id);
    const stopped = await until(
      () => admin.callTool("get_report_status", { report_id: id }),
      (r) => r.structuredContent?.run_status === "errored",
      90,
    );
    expect(stopped.structuredContent.error).toContain("no longer a member");
    expect(stopped.structuredContent.stage).not.toBe("failed");
    expect(stopped.structuredContent.stage).not.toBe("published");
    expect(stopped.structuredContent.report).toBeNull();
  });

  it("a report cancelled while waiting does not publish even if a late approval arrives", { timeout: 180_000 }, async () => {
    const start = await confirmedReport(admin, "start_sales_report", { year: 2025 }, "Type REPORT");
    const id = start.structuredContent.report_id;
    started.push(id);
    await until(
      () => admin.callTool("get_report_status", { report_id: id }),
      (r) => r.structuredContent?.stage === "awaiting_approval",
      120,
    );
    await asOwner(`UPDATE reports SET stage = 'cancelled' WHERE report_id = $1`, [id]);
    // Bypass approve_report's own guard: this is a stale approval already in flight.
    await (await env.SALES_REPORT.get(id)).sendEvent({ type: APPROVAL_EVENT, payload: { approvedBy: userId } });
    const stopped = await until(
      () => admin.callTool("get_report_status", { report_id: id }),
      (r) => r.structuredContent?.run_status === "errored",
      90,
    );
    expect(stopped.structuredContent.error).toContain("cancelled");
    const [row] = await asOwner(`SELECT stage, approved_by FROM reports WHERE report_id = $1`, [id]);
    expect(row).toMatchObject({ stage: "cancelled", approved_by: null });
  });
});
