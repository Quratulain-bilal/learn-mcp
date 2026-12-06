import type { McpServer } from "@modelcontextprotocol/server";
import { RESOURCE_MIME_TYPE, registerAppResource } from "@modelcontextprotocol/ext-apps/server";
import { WIDGET_HTML } from "./generated";

/**
 * The widgets, served as MCP Apps UI RESOURCES. A tool points at one of these URIs in its
 * _meta.ui.resourceUri; the host (Claude, ChatGPT) reads the resource, renders the HTML in
 * a sandboxed iframe, and passes the tool's result into it.
 *
 * The version is part of the URI because hosts cache UI resources: a new URI makes them
 * fetch the new widget instead of showing the old one.
 *
 * The HTML is the same for every company and contains no data: the data arrives only
 * through the tool result, which is scoped to the caller's company like every other result.
 */

const VERSION = "v1";
export const WIDGETS = {
  tradeTable: `ui://learn-mcp/trade-table-${VERSION}.html`,
  equityCurve: `ui://learn-mcp/equity-curve-${VERSION}.html`,
  calendar: `ui://learn-mcp/calendar-${VERSION}.html`,
  performance: `ui://learn-mcp/performance-${VERSION}.html`,
  plan: `ui://learn-mcp/plan-${VERSION}.html`,
} as const;

const SOURCES: Record<keyof typeof WIDGETS, { html: string; title: string; description: string }> = {
  tradeTable: {
    html: WIDGET_HTML["trade-table"],
    title: "Trades table",
    description: "An interactive table of trades with paging.",
  },
  equityCurve: {
    html: WIDGET_HTML["equity-curve"],
    title: "Equity curve",
    description: "A line chart of account equity over time.",
  },
  calendar: {
    html: WIDGET_HTML["calendar"],
    title: "Trading calendar",
    description: "A monthly calendar with green/red days and P&L per day.",
  },
  performance: {
    html: WIDGET_HTML["performance"],
    title: "Performance dashboard",
    description: "KPI cards: total P&L, win rate, best and worst setup, average R.",
  },
  plan: {
    html: WIDGET_HTML["plan"],
    title: "Plan and usage",
    description: "The company's plan, this month's usage, and upgrade links that open outside the chat.",
  },
};

export function registerWidgetResources(server: McpServer): void {
  for (const [key, uri] of Object.entries(WIDGETS) as [keyof typeof WIDGETS, string][]) {
    const { html, title, description } = SOURCES[key];
    registerAppResource(
      server,
      title,
      uri,
      {
        description,
        // Everything is inlined, so the widget needs no outside origins at all: the
        // host's default "block everything" content security policy is what we want.
        _meta: { ui: { csp: { connectDomains: [], resourceDomains: [] } } },
      },
      async () => ({ contents: [{ uri, mimeType: RESOURCE_MIME_TYPE, text: html }] }),
    );
  }
}
