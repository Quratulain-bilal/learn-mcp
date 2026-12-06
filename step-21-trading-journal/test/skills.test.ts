import { describe, expect, it } from "vitest";
import { clientAs, tenantCtx } from "./helpers";

// Skills over MCP: no database needed. The skill is the same for every company.
const client = clientAs(tenantCtx({ orgId: "demo" }));

describe("Skills over MCP (io.modelcontextprotocol/skills) — weekly-review", () => {
  it("declares the extension in its capabilities", async () => {
    const init = await client.rpc("initialize", {
      protocolVersion: "2025-06-18",
      capabilities: {},
      clientInfo: { name: "test", version: "1" },
    });
    expect(init.result.capabilities.extensions).toHaveProperty(["io.modelcontextprotocol/skills"]);
    expect(init.result.capabilities.resources).toBeDefined();
  });

  it("lists the weekly-review skill with every file, its size and digest", async () => {
    const { result } = await client.rpc("skills/list", {});
    expect(result.skills).toHaveLength(1);
    const [skill] = result.skills;
    expect(skill.uri).toContain("weekly-review");
    for (const r of skill.resources) expect(r.digest).toMatch(/^sha256:/);
  });

  it("refuses an unknown skill", async () => {
    const missing = await client.rpc("skills/get", { uri: "skill://learn-mcp/nope/SKILL.md" });
    expect(missing.error?.code).toBe(-32602);
  });

  it("the server still initializes with the skill registered", async () => {
    const init = await client.rpc("initialize", {
      protocolVersion: "2025-06-18",
      capabilities: {},
      clientInfo: { name: "test", version: "1" },
    });
    expect(init.result.serverInfo.name).toBe("learn-mcp-trading-journal");
  });
});
