import { courierOf } from "./delivery.js";
/**
 * Compact views of Zoodex API objects. Raw responses are large (images, styles,
 * colors); these keep what an assistant needs to search, compare and order.
 *
 * Money: the API works in RIALS. Every *_toman field here is rial / 10, the unit
 * shown in the Zoodex app.
 */

export const toToman = (rial: unknown): number | null => {
  const n = Number(rial);
  return Number.isFinite(n) ? Math.round(n / 10) : null;
};

export const TOMAN_PER_RIAL_NOTE = "Prices are in toman (the API uses rials; 1 toman = 10 rials).";

export interface VarietyView {
  variety_id: number;
  title: string;
  price_toman: number | null;
  final_price_toman: number | null;
  discount_percent: number;
  saving_toman: number;
  can_buy: boolean;
  in_stock?: number;
  only_plus?: boolean;
  additionals?: { id: number; title: string; price_toman: number | null; required?: boolean }[];
  cash_back?: string;
}

export interface ProductView {
  product_id: number;
  title: string;
  description?: string;
  /** Tagged "پرفروش" (best seller) by the vendor menu. Search results don't carry this tag. */
  best_seller?: boolean;
  /** Sales unit when it isn't a plain piece (e.g. کیلوگرم for items sold by weight). */
  unit?: string;
  /** Quantity rules (min / max / step) when the vendor sets them, e.g. step 250 for grams. */
  purchase_rules?: { minimum?: number; maximum?: number; step?: number };
  /** Parsed pack size for groceries, used for price per kg / litre. */
  size?: { amount: number; unit: "kg" | "l"; text: string };
  vendor?: { slug: string; title: string; status?: string };
  rate?: number;
  badges?: string[];
  coupon_text?: string;
  varieties: VarietyView[];
  image?: string;
}

export function variety(v: any): VarietyView {
  const base = Number(v?.base ?? 0);
  const off = Number(v?.off ?? 0);
  const final = off > 0 && off < base ? off : base;
  const percent = Number(v?.percent ?? 0) || (base > 0 && final < base ? Math.round(((base - final) / base) * 100) : 0);
  const out: VarietyView = {
    variety_id: v?.id,
    title: v?.title,
    price_toman: toToman(base),
    final_price_toman: toToman(final),
    discount_percent: percent,
    saving_toman: toToman(base - final) ?? 0,
    can_buy: !!Number(v?.can_buy ?? 1),
  };
  if (v?.inventory?.is_check) {
    out.in_stock = Number(v.inventory.number ?? 0);
    // can_buy can still be 1 when the tracked stock is 0; the cart then rejects the item.
    if (out.in_stock <= 0) out.can_buy = false;
  }
  if (v?.only_plus) out.only_plus = true;
  if (Array.isArray(v?.additionals) && v.additionals.length) {
    out.additionals = v.additionals.map((a: any) => ({
      id: a.id,
      title: a.title,
      price_toman: toToman(a.price ?? a.base ?? 0),
      ...(a.is_required || a.required ? { required: true } : {}),
    }));
  }
  if (v?.cash_back?.text) out.cash_back = v.cash_back.text;
  return out;
}

export function product(p: any): ProductView {
  const out: ProductView = {
    product_id: p?.id,
    title: p?.title,
    varieties: Array.isArray(p?.varieties) ? p.varieties.map(variety) : [],
  };
  if (p?.description) out.description = String(p.description).slice(0, 300);
  if (Array.isArray(p?.filters) && p.filters.includes("popular")) out.best_seller = true;
  if (p?.unit && p.unit !== "عدد" && p.unit !== "ثبت نشده") out.unit = p.unit;
  const rules = p?.purchase_rules;
  if (rules && (Number(rules.minimum) > 0 || Number(rules.maximum) > 0 || (Number(rules.step) || 1) !== 1)) {
    out.purchase_rules = {
      ...(Number(rules.minimum) > 0 ? { minimum: Number(rules.minimum) } : {}),
      ...(Number(rules.maximum) > 0 ? { maximum: Number(rules.maximum) } : {}),
      ...((Number(rules.step) || 1) !== 1 ? { step: Number(rules.step) } : {}),
    };
  }
  const size = parseSize(p?.title ?? "");
  if (size) out.size = size;
  if (p?.vendor?.slug) out.vendor = { slug: p.vendor.slug, title: p.vendor.title, status: p.vendor.status };
  if (p?.rate) out.rate = p.rate;
  if (Array.isArray(p?.badges) && p.badges.length) out.badges = p.badges.map((b: any) => b.title).filter(Boolean);
  if (p?.coupon_text) out.coupon_text = p.coupon_text;
  const img = Array.isArray(p?.images) ? p.images.find((i: any) => i?.path)?.path : undefined;
  if (img) out.image = img;
  return out;
}

