import { describe, expect, it } from "vitest";
import { clientAs, hasDatabase, tenantCtx } from "./helpers";

// The demo company has the sample data; "empty-co-test" has none. Same user, different company.
const demo = clientAs(tenantCtx({ userId: "ali", orgId: "demo" }));
const other = clientAs(tenantCtx({ userId: "ali", orgId: "empty-co-test" }));

describe.skipIf(!hasDatabase)("company isolation (needs Neon)", () => {
  it("list_trades returns nothing for a company with no data", async () => {
    const theirs = await other.callTool("list_trades", {});
    expect(theirs.structuredContent.trades ?? []).toEqual([]);
  });

  it("the same tool gives the demo company its own data", async () => {
    const mine = await demo.callTool("list_trades", {});
    expect(mine.structuredContent.trades.length).toBeGreaterThan(0);
  });

  it("get_performance shows zeros for an empty company", async () => {
    const theirs = await other.callTool("get_performance", {});
    expect(theirs.structuredContent.total_pnl ?? 0).toBe(0);
  });
});
