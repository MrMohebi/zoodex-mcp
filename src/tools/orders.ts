import { z } from "zod";
import { annotateMoney, stripNoise } from "../format.js";
import { type Ctx, defineTool, pagination, path, READ_ONLY, WRITE } from "./helpers.js";

export function registerOrderTools(ctx: Ctx) {
  const { client } = ctx;

  defineTool(
    ctx,
    "zoodex_orders",
    {
      title: "My orders",
      description: "List orders. status='current' for active orders, 'history' for past ones.",
      input: { status: z.enum(["current", "history"]).default("current"), ...pagination },
      annotations: READ_ONLY,
    },
    async ({ status, offset, limit }) => {
      const res: any = await client.get("v3/users/orders", { auth: "required", query: { offset, limit, status, with: "total_count" } });
      return { status, total: res?.meta?.total_count, has_more: res?.meta ? !res.meta.last_page : undefined, orders: annotateMoney(stripNoise(res?.data ?? res)) };
    },
  );

  defineTool(
    ctx,
    "zoodex_order_details",
    {
      title: "Order details & tracking",
      description: "Full details of an order: items, prices, payment, delivery status/tracking and courier info.",
      input: { order_id: z.number().int() },
      annotations: READ_ONLY,
    },
    async ({ order_id }) => {
      const [order, tracking]: any[] = await Promise.all([
        client.get(path("v3/users/orders/{id}", { id: order_id }), { auth: "required" }),
        client.get(path("v3/users/orders/{id}/orderDetail", { id: order_id }), { auth: "required" }).catch(() => null),
      ]);
      return { order: annotateMoney(stripNoise(order)), tracking: tracking ? annotateMoney(stripNoise(tracking)) : undefined };
    },
  );

  defineTool(
    ctx,
    "zoodex_order_support",
    {
      title: "Order support",
      description:
        "Get help with an order. action='options' lists support topics for the order; 'chat' opens a support answer for an option (option_id, optional question_id); " +
        "'ticket' files a ticket with a description (comment_type_id from the options).",
      input: {
        order_id: z.number().int(),
        action: z.enum(["options", "chat", "ticket"]).default("options"),
        option_id: z.number().int().optional(),
        question_id: z.string().optional(),
        comment_type_id: z.number().int().optional(),
        description: z.string().optional(),
      },
      annotations: WRITE,
    },
    async ({ order_id, action, option_id, question_id, comment_type_id, description }) => {
      if (action === "options") return stripNoise(await client.get("v3/users/orders/support/options/index", { auth: "required", query: { order_id } }));
      if (action === "chat") {
        if (!option_id) throw new Error("option_id is required for action='chat'.");
        return stripNoise(await client.get("v3/users/orders/support/chat", { auth: "required", query: { order_id, option_id, question_id } }));
      }
      if (!comment_type_id || !description) throw new Error("comment_type_id and description are required for action='ticket'.");
      return client.post("v3/ticket/store", { order_id, comment_type_id, description }, { auth: "required" });
    },
  );

  defineTool(
    ctx,
    "zoodex_rate_order",
    {
      title: "Rate an order",
      description:
        "Rate a delivered order. First call with target='details' to get the vendor slug, courier id, rating reasons and products. " +
        "Then submit target='vendor' (rate 1-5, optional product ratings), 'courier' (rate 1-5) or 'zoodex' (comment only).",
      input: {
        order_id: z.number().int(),
        target: z.enum(["details", "vendor", "courier", "zoodex"]).default("details"),
        rate: z.number().int().min(1).max(5).optional(),
        comment: z.string().default(""),
        reasons: z.array(z.number().int()).default([]).describe("Reason ids from the details response."),
        vendor_slug: z.string().optional(),
        courier_id: z.string().optional(),
        product_rates: z.record(z.string(), z.number().int().min(1).max(5)).optional().describe("Map of product id -> rate 1-5."),
      },
      annotations: WRITE,
    },
    async ({ order_id, target, rate, comment, reasons, vendor_slug, courier_id, product_rates }) => {
      if (target === "details") return stripNoise(await client.get("v3/users/orders/comment/details", { auth: "required", query: { order_id } }));
      if (target === "zoodex") return client.post("v3/users/orders/comment/zoodex", { comment, order_id }, { auth: "required" });
      if (!rate) throw new Error("rate (1-5) is required.");
      if (target === "vendor") {
        if (!vendor_slug) throw new Error("vendor_slug is required (see target='details').");
        return client.post("v3/users/orders/new-comments/vendor", { comment, slug: vendor_slug, rate, order_id, comment_reasons: reasons, products: product_rates ?? {} }, { auth: "required" });
      }
      if (!courier_id) throw new Error("courier_id is required (see target='details').");
      return client.post("v3/users/orders/new-comments/courier", { comment, rate, courier_id, order_id, comment_reasons: reasons }, { auth: "required" });
    },
  );
}
