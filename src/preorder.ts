import type { ZoodexClient } from "./client.js";

/**
 * Pre-order (scheduled delivery) helpers, mirroring the web app's usePreorder:
 *   GET  v3/vendors/details/pre-order/{slug}  -> { pre_order_required, today: {date: label}, tomorrow: {...} }
 *   POST v3/order-cart/vendors/pre-order      -> { cart_token, vendor_slug, specified_date | null }
 * The keys of today/tomorrow ARE the specified_date values ("1405/09/08 13:00:00").
 * specified_date = null means "as soon as possible" (clears the schedule).
 */

export interface PreorderSlot {
  specified_date: string;
  day: "today" | "tomorrow";
  time: string;
  label: string;
}

export interface PreorderInfo {
  vendor_slug: string;
  pre_order_required: boolean;
  selected?: string | null;
  slots: PreorderSlot[];
}

export async function getPreorderInfo(client: ZoodexClient, vendorSlug: string): Promise<PreorderInfo> {
  const res: any = await client.get(`v3/vendors/details/pre-order/${encodeURIComponent(vendorSlug)}`);
  const slots: PreorderSlot[] = [];
  for (const day of ["today", "tomorrow"] as const) {
    for (const [date, label] of Object.entries(res?.[day] ?? {})) {
      slots.push({ specified_date: date, day, time: date.split(" ")[1]?.slice(0, 5) ?? "", label: String(label) });
    }
  }
  return { vendor_slug: vendorSlug, pre_order_required: !!res?.pre_order_required, selected: res?.selected_time ?? null, slots };
}

/** Normalize "13:00", "13", "1300" or "13:00:00" to "13:00". */
function hhmm(t: string): string {
  const d = t.replace(/[۰-۹]/g, (c) => String("۰۱۲۳۴۵۶۷۸۹".indexOf(c))).trim();
  const m = /^(\d{1,2})(?::?(\d{2}))?/.exec(d);
  if (!m) return d;
  return `${m[1].padStart(2, "0")}:${m[2] ?? "00"}`;
}

/**
 * Pick the slot the user asked for. Accepts an exact specified_date (with or without seconds),
 * or day + time. Throws with the available slots when nothing matches.
 */
export function resolveSlot(info: PreorderInfo, req: { specified_date?: string; day?: "today" | "tomorrow"; time?: string }): PreorderSlot {
  let found: PreorderSlot | undefined;
  if (req.specified_date) {
    const want = req.specified_date.trim();
    found = info.slots.find((s) => s.specified_date === want || s.specified_date.startsWith(want) || s.specified_date === `${want}:00`);
  } else if (req.time) {
    const t = hhmm(req.time);
    found = info.slots.find((s) => (!req.day || s.day === req.day) && s.time === t);
  } else if (req.day) {
    found = info.slots.find((s) => s.day === req.day);
  }
  if (!found) {
    const list = info.slots
      .slice(0, 30)
      .map((s) => `${s.day} ${s.time}`)
      .join(", ");
    throw new Error(info.slots.length ? `That time isn't available for ${info.vendor_slug}. Available slots: ${list}` : `${info.vendor_slug} has no pre-order slots right now.`);
  }
  return found;
}

/** Compact slot summary for tool output. */
export function slotSummary(info: PreorderInfo, max = 48) {
  const by = (day: "today" | "tomorrow") =>
    info.slots
      .filter((s) => s.day === day)
      .slice(0, max)
      .map((s) => ({ specified_date: s.specified_date, time: s.time, label: s.label }));
  return { vendor_slug: info.vendor_slug, pre_order_required: info.pre_order_required, today: by("today"), tomorrow: by("tomorrow") };
}
