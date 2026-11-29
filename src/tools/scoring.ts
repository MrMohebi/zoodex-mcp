import { z } from "zod";
import { courierOf, vendorCourierQuote } from "../delivery.js";
import { isPartySection } from "./deals.js";
import { product as productView, toToman } from "../format.js";
import {
  ageInDays,
  confidenceLabel,
  DEFAULT_WEIGHTS,
  emptyProfile,
  finalScore,
  hasTasteSignal,
  median,
  normalizeText,
  normalizeWeights,
  popularity,
  quality,
  recencyWeight,
  taste,
  type TasteProfile,
  todayJalali,
  value,
} from "../scoring.js";
import { accountKey, loadTaste, saveTaste, TASTE_MAX_AGE_DAYS, tasteFile, tasteIsStale } from "../taste.js";
import { DEAL_SECTIONS } from "./deals.js";
import { type Ctx, defineTool, path, READ_ONLY, WRITE } from "./helpers.js";

/**
 * Vendor types that sell groceries rather than meals. Orders from them say little about
 * food taste (and weigh items in grams), so the taste profile skips them.
 */
export const NON_MEAL_VENDOR_TYPES = new Set(["supermarket", "morghvgosht", "fruits", "Pet_Shop", "Spicesandseasonings", "arayeshibehdashti", "Gift", "ajil", "Other"]);

/** Run async jobs with limited concurrency. */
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

const weightsSchema = z
  .object({ quality: z.number().min(0).optional(), popularity: z.number().min(0).optional(), taste: z.number().min(0).optional(), value: z.number().min(0).optional() })
  .optional()
  .describe(`Override the formula weights (normalized to sum 1). Default ${JSON.stringify(DEFAULT_WEIGHTS)}.`);