export function vendor(v: any) {
  const out: Record<string, unknown> = {
    slug: v?.slug,
    title: v?.title,
    type: v?.vendor_type ?? v?.type,
    status: v?.status,
    rate: v?.rate,
  };
  if (Number(v?.offer)) out.discount_percent = Number(v.offer);
  if (v?.golden_time_text) out.golden_off = v.golden_time_text;
  if (v?.coupon_text) out.coupon_text = v.coupon_text;
  if (v?.plus?.status) out.zoodex_plus = v.plus.title ?? true;
  if (v?.avg_time) out.avg_delivery_minutes = Number(v.avg_time) || v.avg_time;
  if (v?.mini_address) out.address = v.mini_address;
  if (v?.point) out.reviews = v.point;
  if (v?.is_sponsor) out.sponsored = true;
  if (Array.isArray(v?.badges) && v.badges.length) out.badges = v.badges.map((b: any) => b.text ?? b.title).filter(Boolean);
  if (v?.preparation_time_extended_message) out.notice = v.preparation_time_extended_message;
  return out;
}

export function menu(categories: any[], opts: { category?: string; query?: string; onlyDiscounted?: boolean; maxItems?: number }) {
  const q = opts.query?.trim().toLowerCase();
  const cat = opts.category?.trim().toLowerCase();
  let count = 0;
  let truncated = false;
  const out: any[] = [];
  for (const c of categories ?? []) {
    if (cat && !String(c.title ?? "").toLowerCase().includes(cat) && String(c.id) !== cat) continue;
    const items: ProductView[] = [];
    for (const p of c.products ?? []) {
      const view = product(p);
      if (q && !`${view.title} ${view.description ?? ""}`.toLowerCase().includes(q)) continue;
      if (opts.onlyDiscounted && !view.varieties.some((v) => v.discount_percent > 0)) continue;
      if (opts.maxItems && count >= opts.maxItems) {
        truncated = true;
        break;
      }
      items.push(view);
      count++;
    }
    if (items.length) {
      out.push({
        category_id: c.id,
        category: c.title,
        ...(Number(c.off) ? { category_discount_percent: Number(c.off) } : {}),
        ...(c.serve_from || c.serve_to ? { served: `${c.serve_from ?? ""}-${c.serve_to ?? ""}` } : {}),
        items,
      });
    }
    if (truncated) break;
  }
  return { categories: out, item_count: count, truncated };
}

export function cart(details: any) {
  if (!details) return { empty: true };
  const vendors = (details.cart ?? []).map((cv: any) => ({
    cart_vendor_id: cv.id,
    vendor: { slug: cv.vendor?.slug, title: cv.vendor?.title, status: cv.vendor?.status, courier: courierOf(cv.vendor?.can_delivery) },
    minimum_order_toman: toToman(cv.vendor?.minimum_price_order),
    preorder_date: cv.specified_date || undefined,
    note: cv.comment || undefined,
    selected_coupon: cv.vendor?.coupon ? { id: cv.vendor.coupon.id, title: cv.vendor.coupon.title } : undefined,
    coupon_problem: cv.vendor?.coupon_reason || undefined,
    store_credit: cv.vendor?.store_credit ?? undefined,
    items: (cv.products ?? []).map((p: any) => ({
      product_cart_id: p.product_cart_id,
      variety_id: p.id,
      title: p.title,
      quantity: p.quantity,
      additionals: p.additionals?.length ? p.additionals.map((a: any) => a.title) : undefined,
      note: p.consideration || undefined,
      price: priceView(p.price),
    })),
    totals: totalsView(cv.pricing),
  }));
  const messages = [
    ...(details.messages?.product ?? []),
    ...(details.messages?.vendor ?? []),
    ...(details.messages?.plus_message ? [details.messages.plus_message] : []),
  ].filter(Boolean);
  return {
    cart_token: details.cart_token,
    empty: vendors.length === 0,
    vendors,
    totals: totalsView(details.totals),
    has_zoodex_plus: !!details.has_plus,
    zoodex_plus_in_cart: !!details.has_plus_in_cart,
    ...(messages.length ? { messages } : {}),
  };
}

function priceView(p: any) {
  if (!p || typeof p !== "object") return p;
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(p)) out[`${k}_toman`] = typeof v === "number" ? toToman(v) : v;
  return out;
}

