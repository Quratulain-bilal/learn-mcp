import { Client } from "pg";
import { env } from "cloudflare:workers";
import { vi } from "vitest";

export interface RoleDb {
  db: D1Database;
  count: () => number;
}

export function roleDb(roles: readonly (string | null)[]): RoleDb {
  let index = 0;
  const db = {
    prepare: (sql: string) => {
      if (!sql.includes("SELECT role FROM member")) throw new Error(`unexpected D1 query: ${sql}`);
      return {
        bind: () => ({
          first: async <T>() => {
            const role = roles.length ? roles[Math.min(index++, roles.length - 1)] : null;
            return (role ? { role } : null) as T | null;
          },
        }),
      };
    },
  } as unknown as D1Database;
  return { db, count: () => index };
}

export interface SqlFake {
  queries: string[];
  restore: () => void;
}

export function installSqlFake(answer: (sql: string, params: unknown[]) => Record<string, unknown>[] | undefined): SqlFake {
  const queries: string[] = [];
  const connect = vi.spyOn(Client.prototype, "connect").mockImplementation(async () => undefined);
  const end = vi.spyOn(Client.prototype, "end").mockImplementation(async () => undefined);
  const query = vi.spyOn(Client.prototype, "query").mockImplementation(async (text: unknown, params: unknown[] = []) => {
    const sql = String(text).replace(/\s+/g, " ").trim();
    queries.push(sql);
    const rows = answer(sql, params) ?? [];
    return { rows } as never;
  });
  return {
    queries,
    restore: () => {
      query.mockRestore();
      connect.mockRestore();
      end.mockRestore();
    },
  };
}

export interface SessionRow {
  session_id: string;
  org_id: string;
  plan_id: string;
  requested_by: string;
  status: "pending" | "completed" | "expired";
  stripe_customer_id?: string | null;
  stripe_subscription_id?: string | null;
}

export interface PlanRow {
  org_id: string;
  plan_id: string;
  status: string;
  last_event_created: number;
  stripe_customer_id?: string | null;
  stripe_subscription_id?: string | null;
}

export interface BillingState {
  sessions: Map<string, SessionRow>;
  plans: Map<string, PlanRow>;
  events: Map<string, number>;
  catalog: Record<string, { plan_id: string; name: string; price_usd_cents: number; monthly_tool_calls: number; monthly_ai_calls: number }>;
}

export const newBillingState = (): BillingState => ({
  sessions: new Map(),
  plans: new Map(),
  events: new Map(),
  catalog: {
    free: { plan_id: "free", name: "Free", price_usd_cents: 0, monthly_tool_calls: 300, monthly_ai_calls: 50 },
    team: { plan_id: "team", name: "Team", price_usd_cents: 4900, monthly_tool_calls: 3000, monthly_ai_calls: 500 },
    business: { plan_id: "business", name: "Business", price_usd_cents: 19900, monthly_tool_calls: 15000, monthly_ai_calls: 2500 },
  },
});

export function seedPlan(
  state: BillingState,
  orgId: string,
  values: Partial<PlanRow> = {},
): PlanRow {
  const row: PlanRow = {
    org_id: orgId,
    plan_id: "free",
    status: "active",
    last_event_created: 0,
    stripe_customer_id: null,
    stripe_subscription_id: null,
    ...values,
  };
  state.plans.set(orgId, row);
  return row;
}

export function seedSession(state: BillingState, sessionId: string, orgId: string, plan = "team"): SessionRow {
  const row: SessionRow = {
    session_id: sessionId,
    org_id: orgId,
    plan_id: plan,
    requested_by: "admin-u",
    status: "pending",
    stripe_customer_id: null,
    stripe_subscription_id: null,
  };
  state.sessions.set(sessionId, row);
  return row;
}

const txQueries = (sql: string) =>
  sql === "BEGIN" ||
  sql === "COMMIT" ||
  sql === "ROLLBACK" ||
  sql.startsWith("SELECT set_config") ||
  sql.startsWith("SET LOCAL") ||
  sql.startsWith("SELECT pg_advisory_xact_lock") ||
  sql.startsWith("SAVEPOINT") ||
  sql.startsWith("ROLLBACK TO SAVEPOINT") ||
  sql.startsWith("RELEASE SAVEPOINT");

