import {
  acceptedContent,
  CLIENT_CAPABILITIES_META_KEY,
  createRequestStateCodec,
  inputRequired,
  inputResponse,
  type RequestStateCodec,
  type ServerContext,
} from "@modelcontextprotocol/server";
import { z } from "zod";

export interface ConfirmationState {
  tool: string;
  argsDigest: string;
  phrase: string;
}

export interface UpgradeState {
  tool: "upgrade_plan";
  plan: "team" | "business";
  url?: string;
}

export type Step20State = ConfirmationState | UpgradeState;

const confirmationSchema = z.object({ confirmation: z.string().min(1).max(80) });

export function step20StateCodec(secret: string, orgId: string, userId: string, ttlSeconds = 120): RequestStateCodec<Step20State> {
  return createRequestStateCodec<Step20State>({
    key: `${secret}\u0000step20-request-state`,
    ttlSeconds,
    bind: () => `${orgId}\u0000${userId}`,
  });
}

function clientCapabilities(ctx: ServerContext): { elicitation?: Record<string, unknown> } | undefined {
  const envelope = ctx.mcpReq.envelope as Record<string, unknown> | undefined;
  return envelope?.[CLIENT_CAPABILITIES_META_KEY] as { elicitation?: Record<string, unknown> } | undefined;
}

export function supportsFormElicitation(ctx: ServerContext): boolean {
  const elicitation = clientCapabilities(ctx)?.elicitation;
  if (!elicitation || typeof elicitation !== "object") return false;
  const form = elicitation.form;
  const url = elicitation.url;
  return form !== undefined || url === undefined;
}

export function supportsUrlElicitation(ctx: ServerContext): boolean {
  const elicitation = clientCapabilities(ctx)?.elicitation;
  return typeof elicitation === "object" && elicitation !== null && "url" in elicitation;
}

function stable(value: unknown): string {
  if (value === null || typeof value !== "object") return JSON.stringify(value) ?? "null";
  if (Array.isArray(value)) return `[${value.map(stable).join(",")}]`;
  const entries = Object.entries(value as Record<string, unknown>)
    .filter(([key]) => key !== "confirmationToken")
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([key, item]) => `${JSON.stringify(key)}:${stable(item)}`);
  return `{${entries.join(",")}}`;
}

export async function argsDigest(args: Record<string, unknown>): Promise<string> {
  const bytes = new TextEncoder().encode(stable(args));
  const hash = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
  return Array.from(hash, (byte) => byte.toString(16).padStart(2, "0")).join("");
}

type ConfirmationResult =
  | { ok: true }
  | {
      ok: false;
      result:
        | ReturnType<typeof inputRequired>
        | { isError: true; content: { type: "text"; text: string }[] };
      token: string;
    };

export function createConfirmationGate(codec: RequestStateCodec<Step20State>) {
  return {
    codec,
    async require(
      ctx: ServerContext,
      tool: string,
      args: Record<string, unknown>,
      phrase: string,
      summary: string,
    ): Promise<ConfirmationResult> {
      const digest = await argsDigest(args);
      const fallback = typeof args.confirmationToken === "string" ? args.confirmationToken : undefined;
      let state = ctx.mcpReq.requestState<Step20State>();
      if (!state && fallback) {
        try {
          state = await codec.verify(fallback, ctx);
        } catch {
          state = undefined;
        }
      }
      const accepted = acceptedContent(ctx.mcpReq.inputResponses, "confirm", confirmationSchema);
      const hasFormResponse = Object.hasOwn(ctx.mcpReq.inputResponses ?? {}, "confirm");
      if (
        state &&
        "argsDigest" in state &&
        state.tool === tool &&
        state.argsDigest === digest &&
        state.phrase === phrase &&
        (!hasFormResponse || accepted?.confirmation === phrase)
      ) {
        return { ok: true };
      }

      const token = await codec.mint({ tool, argsDigest: digest, phrase }, ctx);
      if (!supportsFormElicitation(ctx)) {
        return {
          ok: false,
          token,
          result: {
            isError: true,
            content: [
              {
                type: "text",
                text:
                  `${summary}\n\nThis client can't show a confirmation form. Ask the user to type ${phrase} to confirm. ` +
                  `Then call this same tool again with confirmationToken "${token}".`,
              },
            ],
          },
        };
      }
      return {
        ok: false,
        token,
        result: inputRequired({
          requestState: token,
          inputRequests: {
            confirm: inputRequired.elicit({
              message: `${summary}\n\nType ${phrase} to confirm.`,
              requestedSchema: confirmationSchema,
            }),
          },
        }),
      };
    },
  };
}

export type ConfirmationGate = ReturnType<typeof createConfirmationGate>;

export function upgradeAccepted(ctx: ServerContext, state: UpgradeState | undefined, plan: string): boolean {
  if (!state || state.tool !== "upgrade_plan" || state.plan !== plan) return false;
  const response = inputResponse(ctx.mcpReq.inputResponses, "upgrade");
  if (response.kind === "elicit" && (response.action === "decline" || response.action === "cancel")) return false;
  return true;
}

export async function requestUpgradeUrl(
  ctx: ServerContext,
  codec: RequestStateCodec<Step20State>,
  plan: "team" | "business",
  url: string,
) {
  const token = await codec.mint({ tool: "upgrade_plan", plan, url }, ctx);
  return inputRequired({
    requestState: token,
    inputRequests: {
      upgrade: inputRequired.elicitUrl({
        message: `Open Stripe Checkout to upgrade this company to ${plan}. Card details stay on Stripe; the plan changes only after Stripe confirms payment.`,
        url,
      }),
    },
  });
}
