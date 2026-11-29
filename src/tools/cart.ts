import { z } from "zod";
import { isNetworkError } from "../client.js";
import { shippingView } from "../delivery.js";
import { annotateMoney, cart as cartView, stripNoise, TOMAN_PER_RIAL_NOTE } from "../format.js";
import { getPreorderInfo, resolveSlot } from "../preorder.js";
import { type Ctx, defineTool, DESTRUCTIVE, ensureCartToken, path, READ_ONLY, WRITE } from "./helpers.js";

/**
 * Cart vendors that need a pre-order slot before checkout: the vendor only takes pre-orders
 * (closed or outside its hours) and no slot is set. Same check the web app runs before adding.
 */
export async function preorderIssues(ctx: Ctx, details: any): Promise<{ vendor_slug: string; vendor: string; next_slots: string[] }[]> {
  const vendors = (details?.cart ?? []).filter((cv: any) => !cv.specified_date && cv.vendor?.slug);
  const checks = await Promise.all(
    vendors.map(async (cv: any) => {
      const info = await getPreorderInfo(ctx.client, cv.vendor.slug).catch(() => null);
      if (!info?.pre_order_required) return null;
      return { vendor_slug: cv.vendor.slug, vendor: cv.vendor.title, next_slots: info.slots.slice(0, 4).map((x) => `${x.day} ${x.time}`) };
    }),
  );
  return checks.filter(Boolean) as any[];
}