export function billingAnswer(state: BillingState) {
  return (sql: string, params: unknown[]): Record<string, unknown>[] | undefined => {
    if (txQueries(sql)) return [];
    if (sql.startsWith("INSERT INTO stripe_checkout_sessions")) {
      const [id, rawOrgId, rawPlanId, rawRequestedBy] = params;
      const orgId = String(rawOrgId);
      const planId = String(rawPlanId);
      const requestedBy = String(rawRequestedBy);
      if (!state.sessions.has(String(id))) {
        state.sessions.set(String(id), {
          session_id: String(id),
          org_id: orgId,
          plan_id: planId,
          requested_by: requestedBy,
          status: "pending",
          stripe_customer_id: null,
          stripe_subscription_id: null,
        });
      }
      return [];
    }
    if (sql.startsWith("SELECT org_id, plan_id FROM stripe_checkout_sessions")) {
      const row = state.sessions.get(String(params[0]));
      return row ? [{ org_id: row.org_id, plan_id: row.plan_id }] : [];
    }
    if (sql.startsWith("SELECT org_id, plan_id, status FROM billing_checkout_session(")) {
      const row = state.sessions.get(String(params[0]));
      return row ? [{ org_id: row.org_id, plan_id: row.plan_id, status: row.status }] : [];
    }
    if (sql.startsWith("SELECT org_id, plan_id, status FROM billing_subscription_plan(")) {
      const row = [...state.plans.values()].find((p) => p.stripe_subscription_id === params[0]);
      return row ? [{ org_id: row.org_id, plan_id: row.plan_id, status: row.status }] : [];
    }
    if (sql.startsWith("INSERT INTO stripe_events")) {
      const [eventId, , created] = params as [string, string, number];
      if (state.events.has(eventId)) return [];
      state.events.set(eventId, Number(created));
      return [{ "1": 1 }];
    }
    if (sql.startsWith("SELECT plan_id, last_event_created FROM company_plans") || sql.startsWith("SELECT last_event_created FROM company_plans")) {
      const row = state.plans.get(String(params[0]));
      return row ? [{ plan_id: row.plan_id, last_event_created: row.last_event_created }] : [];
    }
    if (sql.startsWith("UPDATE stripe_checkout_sessions")) {
      const [id, status, customer, subscription, orgId] = params as (string | null)[];
      const row = state.sessions.get(String(id));
      // Mirrors the real "WHERE ... AND status = 'pending' RETURNING 1".
      if (!row || row.org_id !== orgId || row.status !== "pending") return [];
      row.status = status as SessionRow["status"];
      if (customer) row.stripe_customer_id = customer;
      if (subscription) row.stripe_subscription_id = subscription;
      return [{ pending: 1 }];
    }
    if (sql.startsWith("INSERT INTO company_plans")) {
      const [orgId, planId, status, customer, subscription, created] = params as (string | number | null)[];
      const before = state.plans.get(String(orgId));
      state.plans.set(String(orgId), {
        org_id: String(orgId),
        plan_id: String(planId),
        status: String(status),
        last_event_created: Math.max(Number(before?.last_event_created ?? 0), Number(created)),
        stripe_customer_id: (customer as string | null) ?? before?.stripe_customer_id ?? null,
        stripe_subscription_id: (subscription as string | null) ?? before?.stripe_subscription_id ?? null,
      });
      return [];
    }
    if (sql.startsWith("SELECT p.plan_id")) {
      const row = state.plans.get(String(params[0]));
      const meta = row && state.catalog[row.plan_id];
      return meta ? [{ ...meta, status: row!.status }] : [];
    }
    if (sql.startsWith("SELECT plan_id, name, price_usd_cents")) return Object.values(state.catalog);
    return undefined;
  };
}

export interface BusinessState {
  imports: Set<string>;
  importRows: Set<string>;
  orders: string[];
  customers: Map<string, { customer_id: string; name: string }>;
  products: Map<string, { product_id: string; name: string; list_price: number }>;
  reports: Map<string, { stage: string; summary?: unknown; approved_by?: string | null; year?: number }>;
  mutations: string[];
}

export const newBusinessState = (): BusinessState => ({
  imports: new Set(),
  importRows: new Set(),
  orders: [],
  customers: new Map(),
  products: new Map(),
  reports: new Map(),
  mutations: [],
});

export function seedCatalog(state: BusinessState, orgId: string, email: string) {
  state.customers.set(`${orgId}:${email}`, { customer_id: "1", name: "Test Buyer" });
  state.products.set(`${orgId}:matrix product`, { product_id: "1", name: "Matrix Product", list_price: 10 });
}

export function seedImport(state: BusinessState, orgId: string, importId: string, totalRows: number) {
  state.imports.add(`${orgId}:${importId}`);
  return { org_id: orgId, import_id: importId, total_rows: totalRows };
}

export function seedReport(state: BusinessState, orgId: string, reportId: string, stage: string) {
  const row = { stage, approved_by: null as string | null, year: 2025 };
  state.reports.set(`${orgId}:${reportId}`, row);
  return row;
}

