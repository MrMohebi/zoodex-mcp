import fs from "node:fs";
import path from "node:path";
import { z } from "zod";
import { cart as cartView, parseSize, product, TOMAN_PER_RIAL_NOTE, toToman, unitPrice } from "../format.js";
import { normalizeText, tokens } from "../scoring.js";
import { type Ctx, defineTool, ensureCartToken, path as apiPath, READ_ONLY, WRITE } from "./helpers.js";

/**
 * Shopping-list ordering for groceries:
 *   1. zoodex_grocery_item_options  : for one list item, the different brands / sizes available near you
 *   2. zoodex_grocery_nearest_stores: supermarkets by real distance from your location
 *   3. zoodex_grocery_plan          : put the chosen products in the nearest store(s) that have them, optionally add to cart
 * The shopping-list photo itself is read by the assistant (vision); these tools work on the item names.
 */

const SUPERMARKET_TYPE_ID = 2;
const STORE_CACHE_DAYS = 7;

/** Common Iranian grocery brands, matched in product titles (best effort; titles are free text). */
const BRANDS = [
  "دامداران", "کاله", "میهن", "پگاه", "هراز", "رامک", "روزانه", "مانی ماس", "هامون", "پاک", "دومینو", "عالیس", "سن ایچ", "مهرام",
  "چی توز", "مزمز", "تردیلا", "لینا", "گلستان", "طبیعت", "برتر", "بهروز", "لادن", "اویلا", "فامیلا", "غنچه پرور", "شیرین عسل",
  "آیدین", "نستله", "سحر", "تبرک", "الیت", "مینو", "زر ماکارون", "تک ماکارون", "مانا", "کامبیز", "دلپذیر", "یک و یک", "سمیرا",
  "اشی مشی", "گلها", "شاهسوند", "چین چین", "کوپل", "پرسیل", "داریا", "اکتیو", "گلرنگ", "صحت", "تاژ", "اکسیر", "نوشین", "فرخنده",
  "پاکسان", "سافتلن", "تافته", "زرین", "پمینا", "ریف", "دنت", "آریا", "بیک", "مهرگان", "هانی", "سانی", "رویال", "کاله", "ارس",
  "شیر رضا", "دنت", "مارال", "پاکبان", "ساینا", "سپید", "زعفران", "قند", "بیژن", "هایلی", "کوکا کولا", "پپسی", "زمزم", "آب معدنی دماوند",
  "دماوند", "اکوادور", "ماهیدس", "تن ماهی", "شیلتون", "طلایی", "مکنزی", "فرمند", "بهنوش", "ساندیس", "سن ایچ", "تکدانه", "دشت",
  "خوشبخت", "پنیر تبریز", "لیقوان", "خیرالله شاهی", "پیتک", "گلبرگ", "ستاره", "کامچین", "رب ناب", "مهسان", "کامبیز", "شاهد",
  "ماجان", "سیمرغ", "سی مرغ", "تلاونگ", "فونیکس", "سه نان", "گندم زار", "آلیما", "پرسیس", "تک ماکارون", "اسپاگتی زر", "فرمند",
  "سمن", "بهار", "شادلی", "کوشا", "نیک", "پیام", "وطن", "صباح", "مهرسان", "بیتا", "روژین", "هومان", "آیسا", "بهپاک", "لادن طلایی",
  "اویلا", "غزال", "فرامرز", "سمیه", "شیررضا", "پاکسا", "جوانه", "کندو", "عسل طبیعت", "ارگانیک", "زرشک", "ساحل", "دلوسه", "ایلیکا",
].map((b) => normalizeText(b));

const UNIT_WORDS = new Set(["گرم", "گرمی", "کیلو", "کیلوگرم", "لیتر", "لیتری", "میلی", "سی", "عدد", "عددی", "بسته", "پک", "ml", "g", "gr", "kg", "cc"]);

export function guessBrand(title: string): string | undefined {
  const t = ` ${normalizeText(title)} `;
  const hit = BRANDS.filter((b) => b && t.includes(` ${b} `)).sort((a, b) => b.length - a.length)[0];
  if (hit) return hit;
  // "... - دامداران" style suffix
  const dash = String(title).split(/\s[-–]\s/);
  if (dash.length > 1) {
    const tail = normalizeText(dash[dash.length - 1]);
    if (tail && tail.split(" ").length <= 3 && !/\d/.test(tail)) return tail;
  }
  return undefined;
}

