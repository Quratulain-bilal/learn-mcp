import { McpServer } from "@modelcontextprotocol/server";
import { registerCompanyTools } from "./company-tools";
import { registerDashboard } from "./dashboard";
import { registerDraftTools } from "./draft-tools";
import { type OrderCreatedMessage, orderCreatedEmitter, registerEvents } from "./events";
import { type ImportMessage, registerImportTools } from "./imports";
import { auditToolCalls } from "./audit";
import { meterToolCalls, registerPlanTool, registerUpgradeTool, type Plan } from "./billing";
import { createConfirmationGate, step20StateCodec } from "./confirmation";
import { traceForTenant, traceQueue, traceWorkflow } from "./observability";
import { rateLimitWriteTools } from "./rate-limit";
import type { ForTenant } from "./db";
import type { Embedder } from "./embeddings";
import { registerMemberTools } from "./members";
import { registerOrderTools } from "./order-tools";
import { registerPolicyTools } from "./policy-tools";
import { type ReportParams, registerReportTools } from "./sales-report";
import { registerSalesTools } from "./sales-tools";
import { registerSchemaDocs } from "./schema-docs";
import { createSettingsStore } from "./settings";
import { registerSkills } from "./skills/catalog";
import { registerTasks } from "./tasks";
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
  /** The signed-in user's Durable Object (org:<orgId>:user:<userId>): draft order and rate limit. */
  userState: DurableObjectStub<UserState>;
  /** Producer for the order-imports queue (bulk imports run in the background). */
  importQueue: Queue<ImportMessage>;
  /** The generate_sales_report Workflow (durable, multi-step report runs). */
  reports: Workflow<ReportParams>;
  /** Producer for the sales-events queue (order.created, then sales.threshold_reached). */
  eventQueue: Queue<OrderCreatedMessage>;
  /** Step 20: the Worker env (plan lookups), the company's usage meter and our public origin. */
  billing: { env: Env; meter: DurableObjectStub<UserState>; origin: string; planFor?: (env: Env, orgId: string) => Promise<Plan> };
}

/**
 * Builds a brand-new MCP server for ONE request by ONE user in ONE company. Every tool,
 * resource and prompt gets the same tenant context; none of them takes a company id.
 */
export function createServer({ forTenant, authDb, cache, tenant, embedder, userState, importQueue, reports, eventQueue, billing }: ServerDeps): McpServer {
  // Observability (step 17): every database transaction, queue send and Workflow call is
  // logged as a named span with the request id and company.
  forTenant = traceForTenant(forTenant, tenant);
  importQueue = traceQueue(importQueue, "order-imports", tenant);
  eventQueue = traceQueue(eventQueue, "sales-events", tenant);
  reports = traceWorkflow(reports, tenant);
  const stateCodec = step20StateCodec(billing.env.BETTER_AUTH_SECRET, tenant.orgId, tenant.userId);
  const confirmation = createConfirmationGate(stateCodec);
  const server = new McpServer({ name: "learn-mcp-step-20", version: "0.20.0" }, { requestState: { verify: stateCodec.verify } });
  // FIRST, before any tool exists: every write tool gets the per-user rate limit.
  rateLimitWriteTools(
    server,
    () => userState.takeWriteSlot(),
    () => userState.takeSlot("ai", AI_RATE_LIMIT),
  );
  // Then the monthly plan allowance (step 20), counted per company.
  const billingDeps = { ...billing, tenant };
  meterToolCalls(server, billingDeps);
  // Then the audit wraps everything, so it also records calls the limits refused.
  auditToolCalls(server, tenant);
  const settings = createSettingsStore(cache, forTenant);

  registerSalesTools(server, forTenant, tenant);
  const onOrderCreated = orderCreatedEmitter(eventQueue, tenant);
  registerOrderTools(server, forTenant, tenant, settings, onOrderCreated);
  registerDraftTools(server, { userState, forTenant, tenant, onOrderCreated });
  registerEvents(server, { forTenant, tenant });
  registerImportTools(server, { forTenant, tenant, queue: importQueue, confirmation });
  registerReportTools(server, { forTenant, tenant, workflow: reports, confirmation });
  registerDashboard(server, { forTenant, tenant, settings });
  registerPlanTool(server, billingDeps);
  registerUpgradeTool(server, billingDeps, stateCodec);
  registerTasks(server, { forTenant, tenant, workflow: reports, confirmation });
  registerPolicyTools(server, { forTenant, embedder, tenant });
  registerCompanyTools(server, { authDb, settings, tenant });
  registerMemberTools(server, authDb, tenant);
  registerSchemaDocs(server);
  registerWidgetResources(server);
  registerSkills(server);
  return server;
}
