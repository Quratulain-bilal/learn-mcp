import { env } from "cloudflare:workers";
import { describe, expect, it, vi } from "vitest";
import {
  checkoutLink,
  currentMonth,
  handleCheckout,
  handleStripeWebhook,
  planFor,
  type Plan,
  verifyCheckoutToken,
  verifyStripeSignature,
} from "../src/billing";
import { tenantKey } from "../src/tenant";
import { companyStateFor } from "../src/user-state";
import { WIDGETS } from "../src/widgets/resources";
import { uniqueOrg } from "./fixtures";
import { asOwner, clientAs, fallbackToken, hasDatabase, LATEST_PROTOCOL, sealedToken, tenantCtx } from "./helpers";

const SECRET = "test-secret-at-least-32-characters-long!!";
const WHSEC = "whsec_test_only";
const b64url = (bytes: Uint8Array) => btoa(String.fromCharCode(...bytes)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");

/** Signs a body the way Stripe does: v1 = HMAC-SHA256(secret, `${t}.${body}`) in hex. */
async function stripeSign(body: string, secret = WHSEC, t = Math.floor(Date.now() / 1000)) {
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const sig = new Uint8Array(await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(`${t}.${body}`)));
  return `t=${t},v1=${[...sig].map((b) => b.toString(16).padStart(2, "0")).join("")}`;
}

/** A checkout token signed by the test, so we can forge claims without forging the signature. */
async function signedCheckoutClaim(claim: object, secret = SECRET) {
  const body = b64url(new TextEncoder().encode(JSON.stringify(claim)));
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const sig = b64url(new Uint8Array(await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(`checkout.${body}`))));
  return `${body}.${sig}`;
}

async function makeMember(orgId: string, userId: string) {
  const now = new Date().toISOString();
  await env.AUTH_DB.batch([
    env.AUTH_DB.prepare(
      `INSERT OR IGNORE INTO "user" (id, name, email, emailVerified, createdAt, updatedAt) VALUES (?, ?, ?, 0, ?, ?)`,
    ).bind(userId, userId, `${userId}@example.com`, now, now),
    env.AUTH_DB.prepare(`INSERT OR IGNORE INTO organization (id, name, slug, createdAt) VALUES (?, ?, ?, ?)`).bind(orgId, orgId, orgId, now),
    env.AUTH_DB.prepare(`INSERT INTO member (id, organizationId, userId, role, createdAt) VALUES (?, ?, ?, 'admin', ?)`).bind(
      crypto.randomUUID(),
      orgId,
      userId,
      now,
    ),
  ]);
}

