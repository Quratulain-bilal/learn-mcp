import type { McpServer, RequestStateCodec, ServerContext } from "@modelcontextprotocol/server";
import { inputResponse, type InputResponseView } from "@modelcontextprotocol/server";
import { registerAppTool } from "@modelcontextprotocol/ext-apps/server";
import { z } from "zod";
import { lookupRole } from "./auth";
import { createForTenant, safeDbErrorForLog, withSystemDb } from "./db";
import { type Step20State, requestUpgradeUrl, supportsUrlElicitation } from "./confirmation";
import { AI_TOOLS } from "./rate-limit";
import { type TenantContext, tenantKey } from "./tenant";
import { READ_ONLY, toolError } from "./tool-helpers";
import type { UsageResult, UserState } from "./user-state";
import { WIDGETS } from "./widgets/resources";

export type PlanId = "free" | "team" | "business";
export interface Plan {
  plan_id: PlanId;
  name: string;
  price_usd_cents: number;
  monthly_tool_calls: number;
  monthly_ai_calls: number;
  status: "active" | "past_due" | "canceled";
}

const FREE: Plan = { plan_id: "free", name: "Free", price_usd_cents: 0, monthly_tool_calls: 300, monthly_ai_calls: 50, status: "active" };
const DEFAULT_PLANS: Omit<Plan, "status">[] = [
  { plan_id: "free", name: "Free", price_usd_cents: 0, monthly_tool_calls: 300, monthly_ai_calls: 50 },
  { plan_id: "team", name: "Team", price_usd_cents: 4900, monthly_tool_calls: 3000, monthly_ai_calls: 500 },
  { plan_id: "business", name: "Business", price_usd_cents: 19900, monthly_tool_calls: 15000, monthly_ai_calls: 2500 },
];
const PLAN_TTL = 60;
// Stripe callbacks arrive without a tenant. These system-level KV keys map a Stripe id to
// its company: only this server writes them, and the Stripe ids are unguessable. (They
// are lookups, not company data, so they can't start with org:<orgId>:.)
const checkoutKey = (sessionId: string) => `billing:session:${sessionId}`;
const subscriptionKey = (subscriptionId: string) => `billing:subscription:${subscriptionId}`;
const BILLING_TTL = 60 * 60 * 24 * 30;
const ALWAYS_ALLOWED = new Set(["get_my_plan", "list_my_companies"]);

export const currentMonth = (now = new Date()) => now.toISOString().slice(0, 7);

export async function planFor(env: Env, orgId: string): Promise<Plan> {
  const key = tenantKey({ orgId }, "plan");
  const cached = await env.TENANT_CACHE.get<Plan>(key, "json");
  if (cached) return cached;
  let plan = FREE;
  try {
    const [row] = await createForTenant(env.HYPERDRIVE.connectionString)({ orgId }, (db) =>
      db.query<Plan>(
        `SELECT p.plan_id, p.name, p.price_usd_cents, p.monthly_tool_calls, p.monthly_ai_calls, cp.status
         FROM company_plans cp JOIN plans p ON p.plan_id = cp.plan_id
         WHERE cp.org_id = $1`,
        [orgId],
      ),
    );
    if (row && row.status !== "canceled") plan = row;
  } catch {
    plan = FREE;
  }
  await env.TENANT_CACHE.put(key, JSON.stringify(plan), { expirationTtl: PLAN_TTL });
  return plan;
}

export async function allPlans(env: Env, orgId: string): Promise<Omit<Plan, "status">[]> {
  try {
    return await createForTenant(env.HYPERDRIVE.connectionString)({ orgId }, (db) =>
      db.query<Omit<Plan, "status">>(
        `SELECT plan_id, name, price_usd_cents, monthly_tool_calls, monthly_ai_calls FROM plans ORDER BY sort`,
      ),
    );
  } catch {
    return DEFAULT_PLANS;
  }
}

