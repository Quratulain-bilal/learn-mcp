import { RESOURCE_MIME_TYPE } from "@modelcontextprotocol/ext-apps/server";
import { describe, expect, it } from "vitest";
import { WIDGETS } from "../src/widgets/resources";
import { clientAs, tenantCtx } from "./helpers";

const any = clientAs(tenantCtx({ orgId: "demo" }));

describe("MCP Apps wiring (no database needed)", () => {
  it("serves every widget as a self-contained MCP App resource", async () => {
    for (const uri of Object.values(WIDGETS)) {
      const read = await any.rpc("resources/read", { uri });
      const [content] = read.result.contents;
      expect(content.mimeType, uri).toBe(RESOURCE_MIME_TYPE);
      expect(content.text, uri).toContain('<div id="root"></div>');
      // Nothing is loaded from outside: the sandbox's CSP would block it anyway.
      expect(content.text, uri).not.toMatch(/<script[^>]+src=|<link[^>]+href="http/);
    }
  });

  it("registers the expected widget URIs", () => {
    expect(Object.keys(WIDGETS).sort()).toEqual(["calendar", "equityCurve", "performance", "plan", "tradeTable"]);
  });
});
