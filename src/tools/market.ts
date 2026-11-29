import { z } from "zod";
import { courierOf } from "../delivery.js";
import { product, stripNoise, TOMAN_PER_RIAL_NOTE, toToman, unitPrice, vendor } from "../format.js";
import { type Ctx, defineTool, pagination, path, READ_ONLY } from "./helpers.js";

/** vendor_type id of supermarkets in the new-search API (see zoodex_search_options.vendor_types). */
const SUPERMARKET_TYPE_ID = 2;

const sortMap = {
  relevance: undefined,
  price_asc: { type: "price", order: "asc" },
  price_desc: { type: "price", order: "desc" },
  newest: { type: "date", order: "desc" },
} as const;

/**
 * Supermarket (grocery) browsing. Mirrors the web app's market pages:
 *   - city level: v3/vendors/super-markets/{city}/section?section=categories, .../categories/{id}/items (optional slug = one store)
 *   - one store:  v3/vendors/markets/{slug}/categories (menu_id tree), .../categories/{menu_id}/products, .../search
 *   - across stores: v3/new-search/cities/{city}/products with filter vendor_type=2 and price sorting
 * Market items are normal products: add them with zoodex_cart_set_item(variety_id, quantity).
 */
export function registerMarketTools(ctx: Ctx) {
  const { client, session } = ctx;
  const coords = () => ({ latitude: Number(session.coordinates.latitude).toFixed(3), longitude: Number(session.coordinates.longitude).toFixed(3) });

  const marketProduct = (p: any) => {
    const v = product(p);
    const best = v.varieties.find((x) => x.can_buy) ?? v.varieties[0];
    const up = unitPrice(best?.final_price_toman, v.size);
    return { ...v, ...(up ? { price_per_unit: { toman: up.toman, per: up.per === "kg" ? "kg" : "litre" } } : {}) };
  };

  defineTool(
    ctx,
    "zoodex_market_list_stores",
    {
      title: "Supermarkets near me",
      description: "List supermarkets that serve the current location (open status, rating, discount, delivery time). Use the slug with the other zoodex_market_* tools.",
      input: { only_discounted: z.boolean().default(false), ...pagination },
      annotations: READ_ONLY,
    },
    async ({ only_discounted, offset, limit }) => {
      const res: any = await client.get(path("v3/vendors/city/{city}/list/{type}", { city: session.citySlug, type: "supermarket" }), {
        query: { with: "total_count", offset, limit, ...coords(), ...(only_discounted ? { offer: 1 } : {}) },
      });
      return { city: session.citySlug, total: res?.meta?.total_count, has_more: res?.meta ? !res.meta.last_page : undefined, stores: (res?.data ?? []).map(vendor) };
    },
  );

  defineTool(
    ctx,
    "zoodex_market_categories",
    {
      title: "Supermarket categories",
      description:
        "Grocery categories. Without vendor_slug: the city-wide category tree (use category_id with zoodex_market_browse). " +
        "With vendor_slug: that store's own categories, each with a menu_id (use menu_id with zoodex_market_browse).",
      input: { vendor_slug: z.string().optional() },
      annotations: READ_ONLY,
    },
    async ({ vendor_slug }) => {
      if (vendor_slug) {
        const cats: any[] = await client.get(path("v3/vendors/markets/{slug}/categories", { slug: vendor_slug }), { query: coords() });
        const view = (c: any): any => ({ menu_id: c.menu_id, category_id: c.id, title: c.title, ...(Number(c.off) ? { discount_percent: Number(c.off) } : {}), ...(c.children?.length ? { children: c.children.map(view) } : {}) });
        return { vendor_slug, categories: (Array.isArray(cats) ? cats : []).map(view) };
      }
      const res: any = await client.get(path("v3/vendors/super-markets/{city}/section/", { city: session.citySlug }), { query: { section: "categories", ...coords() } });
      const view = (c: any): any => ({ category_id: c.id, title: c.title, ...(c.children?.length ? { children: c.children.map(view) } : {}) });
      return { city: session.citySlug, categories: (res?.items ?? []).map(view) };
    },
  );

  defineTool(
    ctx,
    "zoodex_market_browse",
    {
      title: "Browse / search supermarket products",
      description:
        "List grocery products. Give exactly one of: query (search inside vendor_slug), menu_id (a store category from zoodex_market_categories with vendor_slug), " +
        "or category_id (a city-wide category; add vendor_slug to limit it to one store). Results include variety_id for zoodex_cart_set_item, " +
        "stock, unit and quantity rules, and price per kg/litre when the pack size is known. " +
        TOMAN_PER_RIAL_NOTE,
      input: {
        vendor_slug: z.string().optional(),
        query: z.string().optional().describe("Search text (3+ characters), inside vendor_slug. For a search across all stores use zoodex_market_compare."),
        menu_id: z.number().int().optional(),
        category_id: z.number().int().optional(),
        sub_category_id: z.number().int().optional(),
        only_discounted: z.boolean().default(false),
        only_in_stock: z.boolean().default(true),
        sort: z.enum(["relevance", "price_asc", "price_desc", "newest"]).default("relevance").describe("Sorting for city-wide category listings."),
        ...pagination,
      },
      annotations: READ_ONLY,
    },
    async ({ vendor_slug, query, menu_id, category_id, sub_category_id, only_discounted, only_in_stock, sort, offset, limit }) => {
      let res: any;
      if (query) {
        if (!vendor_slug) throw new Error("Searching needs vendor_slug. To search all supermarkets at once use zoodex_market_compare.");
        if (query.trim().length < 3) throw new Error("The supermarket search needs at least 3 characters.");
        res = await client.get(path("v3/vendors/markets/{slug}/search", { slug: vendor_slug }), { query: { offset, limit, search: query.trim() } });
      } else if (menu_id !== undefined) {
        if (!vendor_slug) throw new Error("menu_id belongs to a store: pass vendor_slug too.");
        res = await client.get(path("v3/vendors/markets/{slug}/categories/{menuId}/products", { slug: vendor_slug, menuId: menu_id }), { query: { offset, limit } });
      } else if (category_id !== undefined) {
        const s = sortMap[sort];
        const f = only_discounted ? [{ type: "off", value: 1 }] : [];
        const query: Record<string, unknown> = { offset, limit, slug: vendor_slug, sub_category_id, ...coords() };
        f.forEach((x, i) => Object.assign(query, { [`filters[${i}][type]`]: x.type, [`filters[${i}][value]`]: x.value }));
        if (s) Object.assign(query, { "sorts[0][type]": s.type, "sorts[0][order]": s.order });
        res = await client.get(path("v3/vendors/super-markets/{city}/categories/{catid}/items", { city: session.citySlug, catid: category_id }), { query });
      } else {
        throw new Error("Pass query (with vendor_slug), menu_id (with vendor_slug) or category_id.");
      }
      if (res?.status === "error") throw new Error(typeof res.data === "string" ? res.data : "Not found");
      let items = (res?.data ?? []).map(marketProduct);
      if (only_in_stock) items = items.filter((p: any) => p.varieties.some((v: any) => v.can_buy));
      if (only_discounted) items = items.filter((p: any) => p.varieties.some((v: any) => v.discount_percent > 0));
      return { vendor_slug: vendor_slug ?? null, total: res?.meta?.total_count, has_more: res?.meta ? !res.meta.last_page : undefined, products: items };
    },
  );

  defineTool(
    ctx,
    "zoodex_market_compare",
    {
      title: "Cheapest across supermarkets",
      description:
        "Compare one grocery item across all supermarkets near you, e.g. 'شیر کم چرب', 'تخم مرغ', 'برنج طارم'. Ranks by final price or by price per kg/litre " +
        "(fair across pack sizes), only in-stock items, and shows each store's minimum order and status. " +
        TOMAN_PER_RIAL_NOTE,
      input: {
        query: z.string().min(2).describe("Product to compare (Persian works best)."),
        sort_by: z.enum(["unit_price", "price", "discount"]).default("unit_price").describe("unit_price = per kg/litre (falls back to price when size is unknown)."),
        only_discounted: z.boolean().default(false),
        limit: z.number().int().min(1).max(50).default(15),
        scan: z.number().int().min(20).max(160).default(80).describe("How many search results to scan."),
        include_closed: z.boolean().default(false).describe("Also show stores that are temporarily closed (they can't take orders)."),
      },
      annotations: READ_ONLY,
    },
    async ({ query, sort_by, only_discounted, limit, scan, include_closed }) => {
      const filters: Record<string, unknown> = { "filters[0][type]": "vendor_type", "filters[0][value]": SUPERMARKET_TYPE_ID };
      if (only_discounted) Object.assign(filters, { "filters[1][type]": "off", "filters[1][value]": 1 });
      const rows: any[] = [];
      for (let offset = 0; rows.length < scan; offset += 40) {
        const res: any = await client.get(path("v3/new-search/cities/{city}/products", { city: session.citySlug }), {
          auth: "optional",
          query: { title: query, offset, limit: 40, with: "total_count", "sorts[0][type]": "price", "sorts[0][order]": "asc", ...filters, ...session.coordinates },
        });
        rows.push(...(res?.data ?? []));
        if (!res?.data?.length || res?.meta?.last_page) break;
      }
      const offers = rows
        .map(marketProduct)
        .map((p: any) => {
          const v = p.varieties.find((x: any) => x.can_buy);
          return v ? { p, v } : null;
        })
        .filter(Boolean) as { p: any; v: any }[];
      const keyOf = ({ p, v }: { p: any; v: any }) => {
        if (sort_by === "discount") return -v.discount_percent;
        if (sort_by === "unit_price" && p.price_per_unit) return p.price_per_unit.toman;
        return sort_by === "unit_price" ? Number.MAX_SAFE_INTEGER / 2 + (v.final_price_toman ?? 0) : (v.final_price_toman ?? 0);
      };
      offers.sort((a, b) => keyOf(a) - keyOf(b));

      // Store facts (minimum order, delivery, temporarily closed) for the best candidates.
      const shortlist = offers.slice(0, limit * 3);
      const slugs = [...new Set(shortlist.map((o) => o.p.vendor?.slug).filter(Boolean))] as string[];
      const stores = new Map<string, any>();
      await Promise.all(
        slugs.map(async (slug) => {
          const b: any = await client.get(path("v3/vendors/details/brief/{slug}", { slug }), { query: session.coordinates }).catch(() => null);
          if (b) {
            stores.set(slug, {
              title: b.title,
              rate: b.rate,
              min_order_toman: toToman(b.minimum_price_order),
              courier: courierOf(b.can_delivery),
              pickup: !!b.is_in_person,
              ...(b.close_store_reason ? { temporarily_closed: b.close_store_reason } : {}),
            });
          }
        }),
      );
      const isClosed = (o: { p: any }) => !!stores.get(o.p.vendor?.slug)?.temporarily_closed;
      const skippedClosed = include_closed ? 0 : shortlist.filter(isClosed).length;
      const top = (include_closed ? shortlist : shortlist.filter((o) => !isClosed(o))).slice(0, limit);
      return {
        query,
        compared: offers.length,
        sort_by,
        ...(skippedClosed ? { skipped_closed_stores: skippedClosed } : {}),
        results: top.map(({ p, v }) => ({
          title: p.title,
          variety_id: v.variety_id,
          store: { slug: p.vendor?.slug, title: p.vendor?.title, status: p.vendor?.status, ...(stores.get(p.vendor?.slug) ?? {}) },
          price_toman: v.price_toman,
          final_price_toman: v.final_price_toman,
          discount_percent: v.discount_percent || undefined,
          size: p.size?.text,
          price_per_unit: p.price_per_unit,
          in_stock: v.in_stock,
          unit: p.unit,
          purchase_rules: p.purchase_rules,
        })),
        note: "Pack sizes differ: compare price_per_unit. Each store has its own minimum order (min_order_toman) and delivery fee.",
      };
    },
  );
}
