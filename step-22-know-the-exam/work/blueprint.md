# Blueprint: the 24 CCDV-F objectives in this fork

Exam guide v1.1, mapped to my own work (not to the bootcamp's suggested steps).
Every file below was opened in this fork. Gaps are named honestly.

## Domain 1: Agents and Workflows (17%)

**1.1 Architecture and Runtime Selection** - Workflow vs agent, and where it runs.
- In my fork: `step-13-cloudflare-workflows/src/sales-report.ts` (a Workflow with fixed, ordered steps), `step-21-capstone-mcp-app/src/imports.ts` (queue consumer), `step-21-capstone-mcp-app/NOTES.md` (why each extra was chosen).
- Gap: no agentic runtime, no subagents or managed agent runtimes.

**1.2 Agent SDK Construction and Hooks** - Building agents and hooks with the Claude Agent SDK.
- In my fork: nothing.
- Gap: not covered. Study the book's Agent SDK chapter.

**1.3 Agent Pattern Diagnosis** - Finding the missing pattern in a misbehaving agent.
- In my fork: nothing.
- Gap: not covered. Study the book's agent-loop chapters.

## Domain 2: Applications and Integration (20%)

**2.1 Messages API Mechanics** - Messages, tool use, streaming, caching, structured output, stop reasons, batch.
- In my fork: `step-17-testing-and-observability/scripts/eval-tool-choice.ts` (one Claude API call pattern with my MCP server attached).
- Gap: no streaming, vision, thinking or batch usage.

**2.2 Application Boundary and Surface Behavior** - How each surface treats instructions, what crosses the boundary.
- In my fork: `step-21-capstone-mcp-app/src/widgets/resources.ts` (widget resources), text fallbacks beside every widget, `cacheScope: "private"` for caller-specific results (`step-10-skills-over-mcp/src/skills/catalog.ts`), tested in Claude and ChatGPT (`step-21-capstone-mcp-app/claude.png`, `chatgpt.png`).
- Gap: only MCP surfaces, not every Claude surface.

**2.3 Configuration and SDLC Integration** - CLAUDE.md, settings, pinning, CI, environments.
- In my fork: `CLAUDE.md`, `AGENTS.md`, pinned versions in every `package.json`, `.github/workflows/step-17-tests.yml`, `.github/workflows/step-18-ci.yml`, staging and production in `step-18-deploy-and-test/wrangler.jsonc`.
- Gap: no model version pinning or prompt versioning.

**2.4 Integration Resilience** - Defects in failing integration code, retries, fallbacks.
- In my fork: recoverable tool errors (`src/tool-helpers.ts`), queue retries and a dead-letter queue (`step-12-queues/wrangler.jsonc`), Workflow step retries (`step-13-cloudflare-workflows/src/sales-report.ts`).
- Gap: Anthropic API error semantics and streaming events are not practised.

## Domain 3: Claude Code (8%)

**3.1 Claude Code Operation** - Surfaces, sessions, CLAUDE.md, settings, permission modes.
- In my fork: `CLAUDE.md`, every step's `NOTES.md` (built in Claude project threads), `step-00-readiness-check/README.md` check 7.
- Gap: headless and streaming modes are not used.

**3.2 Claude Code Customization and Extension** - Choosing and authoring a skill, plugin, hook, subagent or command.
- In my fork: skills served from my server (`step-21-capstone-mcp-app/skills/weekly-review/SKILL.md`, `step-10-skills-over-mcp/src/skills/catalog.ts`).
- Gap: I have not authored a Claude Code plugin, hook or subagent yet (step 23's Domain 3 drills are not done).

## Domain 4: Eval, Testing, and Debugging (10%)

**4.1 Evaluation Design** - Golden sets, regression tests, judges, metrics.
- In my fork: retrieval question set in CI (`step-08-semantic-search-pgvector/evals/retrieval.json`), tool-and-screen eval set (`step-17-testing-and-observability/evals/tool-choice.json`, `EVALS.md`), capstone evals (`step-21-capstone-mcp-app/evals/`).
- Gap: no calibrated LLM-as-judge.

**4.2 Failure-Mode Diagnosis** - Reading a trace to find the cause.
- In my fork: structured logs and spans (`step-17-testing-and-observability/src/observability.ts`), diagnoses written in `step-17-testing-and-observability/NOTES.md`.
- Gap: model failure modes (refusal, drift) are touched, not taught; step 23's fault drills are not done.

## Domain 5: Model Selection and Optimization (12%)

**5.1 Generation Mechanics and Model Options** - Tokens, context, sampling, thinking, effort.
- In my fork: nothing.
- Gap: not covered. Study the book's model chapters.

**5.2 Model Tier Selection and Release Planning** - Choosing a tier, regression evals across releases.
- In my fork: `step-17-testing-and-observability/evals/` can be rerun on a new model.
- Gap: no tier comparison.

**5.3 Cost Diagnosis and Optimization** - Finding the cost driver.
- In my fork: `step-20-billing-and-distribution/NOTES.md` prices infrastructure (not model tokens).
- Gap: no token-cost analysis. Study the book's cost lessons.

## Domain 6: Prompt and Context Engineering (15%)

**6.1 Context Management for Long-Running Sessions** - Compaction, pruning, fresh sessions.
- In my fork: paginated, summarized tool results (`step-06-neon-production/src/sales.ts`), small structured content (`src/tool-helpers.ts`).
- Gap: no session or agent context management.

**6.2 Prompt Revision** - Revising a prompt to close an eval gap.
- In my fork: tool descriptions revised after eval findings (`step-17-testing-and-observability/NOTES.md`).
- Gap: tool descriptions only, not system prompts.

**6.3 Structured Output and Defensive Parsing** - Strict schemas, validation, defensive parsing.
- In my fork: Zod 4 schemas on every tool input (e.g., `step-21-capstone-mcp-app/src/trades.ts`), structured content in results.
- Gap: parsing model output is not required anywhere.

**6.4 Grounding and Source Citation** - Answers grounded, cited, or "not found".
- In my fork: `search_sales_policy` cites document and line or abstains under a threshold (`step-08-semantic-search-pgvector/src/retrieval.ts`), measured by `evals/retrieval.json`.

## Domain 7: Security and Safety (8%)

**7.1 Prompt Injection and Jailbreak Defense** - Layered mitigations for agents reading untrusted content.
- In my fork: the poisoned-record test (`step-16-security-hardening/test/security.test.ts`, `step-21-capstone-mcp-app/test/security.test.ts`), untrusted text fenced in results, escaped in widgets.
- Gap: none named by the guide.

**7.2 Deterministic Guardrails and Least Privilege** - Enforcement the model can't talk around.
- In my fork: row-level security (`step-21-capstone-mcp-app/db/migrations/0006_row_level_security.sql`), tenant router (`src/tenant-router.ts`), sealed confirmations (`src/confirmation.ts`), run-time authority re-checks (`src/tenant.ts`).
- Gap (honest): `db/migrations/0014_billing_sessions.sql` grants two SECURITY DEFINER functions to `mcp_connector`, which my own matrix test flags as a hole. Not fixed yet.

**7.3 API Key and Credential Handling** - Keys server-side, environment separation, rotation.
- In my fork: `.dev.vars.example` files, Wrangler secrets, test-mode Stripe enforced in code (`step-20-billing-and-distribution/src/billing.ts` refuses keys not starting with `sk_test_`), bootcamp-only accounts.

## Domain 8: Tools and MCP (10%)

**8.1 Tool Design and Response Shaping** - Schema, description, small results, errors, approvals.
- In my fork: tight schemas and annotations (`src/tool-helpers.ts`), elicitation before destructive actions (`src/confirmation.ts`), recoverable errors.

**8.2 MCP Server Development and Integration** - Building, deploying and connecting a server with auth.
- In my fork: live `/mcp` servers (21 of them), OAuth through Better Auth (`src/auth.ts`), working in Claude and ChatGPT (screenshots in each step).
- Gap: remote HTTP only; no local stdio servers.

**8.3 Capability Mechanism Selection** - Built-in tool, custom tool, skill or MCP server, and why.
- In my fork: the step 10 choice of a served skill, and each capstone extra justified in `step-21-capstone-mcp-app/NOTES.md`.

## Summary of gaps

- Not covered at all: 1.2, 1.3, 5.1.
- Weak: 2.1 (one API pattern), 5.2, 5.3, 6.1.
- Open security gap: 7.2 (billing SECURITY DEFINER functions).
- Missing exam-step evidence: 3.2 and 4.2 drills (step 23 not done).