function totalsView(t: any) {
  if (!t) return undefined;
  return {
    to_pay_toman: toToman(t.total_price_pay),
    items_price_toman: toToman(t.total_price),
    discount_toman: toToman(t.total_off),
    packaging_toman: toToman(t.total_package),
    tax_toman: toToman(t.tax),
    golden_off_toman: toToman(t.golden_time),
    ...(t.plus ? { zoodex_plus: { discount_toman: toToman(t.plus.discount), delivery_discount_toman: toToman(t.plus.delivery), percent: t.plus.percent } } : {}),
  };
}

export function address(a: any) {
  return {
    address_id: a?.id,
    title: a?.title,
    address: a?.address_text ?? a?.address_location_text,
    recipient: a?.recipient_name,
    mobile: a?.mobile,
    city: a?.city?.slug ?? a?.city_slug,
    latitude: a?.latitude,
    longitude: a?.longitude,
    ...(a?.house_plate ? { plate: a.house_plate } : {}),
    ...(a?.house_unit ? { unit: a.house_unit } : {}),
  };
}

/** Recursively convert known rial fields (price, amount, balance...) to toman, keeping the raw value. */
export function annotateMoney(value: any, depth = 0): any {
  if (depth > 6 || value === null || typeof value !== "object") return value;
  if (Array.isArray(value)) return value.map((v) => annotateMoney(v, depth + 1));
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(value)) {
    out[k] = annotateMoney(v, depth + 1);
    if (typeof v === "number" && /(price|amount|balance|discount|credit|total|shipping|cost|pay)/i.test(k) && !/(percent|count|_id$|^id$)/i.test(k)) {
      out[`${k}_toman`] = toToman(v);
    }
  }
  return out;
}

/** Drop styling/image noise from arbitrary API payloads. */
export function stripNoise(value: any, depth = 0): any {
  if (depth > 8 || value === null || typeof value !== "object") return value;
  if (Array.isArray(value)) return value.map((v) => stripNoise(v, depth + 1));
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(value)) {
    if (/^(style|background|background_badges|images?|logo|marketing_logo|icon|hover|pattern|image_path|image_hover_path|animation|theme|text_color|mobile_target|link_target)$/i.test(k)) continue;
    out[k] = stripNoise(v, depth + 1);
  }
  return out;
}

/**
 * Parse a pack size from a grocery title: "شیر کم چرب 1 لیتری", "ماست 750 گرم", "200mlپگاه", "1.5 کیلوگرم".
 * Returns the amount in kg or litres, so prices of different pack sizes can be compared fairly.
 */
export function parseSize(title: string): { amount: number; unit: "kg" | "l"; text: string } | undefined {
  const t = String(title)
    .replace(/[۰-۹]/g, (d) => String("۰۱۲۳۴۵۶۷۸۹".indexOf(d)))
    .replace(/[٠-٩]/g, (d) => String("٠١٢٣٤٥٦٧٨٩".indexOf(d)))
    .replace(/[يى]/g, "ی")
    .replace(/ك/g, "ک")
    .replace(/٫/g, ".")
    .toLowerCase();
  const num = String.raw`(\d+(?:[.,/]\d+)?)`;
  const units: [RegExp, "kg" | "l", number][] = [
    [new RegExp(`${num}\\s*(کیلوگرم|کیلو\\s*گرم|کیلو|kg)`), "kg", 1],
    [new RegExp(`${num}\\s*(میلی\\s*لیتر|میلی|ml|سی\\s*سی|cc)`), "l", 0.001],
    [new RegExp(`${num}\\s*(گرمی|گرم|gr|g)(?![a-z])`), "kg", 0.001],
    [new RegExp(`${num}\\s*(گ)(?![\\p{L}])`, "u"), "kg", 0.001],
    [new RegExp(`${num}\\s*(لیتری|لیتر|lit|l)(?![a-z])`), "l", 1],
    [new RegExp(`${num}\\s*(ل)(?![\\p{L}])`, "u"), "l", 1],
  ];
  for (const [re, unit, factor] of units) {
    const m = re.exec(t);
    if (!m) continue;
    // In Persian "1/5" and "1,5" are decimals (1.5), not fractions.
    const n = Number(m[1].replace(/[\/,]/, "."));
    if (!Number.isFinite(n) || n <= 0) continue;
    return { amount: Math.round(n * factor * 10000) / 10000, unit, text: m[0].trim() };
  }
  return undefined;
}

/** Price per kg or litre in toman, when the pack size is known. */
export function unitPrice(finalPriceToman: number | null | undefined, size: { amount: number; unit: "kg" | "l" } | undefined): { toman: number; per: "kg" | "l" } | undefined {
  if (!size || !finalPriceToman || size.amount <= 0) return undefined;
  return { toman: Math.round(finalPriceToman / size.amount), per: size.unit };
}