const enc = new TextEncoder();
const b64url = (bytes: Uint8Array) => btoa(String.fromCharCode(...bytes)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
const fromB64url = (s: string) => Uint8Array.from(atob(s.replace(/-/g, "+").replace(/_/g, "/")), (c) => c.charCodeAt(0));

async function hmac(secret: string, data: string): Promise<Uint8Array> {
  const key = await crypto.subtle.importKey("raw", enc.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return new Uint8Array(await crypto.subtle.sign("HMAC", key, enc.encode(data)));
}

function sameBytes(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a[i]! ^ b[i]!;
  return diff === 0;
}

export interface CheckoutClaim {
  o: string;
  u: string;
  p: Exclude<PlanId, "free">;
  e: number;
  jti: string;
}
const LINK_TTL_MS = 30 * 60 * 1000;
const JTI = /^[A-Za-z0-9_-]{12,64}$/;

export async function checkoutLink(origin: string, secret: string, tenant: TenantContext, plan: Exclude<PlanId, "free">) {
  const claim: CheckoutClaim = {
    o: tenant.orgId,
    u: tenant.userId,
    p: plan,
    e: Date.now() + LINK_TTL_MS,
    jti: crypto.randomUUID().replace(/-/g, ""),
  };
  const body = b64url(enc.encode(JSON.stringify(claim)));
  const sig = b64url(await hmac(secret, `checkout.${body}`));
  return `${origin}/billing/checkout?t=${body}.${sig}`;
}

export async function verifyCheckoutToken(secret: string, token: string, now = Date.now()): Promise<CheckoutClaim | null> {
  const [body, sig] = token.split(".");
  if (!body || !sig) return null;
  try {
    if (!sameBytes(fromB64url(sig), await hmac(secret, `checkout.${body}`))) return null;
    const claim = JSON.parse(new TextDecoder().decode(fromB64url(body))) as CheckoutClaim;
    if (typeof claim.e !== "number" || claim.e < now) return null;
    if (!["team", "business"].includes(claim.p) || !JTI.test(claim.jti ?? "")) return null;
    if (!/^[A-Za-z0-9_-]{1,64}$/.test(claim.o) || !/^[A-Za-z0-9_-]{1,64}$/.test(claim.u)) return null;
    return claim;
  } catch {
    return null;
  }
}

function stripeConfig(env: Env) {
  const key = env.STRIPE_SECRET_KEY;
  if (!key || !key.startsWith("sk_test_")) return null;
  const prices = { team: env.STRIPE_PRICE_TEAM, business: env.STRIPE_PRICE_BUSINESS };
  if (!prices.team || !prices.business) return null;
  return { key, prices: prices as Record<"team" | "business", string> };
}

type CheckoutResult =
  | { ok: true; sessionId: string; url: string }
  | { ok: false; status: number; message: string };

async function createStripeCheckout(
  env: Env,
  origin: string,
  tenant: Pick<TenantContext, "orgId" | "userId">,
  plan: Exclude<PlanId, "free">,
  jti: string,
): Promise<CheckoutResult> {
  const stripe = stripeConfig(env);
  if (!stripe) return { ok: false, status: 503, message: "Billing isn't set up on this server yet (Stripe test-mode keys are missing)." };
  const role = await lookupRole(env.AUTH_DB, tenant.orgId, tenant.userId);
  if (role !== "admin") return { ok: false, status: 403, message: "Only a current admin of this company can change its plan." };

  const form = new URLSearchParams({
    mode: "subscription",
    "line_items[0][price]": stripe.prices[plan],
    "line_items[0][quantity]": "1",
    client_reference_id: jti,
    "metadata[request_id]": jti,
    success_url: `${origin}/billing/done?session_id={CHECKOUT_SESSION_ID}`,
    cancel_url: `${origin}/billing/cancelled`,
  });
  const res = await fetch("https://api.stripe.com/v1/checkout/sessions", {
    method: "POST",
    headers: {
      authorization: `Bearer ${stripe.key}`,
      "content-type": "application/x-www-form-urlencoded",
      "idempotency-key": `checkout-${jti}`,
    },
    body: form,
  });
  const session = (await res.json()) as { id?: string; url?: string; error?: { type?: string } };
  if (!res.ok || !session.id || !session.url || !/^cs_[A-Za-z0-9_]+$/.test(session.id)) {
    console.error("stripe checkout failed", { status: res.status, type: session.error?.type });
    return { ok: false, status: 502, message: "Stripe couldn't start the checkout. Try again in a minute." };
  }
  try {
    await createForTenant(env.HYPERDRIVE.connectionString)({ orgId: tenant.orgId }, async (db) => {
      await db.query(
        `INSERT INTO stripe_checkout_sessions (session_id, org_id, plan_id, requested_by, status)
         VALUES ($1, $2, $3, $4, 'pending')
         ON CONFLICT (session_id) DO NOTHING`,
        [session.id, tenant.orgId, plan, tenant.userId],
      );
      const [row] = await db.query<{ org_id: string; plan_id: string }>(
        `SELECT org_id, plan_id FROM stripe_checkout_sessions WHERE session_id = $1`,
        [session.id],
      );
      if (!row || row.org_id !== tenant.orgId || row.plan_id !== plan) throw new Error("checkout session binding mismatch");
    });
  } catch (error) {
    console.error("checkout session binding failed", safeDbErrorForLog(error));
    return { ok: false, status: 503, message: "The checkout could not be bound to your company. Nothing was charged; try again." };
  }
  // Remember the binding for the webhook, which arrives later without a tenant.
  await env.TENANT_CACHE.put(checkoutKey(session.id), JSON.stringify({ orgId: tenant.orgId, planId: plan }), {
    expirationTtl: BILLING_TTL,
  });
  return { ok: true, sessionId: session.id, url: session.url };
}

export async function handleCheckout(request: Request, env: Env): Promise<Response> {
  const url = new URL(request.url);
  const claim = await verifyCheckoutToken(env.BETTER_AUTH_SECRET, url.searchParams.get("t") ?? "");
  if (!claim) return page(400, "This upgrade link is invalid or has expired. Ask Claude for a new one with get_my_plan.");
  const result = await createStripeCheckout(env, url.origin, { orgId: claim.o, userId: claim.u }, claim.p, claim.jti);
  if (!result.ok) return page(result.status, result.message);
  return Response.redirect(result.url, 303);
}

export async function verifyStripeSignature(secret: string, header: string, rawBody: string, nowSeconds = Date.now() / 1000) {
  const parts = Object.fromEntries(header.split(",").map((kv) => kv.split("=") as [string, string]));
  const t = Number(parts.t);
  if (!Number.isFinite(t) || Math.abs(nowSeconds - t) > 300) return false;
  const expected = await hmac(secret, `${t}.${rawBody}`);
  const signatures = header
    .split(",")
    .filter((kv) => kv.startsWith("v1="))
    .map((kv) => kv.slice(3));
  return signatures.some((hex) => {
    const bytes = new Uint8Array((hex.match(/../g) ?? []).map((h) => parseInt(h, 16)));
    return sameBytes(bytes, expected);
  });
}

interface StripeEvent {
  id: string;
  type: string;
  created?: number;
  data: { object: Record<string, unknown> & { metadata?: Record<string, string> } };
}

interface BillingChange {
  orgId: string;
  plan: PlanId;
  status: Plan["status"];
  sessionId?: string;
  sessionStatus?: "completed" | "expired";
  customerId?: string;
  subscriptionId?: string;
  /** A subscription event: the plan is read from company_plans inside the tenant transaction. */
  subscriptionEvent?: string;
  stripeStatus?: unknown;
}

function stripeId(value: unknown, prefix: string): string | undefined {
  return typeof value === "string" && value.startsWith(prefix) && /^[A-Za-z0-9_]+$/.test(value) ? value : undefined;
}

function subscriptionChange(plan: PlanId, status: unknown): { plan: PlanId; status: Plan["status"] } {
  if (status === "active" || status === "trialing") return { plan, status: "active" };
  if (status === "past_due" || status === "unpaid") return { plan, status: "past_due" };
  return { plan: "free", status: "canceled" };
}

async function resolveChange(kv: KVNamespace, event: StripeEvent): Promise<BillingChange | null> {
  const obj = event.data.object;
  if (event.type === "checkout.session.completed" || event.type === "checkout.session.expired") {
    const sessionId = stripeId(obj.id, "cs_");
    if (!sessionId) return null;
    // The company comes from the binding this server wrote, never from the event's
    // client_reference_id or metadata (which a client could have touched).
    const bound = (await kv.get(checkoutKey(sessionId), "json")) as { orgId?: unknown; planId?: unknown } | null;
    if (!bound || typeof bound.orgId !== "string" || !/^[A-Za-z0-9_-]{1,64}$/.test(bound.orgId)) return null;
    if (bound.planId !== "team" && bound.planId !== "business") return null;
    if (event.type === "checkout.session.expired") {
      return { orgId: bound.orgId, plan: bound.planId, status: "canceled", sessionId, sessionStatus: "expired" };
    }
    if (obj.payment_status !== "paid" && obj.payment_status !== "no_payment_required") return null;
    return {
      orgId: bound.orgId,
      plan: bound.planId,
      status: "active",
      sessionId,
      sessionStatus: "completed",
      customerId: stripeId(obj.customer, "cus_"),
      subscriptionId: stripeId(obj.subscription, "sub_"),
    };
  }
  const subscriptionId = stripeId(obj.subscription, "sub_") ?? (event.type.startsWith("customer.subscription.") ? stripeId(obj.id, "sub_") : undefined);
  if (!subscriptionId) return null;
  const bound = (await kv.get(subscriptionKey(subscriptionId), "json")) as { orgId?: unknown } | null;
  if (!bound || typeof bound.orgId !== "string" || !/^[A-Za-z0-9_-]{1,64}$/.test(bound.orgId)) return null;
  // The plan this subscription is on is read from company_plans, under the tenant's RLS.
  return { orgId: bound.orgId, plan: "free", status: "active", subscriptionId, subscriptionEvent: event.type, stripeStatus: obj.status };
}

export async function handleStripeWebhook(request: Request, env: Env): Promise<Response> {
  const secret = env.STRIPE_WEBHOOK_SECRET;
  if (!secret) return new Response("billing not configured", { status: 503 });
  const raw = await request.text();
  if (!(await verifyStripeSignature(secret, request.headers.get("stripe-signature") ?? "", raw))) {
    return new Response("invalid signature", { status: 400 });
  }
  let event: StripeEvent;
  try {
    event = JSON.parse(raw) as StripeEvent;
  } catch {
    return new Response("invalid event", { status: 400 });
  }
  if (!/^evt_[A-Za-z0-9_]+$/.test(event.id) || typeof event.type !== "string" || !Number.isFinite(event.created) || event.created! <= 0) {
    return new Response("invalid event", { status: 400 });
  }
  if (typeof event.data?.object !== "object" || event.data.object === null) return new Response("invalid event", { status: 400 });
  const eventCreated = Math.floor(event.created!);

  try {
    let subscriptionId: string | undefined;
    const outcome = await withSystemDb(env.HYPERDRIVE.connectionString, async (db) => {
      const change = await resolveChange(env.TENANT_CACHE, event);
      const fresh = await db.query(`INSERT INTO stripe_events (event_id, type, event_created) VALUES ($1, $2, $3) ON CONFLICT DO NOTHING RETURNING 1`, [
        event.id,
        event.type,
        eventCreated,
      ]);
      if (fresh.length === 0) return { applied: false, reason: "duplicate", orgId: "" };
      if (!change) return { applied: false, reason: "ignored", orgId: "" };
      if (!/^[A-Za-z0-9_-]{1,64}$/.test(change.orgId)) return { applied: false, reason: "ignored", orgId: "" };
      subscriptionId = change.subscriptionId;

      await db.query(`SELECT set_config('app.tenant_id', $1, true)`, [change.orgId]);
      await db.query(`SELECT pg_advisory_xact_lock(hashtext($1))`, [change.orgId]);
      const [before] = await db.query<{ plan_id: string; last_event_created: number }>(
        `SELECT plan_id, last_event_created FROM company_plans WHERE org_id = $1 FOR UPDATE`,
        [change.orgId],
      );
      if (before && eventCreated < Number(before.last_event_created)) {
        return { applied: false, reason: "stale", orgId: change.orgId };
      }

      let plan = change.plan;
      let status = change.status;
      if (change.subscriptionEvent) {
        const current = (before?.plan_id ?? "free") as PlanId;
        if (change.subscriptionEvent === "customer.subscription.deleted") {
          plan = "free";
          status = "canceled";
        } else if (change.subscriptionEvent === "invoice.payment.failed") {
          plan = current;
          status = "past_due";
        } else if (change.subscriptionEvent === "customer.subscription.updated") {
          const next = subscriptionChange(current, change.stripeStatus);
          plan = next.plan;
          status = next.status;
        } else {
          return { applied: false, reason: "ignored", orgId: change.orgId };
        }
      }

      if (change.sessionId) {
        const updated = await db.query(
          `UPDATE stripe_checkout_sessions
              SET status = $2,
                  completed_at = CASE WHEN $2 = 'completed' THEN now() ELSE completed_at END,
                  stripe_customer_id = coalesce($3, stripe_customer_id),
                  stripe_subscription_id = coalesce($4, stripe_subscription_id)
            WHERE session_id = $1 AND org_id = $5 AND status = 'pending'
            RETURNING 1`,
          [change.sessionId, change.sessionStatus, change.customerId ?? null, change.subscriptionId ?? null, change.orgId],
        );
        // Already handled (or another company's): the plan must not change again.
        if (updated.length === 0) return { applied: false, reason: "ignored", orgId: change.orgId };
      }
      await db.query(
        `INSERT INTO company_plans (org_id, plan_id, status, stripe_customer_id, stripe_subscription_id, last_event_created)
         VALUES ($1, $2, $3, $4, $5, $6)
         ON CONFLICT (org_id) DO UPDATE SET
           plan_id = EXCLUDED.plan_id,
           status = EXCLUDED.status,
           stripe_customer_id = coalesce(EXCLUDED.stripe_customer_id, company_plans.stripe_customer_id),
           stripe_subscription_id = coalesce(EXCLUDED.stripe_subscription_id, company_plans.stripe_subscription_id),
           last_event_created = GREATEST(company_plans.last_event_created, EXCLUDED.last_event_created),
           updated_at = now()`,
        [change.orgId, plan, status, change.customerId ?? null, change.subscriptionId ?? null, eventCreated],
      );
      return { applied: true, reason: "applied", orgId: change.orgId };
    });
    if (outcome.applied) await env.TENANT_CACHE.delete(tenantKey({ orgId: outcome.orgId }, "plan"));
    // Subscription events arrive without the checkout, so remember the mapping for them.
    if (outcome.applied && subscriptionId) {
      await env.TENANT_CACHE.put(subscriptionKey(subscriptionId), JSON.stringify({ orgId: outcome.orgId }), { expirationTtl: BILLING_TTL });
    }
    console.log("stripe event", { type: event.type, applied: outcome.applied, reason: outcome.reason });
    return new Response("ok", { status: 200 });
  } catch (error) {
    console.error("stripe event failed", { type: event.type, ...safeDbErrorForLog(error) });
    return new Response("retry later", { status: 500 });
  }
}

function page(status: number, message: string): Response {
  return new Response(
    `<!doctype html><meta charset="utf-8"><title>Billing</title><body style="font:16px system-ui;max-width:32rem;margin:4rem auto">` +
      `<p>${message.replace(/</g, "&lt;")}</p></body>`,
    { status, headers: { "content-type": "text/html; charset=utf-8", "content-security-policy": "default-src 'none'; style-src 'unsafe-inline'" } },
  );
}

export const billingDonePage = () => page(200, "Thank you! Your plan will update in a minute. You can close this tab and go back to the chat.");
export const billingCancelledPage = () => page(200, "Checkout cancelled: nothing was charged. You can close this tab.");

export interface BillingDeps {
  env: Env;
  tenant: TenantContext;
  meter: DurableObjectStub<UserState>;
  origin: string;
  planFor?: (env: Env, orgId: string) => Promise<Plan>;
}

async function upgradeText(deps: BillingDeps, current: PlanId): Promise<string> {
  if (deps.tenant.role !== "admin") return "Ask an admin of your company to upgrade the plan (they can ask me for an upgrade link).";
  const options = (["team", "business"] as const).filter((p) => p !== current);
  const links = await Promise.all(options.map(async (p) => `- ${p}: ${await checkoutLink(deps.origin, deps.env.BETTER_AUTH_SECRET, deps.tenant, p)}`));
  return `To upgrade, open one of these links in your browser (valid 30 minutes; payment happens on Stripe, outside the chat):\n${links.join("\n")}`;
}

export function meterToolCalls(server: McpServer, deps: BillingDeps): void {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- passes registerTool's overloads through
  const register = server.registerTool.bind(server) as (...args: any[]) => any;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  (server as any).registerTool = (name: string, config: any, handler: (...args: any[]) => unknown) => {
    if (ALWAYS_ALLOWED.has(name)) return register(name, config, handler);
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    return register(name, config, async (...args: any[]) => {
      let plan: Plan;
      try {
        plan = await (deps.planFor ?? planFor)(deps.env, deps.tenant.orgId);
      } catch {
        plan = FREE;
      }
      const month = currentMonth();
      const calls = await deps.meter.countUsage(month, "calls", plan.monthly_tool_calls);
      const ai = calls.allowed && AI_TOOLS.has(name) ? await deps.meter.countUsage(month, "ai", plan.monthly_ai_calls) : null;
      const over: UsageResult | null = !calls.allowed ? calls : ai && !ai.allowed ? ai : null;
      if (over) {
        const what = over === calls ? "tool calls" : "AI searches";
        return toolError(
          `Your company has used all ${over.limit} ${what} included in the ${plan.name} plan for ${month}. Nothing was done. ` +
            `The allowance resets on the 1st of next month.\n${await upgradeText(deps, plan.plan_id)}`,
        );
      }
      return handler(...args);
    });
  };
}

export function registerPlanTool(server: McpServer, deps: BillingDeps): void {
  registerAppTool(
    server,
    "get_my_plan",
    {
      title: "My plan and usage",
      description:
        "Show the company's plan (Free, Team or Business), how much of this month's allowance is used, and, for admins, upgrade links " +
        "that open Stripe Checkout in the browser (payment never happens in the chat). Use it when the user asks about their plan, " +
        "limits, usage or billing, or after a call was refused for being over the limit.",
      _meta: { ui: { resourceUri: WIDGETS.plan } },
      inputSchema: z.object({}),
      outputSchema: z.object({
        plan: z.object({ id: z.string(), name: z.string(), price_usd_cents: z.number(), status: z.string() }),
        usage: z.object({
          month: z.string(),
          calls: z.object({ used: z.number(), limit: z.number() }),
          ai: z.object({ used: z.number(), limit: z.number() }),
        }),
        upgrades: z.array(z.object({ plan: z.string(), name: z.string(), price_usd_cents: z.number(), url: z.string() })),
        is_admin: z.boolean(),
      }),
      annotations: READ_ONLY,
    },
    async () => {
      const plan = await (deps.planFor ?? planFor)(deps.env, deps.tenant.orgId);
      const month = currentMonth();
      const used = await deps.meter.getUsage(month);
      const isAdmin = deps.tenant.role === "admin";
      const upgrades = isAdmin
        ? await Promise.all(
            (await allPlans(deps.env, deps.tenant.orgId))
              .filter((p) => p.price_usd_cents > plan.price_usd_cents)
              .map(async (p) => ({
                plan: p.plan_id,
                name: p.name,
                price_usd_cents: p.price_usd_cents,
                url: await checkoutLink(deps.origin, deps.env.BETTER_AUTH_SECRET, deps.tenant, p.plan_id as "team" | "business"),
              })),
          )
        : [];
      const structured = {
        plan: { id: plan.plan_id, name: plan.name, price_usd_cents: plan.price_usd_cents, status: plan.status },
        usage: {
          month,
          calls: { used: used.calls, limit: plan.monthly_tool_calls },
          ai: { used: used.ai, limit: plan.monthly_ai_calls },
        },
        upgrades,
        is_admin: isAdmin,
      };
      const text =
        `Plan: ${plan.name} (${plan.status}). ${month}: ${used.calls}/${plan.monthly_tool_calls} tool calls, ${used.ai}/${plan.monthly_ai_calls} AI searches.` +
        (upgrades.length
          ? `\nUpgrade (opens Stripe in the browser, test mode):\n${upgrades.map((u) => `- ${u.name} $${u.price_usd_cents / 100}/month: ${u.url}`).join("\n")}`
          : isAdmin
            ? ""
            : "\nOnly admins can change the plan.");
      return { content: [{ type: "text", text }], structuredContent: structured };
    },
  );
}

async function upgradeState(ctx: ServerContext, codec: RequestStateCodec<Step20State>, token?: string): Promise<Step20State | undefined> {
  const state = ctx.mcpReq.requestState<Step20State>();
  if (state) return state;
  if (!token) return undefined;
  try {
    return await codec.verify(token, ctx);
  } catch {
    return undefined;
  }
}

function elicitView(ctx: ServerContext, key: string): InputResponseView {
  return inputResponse(ctx.mcpReq.inputResponses, key);
}

export function registerUpgradeTool(server: McpServer, deps: BillingDeps, codec: RequestStateCodec<Step20State>): void {
  server.registerTool(
    "upgrade_plan",
    {
      title: "Upgrade this company's plan",
      description:
        "Start a Stripe Checkout session for an admin to upgrade this company to Team or Business. Never change a plan directly: " +
        "only Stripe's verified webhook may do that after payment. Use it when an admin asks to upgrade or compare paid plans.",
      inputSchema: z.object({
        plan: z.enum(["team", "business"]),
        confirmationToken: z.string().min(1).max(2048).optional(),
      }),
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true },
    },
    async (args, ctx) => {
      if (deps.tenant.role !== "admin") return toolError("Only an admin of this company can upgrade its plan.");
      const role = await lookupRole(deps.env.AUTH_DB, deps.tenant.orgId, deps.tenant.userId);
      if (role !== "admin") return toolError("Your admin access has changed. Ask your company owner to reconnect before upgrading.");
      const state = await upgradeState(ctx, codec, args.confirmationToken);
      const response = elicitView(ctx, "upgrade");
      if (state && "plan" in state && state.plan === args.plan) {
        if (response.kind === "elicit" && (response.action === "decline" || response.action === "cancel")) {
          return { content: [{ type: "text", text: "Upgrade cancelled. Nothing was charged." }] };
        }
        if ("url" in state && typeof state.url === "string") {
          return {
            content: [{ type: "text", text: `Open Stripe Checkout to finish the upgrade: ${state.url}\nNothing changes until Stripe confirms payment.` }],
            structuredContent: { plan: args.plan, checkout_url: state.url, status: "awaiting_payment" },
          };
        }
        return {
          content: [{ type: "text", text: "Stripe Checkout is open in your browser. Nothing changes until Stripe confirms payment." }],
          structuredContent: { plan: args.plan, status: "awaiting_payment" },
        };
      }

      const jti = crypto.randomUUID().replace(/-/g, "");
      const result = await createStripeCheckout(deps.env, deps.origin, deps.tenant, args.plan, jti);
      if (!result.ok) return toolError(result.message);
      if (supportsUrlElicitation(ctx)) {
        return requestUpgradeUrl(ctx, codec, args.plan, result.url);
      }
      const token = await codec.mint({ tool: "upgrade_plan", plan: args.plan, url: result.url }, ctx);
      return toolError(
        `This client can't open a payment URL in chat. Ask the user to confirm the ${args.plan} upgrade, then call this tool again ` +
          `with confirmationToken "${token}". No charge happens until payment is completed in Stripe.`,
      );
    },
  );
}
