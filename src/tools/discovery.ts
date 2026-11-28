import { z } from "zod";
import { menu, product, stripNoise, TOMAN_PER_RIAL_NOTE, toToman, vendor } from "../format.js";
import { type Ctx, defineTool, pagination, path, READ_ONLY, WRITE } from "./helpers.js";

export const filterSchema = z
  .array(z.object({ type: z.string(), value: z.any() }))
  .optional()
  .describe(
    "Raw search filters, as returned by zoodex_search_options.available_filters, e.g. [{type:'off',value:1}] (discounted), " +
      "[{type:'golden',value:1}] (Golden Off), [{type:'special',value:1}], [{type:'in_person_delivery',value:1}], [{type:'vendor_type',value:7}].",
  );

export const sortSchema = z
  .array(z.object({ type: z.string(), order: z.enum(["asc", "desc"]).default("desc"), value: z.any().optional() }))
  .optional()
  .describe("Vendor sorts from zoodex_search_options.available_sorts, e.g. [{type:'rate',order:'desc'}] or [{type:'date',order:'desc'}]. Not supported for product search.");

const indexed = <T>(arr: T[] | undefined) => (arr?.length ? Object.fromEntries(arr.map((x, i) => [i, x])) : undefined);

export function registerDiscoveryTools(ctx: Ctx) {
  const { client, session } = ctx;
  const latLng = () => ({ latitude: session.coordinates.latitude, longitude: session.coordinates.longitude });

  defineTool(
    ctx,
    "zoodex_search",
    {
      title: "Search food, products and vendors",
      description:
        "Search Zoodex in the selected city. scope='all' returns top vendors and products, 'products' or 'vendors' are paged. " +
        "Use only_discounted=true for items on sale. Product results include variety_id, which is what zoodex_cart_set_item needs. " +
        TOMAN_PER_RIAL_NOTE,
      input: {
        query: z.string().min(1).describe("What to search for, e.g. 'پیتزا', 'burger', a restaurant name. Persian queries work best."),
        scope: z.enum(["all", "products", "vendors"]).default("all"),
        kind: z.enum(["food", "supermarket"]).default("food").describe("food = restaurants/cafes, supermarket = groceries."),
        only_discounted: z.boolean().default(false),
        vendor_type_id: z.number().int().optional().describe("Restrict to a vendor type id (see zoodex_vendor_types)."),
        filters: filterSchema,
        sorts: sortSchema,
        ...pagination,
      },
      annotations: READ_ONLY,
    },
    async ({ query, scope, kind, only_discounted, vendor_type_id, filters, sorts, offset, limit }) => {
      const f = [...(filters ?? [])];
      if (only_discounted && !f.some((x) => x.type === "off")) f.push({ type: "off", value: 1 });
      if (vendor_type_id !== undefined) f.push({ type: "vendor_type", value: vendor_type_id });
      const city = session.citySlug;
      const food = kind === "food";

      if (scope === "all") {
        const res: any = await client.get(path(food ? "v3/new-search/cities/{city}/all" : "v3/new-search/cities/{city}/supermarket", { city }), {
          auth: "optional",
          query: { title: query, filters: indexed(f), vendor_limit: Math.min(limit, 30), product_limit: Math.min(limit, 30), ...(food ? { is_food: 1 } : {}), ...latLng() },
        });
        return {
          city,
          total_vendors: res?.total_vendors,
          total_products: res?.total_products,
          vendors: (res?.vendors ?? []).map(vendor),
          products: (res?.products ?? []).map(product),
        };
      }

      const res: any = await client.get(path(`v3/new-search/cities/{city}/${scope}`, { city }), {
        auth: "optional",
        query: { title: query, with: "total_count", offset, limit, filters: indexed(f), sorts: scope === "vendors" ? indexed(sorts) : undefined, ...(food ? { is_food: 1 } : {}), ...latLng() },
      });
      return {
        city,
        total: res?.meta?.total_count,
        offset,
        has_more: res?.meta ? !res.meta.last_page : undefined,
        results: (res?.data ?? []).map(scope === "vendors" ? vendor : product),
      };
    },
  );

  defineTool(
    ctx,
    "zoodex_search_options",
    {
      title: "Search options",
      description: "Popular searches, tags, your recent searches, vendor types and the filters/sorts the search API accepts.",
      input: {},
      annotations: READ_ONLY,
    },
    async () => {
      const res: any = await client.get(path("v3/new-search/cities/{city}/details", { city: session.citySlug }), { auth: "optional" });
      return {
        popular_searches: res?.popular_searches,
        tags: res?.tags?.map((t: any) => t.title),
        recent_searches: res?.search_histories,
        vendor_types: res?.vendor_types?.map((v: any) => ({ id: v.id, slug: v.slug, title: v.title })),
        available_filters: res?.available_filters?.map((x: any) => ({ type: x.type, value: x.value, label: x.display_text })),
        available_sorts: res?.available_sorts?.map((x: any) => ({ type: x.type, order: x.order, label: x.display_text })),
      };
    },
  );

  defineTool(
    ctx,
    "zoodex_vendor_types",
    {
      title: "Vendor types",
      description: "Vendor categories in the selected city (restaurant, fast food, cafe, supermarket, ...). Use the slug with zoodex_list_vendors.",
      input: {},
      annotations: READ_ONLY,
    },
    async () => {
      const res: any[] = await client.get(path("v3/vendors/city/{city}/vendor-types", { city: session.citySlug }));
      return (res ?? []).map((t) => ({ id: t.id, slug: t.slug, title: t.title, free_delivery: t.is_free_delivery, is_food: !!t.is_food_store }));
    },
  );

  defineTool(
    ctx,
    "zoodex_list_vendors",
    {
      title: "Browse vendors",
      description:
        "List vendors of a type near the current location, e.g. type='resturant' (sic), 'fastfood', 'cafe', 'supermarket', or 'all'. " +
        "Set include_filters=true to see the filters/sub-categories this list supports, then pass them in `filters` (as query params, e.g. {plus:1}).",
      input: {
        type: z.string().default("all").describe("Vendor type slug from zoodex_vendor_types, or 'all'."),
        filters: z.record(z.string(), z.any()).optional().describe("Extra list query params, e.g. {plus: 1} for Zoodex Plus vendors."),
        include_filters: z.boolean().default(false),
        ...pagination,
      },
      annotations: READ_ONLY,
    },
    async ({ type, filters, include_filters, offset, limit }) => {
      const city = session.citySlug;
      const { latitude, longitude } = session.coordinates;
      const coords = { latitude: Number(latitude).toFixed(2), longitude: Number(longitude).toFixed(2) };
      const [list, details]: any[] = await Promise.all([
        client.get(path("v3/vendors/city/{city}/list/{type}", { city, type }), { query: { with: "total_count", offset, limit, ...coords, ...(filters ?? {}) } }),
        include_filters ? client.get(path("v3/vendors/city/{city}/details/{type}", { city, type }), { query: coords }) : Promise.resolve(undefined),
      ]);
      return {
        city,
        type,
        total: list?.meta?.total_count,
        has_more: list?.meta ? !list.meta.last_page : undefined,
        vendors: (list?.data ?? []).map(vendor),
        ...(details ? { list_options: stripNoise({ filters: details.filters, sub_categories: details.sub_categories, promotions: details.promotions }) } : {}),
      };
    },
  );

  defineTool(
    ctx,
    "zoodex_vendor_details",
    {
      title: "Vendor details",
      description: "Information about a vendor: open status, working hours, minimum order, delivery fee to the current location, rating, coupons, address.",
      input: {
        vendor_slug: z.string(),
        level: z.enum(["brief", "full"]).default("brief").describe("brief = quick status/delivery info; full = complete profile incl. working hours."),
      },
      annotations: READ_ONLY,
    },
    async ({ vendor_slug, level }) => {
      const { latitude, longitude } = session.coordinates;
      const [info, delivery]: any[] = await Promise.all([
        level === "full"
          ? client.get(path("v3/vendors/details/full/{slug}", { slug: vendor_slug }))
          : client.get(path("v3/vendors/details/brief/{slug}", { slug: vendor_slug }), { query: { latitude, longitude } }),
        client.get(path("v3/vendors/shipping/{slug}", { slug: vendor_slug }), { query: { latitude, longitude } }).catch(() => null),
      ]);
      return {
        vendor: stripNoise(info),
        // The API answers price -1 when it can't quote delivery to this location right now.
        delivery_fee_toman: delivery && typeof delivery.price === "number" && delivery.price >= 0 ? toToman(delivery.price) : null,
        delivery_quote_available: !!delivery && typeof delivery.price === "number" && delivery.price >= 0,
        delivery_raw: delivery ?? undefined,
      };
    },
  );

  defineTool(
    ctx,
    "zoodex_vendor_menu",
    {
      title: "Vendor menu",
      description:
        "Get a restaurant/cafe menu grouped by category with prices and discounts. Filter with `query`, `category` or only_discounted. " +
        "For supermarkets use zoodex_market_search instead. " +
        TOMAN_PER_RIAL_NOTE,
      input: {
        vendor_slug: z.string(),
        query: z.string().optional().describe("Only items whose name/description contains this text."),
        category: z.string().optional().describe("Only categories whose title contains this text (or category id)."),
        only_discounted: z.boolean().default(false),
        max_items: z.number().int().min(1).max(400).default(120),
      },
      annotations: READ_ONLY,
    },
    async ({ vendor_slug, query, category, only_discounted, max_items }) => {
      const res: any = await client.get(path("v3/vendors/products/{slug}", { slug: vendor_slug }), { auth: "optional" });
      const categories = Array.isArray(res) ? res : (res?.data ?? []);
      return { vendor_slug, ...menu(categories, { query, category, onlyDiscounted: only_discounted, maxItems: max_items }) };
    },
  );

  defineTool(
    ctx,
    "zoodex_market_search",
    {
      title: "Supermarket search & categories",
      description: "Search products inside a supermarket vendor, or list its categories (omit query). Use category_id to list a category's products.",
      input: {
        vendor_slug: z.string(),
        query: z.string().optional().describe("At least 3 characters."),
        category_id: z.number().int().optional(),
        ...pagination,
      },
      annotations: READ_ONLY,
    },
    async ({ vendor_slug, query, category_id, offset, limit }) => {
      const coords = session.coordinates;
      if (!query && category_id === undefined) {
        const cats: any = await client.get(path("v3/vendors/markets/{slug}/categories", { slug: vendor_slug }), { query: coords });
        return { vendor_slug, categories: stripNoise(cats) };
      }
      const search = query && query.length > 2 ? query : undefined;
      const res: any =
        category_id !== undefined
          ? await client.get(path("v3/vendors/markets/{slug}/categories/{menuId}/products", { slug: vendor_slug, menuId: category_id }), { query: { offset, limit, search } })
          : await client.get(path("v3/vendors/markets/{slug}/search", { slug: vendor_slug }), { query: { offset, limit, search } });
      return { vendor_slug, total: res?.meta?.total_count, has_more: res?.meta ? !res.meta.last_page : undefined, products: (res?.data ?? []).map(product) };
    },
  );

  defineTool(
    ctx,
    "zoodex_product_details",
    {
      title: "Product details",
      description: "Full details of one product (varieties, required/optional additionals, vendor). Use before adding items that have additionals.",
      input: { product_id: z.number().int() },
      annotations: READ_ONLY,
    },
    async ({ product_id }) => {
      const [details, side]: any[] = await Promise.all([
        client.get(path("v3/products/{product_id}/details", { product_id })),
        client.get(path("v3/products/{product_id}/side-details", { product_id })).catch(() => null),
      ]);
      return { product: product(details), purchase_rules: details?.purchase_rules, raw_additionals: details?.varieties?.map((v: any) => ({ variety_id: v.id, additionals: v.additionals })), side_details: side ? stripNoise(side) : undefined };
    },
  );

  defineTool(
    ctx,
    "zoodex_vendor_reviews",
    {
      title: "Vendor reviews",
      description: "Customer reviews and ratings for a vendor.",
      input: { vendor_slug: z.string(), ...pagination },
      annotations: READ_ONLY,
    },
    async ({ vendor_slug, offset, limit }) => {
      const res: any = await client.get(path("v3/vendors/comments/{slug}", { slug: vendor_slug }), { query: { offset, limit } });
      return stripNoise(res);
    },
  );

  defineTool(
    ctx,
    "zoodex_preorder_times",
    {
      title: "Pre-order time slots",
      description: "Available pre-order (scheduled delivery) slots for a vendor. Pass one to zoodex_cart_set_preorder.",
      input: { vendor_slug: z.string() },
      annotations: READ_ONLY,
    },
    async ({ vendor_slug }) => stripNoise(await client.get(path("v3/vendors/details/pre-order/{slug}", { slug: vendor_slug }))),
  );

  defineTool(
    ctx,
    "zoodex_favorites",
    {
      title: "My favorites",
      description: "List favorite vendors or products.",
      input: { kind: z.enum(["vendors", "products"]).default("vendors") },
      annotations: READ_ONLY,
    },
    async ({ kind }) => {
      const res: any = await client.get(`v3/favorite/${kind}`, { auth: "required" });
      const items = Array.isArray(res) ? res : (res?.data ?? []);
      return items.map(kind === "vendors" ? vendor : product);
    },
  );

  defineTool(
    ctx,
    "zoodex_toggle_favorite",
    {
      title: "Toggle favorite",
      description: "Add or remove a vendor (by slug) or product (by id) from favorites.",
      input: { vendor_slug: z.string().optional(), product_id: z.number().int().optional() },
      annotations: WRITE,
    },
    async ({ vendor_slug, product_id }) => {
      if (vendor_slug) return client.post("v3/favorite/vendors/toggle", { slug: vendor_slug }, { auth: "required" });
      if (product_id) return client.post("v3/favorite/products/toggle", { product_id }, { auth: "required" });
      throw new Error("Pass vendor_slug or product_id.");
    },
  );
}