/** MasterItem id from the image path: the same packaged product shares it across stores. */
export function masterId(p: any): string | undefined {
  for (const i of p?.images ?? []) {
    const m = /MasterItem\/(\d+)/.exec(String(i?.path ?? ""));
    if (m) return m[1];
  }
  return undefined;
}

/** Product identity used to match the same item in different stores. */
function identity(p: any): string {
  const m = masterId(p);
  if (m) return `m:${m}`;
  return `t:${normalizeText(p?.title ?? "").replace(/\s+/g, " ")}`;
}

/**
 * Relevance of a product title for a shopping-list item:
 * 2 = title starts with the item ("ماست پرچرب ..."), 1 = item appears right after a brand ("کاله شیر ..."),
 * 0.5 = all words present elsewhere ("چیپس ماست و موسیر"), 0 = not a match.
 */
export function relevance(title: string, item: string): number {
  const tt = normalizeText(title).split(" ");
  const it = tokens(item);
  if (!it.length) return 0;
  const set = new Set(tt);
  if (!it.every((w) => set.has(w))) return 0;
  const first = tt.indexOf(it[0]);
  if (first === 0) return 2;
  if (first > 0 && first <= 2 && guessBrand(tt.slice(0, first).join(" "))) return 1;
  return 0.5;
}

function haversineKm(a: { lat: number; lng: number }, b: { lat: number; lng: number }): number {
  const R = 6371;
  const r = (x: number) => (x * Math.PI) / 180;
  const dLat = r(b.lat - a.lat);
  const dLng = r(b.lng - a.lng);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(r(a.lat)) * Math.cos(r(b.lat)) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h));
}

async function mapLimit<T, R>(items: T[], limit: number, fn: (t: T) => Promise<R>): Promise<R[]> {
  const out: R[] = new Array(items.length);
  let i = 0;
  await Promise.all(
    Array.from({ length: Math.min(limit, items.length) }, async () => {
      while (i < items.length) {
        const idx = i++;
        out[idx] = await fn(items[idx]);
      }
    }),
  );
  return out;
}

interface StoreInfo {
  slug: string;
  title: string;
  lat: number;
  lng: number;
  rate?: number;
  avg_time?: string;
  status?: string;
}

/** Remembered per option_id: which store sells it under which variety (from the cross-store search). */
interface OptionMemo {
  title: string;
  master?: string;
  size?: string;
  offers: Map<string, { variety_id: number; final_price_toman: number; in_stock?: number; can_buy: boolean; title: string }>;
}
const optionMemo = new Map<string, OptionMemo>();

