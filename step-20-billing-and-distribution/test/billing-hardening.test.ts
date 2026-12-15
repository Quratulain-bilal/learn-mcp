import { env } from "cloudflare:workers";
import type { ServerContext } from "@modelcontextprotocol/server";
import { describe, expect, it, vi } from "vitest";
import { handleCheckout, handleStripeWebhook, type Plan } from "../src/billing";
import { checkoutLink, verifyCheckoutToken } from "../src/billing";
import { step20StateCodec } from "../src/confirmation";
import { tenantCtx } from "./helpers";
import {
  acceptUpgradeRound,
  ALL_ELICITATION,
  clientAs,
  LATEST_PROTOCOL,
  URL_ELICITATION,
  isInputRequired,
  stubForTenant,
} from "./helpers";
import {
  billingAnswer,
  billingEnv,
  BillingState,
  installSqlFake,
  newBillingState,
  roleDb,
  seedPlan,
  seedSession,
  stripeFetch,
  stripeSign,
  StripeCall,
} from "./hermetic";
import { companyStateFor } from "../src/user-state";
import { uniqueOrg } from "./fixtures";

const webhook = async (event: object, secret = "whsec_hermetic_only") => {
  const body = JSON.stringify(event);
  return handleStripeWebhook(
    new Request("https://x/stripe/webhook", { method: "POST", body, headers: { "stripe-signature": await stripeSign(body, secret) } }),
    billingEnv(),
  );
};

const now = () => Math.floor(Date.now() / 1000);

function upgradeClient(
  orgId: string,
  userId: string,
  auth: ReturnType<typeof roleDb>,
  calls: StripeCall[],
  planFor?: (env: Env, orgId: string) => Promise<Plan>,
  role: "admin" | "member" = "admin",
) {
  const tenant = tenantCtx({ orgId, userId, role });
  const client = clientAs(tenant, stubForTenant, URL_ELICITATION, {
    authDb: auth.db,
    billing: {
      env: billingEnv({ AUTH_DB: auth.db }),
      meter: companyStateFor(env.USER_STATE, tenant),
      origin: "http://localhost",
      ...(planFor ? { planFor } : {}),
    },
  });
  vi.stubGlobal("fetch", stripeFetch("cs_test_hermetic", calls));
  return client;
}