export function businessAnswer(state: BusinessState) {
  return (sql: string, params: unknown[]): Record<string, unknown>[] | undefined => {
    if (txQueries(sql)) return [];
    if (sql.startsWith("SELECT tier, db_binding FROM tenants")) return [{ tier: "shared", db_binding: null }];
    if (sql.startsWith("SELECT 1 FROM imports WHERE")) {
      return state.imports.has(`${params[0]}:${params[1]}`) ? [{ "1": 1 }] : [];
    }
    if (sql.startsWith("SELECT 1 FROM import_rows WHERE")) {
      return state.importRows.has(`${params[0]}:${params[1]}:${params[2]}`) ? [{ "1": 1 }] : [];
    }
    if (sql.startsWith("SELECT customer_id::text AS customer_id, name FROM customers")) {
      const row = state.customers.get(`${params[0]}:${params[1]}`);
      return row ? [row] : [];
    }
    if (sql.startsWith("SELECT product_id::text AS product_id, name FROM products WHERE")) {
      const wanted = (params[1] as string[]).map((n) => n.toLowerCase());
      return [...state.products.entries()]
        .filter(([key]) => wanted.includes(key.split(":").slice(1).join(":")))
        .map(([, row]) => row);
    }
    if (sql.startsWith("INSERT INTO orders")) {
      const ref = String(params[1]);
      state.orders.push(ref);
      state.mutations.push(`order:${ref}`);
      return [{ order_id: "1", order_date: String(params[3] ?? "2025-05-01") }];
    }
    if (sql.startsWith("INSERT INTO order_items")) {
      return [{ line_no: 1, quantity: 1, unit_price: 10, line_total: 10, product: "Matrix Product" }];
    }
    if (sql.startsWith("INSERT INTO import_rows")) {
      state.importRows.add(`${params[0]}:${params[1]}:${params[2]}`);
      state.mutations.push(`import-row:${params[2]}`);
      return [];
    }
    if (sql === "SELECT stage FROM reports WHERE org_id = $1 AND report_id = $2") {
      const row = state.reports.get(`${params[0]}:${params[1]}`);
      return row ? [{ stage: row.stage }] : [];
    }
    if (sql.startsWith("SELECT year, stage, summary, approved_by FROM reports")) {
      const row = state.reports.get(`${params[0]}:${params[1]}`);
      return row ? [{ year: row.year, stage: row.stage, summary: row.summary ?? null, approved_by: row.approved_by ?? null }] : [];
    }
    if (sql.startsWith("UPDATE reports SET summary")) {
      const row = state.reports.get(`${params[0]}:${params[1]}`);
      if (row) {
        row.summary = JSON.parse(String(params[2]));
        row.stage = "awaiting_approval";
        state.mutations.push("summary");
      }
      return [];
    }
    if (sql.startsWith("UPDATE reports SET stage = 'published'")) {
      const row = state.reports.get(`${params[0]}:${params[1]}`);
      if (row) {
        row.stage = "published";
        row.approved_by = String(params[2]);
        state.mutations.push("published");
      }
      return [];
    }
    if (sql.startsWith("UPDATE reports SET stage = $3")) {
      const row = state.reports.get(`${params[0]}:${params[1]}`);
      if (row) {
        row.stage = String(params[2]);
        state.mutations.push(`stage:${row.stage}`);
      }
      return [];
    }
    return undefined;
  };
}

export interface StripeCall {
  url: string;
  headers: Record<string, string>;
  body: string;
}

export function stripeFetch(sessionId: string, calls: StripeCall[] = []) {
  return vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (url !== "https://api.stripe.com/v1/checkout/sessions") throw new Error(`unexpected fetch: ${url}`);
    const headers: Record<string, string> = {};
    for (const [key, value] of new Headers(init?.headers).entries()) headers[key] = value;
    calls.push({ url, headers, body: String(init?.body ?? "") });
    return new Response(JSON.stringify({ id: sessionId, url: `https://checkout.stripe.com/c/pay/${sessionId}` }), {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  });
}

export function billingEnv(overrides: Partial<Env> = {}): Env {
  return {
    ...env,
    STRIPE_SECRET_KEY: "sk_test_hermetic_only",
    STRIPE_WEBHOOK_SECRET: "whsec_hermetic_only",
    STRIPE_PRICE_TEAM: "price_hermetic_team",
    STRIPE_PRICE_BUSINESS: "price_hermetic_business",
    ...overrides,
  } as Env;
}

export const b64url = (bytes: Uint8Array) =>
  btoa(String.fromCharCode(...bytes)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");

export async function stripeSign(body: string, secret = "whsec_hermetic_only", seconds = Math.floor(Date.now() / 1000)) {
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(secret), { name: "HMAC", hash: "SHA-256" }, false, [
    "sign",
  ]);
  const sig = new Uint8Array(await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(`${seconds}.${body}`)));
  return `t=${seconds},v1=${[...sig].map((byte) => byte.toString(16).padStart(2, "0")).join("")}`;
}