export function registerCartTools(ctx: Ctx) {
  const { client, session } = ctx;

  const fetchCart = async () => {
    const cartToken = await ensureCartToken(ctx);
    return client.get("v3/order-cart/details", { auth: "optional", query: { cart_token: cartToken } });
  };

  defineTool(
    ctx,
    "zoodex_cart_view",
    {
      title: "View cart",
      description: "Show the cart: items per vendor, quantities, prices, discounts, selected coupons, totals and any warnings. " + TOMAN_PER_RIAL_NOTE,
      input: {},
      annotations: READ_ONLY,
    },
    async () => cartView(await fetchCart()),
  );

  defineTool(
    ctx,
    "zoodex_cart_set_item",
    {
      title: "Add / update cart item",
      description:
        "Set the quantity of a product variety in the cart (quantity is absolute, not a delta; 0 removes it). " +
        "Use variety_id from search/menu/market results; quantity can't exceed in_stock when that is shown, and must follow purchase_rules (min/max/step) for items sold by weight. " +
        "If the product has additionals (extras/options), pass their ids. Groceries from zoodex_market_* tools are added the same way. " +
        "To change an existing line (e.g. with different additionals) pass its product_cart_id from zoodex_cart_view. " +
        "Works logged out (guest cart, merged on login).",
      input: {
        variety_id: z.number().int().describe("variety_id from zoodex_search / zoodex_vendor_menu / zoodex_find_best_deals."),
        quantity: z.number().int().min(0).max(99),
        additionals: z.array(z.number().int()).optional().describe("Additional/extra option ids."),
        note: z.string().optional().describe("Item note for the kitchen, e.g. 'no onions'."),
        product_cart_id: z.number().int().optional().describe("Existing cart line id to update."),
        zoodex_plus_only: z.boolean().default(false).describe("Set for items marked only_plus (Zoodex Plus members only)."),
      },
      annotations: WRITE,
    },
    async ({ variety_id, quantity, additionals, note, product_cart_id, zoodex_plus_only }) => {
      const cartToken = await ensureCartToken(ctx);
      const res: any = await client
        .post(
        "v3/order-cart/product",
        {
          cart_token: cartToken,
          product_id: variety_id,
          product_cart_id: product_cart_id ?? null,
          quantity,
          additionals,
          consideration: note,
          user_need_plus: zoodex_plus_only ? 1 : 0,
        },
        { auth: "optional" },
      )
        .catch(async (e: any) => {
          // Timeout / network error: the write may still have landed. Re-read the cart before reporting a failure.
          if (isNetworkError(e)) {
            const after: any = await fetchCart().catch(() => null);
            const lines = (after?.cart ?? []).flatMap((cv: any) => cv.products ?? []).filter((p: any) => p.id === variety_id);
            const have = lines.reduce((n: number, p: any) => n + Number(p.quantity ?? 0), 0);
            if (after && have === quantity) return { message: "Saved (the request timed out but the cart shows the change).", recovered: true };
            e.message = `${e.message} (The cart doesn't show this change yet. Check zoodex_cart_view before retrying, so the item isn't added twice.)`;
            throw e;
          }
          // "... تمام شده است" = not enough stock for this quantity (the vendor may have fewer left than asked).
          if (e?.status === 422 && /تمام شده|موجود/.test(e.message ?? "")) {
            e.message = `${e.message} (Not enough stock for quantity ${quantity}. Check in_stock in the search/menu result and use a smaller quantity, or pick another vendor.)`;
          }
          throw e;
        });
      const details = await fetchCart();
      const cart = cartView(details);
      // Pre-order-only vendor without a slot: the order can't be placed until one is chosen.
      const owner = (details?.cart ?? []).find((cv: any) => (cv.products ?? []).some((p: any) => p.id === variety_id));
      const issues = owner && quantity > 0 ? await preorderIssues(ctx, { cart: [owner] }) : [];
      return {
        message: res?.message,
        ...(issues.length
          ? { action_needed: `${issues[0].vendor} only takes pre-orders right now. Ask the user for a time and call zoodex_cart_set_preorder (next slots: ${issues[0].next_slots.join(", ")}).` }
          : {}),
        cart,
      };
    },
  );

  defineTool(
    ctx,
    "zoodex_cart_remove_item",
    {
      title: "Remove cart item",
      description: "Remove one line from the cart (by product_cart_id or variety_id).",
      input: { product_cart_id: z.number().int().optional(), variety_id: z.number().int().optional() },
      annotations: DESTRUCTIVE,
    },
    async ({ product_cart_id, variety_id }) => {
      const cartToken = await ensureCartToken(ctx);
      const details = await fetchCart();
      const line = (details?.cart ?? [])
        .flatMap((cv: any) => cv.products ?? [])
        .find((p: any) => (product_cart_id && p.product_cart_id === product_cart_id) || (variety_id && p.id === variety_id));
      if (!line) throw new Error("That item is not in the cart. Use zoodex_cart_view to see product_cart_id values.");
      await client.post("v3/order-cart/product", { cart_token: cartToken, product_id: line.id, product_cart_id: line.product_cart_id, quantity: 0 }, { auth: "optional" });
      return cartView(await fetchCart());
    },
  );

  defineTool(
    ctx,
    "zoodex_cart_remove_vendor",
    {
      title: "Remove vendor from cart",
      description: "Remove all items of one or more vendors from the cart. Pass vendor slugs or cart_vendor_id values from zoodex_cart_view.",
      input: { vendor_slugs: z.array(z.string()).optional(), cart_vendor_ids: z.array(z.number().int()).optional() },
      annotations: DESTRUCTIVE,
    },
    async ({ vendor_slugs, cart_vendor_ids }) => {
      const cartToken = await ensureCartToken(ctx);
      const details = await fetchCart();
      const ids = new Set<number>(cart_vendor_ids ?? []);
      for (const cv of details?.cart ?? []) if (vendor_slugs?.includes(cv.vendor?.slug)) ids.add(cv.id);
      if (!ids.size) throw new Error("No matching vendor in the cart.");
      await client.delete("v3/order-cart/vendors", { cart_token: cartToken, vendors: [...ids] }, { auth: "optional" });
      return cartView(await fetchCart());
    },
  );

  defineTool(
    ctx,
    "zoodex_cart_clear",
    { title: "Empty cart", description: "Remove everything from the cart.", input: {}, annotations: DESTRUCTIVE },
    async () => {
      const cartToken = await ensureCartToken(ctx);
      const details = await fetchCart();
      const ids = (details?.cart ?? []).map((cv: any) => cv.id);
      if (ids.length) await client.delete("v3/order-cart/vendors", { cart_token: cartToken, vendors: ids }, { auth: "optional" });
      return { cleared: ids.length, cart: cartView(await fetchCart()) };
    },
  );

  defineTool(
    ctx,
    "zoodex_cart_set_preorder",
    {
      title: "Schedule (pre-order)",
      description:
        "Schedule a vendor's part of the cart for a later time slot, or set it back to as-soon-as-possible (asap=true). " +
        "Food Party and Line Party (campaign) items can't be pre-ordered: never schedule a vendor whose cart has one. " +
        "Give day + time (e.g. day='tomorrow', time='13:00') or an exact specified_date from zoodex_preorder_times. " +
        "The slot is checked against the vendor's available slots; vendors with pre_order_required need one before checkout.",
      input: {
        vendor_slug: z.string(),
        day: z.enum(["today", "tomorrow"]).optional(),
        time: z.string().optional().describe("Slot start, e.g. '13:00' or '13:30' (30-minute windows)."),
        specified_date: z.string().optional().describe("Exact Jalali slot, e.g. '1405/09/08 13:00:00'."),
        asap: z.boolean().default(false).describe("Clear the schedule and deliver as soon as possible (not allowed when the vendor requires pre-order)."),
      },
      annotations: WRITE,
    },
    async ({ vendor_slug, day, time, specified_date, asap }) => {
      const cartToken = await ensureCartToken(ctx);
      const info = await getPreorderInfo(client, vendor_slug);
      let slot: string | null = null;
      if (asap) {
        if (info.pre_order_required) throw new Error(`${vendor_slug} only takes pre-orders right now, so it can't be set to ASAP. Pick a slot instead.`);
      } else {
        if (!day && !time && !specified_date) throw new Error("Pass day + time (or specified_date), or asap=true.");
        slot = resolveSlot(info, { day, time, specified_date }).specified_date;
      }
      const res: any = await client.post("v3/order-cart/vendors/pre-order", { cart_token: cartToken, vendor_slug, specified_date: slot }, { auth: "optional" });
      const cart = cartView(await fetchCart());
      const mine = (cart as any).vendors?.find((v: any) => v.vendor?.slug === vendor_slug);
      return {
        message: res?.message,
        vendor_slug,
        scheduled_for: slot ?? "asap",
        ...(mine ? {} : { warning: "This vendor has nothing in the cart yet; the schedule applies once items are added." }),
        cart,
      };
    },
  );

  defineTool(
    ctx,
    "zoodex_cart_vendor_note",
    {
      title: "Note for the vendor",
      description: "Attach an order note for one vendor (e.g. 'please ring twice').",
      input: { vendor_slug: z.string(), comment: z.string() },
      annotations: WRITE,
    },
    async ({ vendor_slug, comment }) => {
      const cartToken = await ensureCartToken(ctx);
      return client.post("v3/order-cart/vendor/comment", { cart_token: cartToken, vendor_slug, comment }, { auth: "required" });
    },
  );

  defineTool(
    ctx,
    "zoodex_cart_shipping",
    {
      title: "Delivery fee for cart",
      description:
        "Courier delivery fee for the whole cart to a saved address (defaults to the selected address): deliverable, delivery_fee_toman " +
        "(the total the app charges) and per-vendor ETA. " + TOMAN_PER_RIAL_NOTE,
      input: { address_id: z.number().int().optional() },
      annotations: READ_ONLY,
    },
    async ({ address_id }) => {
      const cartToken = await ensureCartToken(ctx);
      const id = address_id ?? session.state.addressId;
      if (!id) throw new Error("No delivery address selected. Use zoodex_list_addresses + zoodex_select_address (or zoodex_add_address).");
      const res: any = await client.get("v3/order-cart/shipping/calculate", { auth: "required", query: { cart_token: cartToken, address_id: id } });
      return { address_id: id, ...shippingView(res) };
    },
  );

  defineTool(
    ctx,
    "zoodex_reorder",
    {
      title: "Order again",
      description: "Copy the items of a previous order into the cart. Set verify_only=true to only check what is still available.",
      input: { order_id: z.number().int(), verify_only: z.boolean().default(false) },
      annotations: WRITE,
    },
    async ({ order_id, verify_only }) => {
      if (verify_only) return annotateMoney(stripNoise(await client.get(path("v3/users/orders/{id}/again/verify", { id: order_id }), { auth: "required" })));
      const cartToken = await ensureCartToken(ctx);
      const res: any = await client.post(path("v3/users/orders/{id}/again", { id: order_id }), { cart_token: cartToken }, { auth: "required" });
      if (res?.cart_token) session.update({ cartToken: res.cart_token });
      return { result: stripNoise(res), cart: cartView(await fetchCart()) };
    },
  );

  defineTool(
    ctx,
    "zoodex_plus",
    {
      title: "Zoodex Plus",
      description:
        "Zoodex Plus membership (discounts + free delivery). action='plans' lists plans, 'status' shows plus details for the current cart, " +
        "'add_to_cart' adds a plan to the cart (bought with the order), 'remove_from_cart' removes it, 'profits' shows what Plus saved you.",
      input: {
        action: z.enum(["plans", "status", "add_to_cart", "remove_from_cart", "profits"]),
        plan_id: z.number().int().optional(),
        vendor_id: z.number().int().optional(),
      },
      annotations: WRITE,
    },
    async ({ action, plan_id, vendor_id }) => {
      if (action === "plans") return annotateMoney(stripNoise(await client.get("v3/plus-plans/list", { auth: "optional" })));
      if (action === "profits") return annotateMoney(stripNoise(await client.get("v3/plus-plans/profits", { auth: "required" })));
      const cartToken = await ensureCartToken(ctx);
      if (action === "status") return annotateMoney(stripNoise(await client.get("v3/order-cart/plus/details", { auth: "required", query: { cart_token: cartToken } })));
      if (action === "add_to_cart") {
        const res = await client.post("v3/order-cart/plus", { cart_token: cartToken, ...(plan_id ? { plan_id } : {}), ...(vendor_id ? { vendor_id } : {}) }, { auth: "required" });
        return { result: res, cart: cartView(await fetchCart()) };
      }
      const res = await client.delete("v3/order-cart/plus", { cart_token: cartToken }, { auth: "required" });
      return { result: res, cart: cartView(await fetchCart()) };
    },
  );
}