export function registerGroceryTools(ctx: Ctx) {
  const { client, session } = ctx;
  const cacheFile = () => path.join(path.dirname(session.file), `stores-${session.citySlug}.json`);
  const here = () => ({ lat: Number(session.coordinates.latitude), lng: Number(session.coordinates.longitude) });

  /** All supermarkets of the city with coordinates. Coordinates are cached on disk for a week; status is refreshed. */
  async function storeDirectory(): Promise<StoreInfo[]> {
    const coords = { latitude: Number(session.coordinates.latitude).toFixed(3), longitude: Number(session.coordinates.longitude).toFixed(3) };
    const listed: any[] = [];
    for (let offset = 0; offset < 400; offset += 50) {
      const page: any = await client.get(apiPath("v3/vendors/city/{city}/list/{type}", { city: session.citySlug, type: "supermarket" }), { query: { offset, limit: 50, with: "total_count", ...coords } });
      listed.push(...(page?.data ?? []));
      if (!page?.data?.length || page?.meta?.last_page) break;
    }
    let cached: Record<string, { lat: number; lng: number }> = {};
    try {
      const c = JSON.parse(fs.readFileSync(cacheFile(), "utf8"));
      if (Date.now() - new Date(c.at).getTime() < STORE_CACHE_DAYS * 86_400_000) cached = c.coords ?? {};
    } catch {
      /* no cache yet */
    }
    const missing = listed.filter((v) => !cached[v.slug]);
    await mapLimit(missing, 6, async (v) => {
      const full: any = await client.get(apiPath("v3/vendors/details/full/{slug}", { slug: v.slug })).catch(() => null);
      const lat = Number(full?.address?.latitude);
      const lng = Number(full?.address?.longitude);
      if (Number.isFinite(lat) && Number.isFinite(lng) && lat && lng) cached[v.slug] = { lat, lng };
    });
    if (missing.length) {
      fs.mkdirSync(path.dirname(cacheFile()), { recursive: true, mode: 0o700 });
      fs.writeFileSync(cacheFile(), JSON.stringify({ at: new Date().toISOString(), coords: cached }), { mode: 0o600 });
    }
    return listed
      .filter((v) => cached[v.slug])
      .map((v) => ({ slug: v.slug, title: v.title, lat: cached[v.slug].lat, lng: cached[v.slug].lng, rate: v.rate, avg_time: v.avg_time, status: v.status }));
  }

  async function nearestStores(limit: number, opts: { checkClosed: boolean } = { checkClosed: true }) {
    const me = here();
    const stores = (await storeDirectory())
      .map((s) => ({ ...s, distance_km: Math.round(haversineKm(me, s) * 100) / 100 }))
      .sort((a, b) => a.distance_km - b.distance_km);
    const top = stores.slice(0, limit * 2);
    const briefs = await mapLimit(top, 6, (s) => client.get(apiPath("v3/vendors/details/brief/{slug}", { slug: s.slug }), { query: session.coordinates }).catch(() => null));
    const out = top.map((s, i) => {
      const b: any = briefs[i];
      return {
        ...s,
        min_order_toman: toToman(b?.minimum_price_order),
        temporarily_closed: b?.close_store_reason || undefined,
        pre_order_required: !!b?.is_pre_order_required,
        delivery_minutes: Number(b?.shipping_time ?? s.avg_time) || undefined,
      };
    });
    return (opts.checkClosed ? out.filter((s) => !s.temporarily_closed && s.status !== "CLOSE") : out).slice(0, limit);
  }

  defineTool(
    ctx,
    "zoodex_grocery_nearest_stores",
    {
      title: "Nearest supermarkets",
      description: "Supermarkets sorted by real distance from your location (km), with open status, minimum order and delivery time. Temporarily closed stores are left out.",
      input: { limit: z.number().int().min(1).max(30).default(10) },
      annotations: READ_ONLY,
    },
    async ({ limit }) => {
      const stores = await nearestStores(limit);
      return {
        location: session.state.location ?? session.coordinates,
        stores: stores.map((s) => ({ slug: s.slug, title: s.title, distance_km: s.distance_km, status: s.status, rate: s.rate, min_order_toman: s.min_order_toman, delivery_minutes: s.delivery_minutes, pre_order_required: s.pre_order_required || undefined })),
      };
    },
  );

  defineTool(
    ctx,
    "zoodex_grocery_item_options",
    {
      title: "Brands & sizes for a shopping-list item",
      description:
        "For one shopping-list item (e.g. 'شیر کم چرب', 'ماست', 'برنج', 'پنیر'), list the different products available in supermarkets near you, " +
        "grouped as options: brand, size, price range across stores, price per kg/litre, how many stores have it and the nearest store that has it in stock. " +
        "Use the option_id with zoodex_grocery_plan. Use `exclude` to drop unrelated matches (e.g. ['چیپس','پفک'] for yogurt). " +
        TOMAN_PER_RIAL_NOTE,
      input: {
        item: z.string().min(2).describe("The item as written on the list, in Persian, e.g. 'ماست پرچرب'."),
        exclude: z.array(z.string()).optional().describe("Words that mark unrelated products, e.g. ['چیپس','پفک','بستنی']."),
        brand: z.string().optional().describe("Only this brand."),
        max_options: z.number().int().min(1).max(30).default(12),
        scan: z.number().int().min(20).max(200).default(120).describe("How many search results to scan across stores."),
      },
      annotations: READ_ONLY,
    },
    async ({ item, exclude, brand, max_options, scan }) => {
      const rows: any[] = [];
      for (let offset = 0; rows.length < scan; offset += 40) {
        const res: any = await client.get(apiPath("v3/new-search/cities/{city}/products", { city: session.citySlug }), {
          auth: "optional",
          query: { title: item, offset, limit: 40, with: "total_count", "filters[0][type]": "vendor_type", "filters[0][value]": SUPERMARKET_TYPE_ID, ...session.coordinates },
        });
        rows.push(...(res?.data ?? []));
        if (!res?.data?.length || res?.meta?.last_page) break;
      }
      const ex = (exclude ?? []).map((w) => normalizeText(w)).filter(Boolean);
      const wantBrand = brand ? normalizeText(brand) : undefined;

      const stores = await storeDirectory().catch(() => [] as StoreInfo[]);
      const me = here();
      const dist = new Map(stores.map((s) => [s.slug, Math.round(haversineKm(me, s) * 100) / 100]));

      const groups = new Map<string, { rel: number; title: string; brand?: string; size?: string; master?: string; offers: any[] }>();
      for (const p of rows) {
        const rel = relevance(p.title, item);
        if (!rel) continue;
        const nt = ` ${normalizeText(p.title)} `;
        if (ex.some((w) => nt.includes(` ${w} `) || nt.includes(` ${w}`))) continue;
        const b = guessBrand(p.title);
        if (wantBrand && b !== wantBrand && !nt.includes(` ${wantBrand} `)) continue;
        const view = product(p);
        const v = view.varieties[0];
        if (!v) continue;
        const key = identity(p);
        const count = /(\d+)\s*(عددی|عدد|تایی|تکه)/.exec(normalizeText(p.title).replace(/[۰-۹]/g, (d) => String("۰۱۲۳۴۵۶۷۸۹".indexOf(d))));
        const sizeText = view.size?.text ?? (count ? `${count[1]} ${count[2]}` : undefined);
        const g = groups.get(key) ?? { rel, title: p.title, brand: b, size: sizeText, master: masterId(p), offers: [] as any[] };
        g.rel = Math.max(g.rel, rel);
        // Stores title the same product differently: take brand and size from whichever title has them.
        g.brand = g.brand ?? b;
        g.size = g.size ?? sizeText;
        g.offers.push({ store: p.vendor?.slug, store_title: p.vendor?.title, status: p.vendor?.status, variety_id: v.variety_id, final_price_toman: v.final_price_toman, price_toman: v.price_toman, discount_percent: v.discount_percent, can_buy: v.can_buy, in_stock: v.in_stock, title: p.title, size: view.size });
        groups.set(key, g);
      }

      const options = [...groups.entries()].map(([id, g]) => {
        const buyable = g.offers.filter((o) => o.can_buy);
        const prices = buyable.map((o) => o.final_price_toman).filter((x: number) => x > 0);
        const nearest = buyable.filter((o) => dist.has(o.store)).sort((a, b) => (dist.get(a.store) ?? 99) - (dist.get(b.store) ?? 99))[0];
        const size = parseSize(g.title) ?? g.offers.map((o) => o.size).find(Boolean);
        optionMemo.set(id, {
          title: g.title,
          master: g.master,
          size: size?.text,
          offers: new Map(g.offers.map((o) => [o.store, { variety_id: o.variety_id, final_price_toman: o.final_price_toman, in_stock: o.in_stock, can_buy: o.can_buy, title: o.title }])),
        });
        const cheapest = prices.length ? Math.min(...prices) : undefined;
        return {
          option_id: id,
          title: g.title,
          brand: g.brand ?? null,
          size: g.size ?? null,
          price_toman: prices.length ? { min: Math.min(...prices), max: Math.max(...prices) } : null,
          price_per_unit: cheapest ? unitPrice(cheapest, size) : undefined,
          best_discount_percent: Math.max(0, ...buyable.map((o) => o.discount_percent || 0)) || undefined,
          stores_in_stock: buyable.length,
          nearest_store: nearest ? { slug: nearest.store, title: nearest.store_title, distance_km: dist.get(nearest.store), price_toman: nearest.final_price_toman, in_stock: nearest.in_stock } : null,
          _rel: g.rel,
        };
      });
      options.sort((a, b) => b._rel - a._rel || b.stores_in_stock - a.stores_in_stock || (a.price_toman?.min ?? 9e15) - (b.price_toman?.min ?? 9e15));
      const shown = options.filter((o) => o.stores_in_stock > 0).slice(0, max_options).map(({ _rel, ...o }) => o);
      const brands = [...new Set(shown.map((o) => o.brand).filter(Boolean))];
      return {
        item,
        options_found: options.length,
        brands,
        options: shown,
        hint: shown.length
          ? "Show these grouped by brand (with size and price). After the user picks, pass option_id + quantity to zoodex_grocery_plan."
          : "Nothing matched. Try a shorter or more common name (e.g. 'شیر' instead of a brand-specific phrase), or check the spelling.",
      };
    },
  );

  defineTool(
    ctx,
    "zoodex_grocery_plan",
    {
      title: "Order a shopping list from the nearest store",
      description:
        "Given the chosen products (option_id from zoodex_grocery_item_options, or a title) and quantities, find the NEAREST supermarket that has " +
        "everything in stock; if no single store has it all, use the fewest nearby stores (up to max_stores). Returns the plan per store with prices, " +
        "minimum-order checks and anything not found. With add_to_cart=true it also adds the planned items to the cart. Always show the plan to the user first.",
      input: {
        items: z
          .array(z.object({ option_id: z.string().optional(), title: z.string().optional().describe("Product title (or list item) when there is no option_id."), quantity: z.number().int().min(1).max(99).default(1) }))
          .min(1),
        max_stores: z.number().int().min(1).max(4).default(1).describe("1 = everything from one store (nearest that has all); higher allows splitting."),
        stores_to_check: z.number().int().min(1).max(20).default(8).describe("How many of the nearest stores to check."),
        prefer_store: z.string().optional().describe("Store slug to use if it has everything (overrides nearest)."),
        add_to_cart: z.boolean().default(false),
      },
      annotations: WRITE,
    },
    async ({ items, max_stores, stores_to_check, prefer_store, add_to_cart }) => {
      const wanted = items.map((it, i) => {
        const memo = it.option_id ? optionMemo.get(it.option_id) : undefined;
        const title = memo?.title ?? it.title ?? (it.option_id?.startsWith("t:") ? it.option_id.slice(2) : undefined);
        if (!title) throw new Error(`Item ${i + 1}: unknown option_id ${it.option_id}. Call zoodex_grocery_item_options again or pass the product title.`);
        return { idx: i, title, master: memo?.master ?? (it.option_id?.startsWith("m:") ? it.option_id.slice(2) : undefined), size: parseSize(title), quantity: it.quantity, memo };
      });

      let stores = await nearestStores(stores_to_check);
      if (prefer_store && !stores.some((s) => s.slug === prefer_store)) {
        const all = await nearestStores(60);
        const p = all.find((s) => s.slug === prefer_store);
        if (p) stores = [p, ...stores];
      }
      if (prefer_store) stores.sort((a, b) => (a.slug === prefer_store ? -1 : b.slug === prefer_store ? 1 : 0));

      /** Find one wanted item in one store: known offer from the cross-store search, else search inside the store. */
      async function findInStore(slug: string, w: (typeof wanted)[number]) {
        const known = w.memo?.offers.get(slug);
        if (known?.can_buy && (known.in_stock === undefined || known.in_stock >= w.quantity)) return { variety_id: known.variety_id, title: known.title, final_price_toman: known.final_price_toman, in_stock: known.in_stock };
        const q = w.title.length > 60 ? w.title.slice(0, 60) : w.title;
        if (q.trim().length < 3) return null;
        const res: any = await client.get(apiPath("v3/vendors/markets/{slug}/search", { slug }), { query: { offset: 0, limit: 10, search: q } }).catch(() => null);
        const wantNorm = normalizeText(w.title);
        const exact = !!(w.memo || w.master);
        const wantTokens = tokens(w.title);
        let best: { variety_id: number; title: string; final_price_toman: number; in_stock?: number } | null = null;
        for (const p of res?.data ?? []) {
          // A chosen option must be the same product (MasterItem id or identical title).
          // A free-text list item matches any product containing all its words; the cheapest in stock wins.
          const have = new Set(normalizeText(p.title).split(" "));
          const same = exact ? (w.master && masterId(p) === w.master) || normalizeText(p.title) === wantNorm : wantTokens.length > 0 && wantTokens.every((t) => have.has(t));
          if (!same) continue;
          const v = product(p).varieties[0];
          if (!v?.can_buy || (v.in_stock !== undefined && v.in_stock < w.quantity)) continue;
          const cand = { variety_id: v.variety_id, title: p.title, final_price_toman: v.final_price_toman ?? 0, in_stock: v.in_stock };
          if (exact) return cand;
          if (!best || cand.final_price_toman < best.final_price_toman) best = cand;
        }
        return best;
      }

      // Availability matrix, nearest store first; stop early once a store has everything (when one store is enough).
      const avail = new Map<string, Map<number, any>>();
      for (const s of stores) {
        const found = await mapLimit(wanted, 4, (w) => findInStore(s.slug, w));
        const m = new Map<number, any>();
        found.forEach((f, i) => f && m.set(wanted[i].idx, f));
        avail.set(s.slug, m);
        if (m.size === wanted.length) break;
      }

      // Pick stores: nearest single store with everything, else greedy (most items, then nearest).
      const chosen: { store: (typeof stores)[number]; items: number[] }[] = [];
      const remaining = new Set(wanted.map((w) => w.idx));
      const full = stores.find((s) => avail.get(s.slug)?.size === wanted.length);
      if (full) {
        chosen.push({ store: full, items: [...remaining] });
        remaining.clear();
      } else {
        while (remaining.size && chosen.length < max_stores) {
          let best: { store: (typeof stores)[number]; items: number[] } | undefined;
          for (const s of stores) {
            if (chosen.some((c) => c.store.slug === s.slug)) continue;
            const covers = [...remaining].filter((i) => avail.get(s.slug)?.has(i));
            if (covers.length && (!best || covers.length > best.items.length)) best = { store: s, items: covers };
          }
          if (!best) break;
          chosen.push(best);
          best.items.forEach((i) => remaining.delete(i));
        }
      }

      const plan = chosen.map((c) => {
        const lines = c.items.map((i) => {
          const w = wanted.find((x) => x.idx === i)!;
          const f = avail.get(c.store.slug)!.get(i);
          return { item: w.title, product: f.title, variety_id: f.variety_id, quantity: w.quantity, unit_price_toman: f.final_price_toman, line_total_toman: f.final_price_toman * w.quantity, in_stock: f.in_stock };
        });
        const subtotal = lines.reduce((s, l) => s + l.line_total_toman, 0);
        return {
          store: { slug: c.store.slug, title: c.store.title, distance_km: c.store.distance_km, delivery_minutes: c.store.delivery_minutes, min_order_toman: c.store.min_order_toman },
          items: lines,
          subtotal_toman: subtotal,
          meets_minimum_order: c.store.min_order_toman ? subtotal >= c.store.min_order_toman : true,
        };
      });
      const missingIdx = [...remaining];
      const missing = missingIdx.map((i) => {
        const w = wanted.find((x) => x.idx === i)!;
        const where = stores.filter((s) => avail.get(s.slug)?.has(i)).map((s) => ({ store: s.title, slug: s.slug, distance_km: s.distance_km }));
        return { item: w.title, quantity: w.quantity, ...(where.length ? { available_at: where.slice(0, 3) } : { available_at: [] }) };
      });
      const single = !missing.length && plan.length === 1;
      const checked = stores.filter((s) => avail.has(s.slug)).map((s) => ({ title: s.title, distance_km: s.distance_km, has: `${avail.get(s.slug)!.size}/${wanted.length}` }));

      let cartResult: any;
      if (add_to_cart && plan.length) {
        const cartToken = await ensureCartToken(ctx);
        const errors: string[] = [];
        for (const st of plan) {
          for (const l of st.items) {
            await client
              .post("v3/order-cart/product", { cart_token: cartToken, product_id: l.variety_id, product_cart_id: null, quantity: l.quantity }, { auth: "optional" })
              .catch((e: any) => errors.push(`${l.product}: ${e.message}`));
          }
        }
        const details = await client.get("v3/order-cart/details", { auth: "optional", query: { cart_token: cartToken } });
        cartResult = { added: plan.reduce((n, s) => n + s.items.length, 0) - errors.length, ...(errors.length ? { errors } : {}), cart: cartView(details) };
      }

      return {
        summary: single
          ? `Everything is available at ${plan[0].store.title} (${plan[0].store.distance_km} km), the nearest store that has all ${wanted.length} items.`
          : missing.length
            ? missing.some((m) => m.available_at.length)
              ? `No single store among the ${checked.length} nearest has everything. Best: ${plan[0]?.store.title ?? "-"} (${plan[0]?.items.length ?? 0}/${wanted.length}). ` +
                missing.map((m) => (m.available_at.length ? `"${m.item}" is at ${m.available_at[0].store} (${m.available_at[0].distance_km} km)` : `"${m.item}" wasn't found in stock nearby`)).join("; ") +
                `. Options: allow ${Math.min(4, max_stores + 1)} stores (max_stores), or pick another product for the missing item(s).`
              : `${missing.length} item(s) weren't found in stock at the ${checked.length} nearest stores: pick another option for them or check more stores (stores_to_check).`
            : `Split across ${plan.length} stores (no single nearby store had everything).`,
        plan,
        not_found: missing.length ? missing : undefined,
        stores_checked: checked,
        total_toman: plan.reduce((s, p) => s + p.subtotal_toman, 0),
        warnings: plan.filter((p) => !p.meets_minimum_order).map((p) => `${p.store.title}: subtotal ${p.subtotal_toman} is below its minimum order ${p.store.min_order_toman} toman.`),
        ...(cartResult ?? {}),
        next_step: add_to_cart
          ? "Show the cart, optionally schedule delivery (zoodex_cart_set_preorder), then zoodex_place_order with confirm=false for a preview."
          : "Show this plan. If the user agrees, call again with the same items and add_to_cart=true.",
      };
    },
  );
}