describe("hermetic upgrade authorization", () => {
  it("refuses a non-admin before Stripe or the database is touched", async () => {
    const org = uniqueOrg("no-admin");
    const auth = roleDb(["member"]);
    const calls: StripeCall[] = [];
    const client = upgradeClient(org, "u", auth, calls, undefined, "member");
    try {
      const refused = await client.callTool("upgrade_plan", { plan: "team" }, LATEST_PROTOCOL);
      expect(refused.isError).toBe(true);
      expect(refused.content[0].text).toContain("Only an admin");
      expect(calls).toEqual([]);
      expect(auth.count()).toBe(0);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("the checkout link carries a jti used as the Stripe idempotency key, with no org or plan metadata", async () => {
    const org = uniqueOrg("jti");
    const tenant = tenantCtx({ orgId: org, userId: "u", role: "admin" });
    const state: BillingState = newBillingState();
    seedPlan(state, org);
    const auth = roleDb(["admin"]);
    const sql = installSqlFake(billingAnswer(state));
    const calls: StripeCall[] = [];
    vi.stubGlobal("fetch", stripeFetch("cs_test_jti", calls));
    try {
      const url = new URL(await checkoutLink("https://x.example", env.BETTER_AUTH_SECRET, tenant, "team"));
      const token = url.searchParams.get("t")!;
      const jti = (await verifyCheckoutToken(env.BETTER_AUTH_SECRET, token))!.jti;
      const response = await handleCheckout(new Request(url), billingEnv({ AUTH_DB: auth.db }));
      expect(response.status).toBe(303);
      expect(calls).toHaveLength(1);
      expect(calls[0]!.headers["idempotency-key"]).toBe(`checkout-${jti}`);
      expect(calls[0]!.body).toContain(`client_reference_id=${jti}`);
      expect(calls[0]!.body).toContain(`metadata%5Brequest_id%5D=${jti}`);
      expect(calls[0]!.body).not.toContain("metadata%5Borg_id%5D");
      expect(calls[0]!.body).not.toContain("metadata%5Bplan%5D");
      expect(state.sessions.get("cs_test_jti")).toMatchObject({ org_id: org, plan_id: "team", status: "pending" });
    } finally {
      vi.unstubAllGlobals();
      sql.restore();
    }
  });

  it("a demoted admin's checkout link is refused before Stripe is contacted", async () => {
    const org = uniqueOrg("demoted-link");
    const tenant = tenantCtx({ orgId: org, userId: "u", role: "admin" });
    const auth = roleDb(["member"]);
    const calls: StripeCall[] = [];
    vi.stubGlobal("fetch", stripeFetch("cs_test_no", calls));
    try {
      const url = await checkoutLink("https://x.example", env.BETTER_AUTH_SECRET, tenant, "team");
      const response = await handleCheckout(new Request(url), billingEnv({ AUTH_DB: auth.db }));
      expect(response.status).toBe(403);
      expect(calls).toEqual([]);
    } finally {
      vi.unstubAllGlobals();
    }
  });
});

describe("hermetic webhook: server-side lookup, idempotency and ordering", () => {
  it("spoofed client_reference_id and metadata cannot upgrade another company", async () => {
    const orgA = uniqueOrg("session-a");
    const orgB = uniqueOrg("session-b");
    const session = "cs_test_spoof";
    const state = newBillingState();
    seedPlan(state, orgA);
    seedPlan(state, orgB);
    seedSession(state, session, orgA, "team");
    await env.TENANT_CACHE.put(`billing:session:${session}`, JSON.stringify({ orgId: orgA, planId: "team" }));
    const sql = installSqlFake(billingAnswer(state));
    try {
      const response = await webhook({
        id: "evt_spoof",
        type: "checkout.session.completed",
        created: now(),
        data: {
          object: {
            id: session,
            payment_status: "paid",
            client_reference_id: orgB,
            customer: "cus_spoof",
            subscription: "sub_spoof",
            metadata: { org_id: orgB, plan: "business" },
          },
        },
      });
      expect(response.status).toBe(200);
      // The company comes from the server-side KV binding, never from the event's metadata.
      expect(sql.queries.some((q) => q.startsWith("UPDATE stripe_checkout_sessions"))).toBe(true);
      const tenantSet = sql.queries.findIndex((q) => q.startsWith("SELECT set_config('app.tenant_id'"));
      const planWrite = sql.queries.findIndex((q) => q.startsWith("INSERT INTO company_plans"));
      expect(tenantSet).toBeGreaterThan(-1);
      expect(planWrite).toBeGreaterThan(tenantSet);
      expect(state.plans.get(orgA)).toMatchObject({ plan_id: "team", status: "active" });
      expect(state.plans.get(orgB)).toMatchObject({ plan_id: "free", status: "active" });
      expect(state.sessions.get(session)).toMatchObject({ status: "completed", stripe_customer_id: "cus_spoof" });
    } finally {
      sql.restore();
    }
  });

  it("a duplicated event is recorded once and changes the plan once", async () => {
    const org = uniqueOrg("duplicate");
    const session = "cs_test_dup";
    const state = newBillingState();
    seedPlan(state, org);
    seedSession(state, session, org, "team");
    await env.TENANT_CACHE.put(`billing:session:${session}`, JSON.stringify({ orgId: org, planId: "team" }));
    const sql = installSqlFake(billingAnswer(state));
    const event = {
      id: "evt_dup",
      type: "checkout.session.completed",
      created: now(),
      data: { object: { id: session, payment_status: "paid", customer: "cus_dup", subscription: "sub_dup" } },
    };
    try {
      expect((await webhook(event)).status).toBe(200);
      expect((await webhook(event)).status).toBe(200);
      expect(state.events.size).toBe(1);
      expect(sql.queries.filter((q) => q.startsWith("INSERT INTO stripe_events"))).toHaveLength(2);
      expect(state.plans.get(org)).toMatchObject({ plan_id: "team", status: "active" });
      expect(state.sessions.get(session)?.status).toBe("completed");
    } finally {
      sql.restore();
    }
  });

  it("a stale event arriving later cannot downgrade the newer plan state", async () => {
    const org = uniqueOrg("stale");
    const subscription = "sub_stale";
    const state = newBillingState();
    seedPlan(state, org, { plan_id: "team", status: "active", stripe_subscription_id: subscription, last_event_created: now() });
    await env.TENANT_CACHE.put(`billing:subscription:${subscription}`, JSON.stringify({ orgId: org }));
    const sql = installSqlFake(billingAnswer(state));
    try {
      const newer = await webhook({
        id: "evt_newer",
        type: "customer.subscription.updated",
        created: now(),
        data: { object: { id: subscription, status: "active" } },
      });
      const older = await webhook({
        id: "evt_older",
        type: "invoice.payment.failed",
        created: now() - 60,
        data: { object: { id: "in_stale", subscription } },
      });
      expect(newer.status).toBe(200);
      expect(older.status).toBe(200);
      expect(state.plans.get(org)).toMatchObject({ plan_id: "team", status: "active" });
      expect(state.plans.get(org)!.last_event_created).toBeGreaterThanOrEqual(now() - 1);
    } finally {
      sql.restore();
    }
  });

  it("expired checkout sessions and failed invoices map to expired and past_due", async () => {
    const expiredOrg = uniqueOrg("expired");
    const failedOrg = uniqueOrg("failed");
    const session = "cs_test_expired";
    const subscription = "sub_failed";
    const state = newBillingState();
    seedPlan(state, expiredOrg);
    seedSession(state, session, expiredOrg, "team");
    seedPlan(state, failedOrg, { plan_id: "team", stripe_subscription_id: subscription });
    await env.TENANT_CACHE.put(`billing:session:${session}`, JSON.stringify({ orgId: expiredOrg, planId: "team" }));
    await env.TENANT_CACHE.put(`billing:subscription:${subscription}`, JSON.stringify({ orgId: failedOrg }));
    const sql = installSqlFake(billingAnswer(state));
    try {
      expect(
        (
          await webhook({
            id: "evt_expired",
            type: "checkout.session.expired",
            created: now(),
            data: { object: { id: session } },
          })
        ).status,
      ).toBe(200);
      expect(
        (
          await webhook({
            id: "evt_failed",
            type: "invoice.payment.failed",
            created: now(),
            data: { object: { id: "in_failed", subscription } },
          })
        ).status,
      ).toBe(200);
      expect(state.sessions.get(session)?.status).toBe("expired");
      expect(state.plans.get(expiredOrg)).toMatchObject({ plan_id: "team", status: "canceled" });
      expect(state.plans.get(failedOrg)).toMatchObject({ plan_id: "team", status: "past_due" });
    } finally {
      sql.restore();
    }
  });

  it("a bad signature is rejected before any database work", async () => {
    const state = newBillingState();
    const sql = installSqlFake(billingAnswer(state));
    try {
      const body = JSON.stringify({ id: "evt_bad", type: "checkout.session.completed", created: now(), data: { object: {} } });
      const wrongSecret = await handleStripeWebhook(
        new Request("https://x/stripe/webhook", { method: "POST", body, headers: { "stripe-signature": await stripeSign(body, "whsec_wrong") } }),
        billingEnv(),
      );
      const tampered = await handleStripeWebhook(
        new Request("https://x/stripe/webhook", {
          method: "POST",
          body: JSON.stringify({ id: "evt_tampered" }),
          headers: { "stripe-signature": await stripeSign(body) },
        }),
        billingEnv(),
      );
      expect(wrongSecret.status).toBe(400);
      expect(tampered.status).toBe(400);
      expect(sql.queries).toEqual([]);
      expect(state.events.size).toBe(0);
    } finally {
      sql.restore();
    }
  });
});

describe("hermetic upgrade elicitation and concurrency", () => {
  it("accepts a URL elicitation response, and refuses a retry bound to another org or user", async () => {
    const org = uniqueOrg("url-elicit");
    const otherOrg = uniqueOrg("url-other");
    const state = newBillingState();
    seedPlan(state, org);
    seedPlan(state, otherOrg);
    const auth = roleDb(["admin", "admin", "admin"]);
    const sql = installSqlFake(billingAnswer(state));
    const calls: StripeCall[] = [];
    const first = upgradeClient(org, "u-admin", auth, calls);
    try {
      const asked = await first.callTool("upgrade_plan", { plan: "team" }, LATEST_PROTOCOL);
      expect(isInputRequired(asked)).toBe(true);
      expect(asked.requestState).toEqual(expect.any(String));
      expect(JSON.stringify(asked.inputRequests.upgrade)).toContain("https://checkout.stripe.com/c/pay/cs_test_hermetic");
      expect(calls).toHaveLength(1);

      const accepted = await first.callTool("upgrade_plan", { plan: "team" }, LATEST_PROTOCOL, acceptUpgradeRound(asked));
      expect(accepted.structuredContent).toMatchObject({ plan: "team", status: "awaiting_payment" });
      expect(accepted.content[0].text).toContain("Stripe Checkout is open");

      const round = acceptUpgradeRound(asked);
      for (const ctx of [tenantCtx({ orgId: otherOrg, userId: "u-admin", role: "admin" }), tenantCtx({ orgId: org, userId: "u-other", role: "admin" })]) {
        const wrong = clientAs(ctx, stubForTenant, URL_ELICITATION, {
          authDb: auth.db,
          billing: { env: billingEnv({ AUTH_DB: auth.db }), meter: companyStateFor(env.USER_STATE, ctx), origin: "http://localhost" },
        });
        const reply = await wrong.rpc(
          "tools/call",
          { name: "upgrade_plan", arguments: { plan: "team" }, ...round },
          LATEST_PROTOCOL,
        );
        expect(reply.error?.message).toMatch(/requestState/i);
      }
      expect(calls).toHaveLength(1);
      expect(state.sessions.size).toBe(1);
    } finally {
      vi.unstubAllGlobals();
      sql.restore();
    }
  });

  it("twenty concurrent confirmed retries with a slow role recheck create one checkout session", async () => {
    const org = uniqueOrg("upgrade-race");
    const userId = "u-race";
    const tenant = tenantCtx({ orgId: org, userId, role: "admin" });
    const checkoutUrl = "https://checkout.stripe.com/c/pay/cs_test_hermetic";
    const state = newBillingState();
    seedPlan(state, org);
    const setupAuth = roleDb(["admin"]);
    const sql = installSqlFake(billingAnswer(state));
    const calls: StripeCall[] = [];
    vi.stubGlobal("fetch", stripeFetch("cs_test_hermetic", calls));
    try {
      const link = await checkoutLink("https://x.example", env.BETTER_AUTH_SECRET, tenant, "team");
      expect((await handleCheckout(new Request(link), billingEnv({ AUTH_DB: setupAuth.db }))).status).toBe(303);
      const codec = step20StateCodec(env.BETTER_AUTH_SECRET, org, userId);
      const requestState = await codec.mint({ tool: "upgrade_plan", plan: "team", url: checkoutUrl }, {} as ServerContext);

      let active = 0;
      let peak = 0;
      const roles = Array.from({ length: 20 }, () => "admin");
      const slowAuthDb = {
        prepare: () => ({
          bind: () => ({
            first: async () => {
              active++;
              peak = Math.max(peak, active);
              const role = roles.shift() ?? "admin";
              await new Promise((resolve) => setTimeout(resolve, 20));
              active--;
              return { role };
            },
          }),
        }),
      } as unknown as D1Database;
      const client = clientAs(tenant, stubForTenant, URL_ELICITATION, {
        authDb: slowAuthDb,
        billing: {
          env: billingEnv({ AUTH_DB: slowAuthDb }),
          meter: companyStateFor(env.USER_STATE, tenant),
          origin: "http://localhost",
        },
      });
      const round = { requestState, inputResponses: { upgrade: { action: "accept" } } };
      const replies = await Promise.all(
        Array.from({ length: 20 }, () => client.callTool("upgrade_plan", { plan: "team" }, LATEST_PROTOCOL, round)),
      );
      expect(peak).toBeGreaterThan(1);
      expect(calls).toHaveLength(1);
      expect(state.sessions.size).toBe(1);
      expect(replies.every((r) => r.structuredContent?.plan === "team" && r.structuredContent?.status === "awaiting_payment")).toBe(true);
      expect(state.plans.get(org)).toMatchObject({ plan_id: "free", status: "active" });
    } finally {
      vi.unstubAllGlobals();
      sql.restore();
    }
  });
});