export function registerScoringTools(ctx: Ctx) {
  const { client, session } = ctx;

  // ------------------------------------------------------------ taste profile

  async function rebuildProfile(maxOrders: number, keep: TasteProfile): Promise<TasteProfile> {
    const today = todayJalali();
    const summaries: any[] = [];
    for (let offset = 0; summaries.length < maxOrders; offset += 10) {
      const page: any = await client.get("v3/users/orders", { auth: "required", query: { offset, limit: 10, status: "history", with: "total_count" } });
      const rows: any[] = page?.data ?? [];
      summaries.push(...rows);
      if (!rows.length || page?.meta?.last_page) break;
    }
    const orders = summaries.slice(0, maxOrders).filter((o) => o?.order?.order_id && o.order.status_type !== 0 && !/لغو|cancel/i.test(o.order.status_text ?? ""));
    const details = await mapLimit(orders, 4, (o) => client.get(path("v3/users/orders/{id}", { id: o.order.order_id }), { auth: "required" }).catch(() => null));

    const p: TasteProfile = {
      ...emptyProfile(),
      likes: keep.likes,
      dislikes: keep.dislikes,
      avoid_vendors: keep.avoid_vendors,
      budget_toman: keep.budget_toman,
      notes: keep.notes,
      weights: keep.weights,
    };
    const itemPrices: number[] = [];
    let skippedGrocery = 0;
    orders.forEach((o, i) => {
      const d: any = details[i];
      const date = d?.order?.created_at ?? o.order.date ?? today;
      const w = recencyWeight(ageInDays(date, today));
      for (const v of d?.vendors ?? o.vendors ?? []) {
        if (NON_MEAL_VENDOR_TYPES.has(v.vendor?.vendor_type?.slug)) {
          skippedGrocery++;
          continue;
        }
        const slug = v.vendor?.slug;
        if (slug) {
          const cur = p.vendors[slug] ?? { title: v.vendor.title, weight: 0, count: 0, last: date };
          cur.weight += w;
          cur.count += 1;
          cur.last = cur.last > date ? cur.last : date;
          p.vendors[slug] = cur;
        }
        const type = v.vendor?.vendor_type?.slug;
        if (type) {
          const cur = p.vendor_types[type] ?? { title: v.vendor.vendor_type.title, weight: 0, count: 0 };
          cur.weight += w;
          cur.count += 1;
          p.vendor_types[type] = cur;
        }
        for (const it of v.products ?? []) {
          const key = normalizeText(it.title);
          if (!key) continue;
          // Items sold by weight report grams in `count`; treat anything implausible as one purchase.
          const rawQty = Number(it.count) || 1;
          const qty = rawQty >= 1 && rawQty <= 20 ? Math.round(rawQty) : 1;
          const unit = toToman((Number(it.price_off) || Number(it.price) || 0) / (rawQty <= 20 ? Math.max(1, rawQty) : 1)) ?? 0;
          if (unit > 0) itemPrices.push(unit);
          const cur = p.dishes[key] ?? { title: it.title, weight: 0, count: 0, last: date, vendor: slug };
          cur.avg_price_toman = unit > 0 ? Math.round(((cur.avg_price_toman ?? unit) * cur.count + unit * qty) / (cur.count + qty)) : cur.avg_price_toman;
          cur.weight += w * qty;
          cur.count += qty;
          cur.last = cur.last > date ? cur.last : date;
          p.dishes[key] = cur;
        }
      }
    });
    p.orders_scanned = orders.length;
    p.grocery_orders_skipped = skippedGrocery;
    p.typical_item_price_toman = median(itemPrices);

    const [favV, favP]: any[] = await Promise.all([
      client.get("v3/favorite/vendors", { auth: "required" }).catch(() => []),
      client.get("v3/favorite/products", { auth: "required" }).catch(() => []),
    ]);
    const list = (x: any) => (Array.isArray(x) ? x : (x?.data ?? []));
    p.favorite_vendors = list(favV).map((v: any) => v.slug).filter(Boolean);
    p.favorite_products = list(favP).map((v: any) => String(v.id)).filter(Boolean);
    p.built_at = new Date().toISOString();
    return p;
  }

  const summarizeProfile = (p: TasteProfile) => {
    const top = <T extends { weight: number }>(rec: Record<string, T>, n: number) =>
      Object.values(rec)
        .sort((a, b) => b.weight - a.weight)
        .slice(0, n);
    return {
      file: tasteFile(session),
      account: accountKey(session) === "guest" ? "guest (not logged in: only explicit preferences are used)" : "logged-in account",
      built_at: p.built_at ?? null,
      orders_scanned: p.orders_scanned,
      grocery_orders_skipped: p.grocery_orders_skipped ?? 0,
      personalized: hasTasteSignal(p),
      top_dishes: top(p.dishes, 15).map((d) => ({ title: d.title, times: d.count, last: d.last, avg_price_toman: d.avg_price_toman })),
      top_vendors: top(p.vendors, 10).map((v) => ({ title: v.title, orders: v.count, last: v.last })),
      vendor_types: top(p.vendor_types, 8).map((t) => ({ title: t.title, orders: t.count })),
      typical_item_price_toman: p.typical_item_price_toman,
      favorites: { vendors: p.favorite_vendors.length, products: p.favorite_products.length },
      likes: p.likes,
      dislikes: p.dislikes,
      avoid_vendors: p.avoid_vendors,
      budget_toman: p.budget_toman ?? null,
      notes: p.notes ?? null,
      weights: normalizeWeights(p.weights),
    };
  };

  defineTool(
    ctx,
    "zoodex_taste_profile",
    {
      title: "My taste profile",
      description:
        "View or build the taste profile used by zoodex_score_foods. action='rebuild' learns from your order history (dishes, vendors, " +
        "vendor types, typical price; recent orders count more) and favorites. action='set_preferences' stores explicit likes, dislikes " +
        "(those items are excluded), vendors to avoid, a budget and custom weights. Each account has its own profile, stored next to the " +
        `session in ~/.zoodex-mcp/taste/. For logged-in users the learned part is built automatically on first use and refreshed every ${TASTE_MAX_AGE_DAYS} days.`,
      input: {
        action: z.enum(["view", "rebuild", "set_preferences", "reset"]).default("view"),
        max_orders: z.number().int().min(5).max(200).default(50).describe("rebuild: how many past orders to learn from."),
        likes: z.array(z.string()).optional().describe("set_preferences: foods/ingredients you like, e.g. ['پیتزا', 'قارچ', 'spicy']. Replaces the list."),
        dislikes: z.array(z.string()).optional().describe("set_preferences: foods/ingredients to avoid, e.g. ['بادمجان', 'سوسیس']. Replaces the list."),
        avoid_vendors: z.array(z.string()).optional().describe("set_preferences: vendor slugs to avoid."),
        budget_toman: z.number().int().min(0).optional().describe("set_preferences: max price per item in toman (0 clears)."),
        notes: z.string().optional().describe("set_preferences: free-text notes (diet, allergies) the assistant should keep in mind."),
        weights: weightsSchema,
      },
      annotations: WRITE,
    },
    async (args) => {
      let p = loadTaste(session);
      if (args.action === "reset") {
        p = emptyProfile();
        saveTaste(session, p);
      } else if (args.action === "rebuild") {
        if (!session.isLoggedIn) throw new Error("Learning taste from order history needs login (zoodex_login_start). Explicit preferences work without it: action='set_preferences'.");
        p = await rebuildProfile(args.max_orders, p);
        saveTaste(session, p);
      } else if (args.action === "set_preferences") {
        if (args.likes) p.likes = args.likes;
        if (args.dislikes) p.dislikes = args.dislikes;
        if (args.avoid_vendors) p.avoid_vendors = args.avoid_vendors;
        if (args.budget_toman !== undefined) p.budget_toman = args.budget_toman || undefined;
        if (args.notes !== undefined) p.notes = args.notes || undefined;
        if (args.weights) p.weights = { ...(p.weights ?? {}), ...args.weights };
        saveTaste(session, p);
      }
      return summarizeProfile(p);
    },
  );

  // ------------------------------------------------------------ scoring

  defineTool(
    ctx,
    "zoodex_score_foods",
    {
      title: "Score & rank foods",
      description:
        "Rank food fairly with a transparent 0-100 score: Quality (Bayesian vendor rating, so 5★ from 3 votes doesn't beat 4.8★ from 90), " +
        "Popularity (log-scaled order volume proxy), Taste (match with your order history, favorites and likes/dislikes from zoodex_taste_profile) " +
        "and Value (capped discount + price vs. similar items). Candidates come from a search query, a vendor menu, or the current deal sections. " +
        "Returns a per-item breakdown and reasons.",
      input: {
        query: z.string().optional().describe("Food to look for, e.g. 'پیتزا'. Persian works best."),
        vendor_slug: z.string().optional().describe("Score a single vendor's menu instead."),
        use_deals: z.boolean().default(false).describe("Score items from the current deal sections (Food Party, discounted items...). Default when no query/vendor is given."),
        budget_toman: z.number().int().optional().describe("Max price per item; defaults to the profile budget. Items above it get a penalty."),
        limit: z.number().int().min(1).max(50).default(10),
        max_candidates: z.number().int().min(10).max(150).default(60),
        only_open: z.boolean().default(false).describe("Drop vendors that aren't open right now."),
        exclude_disliked: z.boolean().default(true).describe("Drop items matching your dislikes or avoided vendors (otherwise they get a heavy penalty)."),
        max_per_vendor: z.number().int().min(1).max(50).default(2).describe("Diversity: at most this many results from one vendor."),
        need_delivery: z
          .boolean()
          .default(false)
          .describe("The user wants courier delivery: restaurants with their own courier whose range doesn't reach the user's location get a -15 penalty."),
        weights: weightsSchema,
      },
      annotations: READ_ONLY,
    },
    async (args) => {
      // New or stale logged-in profile: learn it from order history first (kept per account, next to the session).
      let profile = loadTaste(session);
      let profileAutoBuilt = false;
      if (tasteIsStale(session, profile)) {
        try {
          profile = await rebuildProfile(50, profile);
          saveTaste(session, profile);
          profileAutoBuilt = true;
        } catch {
          /* scoring still works without personalization */
        }
      }
      const weights = normalizeWeights({ ...(profile.weights ?? {}), ...(args.weights ?? {}) });
      const budget = args.budget_toman ?? profile.budget_toman;
      const city = session.citySlug;
      const coords = session.coordinates;

      // 1. Candidates
      type Cand = { p: any; source: string };
      const cands: Cand[] = [];
      const vendorPoint = new Map<string, number>();
      if (args.vendor_slug) {
        const menu: any = await client.get(path("v3/vendors/products/{slug}", { slug: args.vendor_slug }), { auth: "optional" });
        for (const c of Array.isArray(menu) ? menu : (menu?.data ?? [])) for (const p of c.products ?? []) cands.push({ p: { ...p, vendor: p.vendor ?? { slug: args.vendor_slug } }, source: `menu:${c.title}` });
      }
      if (args.query) {
        for (let offset = 0; cands.length < args.max_candidates; offset += 40) {
          const res: any = await client.get(path("v3/new-search/cities/{city}/products", { city }), { auth: "optional", query: { title: args.query, offset, limit: 40, is_food: 1, ...coords } });
          const rows = res?.data ?? [];
          rows.forEach((p: any) => cands.push({ p, source: `search:${args.query}` }));
          if (!rows.length || res?.meta?.last_page) break;
        }
        const vs: any = await client
          .get(path("v3/new-search/cities/{city}/vendors", { city }), { auth: "optional", query: { title: args.query, offset: 0, limit: 40, is_food: 1, ...coords } })
          .catch(() => null);
        for (const v of vs?.data ?? []) if (v.slug) vendorPoint.set(v.slug, Number(v.point ?? v.reach ?? 0));
      }
      if (args.use_deals || (!args.query && !args.vendor_slug)) {
        const sections = ["food_parties", "zoodex_offers", "specials", "cash_back", "pickup_parties", "packland"].filter((s) => s in DEAL_SECTIONS);
        const results = await Promise.all(
          sections.map((s) => client.get(path("v3/pages/{city}/section", { city }), { auth: "optional", query: { section: s, offset: 0, limit: 50 } }).catch(() => null)),
        );
        results.forEach((r: any, i) => {
          for (const it of r?.items ?? []) {
            if (it?.varieties) cands.push({ p: it, source: sections[i] });
            else if (it?.slug && (it.point || it.reach)) vendorPoint.set(it.slug, Number(it.point ?? it.reach));
          }
        });
      }

      // 2. One row per product: its cheapest buyable variety; de-duplicate.
      const seen = new Set<number>();
      const rows = cands
        .map(({ p, source }) => {
          const view = productView(p);
          const buyable = view.varieties.filter((v) => v.can_buy && v.final_price_toman);
          if (!buyable.length || seen.has(view.product_id)) return null;
          seen.add(view.product_id);
          const best = buyable.reduce((a, b) => ((a.final_price_toman ?? 0) <= (b.final_price_toman ?? 0) ? a : b));
          return { view, raw: p, variety: best, source, vendorSlug: view.vendor?.slug ?? p?.vendor?.slug, vendorStatus: view.vendor?.status ?? p?.vendor?.status };
        })
        .filter((r): r is NonNullable<typeof r> => !!r && !!r.vendorSlug)
        .slice(0, args.max_candidates);
      if (!rows.length) return { city, scored: 0, message: "No buyable candidates found. Try another query or use_deals=true." };

      // 3. Vendor stats (ratings, rating counts, type, popularity proxy) and best-selling dishes.
      const slugs = [...new Set(rows.map((r) => r.vendorSlug as string))].slice(0, 30);
      const stats = new Map<string, any>();
      /** Per vendor: ids of dishes the menu tags "popular" (پرفروش). Missing = menu not checked. */
      const bestSellers = new Map<string, Set<number>>();
      await mapLimit(slugs, 5, async (slug) => {
        const [brief, comments, menu]: any[] = await Promise.all([
          client.get(path("v3/vendors/details/brief/{slug}", { slug }), { query: coords }).catch(() => null),
          client.get(path("v3/vendors/comments/{slug}", { slug }), { query: { offset: 0, limit: 1 } }).catch(() => null),
          // Search results don't carry the best-seller tag; the vendor menu does. Skip grocery stores (huge menus, excluded anyway).
          args.vendor_slug === slug ? Promise.resolve(null) : client.get(path("v3/vendors/products/{slug}", { slug }), { auth: "optional" }).catch(() => null),
        ]);
        if (!NON_MEAL_VENDOR_TYPES.has(brief?.vendor_type)) {
          const cats = Array.isArray(menu) ? menu : (menu?.data ?? null);
          if (cats) bestSellers.set(slug, new Set(cats.flatMap((c: any) => (c.products ?? []).filter((p: any) => (p.filters ?? []).includes("popular")).map((p: any) => p.id))));
        }
        stats.set(slug, {
          title: brief?.title,
          type: brief?.vendor_type,
          rate: brief?.rate,
          comment_count: Number(brief?.comment_count ?? 0),
          rates: comments?.rates,
          min_order_toman: toToman(brief?.minimum_price_order),
          courier: courierOf(brief?.can_delivery),
          // Only a restaurant's own courier has a range; Zoodex's fleet delivers everywhere the vendor is listed.
          own_courier: brief?.can_delivery === true ? await vendorCourierQuote(client, slug, coords) : undefined,
          closed_reason: brief?.close_store_reason || undefined,
        });
      });

      // 4. Score.
      const med = median(rows.map((r) => r.variety.final_price_toman ?? 0));
      const scored = [];
      let skippedClosed = 0;
      for (const r of rows) {
        const st = stats.get(r.vendorSlug as string) ?? {};
        const ratingCount = Number(st.rates?.total_count ?? 0);
        const q = quality({ rate: st.rates?.total_rate ?? st.rate, count: ratingCount || st.comment_count, stars: st.rates?.stars }, r.raw?.rate);
        // Same measure for every vendor: number of customer reviews (the API exposes no order counts).
        // "reach" from search is only a fallback when a vendor reports no reviews at all.
        const orderProxy = st.comment_count || ratingCount || vendorPoint.get(r.vendorSlug as string) || 0;
        const ownTag = Array.isArray(r.raw?.filters) && r.raw.filters.includes("popular");
        const menuSet = bestSellers.get(r.vendorSlug as string);
        const bestSeller = args.vendor_slug ? ownTag : menuSet ? menuSet.has(r.view.product_id) || ownTag : ownTag ? true : undefined;
        const pop = popularity(orderProxy, bestSeller);
        const t = taste(profile, { title: r.view.title, description: r.view.description, vendorSlug: r.vendorSlug, vendorType: st.type, productId: r.view.product_id });
        const v = value(r.variety.discount_percent, r.variety.final_price_toman ?? 0, med);
        // Grocery stores (butcher, supermarket...) sell ingredients, not meals: skip them unless scoring that vendor's menu.
        if (!args.vendor_slug && NON_MEAL_VENDOR_TYPES.has(st.type)) continue;
        // Temporarily closed vendors can't take orders at all (not even pre-orders).
        if (st.closed_reason) {
          skippedClosed++;
          continue;
        }
        const isOpen = !r.vendorStatus || r.vendorStatus === "OPEN";
        const overBudget = !!budget && (r.variety.final_price_toman ?? 0) > budget;
        if (args.only_open && !isOpen) continue;
        if (args.exclude_disliked && (t.disliked || t.avoidedVendor)) continue;
        const outOfRange = st.courier === "vendor" && st.own_courier?.in_range === false;
        const noDelivery = args.need_delivery && outOfRange;
        const s = finalScore({ quality: q.value, popularity: pop, taste: t, value: v.value, isOpen, overBudget, noDelivery }, weights);

        const reasons: string[] = [];
        reasons.push(q.count ? `vendor ${q.observed?.toFixed(1)}★ from ${q.count} ratings → fair rating ${q.rating.toFixed(2)}★ (${confidenceLabel(q.count)} confidence)` : "vendor has no ratings yet (treated as average)");
        if (orderProxy) reasons.push(`${orderProxy} customer reviews (popularity)`);
        if (bestSeller) reasons.push("best seller at this vendor (پرفروش)");
        // Only mention taste matches that actually moved the score (a single shared word like "چلو" doesn't).
        if (t.matched_dish && t.parts.dish >= 0.3) reasons.push(`similar to "${t.matched_dish}" you ordered before`);
        if (t.parts.vendor > 0) reasons.push("you've ordered from this vendor before");
        if (t.matched_like) reasons.push(`matches your like "${t.matched_like}"`);
        if (t.parts.favorite) reasons.push("in your favorites");
        if (r.variety.discount_percent) reasons.push(`${r.variety.discount_percent}% off`);
        if (med) reasons.push(`price ${r.variety.final_price_toman} vs. median ${Math.round(med)} toman`);
        if (outOfRange) reasons.push("outside this restaurant courier's range for your address (pickup may still work)");
        if (isPartySection(r.source)) reasons.push("Food/Line Party item: order now only, it can't be pre-ordered");
        else if (r.vendorStatus && r.vendorStatus !== "OPEN") reasons.push("pre-order only right now: choose a time with zoodex_cart_set_preorder");

        scored.push({
          score: s.score,
          title: r.view.title,
          variety_id: r.variety.variety_id,
          product_id: r.view.product_id,
          vendor: { slug: r.vendorSlug, title: st.title ?? r.view.vendor?.title, status: r.vendorStatus, min_order_toman: st.min_order_toman, courier: st.courier, ...(outOfRange ? { out_of_delivery_range: true } : {}) },
          best_seller: bestSeller,
          price_toman: r.variety.price_toman,
          final_price_toman: r.variety.final_price_toman,
          discount_percent: r.variety.discount_percent,
          source: r.source,
          ...(isPartySection(r.source) ? { preorder_allowed: false } : {}),
          components: s.components,
          penalties: s.penalties.length ? s.penalties : undefined,
          reasons,
        });
      }
      scored.sort((a, b) => b.score - a.score);
      const perVendor = new Map<string, number>();
      const diverse = scored.filter((r) => {
        const n = perVendor.get(r.vendor.slug as string) ?? 0;
        perVendor.set(r.vendor.slug as string, n + 1);
        return n < args.max_per_vendor;
      });
      return {
        city,
        formula: "score = 100 × (wq·quality + wp·popularity + wt·taste + wv·value) − penalties",
        weights_used: finalScore({ quality: 0, popularity: 0, value: 0, isOpen: true, overBudget: false, taste: taste(profile, { title: "" }) }, weights).weights_used,
        personalized: hasTasteSignal(profile),
        taste_profile_auto_built: profileAutoBuilt || undefined,
        note: hasTasteSignal(profile) ? undefined : "No taste profile yet: taste is ignored. Run zoodex_taste_profile action='rebuild' to personalize.",
        median_price_toman: med ? Math.round(med) : undefined,
        candidates_scored: scored.length,
        vendors_compared: perVendor.size,
        ...(skippedClosed ? { skipped_temporarily_closed: skippedClosed } : {}),
        results: diverse.slice(0, args.limit),
      };
    },
  );
}
