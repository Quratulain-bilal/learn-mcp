import type { McpServer } from "@modelcontextprotocol/server";
import { SkillCatalog, memorySkillFiles } from "@modelcontextprotocol/server/ext/skills";
import { z } from "zod";
import { SKILL_FILES } from "./generated";

/**
 * SKILLS OVER MCP (extension io.modelcontextprotocol/skills): the server ships know-how
 * with its tools. A skill is a folder with a SKILL.md (frontmatter: name, description)
 * and optional reference files. Clients that support the extension discover skills with
 * skills/list, fetch one with skills/get, and read its files as skill:// resources,
 * loading the full text only when a task needs it (progressive disclosure).
 *
 * The SDK builds the catalog from the files (checking each SKILL.md and recording every
 * file's size and SHA-256 digest) and wires the methods onto a server with attach().
 *
 * The catalog is the same for every company and holds no company data: it's the
 * playbook, and the data still comes from the tools, scoped to the caller's company. It's
 * built once per isolate from files in the bundle, like the widget HTML: static content,
 * not request state.
 */
export const skills = await SkillCatalog.load(memorySkillFiles(SKILL_FILES), {
  // skill://learn-mcp/<skill>/SKILL.md
  prefix: "learn-mcp",
  // Skills only change when we deploy, so clients may cache them for an hour.
  cacheHint: { ttlMs: 60 * 60 * 1000, cacheScope: "public" },
  // A broken SKILL.md fails the build/tests instead of being served half-right.
  strict: true,
});

/** Removes the frontmatter block, leaving the instructions. */
const body = (markdown: string) => markdown.replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n/, "").trim();

/**
 * Serves the skills on this server, plus a FALLBACK for clients that don't support the
 * Skills extension yet (Claude, at the time of writing): the same playbook as an MCP
 * prompt the user can pick, with the reference files included.
 */
export function registerSkills(server: McpServer): void {
  skills.attach(server);

  server.registerPrompt(
    "weekly_review",
    {
      title: "Weekly trading review",
      description:
        "Prepare a review of one trading week: PnL, win rate, equity trend, per-setup results and one action for next week. " +
        "(The same playbook as the weekly-review skill, for apps that don't load skills from servers yet.)",
      argsSchema: z.object({
        from: z
          .string()
          .regex(/^\d{4}-\d{2}-\d{2}$/, "Use YYYY-MM-DD, e.g. 2026-11-24.")
          .optional()
          .describe("First day of the review week. Leave empty for the last completed week."),
      }),
    },
    async ({ from }) => {
      const references = Object.entries(SKILL_FILES)
        .filter(([path]) => path.startsWith("weekly-review/references/"))
        .map(([path, text]) => `\n\n---\n(${path.replace("weekly-review/", "")})\n\n${text.trim()}`)
        .join("");
      return {
        description: "Weekly trading review",
        messages: [
          {
            role: "user",
            content: {
              type: "text",
              text:
                `Prepare the weekly trading review${from ? ` for the week starting ${from}` : " for the last completed week"}. ` +
                `Follow this playbook exactly:\n\n` +
                body(SKILL_FILES["weekly-review/SKILL.md"]!) +
                references,
            },
          },
        ],
      };
    },
  );
}
