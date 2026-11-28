import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { ToolAnnotations } from "@modelcontextprotocol/sdk/types.js";
import { z } from "zod";
import { NotLoggedInError, ZoodexApiError, type ZoodexClient } from "../client.js";
import type { Session } from "../session.js";

export interface Ctx {
  server: McpServer;
  client: ZoodexClient;
  session: Session;
}

type Content = { type: "text"; text: string } | { type: "image"; data: string; mimeType: string };

/** Return this from a handler to send custom content blocks (e.g. an image). */
export class RawContent {
  constructor(readonly content: Content[]) {}
}

export function defineTool<Shape extends z.ZodRawShape>(
  ctx: Ctx,
  name: string,
  meta: { title: string; description: string; input: Shape; annotations?: ToolAnnotations },
  handler: (args: z.infer<z.ZodObject<Shape>>) => Promise<unknown>,
) {
  ctx.server.registerTool(
    name,
    { title: meta.title, description: meta.description, inputSchema: meta.input, annotations: { title: meta.title, ...meta.annotations } },
    (async (args: any) => {
      try {
        const result = await handler(args);
        if (result instanceof RawContent) return { content: result.content };
        return { content: [{ type: "text", text: typeof result === "string" ? result : JSON.stringify(result, null, 2) }] };
      } catch (e) {
        return { isError: true, content: [{ type: "text", text: describeError(e) }] };
      }
    }) as any,
  );
}

export function describeError(e: unknown): string {
  if (e instanceof NotLoggedInError) return e.message;
  if (e instanceof ZoodexApiError) {
    const detail = e.body && typeof e.body === "object" ? `\nResponse: ${JSON.stringify(e.body).slice(0, 1500)}` : "";
    return `Zoodex API error (${e.status || "network"}) on ${e.path}: ${e.message}${detail}`;
  }
  return e instanceof Error ? e.message : String(e);
}

/** Replace {name} placeholders in an API path. */
export function path(template: string, params: Record<string, string | number>): string {
  return template.replace(/\{(\w+)\}/g, (_, k) => encodeURIComponent(String(params[k] ?? "")));
}

/** Ensure a cart token exists (generates a guest cart for logged-out users). */
export async function ensureCartToken(ctx: Ctx): Promise<string> {
  const existing = ctx.session.state.cartToken;
  if (existing) return existing;
  if (ctx.session.isLoggedIn) {
    const identity: any = await ctx.client.get("v3/users/identity", { auth: "required" });
    if (identity?.cart_token) {
      ctx.session.update({ cartToken: identity.cart_token });
      return identity.cart_token;
    }
  }
  const res: any = await ctx.client.get("v3/order-cart/new");
  if (!res?.cart_token) throw new Error("Could not create a cart token.");
  ctx.session.update({ cartToken: res.cart_token, ...(ctx.session.isLoggedIn ? {} : { guestCartToken: res.cart_token }) });
  return res.cart_token;
}

/** Normalize Iranian mobile numbers: Persian/Arabic digits, +98 / 0098 / 98 prefixes. */
export function normalizeMobile(input: string): string {
  const latin = toLatinDigits(input).replace(/[^\d+]/g, "");
  let m = latin.replace(/^\+98|^0098/, "0");
  if (/^98\d{10}$/.test(m)) m = `0${m.slice(2)}`;
  if (/^9\d{9}$/.test(m)) m = `0${m}`;
  if (!/^09\d{9}$/.test(m)) throw new Error(`"${input}" is not a valid Iranian mobile number (expected 09xxxxxxxxx).`);
  return m;
}

export function toLatinDigits(s: string): string {
  return s.replace(/[۰-۹]/g, (d) => String("۰۱۲۳۴۵۶۷۸۹".indexOf(d))).replace(/[٠-٩]/g, (d) => String("٠١٢٣٤٥٦٧٨٩".indexOf(d)));
}

export const pagination = {
  offset: z.number().int().min(0).default(0).describe("Items to skip (for paging)."),
  limit: z.number().int().min(1).max(100).default(20).describe("Max items to return."),
};

export const READ_ONLY: ToolAnnotations = { readOnlyHint: true, openWorldHint: true };
export const WRITE: ToolAnnotations = { readOnlyHint: false, destructiveHint: false, openWorldHint: true };
export const DESTRUCTIVE: ToolAnnotations = { readOnlyHint: false, destructiveHint: true, openWorldHint: true };