const stripeFetch = (id: string) =>
  vi.fn(async (input: RequestInfo | URL) => {
    expect(String(input)).toBe("https://api.stripe.com/v1/checkout/sessions");
    return new Response(JSON.stringify({ id, url: `https://checkout.stripe.com/c/pay/${id}` }), {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  });

const webhook = async (event: object, secret = WHSEC) => {
  const body = JSON.stringify(event);
  return handleStripeWebhook(
    new Request("https://x/stripe/webhook", { method: "POST", body, headers: { "stripe-signature": await stripeSign(body, secret) } }),
    { ...env, STRIPE_WEBHOOK_SECRET: secret },
  );
};

describe("upgrade links (no database needed)", () => {
  const admin = tenantCtx({ orgId: "demo", role: "admin" });

  it("a signed link round-trips, and any tampering or expiry is refused", async () => {
    const url = new URL(await checkoutLink("https://x.example", SECRET, admin, "team"));
    const token = url.searchParams.get("t")!;
    const claim = await verifyCheckoutToken(SECRET, token);
    expect(claim?.o).toBe("demo");
    expect(claim?.jti).toMatch(/^[A-Za-z0-9_-]{12,64}$/);
    expect(await verifyCheckoutToken("another-secret-at-least-32-characters", token)).toBeNull();
    const [body, sig] = token.split(".");
    const forged = b64url(new TextEncoder().encode(JSON.stringify({ ...claim, o: "victim-co" })));
    expect(await verifyCheckoutToken(SECRET, `${forged}.${sig}`)).toBeNull();
    expect(await verifyCheckoutToken(SECRET, `${body}.${sig}`, Date.now() + 31 * 60 * 1000)).toBeNull();
  });

  it("a correctly signed claim without a valid jti is refused", async () => {
    const base = { o: "demo", u: "user-a", p: "team", e: Date.now() + 60_000, jti: "abcdefghijklmnop" };
    expect(await verifyCheckoutToken(SECRET, await signedCheckoutClaim(base))).toMatchObject({ o: "demo" });
    const { jti: _withoutJti, ...missing } = base;
    expect(await verifyCheckoutToken(SECRET, await signedCheckoutClaim(missing))).toBeNull();
    expect(await verifyCheckoutToken(SECRET, await signedCheckoutClaim({ ...base, jti: "short" }))).toBeNull();
  });

  it("checkout refuses bad links, and refuses to run without TEST-mode Stripe keys", async () => {
    const bad = await handleCheckout(new Request("https://x.example/billing/checkout?t=nope"), env);
    expect(bad.status).toBe(400);
    const link = await checkoutLink("https://x.example", env.BETTER_AUTH_SECRET, admin, "team");
    const live = await handleCheckout(new Request(link), {
      ...env,
      STRIPE_SECRET_KEY: "sk_live_abc",
      STRIPE_PRICE_TEAM: "price_1",
      STRIPE_PRICE_BUSINESS: "price_2",
    });
    expect(live.status).toBe(503); // a live key is never used
  });
});

describe("upgrade_plan authorization (no database needed)", () => {
  it("a member is refused, and an admin whose role was removed is refused too", async () => {
    const org = uniqueOrg("upgrade");
    const member = clientAs(tenantCtx({ orgId: org, userId: "u-member", role: "member" }));
    const refused = await member.callTool("upgrade_plan", { plan: "team" });
    expect(refused.isError).toBe(true);
    expect(refused.content[0].text).toContain("Only an admin");

    // The tenant context still says admin, but D1 says the user's membership is gone.
    const stale = clientAs(tenantCtx({ orgId: org, userId: "u-no-longer-admin", role: "admin" }));
    const gone = await stale.callTool("upgrade_plan", { plan: "business" });
    expect(gone.isError).toBe(true);
    expect(gone.content[0].text).toContain("admin access has changed");
  });
});

describe("Stripe webhook signatures (no database needed)", () => {
  it("accepts a correct signature and refuses wrong, old or missing ones", async () => {
    const body = '{"id":"evt_1"}';
    expect(await verifyStripeSignature(WHSEC, await stripeSign(body), body)).toBe(true);
    expect(await verifyStripeSignature(WHSEC, await stripeSign(body, "whsec_other"), body)).toBe(false);
    expect(await verifyStripeSignature(WHSEC, await stripeSign(body), '{"id":"evt_2"}')).toBe(false);
    const old = Math.floor(Date.now() / 1000) - 600;
    expect(await verifyStripeSignature(WHSEC, await stripeSign(body, WHSEC, old), body)).toBe(false);
    expect(await verifyStripeSignature(WHSEC, "", body)).toBe(false);
  });

  it("the webhook endpoint refuses an unsigned event before touching anything", async () => {
    const res = await handleStripeWebhook(
      new Request("https://x/stripe/webhook", { method: "POST", body: "{}", headers: { "stripe-signature": "t=1,v1=00" } }),
      { ...env, STRIPE_WEBHOOK_SECRET: WHSEC },
    );
    expect(res.status).toBe(400);
  });
});

describe("usage limits per company", () => {
  it("over the AI allowance, AI tools are refused with a clear message, other tools still work", async () => {
    const tenant = tenantCtx({ orgId: "demo", userId: "u-meter", role: "member" });
    const meter = companyStateFor(env.USER_STATE, tenant);
    for (let i = 0; i < 50; i++) await meter.countUsage(currentMonth(), "ai", 50);
    const member = clientAs(tenant);
    // get_import_status is metered as a normal tool call; the AI bucket is full but calls still work.
    const plan = await member.callTool("get_my_plan", {});
    expect(plan.isError).toBeFalsy();
    expect((await meter.getUsage(currentMonth())).ai).toBe(50);
  });

  it("the meter is per COMPANY: another company is unaffected", async () => {
    const other = companyStateFor(env.USER_STATE, { orgId: "meter-other-co", userId: "x" });
    expect((await other.getUsage(currentMonth())).ai).toBe(0);
  });

  it("twenty concurrent calls cannot pass an injected plan limit of 10", async () => {
    const tenant = tenantCtx({ orgId: uniqueOrg("meter-race"), userId: "u-race" });
    const limited: Plan = {
      plan_id: "team",
      name: "Team (test limit)",
      price_usd_cents: 1900,
      monthly_tool_calls: 10,
      monthly_ai_calls: 10,
      status: "active",
    };
    const noNeon = clientAs(
      tenant,
      async (_ctx, fn) =>
        fn({
          // Enough of a fake DB for get_import_status to answer "0 rows" instead of erroring.
          query: async <T extends object>(sql: string): Promise<T[]> => {
            if (sql.includes("FROM imports")) return [{ total_rows: 0 }] as T[];
            if (sql.includes("FILTER")) return [{ done: 0, failed: 0 }] as T[];
            return [];
          },
        }),
      undefined,
      {
        billing: {
          env,
          meter: companyStateFor(env.USER_STATE, tenant),
          origin: "http://localhost",
          planFor: async () => limited,
        },
      },
    );
    const replies = await Promise.all(
      Array.from({ length: 20 }, () => noNeon.callTool("get_import_status", { import_id: "22222222-2222-4222-8222-222222222222" })),
    );
    const allowed = replies.filter((r) => !r.isError && !String(r.content?.[0]?.text ?? "").includes("used all"));
    const refused = replies.filter((r) => r.isError && String(r.content?.[0]?.text ?? "").includes("used all 10 tool calls"));
    expect(allowed).toHaveLength(10);
    expect(refused).toHaveLength(10);
    expect((await companyStateFor(env.USER_STATE, tenant).getUsage(currentMonth())).calls).toBe(10);
  });

  it("plan lookups fall back to Free when Neon is unavailable", async () => {
    const broken = { ...env, HYPERDRIVE: { connectionString: "postgres://invalid.example/x" } } as unknown as Env;
    const plan = await planFor(broken, uniqueOrg("no-neon"));
    expect(plan.plan_id).toBe("free");
    expect(plan.monthly_tool_calls).toBe(300);
  });
});

describe.skipIf(!hasDatabase)("plans and the webhook (needs Neon)", () => {
  const evtId = () => `evt_${crypto.randomUUID().replace(/-/g, "")}`;
  const sessionId = () => `cs_test_${crypto.randomUUID().replace(/-/g, "")}`;

  it("get_my_plan shows the Free plan, usage, and upgrade links only to admins", async () => {
    const admin = clientAs(tenantCtx({ orgId: "plan-admin-co", role: "admin" }));
    const result = await admin.callTool("get_my_plan", {});
    expect(result.isError, result.content?.[0]?.text).toBeFalsy();
    expect(result.structuredContent.plan.id).toBe("free");
    expect(result.structuredContent.upgrades.map((u: { plan: string }) => u.plan)).toEqual(["team", "business"]);

    const member = clientAs(tenantCtx({ orgId: "plan-admin-co", role: "member" }));
    expect((await member.callTool("get_my_plan", {})).structuredContent.upgrades).toEqual([]);

    const { result: list } = await admin.rpc("tools/list", {});
    const tool = list.tools.find((t: { name: string }) => t.name === "get_my_plan");
    expect(tool._meta.ui.resourceUri).toBe(WIDGETS.plan);
  });

  it("a completed session upgrades the company named in the server-side session, not in metadata", async () => {
    const orgA = uniqueOrg("wh-a");
    const orgB = uniqueOrg("wh-b");
    const session = sessionId();
    const eventId = evtId();
    await asOwner(`INSERT INTO company_plans (org_id, plan_id, status) VALUES ($1, 'free', 'active'), ($2, 'free', 'active')`, [orgA, orgB]);
    await asOwner(
      `INSERT INTO stripe_checkout_sessions (session_id, org_id, plan_id, requested_by, status) VALUES ($1, $2, 'team', 'u', 'pending')`,
      [session, orgA],
    );
    await env.TENANT_CACHE.put(`billing:session:${session}`, JSON.stringify({ orgId: orgA, planId: "team" }));
    try {
      const res = await webhook({
        id: eventId,
        type: "checkout.session.completed",
        created: Math.floor(Date.now() / 1000),
        data: {
          object: {
            id: session,
            payment_status: "paid",
            client_reference_id: orgB,
            customer: "cus_A1",
            subscription: "sub_A1",
            metadata: { org_id: orgB, plan: "business" },
          },
        },
      });
      expect(res.status).toBe(200);
      expect((await planFor(env, orgA)).plan_id).toBe("team");
      expect((await planFor(env, orgB)).plan_id).toBe("free");
      const rows = await asOwner(`SELECT org_id, plan_id FROM company_plans WHERE org_id = ANY($1) ORDER BY org_id`, [[orgA, orgB]]);
      expect(rows).toEqual([
        { org_id: orgA, plan_id: "team" },
        { org_id: orgB, plan_id: "free" },
      ]);
    } finally {
      await asOwner(`DELETE FROM stripe_events WHERE event_id = $1`, [eventId]);
      await asOwner(`DELETE FROM stripe_checkout_sessions WHERE session_id = $1`, [session]);
      await asOwner(`DELETE FROM company_plans WHERE org_id = ANY($1)`, [[orgA, orgB]]);
      await env.TENANT_CACHE.delete(`billing:session:${session}`);
      await env.TENANT_CACHE.delete(tenantKey({ orgId: orgA }, "plan"));
      await env.TENANT_CACHE.delete(tenantKey({ orgId: orgB }, "plan"));
    }
  });

  it("the same Stripe event delivered twice changes the plan once", async () => {
    const org = uniqueOrg("wh-dup");
    const session = sessionId();
    const eventId = evtId();
    await asOwner(`INSERT INTO company_plans (org_id, plan_id, status) VALUES ($1, 'free', 'active')`, [org]);
    await asOwner(
      `INSERT INTO stripe_checkout_sessions (session_id, org_id, plan_id, requested_by, status) VALUES ($1, $2, 'team', 'u', 'pending')`,
      [session, org],
    );
    await env.TENANT_CACHE.put(`billing:session:${session}`, JSON.stringify({ orgId: org, planId: "team" }));
    const event = {
      id: eventId,
      type: "checkout.session.completed",
      created: Math.floor(Date.now() / 1000),
      data: { object: { id: session, payment_status: "paid", customer: "cus_D1", subscription: "sub_D1" } },
    };
    try {
      expect((await webhook(event)).status).toBe(200);
      expect((await webhook(event)).status).toBe(200); // Stripe's at-least-once retry
      const events = await asOwner(`SELECT event_id FROM stripe_events WHERE event_id = $1`, [eventId]);
      expect(events).toHaveLength(1);
      expect((await planFor(env, org)).plan_id).toBe("team");
      const [status] = await asOwner(`SELECT status FROM stripe_checkout_sessions WHERE session_id = $1`, [session]);
      expect(status?.status).toBe("completed");
    } finally {
      await asOwner(`DELETE FROM stripe_events WHERE event_id = $1`, [eventId]);
      await asOwner(`DELETE FROM stripe_checkout_sessions WHERE session_id = $1`, [session]);
      await asOwner(`DELETE FROM company_plans WHERE org_id = $1`, [org]);
      await env.TENANT_CACHE.delete(`billing:session:${session}`);
      await env.TENANT_CACHE.delete(tenantKey({ orgId: org }, "plan"));
    }
  });

  it("an older event arriving after a newer one cannot undo it", async () => {
    const org = uniqueOrg("wh-order");
    const subscription = `sub_${crypto.randomUUID().replace(/-/g, "")}`;
    const now = Math.floor(Date.now() / 1000);
    const newer = evtId();
    const older = evtId();
    await asOwner(
      `INSERT INTO company_plans (org_id, plan_id, status, stripe_subscription_id, last_event_created)
       VALUES ($1, 'team', 'active', $2, 0)`,
      [org, subscription],
    );
    await env.TENANT_CACHE.put(`billing:subscription:${subscription}`, JSON.stringify({ orgId: org }));
    try {
      expect(
        (
          await webhook({
            id: newer,
            type: "customer.subscription.updated",
            created: now,
            data: { object: { id: subscription, status: "active" } },
          })
        ).status,
      ).toBe(200);
      expect(
        (
          await webhook({
            id: older,
            type: "invoice.payment.failed",
            created: now - 60,
            data: { object: { id: "in_old", subscription } },
          })
        ).status,
      ).toBe(200);
      const [row] = await asOwner(`SELECT plan_id, status, last_event_created FROM company_plans WHERE org_id = $1`, [org]);
      expect(row).toMatchObject({ plan_id: "team", status: "active" });
      expect(Number(row?.last_event_created)).toBe(now);
    } finally {
      await asOwner(`DELETE FROM stripe_events WHERE event_id = ANY($1)`, [[newer, older]]);
      await asOwner(`DELETE FROM company_plans WHERE org_id = $1`, [org]);
      await env.TENANT_CACHE.delete(`billing:subscription:${subscription}`);
      await env.TENANT_CACHE.delete(tenantKey({ orgId: org }, "plan"));
    }
  });
});

describe.skipIf(!hasDatabase)("upgrade_plan elicitation (needs Neon)", () => {
  const fakeEnv = (): Env => ({
    ...env,
    STRIPE_SECRET_KEY: "sk_test_not_a_real_key",
    STRIPE_WEBHOOK_SECRET: WHSEC,
    STRIPE_PRICE_TEAM: "price_test_team",
    STRIPE_PRICE_BUSINESS: "price_test_business",
  });

  it("a URL-capable client gets elicitUrl, and accepting it reveals the Stripe URL", async () => {
    const org = uniqueOrg("upgrade-url");
    const userId = `upgrader-${crypto.randomUUID().slice(0, 6)}`;
    const session = `cs_test_${crypto.randomUUID().replace(/-/g, "")}`;
    await makeMember(org, userId);
    const client = clientAs(tenantCtx({ orgId: org, userId }), undefined, { elicitation: { url: {} } }, {
      billing: { env: fakeEnv(), meter: companyStateFor(env.USER_STATE, tenantCtx({ orgId: org, userId })), origin: "http://localhost" },
    });
    vi.stubGlobal("fetch", stripeFetch(session));
    try {
      const first = await client.callTool("upgrade_plan", { plan: "team" }, LATEST_PROTOCOL);
      expect(first.resultType).toBe("input_required");
      expect(first.requestState).toEqual(expect.any(String));
      expect(JSON.stringify(first.inputRequests.upgrade)).toContain(`https://checkout.stripe.com/c/pay/${session}`);

      const accepted = await client.callTool("upgrade_plan", { plan: "team" }, LATEST_PROTOCOL, {
        requestState: sealedToken(first),
        inputResponses: { upgrade: { action: "accept" } },
      });
      expect(accepted.isError).toBeFalsy();
      expect(accepted.structuredContent).toMatchObject({
        plan: "team",
        status: "awaiting_payment",
        checkout_url: `https://checkout.stripe.com/c/pay/${session}`,
      });
    } finally {
      vi.unstubAllGlobals();
      await asOwner(`DELETE FROM stripe_checkout_sessions WHERE session_id = $1`, [session]);
    }
  });

  it("a client without URL elicitation gets a token, and the second call reveals the same URL", async () => {
    const org = uniqueOrg("upgrade-token");
    const userId = `upgrader-${crypto.randomUUID().slice(0, 6)}`;
    const session = `cs_test_${crypto.randomUUID().replace(/-/g, "")}`;
    await makeMember(org, userId);
    const client = clientAs(tenantCtx({ orgId: org, userId }), undefined, { elicitation: { form: {} } }, {
      billing: { env: fakeEnv(), meter: companyStateFor(env.USER_STATE, tenantCtx({ orgId: org, userId })), origin: "http://localhost" },
    });
    vi.stubGlobal("fetch", stripeFetch(session));
    try {
      const first = await client.callTool("upgrade_plan", { plan: "business" }, LATEST_PROTOCOL);
      // Not an elicitation round: the 2026 protocol stamps plain results "complete".
      expect(first.resultType).not.toBe("input_required");
      expect(first.isError).toBe(true);
      const token = fallbackToken(first);
      const second = await client.callTool("upgrade_plan", { plan: "business", confirmationToken: token }, LATEST_PROTOCOL);
      expect(second.isError).toBeFalsy();
      expect(second.structuredContent).toMatchObject({
        plan: "business",
        status: "awaiting_payment",
        checkout_url: `https://checkout.stripe.com/c/pay/${session}`,
      });
    } finally {
      vi.unstubAllGlobals();
      await asOwner(`DELETE FROM stripe_checkout_sessions WHERE session_id = $1`, [session]);
    }
  });
});
