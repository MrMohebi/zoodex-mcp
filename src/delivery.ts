/**
 * Delivery facts, read the way the web app reads them.
 *
 * - `can_delivery` on a vendor does NOT mean "can deliver to you". It means the vendor runs its own
 *   courier (web: "پیک رستوران"). When it's false, Zoodex's own courier fleet delivers ("پیک زودکس").
 * - `v3/vendors/shipping/{slug}` quotes the vendor's own courier only, so -1 there means
 *   "out of the vendor courier's range" — and is only meaningful when can_delivery is true.
 * - In `v3/order-cart/shipping/calculate` the per-vendor `price: -1` / `error_text` rows describe the
 *   vendor's own courier too. The web ignores them: the fee it charges is `total_shipping_price`
 *   (shown when >= 0), and courier delivery is blocked only when checkout `ordering.status` is false.
 */
import type { ZoodexClient } from "./client.js";
import { toToman } from "./format.js";
import { path } from "./tools/helpers.js";

export type Courier = "vendor" | "zoodex";

/** Who delivers for this vendor: its own courier, or Zoodex's fleet. */
export function courierOf(canDelivery: unknown): Courier | undefined {
  if (canDelivery === true || canDelivery === 1) return "vendor";
  if (canDelivery === false || canDelivery === 0) return "zoodex";
  return undefined;
}

export const COURIER_NOTE =
  "courier: 'zoodex' = delivered by Zoodex's courier fleet (پیک زودکس), 'vendor' = the restaurant's own courier (پیک رستوران). " +
  "Both deliver; neither means pickup-only. The real fee comes from zoodex_cart_shipping.";

/** Delivery quote of the vendor's own courier to a point. Only call it for courier === "vendor". */
export async function vendorCourierQuote(
  client: ZoodexClient,
  slug: string,
  coords: { latitude: number | string; longitude: number | string },
): Promise<{ in_range: boolean; fee_toman?: number | null } | undefined> {
  const res: any = await client.get(path("v3/vendors/shipping/{slug}", { slug }), { query: coords }).catch(() => null);
  if (!res || typeof res.price !== "number") return undefined;
  return res.price >= 0 ? { in_range: true, fee_toman: toToman(res.price) } : { in_range: false };
}

/** `v3/order-cart/shipping/calculate` as the web shows it. */
export function shippingView(res: any) {
  if (!res || typeof res !== "object") return { deliverable: false, note: "No delivery quote returned for this address." };
  const total = Number(res.total_shipping_price);
  const deliverable = Number.isFinite(total) && total >= 0;
  const vendors = (res.vendor_shipping ?? []).map((v: any) => ({
    vendor_id: v.id,
    vendor: v.title,
    eta_minutes: Number(v.shipping_time) || undefined,
    ...(v.preparation_time_extended ? { preparation_delay: v.preparation_time_extended_message || "preparation takes longer than usual" } : {}),
  }));
  return {
    deliverable,
    delivery_fee_toman: deliverable ? toToman(total) : null,
    ...(res.plus_discount ? { before_plus_discount_toman: toToman(res.shipping_price), plus_discount_toman: toToman(res.plus_discount) } : {}),
    vendors,
    note: deliverable
      ? "delivery_fee_toman is the total courier fee for the whole cart (what the Zoodex app charges)."
      : "Courier delivery isn't available to this address: choose another address or delivery='pickup'.",
  };
}
