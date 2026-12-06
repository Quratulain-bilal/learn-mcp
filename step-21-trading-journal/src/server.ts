import { McpServer } from "@modelcontextprotocol/server";
import { registerCompanyTools } from "./company-tools";
import { auditToolCalls } from "./audit";
import { meterToolCalls, registerPlanTool, registerUpgradeTool, type Plan } from "./billing";
import { createConfirmationGate, step20StateCodec } from "./confirmation";
import { traceForTenant, traceQueue } from "./observability";
import { rateLimitWriteTools } from "./rate-limit";
import type { ForTenant } from "./db";
import type { Embedder } from "./embeddings";
import { registerMemberTools } from "./members";
import { type ImportMessage, registerImportTools } from "./imports";
import { createSettingsStore } from "./settings";
import { registerSchemaTool } from "./schema-tools";
import { registerSkills } from "./skills/catalog";
import { registerTradeTools } from "./trades";
import { registerWidgetResources } from "./widgets/resources";
import type { TenantContext } from "./tenant";
import { AI_RATE_LIMIT, type UserState } from "./user-state";

export interface ServerDeps {
  /** The tenant router: runs queries in one transaction, in the company's own database. */
  forTenant: ForTenant;
  /** D1, for auth data only: members and companies. */
  authDb: D1Database;
  /** Workers KV for per-company caches, always under tenantKey(). */
  cache: KVNamespace;
  /** Who this request is for, resolved once from the verified token (see tenant.ts). */
  tenant: TenantContext;
  /** Turns text into vectors: bge-m3 on Workers AI, or the test embedder in tests. */
  embedder: Embedder;
  /** The signed-in user's Durable Object (org:<orgId>:user:<userId>): draft and rate limit. */
  userState: DurableObjectStub<UserState>;
  /** Producer for the trade-imports queue (bulk CSV imports run in the background). */
  importQueue: Queue<ImportMessage>;
  /** Billing: the Worker env (plan lookups), the company's usage meter and our public origin. */
  billing: { env: Env; meter: DurableObjectStub<UserState>; origin: string; planFor?: (env: Env, orgId: string) => Promise<Plan> };
}

/**
 * Builds a brand-new MCP server for ONE request by ONE user in ONE company. Every tool,
 * resource and prompt gets the same tenant context; none of them takes a company id.
 */
export function createServer({ forTenant, authDb, cache, tenant, embedder, userState, importQueue, billing }: ServerDeps): McpServer {
  // Observability (step 17): every database transaction and queue send is logged as a
  // named span with the request id and company.
  forTenant = traceForTenant(forTenant, tenant);
  importQueue = traceQueue(importQueue, "trade-imports", tenant);
  const stateCodec = step20StateCodec(billing.env.BETTER_AUTH_SECRET, tenant.orgId, tenant.userId);
  const confirmation = createConfirmationGate(stateCodec);
  const server = new McpServer({ name: "learn-mcp-trading-journal", version: "0.1.0" }, { requestState: { verify: stateCodec.verify } });
  // FIRST, before any tool exists: every write tool gets the per-user rate limit.
  rateLimitWriteTools(
    server,
    () => userState.takeWriteSlot(),
    () => userState.takeSlot("ai", AI_RATE_LIMIT),
  );
  // Then the monthly plan allowance, counted per company.
  const billingDeps = { ...billing, tenant };
  meterToolCalls(server, billingDeps);
  // Then the audit wraps everything, so it also records calls the limits refused.
  auditToolCalls(server, tenant);
  const settings = createSettingsStore(cache, forTenant);

  registerTradeTools(server, { forTenant, tenant });
  registerSchemaTool(server, { forTenant, tenant });
  registerImportTools(server, { forTenant, tenant, queue: importQueue, confirmation });
  registerSkills(server);
  registerPlanTool(server, billingDeps);
  registerUpgradeTool(server, billingDeps, stateCodec);
  registerCompanyTools(server, { authDb, settings, tenant });
  registerMemberTools(server, authDb, tenant);
  registerWidgetResources(server);
  return server;
}
