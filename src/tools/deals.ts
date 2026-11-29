import { z } from "zod";
import { annotateMoney, cart as cartView, product, type ProductView, stripNoise, TOMAN_PER_RIAL_NOTE, vendor } from "../format.js";
import { type Ctx, defineTool, ensureCartToken, path, READ_ONLY, WRITE } from "./helpers.js";

/** Home-page sections that carry discounts. Keys come from v3/pages/{city}/index. */
export const DEAL_SECTIONS = {
  food_parties: "Food Party: limited-time deep discounts (delivery)",
  pickup_parties: "Pickup Food Party: discounts for in-person pickup",
  zoodex_offers: "Discounted items across vendors",
  specials: "Special offers",
  golden: "Golden Off vendors (time-limited vendor-wide discount)",
  cash_back: "Cash back: part of the price returns to your wallet",
  packland: "Pack Land: bundle deals",
  discounts: "Public discount codes",
} as const;
type DealSection = keyof typeof DEAL_SECTIONS;

/**
 * Food Party (food_parties, pickup_parties) and Line Party (home-page campaign product lines,
 * campaign_group_* such as سینگل پارتی / فروت پارتی) are for ordering now only: they can't be pre-ordered.
 */
export function isPartySection(source: string | undefined): boolean {
  return !!source && /^(food_parties|pickup_parties|campaign_group_\d+)$/.test(source);
}
export const PARTY_PREORDER_NOTE =
  "Food Party / Line Party items can't be pre-ordered: order them for now (ASAP) only, never with zoodex_cart_set_preorder.";
const sectionKeys = Object.keys(DEAL_SECTIONS) as [DealSection, ...DealSection[]];

interface ProductDeal {
  product_id: number;
  variety_id: number;
  title: string;
  vendor?: { slug: string; title: string };
  price_toman: number | null;
  final_price_toman: number | null;
  discount_percent: number;
  saving_toman: number;
  can_buy: boolean;
  source: string;
  in_stock?: number;
  only_plus?: boolean;
  cash_back?: string;
  preorder_allowed?: false;
}

function productDeals(p: ProductView, source: string): ProductDeal[] {
  return p.varieties
    .filter((v) => v.discount_percent > 0 || v.cash_back)
    .map((v) => ({
      product_id: p.product_id,
      variety_id: v.variety_id,
      title: v.title && v.title !== p.title ? `${p.title} (${v.title})` : p.title,
      vendor: p.vendor ? { slug: p.vendor.slug, title: p.vendor.title } : undefined,
      price_toman: v.price_toman,
      final_price_toman: v.final_price_toman,
      discount_percent: v.discount_percent,
      saving_toman: v.saving_toman,
      can_buy: v.can_buy,
      source,
      ...(isPartySection(source) ? { preorder_allowed: false } : {}),
      ...(v.in_stock !== undefined ? { in_stock: v.in_stock } : {}),
      ...(v.only_plus ? { only_plus: true } : {}),
      ...(v.cash_back ? { cash_back: v.cash_back } : {}),
    }));
}

export function registerDealTools(ctx: Ctx) {
  const { client, session } = ctx;

  const fetchSection = async (section: string, offset = 0, limit = 50): Promise<any> =>
    client.get(path("v3/pages/{city}/section", { city: session.citySlug }), { auth: "optional", query: { section, offset, limit } });

  defineTool(
    ctx,
    "zoodex_find_best_deals",
    {
      title: "Find the best discounts",
      description:
        "Scan Zoodex for the best current deals and rank them. Combines Food Party, pickup parties, discounted items, specials, cash back, " +
        "Golden Off vendors and, if `query` is given, a discounted-product search (e.g. query='پیتزا' to find the cheapest discounted pizza). " +
        "Returns ranked product deals (with variety_id ready for zoodex_cart_set_item) and discounted vendors. " +
        TOMAN_PER_RIAL_NOTE,
      input: {
        query: z.string().optional().describe("Optional food/product to look for, e.g. 'برگر'."),
        sections: z.array(z.enum(sectionKeys)).optional().describe(`Deal sections to scan. Default: all product sections. Options: ${Object.entries(DEAL_SECTIONS).map(([k, v]) => `${k} (${v})`).join("; ")}`),
        min_discount_percent: z.number().min(0).max(100).default(1),
        max_price_toman: z.number().optional().describe("Only items whose final price is at most this many toman."),
        vendor_slug: z.string().optional().describe("Only deals from this vendor."),
        include_unavailable: z.boolean().default(false).describe("Include items that can't be bought right now."),
        sort_by: z.enum(["discount_percent", "saving", "final_price"]).default("discount_percent"),
        limit: z.number().int().min(1).max(100).default(25),
        search_pages: z.number().int().min(1).max(5).default(2).describe("How many pages (50 items each) of query results to scan."),
      },
      annotations: READ_ONLY,
    },
    async (args) => {
      const sections = args.sections ?? (["food_parties", "pickup_parties", "zoodex_offers", "specials", "cash_back", "packland", "golden"] as DealSection[]);
      const errors: string[] = [];
      const deals: ProductDeal[] = [];
      const vendorDeals: any[] = [];
      const sectionInfo: Record<string, unknown> = {};

      const sectionResults = await Promise.all(
        sections.map(async (s) => {
          try {
            return { s, res: await fetchSection(s) };
          } catch (e: any) {
            errors.push(`${s}: ${e.message}`);
            return { s, res: null };
          }
        }),
      );
      for (const { s, res } of sectionResults) {
        if (!res) continue;
        const items: any[] = res.items ?? res.data ?? [];
        sectionInfo[s] = { title: res.style?.title, subtitle: res.style?.sub_title, active: res.timing ?? undefined, items: items.length };
        const kind = res.style?.type;
        for (const it of items) {
          if (kind === "vendor" || (it.slug && !it.varieties)) vendorDeals.push({ ...vendor(it), source: s });
          else if (it.varieties) deals.push(...productDeals(product(it), s));
        }
      }

      if (args.query) {
        for (let page = 0; page < args.search_pages; page++) {
          try {
            const res: any = await client.get(path("v3/new-search/cities/{city}/products", { city: session.citySlug }), {
              auth: "optional",
              query: { title: args.query, with: "total_count", offset: page * 50, limit: 50, is_food: 1, filters: { 0: { type: "off", value: 1 } }, ...session.coordinates },
            });
            for (const p of res?.data ?? []) deals.push(...productDeals(product(p), `search:${args.query}`));
            if (!res?.meta || res.meta.last_page) break;
          } catch (e: any) {
            errors.push(`search: ${e.message}`);
            break;
          }
        }
      }

      const q = args.query?.trim().toLowerCase();
      const seen = new Set<number>();
      const filtered = deals
        .filter((d) => d.discount_percent >= args.min_discount_percent || (args.min_discount_percent <= 1 && d.cash_back))
        .filter((d) => args.include_unavailable || d.can_buy)
        .filter((d) => args.max_price_toman === undefined || (d.final_price_toman ?? Infinity) <= args.max_price_toman)
        .filter((d) => !args.vendor_slug || d.vendor?.slug === args.vendor_slug)
        .filter((d) => !q || d.source.startsWith("search:") || d.title.toLowerCase().includes(q))
        .filter((d) => (seen.has(d.variety_id) ? false : (seen.add(d.variety_id), true)));

      const sorters: Record<string, (a: ProductDeal, b: ProductDeal) => number> = {
        discount_percent: (a, b) => b.discount_percent - a.discount_percent || b.saving_toman - a.saving_toman,
        saving: (a, b) => b.saving_toman - a.saving_toman,
        final_price: (a, b) => (a.final_price_toman ?? 0) - (b.final_price_toman ?? 0),
      };
      filtered.sort(sorters[args.sort_by]);

      const vSeen = new Set<string>();
      const vendorsRanked = vendorDeals
        .filter((v) => !args.vendor_slug || v.slug === args.vendor_slug)
        .filter((v) => (vSeen.has(v.slug) ? false : (vSeen.add(v.slug), true)))
        .sort((a, b) => (b.discount_percent ?? 0) - (a.discount_percent ?? 0));

      return {
        city: session.citySlug,
        product_deals: filtered.slice(0, args.limit),
        total_product_deals_found: filtered.length,
        discounted_vendors: vendorsRanked.slice(0, 20),
        sections: sectionInfo,
        tips: [
          "Also check zoodex_my_discount_codes for personal codes, and zoodex_vendor_coupons once items are in the cart.",
          "Food Party items are time-limited and stock-limited (see sections.food_parties.active).",
          PARTY_PREORDER_NOTE,
        ],
        ...(errors.length ? { errors } : {}),
      };
    },
  );

  defineTool(
    ctx,
    "zoodex_deal_section",
    {
      title: "Browse a deal section",
      description: `List all items of one home-page deal section. Sections: ${Object.entries(DEAL_SECTIONS).map(([k, v]) => `${k} = ${v}`).join("; ")}. ${TOMAN_PER_RIAL_NOTE}`,
      input: {
        section: z.string().describe("Section key, e.g. food_parties. Other keys from the home page (e.g. campaign_group_374) also work."),
        offset: z.number().int().min(0).default(0),
        limit: z.number().int().min(1).max(100).default(30),
      },
      annotations: READ_ONLY,
    },
    async ({ section, offset, limit }) => {
      const res: any = await fetchSection(section, offset, limit);
      const items: any[] = res?.items ?? res?.data ?? [];
      return {
        section,
        title: res?.style?.title,
        subtitle: res?.style?.sub_title,
        active: res?.timing,
        total: res?.total_count ?? res?.meta?.total_count,
        ...(isPartySection(section) ? { preorder_allowed: false, note: PARTY_PREORDER_NOTE } : {}),
        items: items.map((it) => (it?.varieties ? product(it) : it?.slug ? vendor(it) : annotateMoney(stripNoise(it)))),
      };
    },
  );

  defineTool(
    ctx,
    "zoodex_home_sections",
    {
      title: "Home page sections",
      description: "List the sections shown on the Zoodex home page for the selected city (campaigns, Food Party, Golden Off, specials...). Open any of them with zoodex_deal_section.",
      input: {},
      annotations: READ_ONLY,
    },
    async () => {
      const res: any = await client.get(path("v3/pages/{city}/index", { city: session.citySlug }), { auth: "optional" });
      const secs: any[] = res?.desktop_sections ?? res?.mobile_sections ?? [];
      return {
        sections: secs.filter((s) => s?.key && s?.title).map((s) => ({ key: s.key, title: s.title, type: s.type })),
        shortcuts: (res?.filters ?? []).map((f: any) => ({ title: f.title, description: f.description, link: f.link })),
      };
    },
  );

  defineTool(
    ctx,
    "zoodex_golden_off_vendors",
    {
      title: "Golden Off vendors",
      description: "Vendors that currently have a Golden Off (time-limited, vendor-wide discount), by vendor type.",
      input: { vendor_type: z.string().default("resturant").describe("Vendor type slug, e.g. resturant, fastfood, cafe."), offset: z.number().int().min(0).default(0), limit: z.number().int().min(1).max(50).default(30) },
      annotations: READ_ONLY,
    },
    async ({ vendor_type, offset, limit }) => {
      const res: any = await client.get(path("v3/vendors/city/{city_slug}/golden-time/{store_type_slug}", { city_slug: session.citySlug, store_type_slug: vendor_type }), { query: { offset, limit } });
      return {
        title: res?.style?.title,
        description: res?.style?.description,
        vendors: (res?.items ?? []).map(vendor).sort((a: any, b: any) => (b.discount_percent ?? 0) - (a.discount_percent ?? 0)),
      };
    },
  );

  defineTool(
    ctx,
    "zoodex_my_discount_codes",
    {
      title: "My discount codes & prizes",
      description:
        "Personal discount codes ('offer' tab in the app) and prize coupons ('coupon' tab, e.g. lucky-wheel or campaign rewards) on the account. " +
        "Use a code with zoodex_check_offer_code or pass it as offer_code to zoodex_place_order. Expired coupons are hidden unless include_expired=true.",
      input: {
        include_expired: z.boolean().default(false),
        limit: z.number().int().min(1).max(100).default(30),
      },
      annotations: READ_ONLY,
    },
    async ({ include_expired, limit }) => {
      // Same calls as the app's /user/off-codes page (useUserOffcodesService.getPrizesList).
      const fetchType = (type: "offer" | "coupon") =>
        client.get("v3/users/prizes/", { auth: "required", query: { type, offset: 0, limit } }).then((r: any) => (Array.isArray(r) ? r : (r?.data ?? [])));
      const [offers, coupons] = await Promise.all([fetchType("offer"), fetchType("coupon")]);
      const isExpired = (c: any) => /منقضی/.test(String(c.expire_text ?? "")) || c.status === "expired";
      const keep = (c: any) => include_expired || !isExpired(c);
      const view = (c: any) => ({
        id: c.id,
        code: c.code ?? undefined,
        title: c.title,
        rule: c.rule_title ?? undefined,
        expires: c.expire_text ?? c.expired_at ?? undefined,
        status: c.status,
        vendor: c.vendor ? { slug: c.vendor.slug, title: c.vendor.title } : (c.specific_store_slug ? { slug: c.specific_store_slug, title: c.specific_store } : undefined),
        ...(c.discount !== undefined ? { discount: c.discount } : {}),
        ...(c.fail_reason ? { not_usable_because: c.fail_reason } : {}),
      });
      return {
        discount_codes: offers.filter(keep).map(view),
        prize_coupons: coupons.filter(keep).map(view),
        hidden_expired: include_expired ? 0 : [...offers, ...coupons].filter(isExpired).length,
        note: "Prize coupons tied to a vendor are applied with zoodex_vendor_coupons / zoodex_select_coupon once that vendor's items are in the cart.",
      };
    },
  );

  defineTool(
    ctx,
    "zoodex_vendor_coupons",
    {
      title: "Vendor coupons for my cart",
      description:
        "List coupons a vendor offers for the current cart contents (selectable / auto-selected / why not applicable), plus vendor store credit and Golden Off. " +
        "Select one with zoodex_select_coupon.",
      input: { vendor_slug: z.string() },
      annotations: READ_ONLY,
    },
    async ({ vendor_slug }) => {
      const cartToken = await ensureCartToken(ctx);
      const details: any = await client.get("v3/order-cart/details", { auth: "optional", query: { cart_token: cartToken } });
      const cv = (details?.cart ?? []).find((c: any) => c.vendor?.slug === vendor_slug);
      const products = (cv?.products ?? []).map((p: any) => ({ product_cart_id: p.product_cart_id, id: p.id, quantity: p.quantity, price: { base: p.price?.base ?? 0, off: p.price?.off ?? 0 } }));
      const [coupons, storeCredit, golden]: any[] = await Promise.all([
        client.post("v3/order-cart/coupon/calculate", { cart_token: cartToken, vendor_slug, products }, { auth: "optional" }).catch((e) => ({ error: e.message })),
        session.isLoggedIn ? client.post("v3/order-cart/store-credit/calculate", { cart_token: cartToken, vendor_slug, products }, { auth: "required" }).catch(() => null) : null,
        client.post("v3/order-cart/golden-time/calculate", { vendor_slug, products: products.map((p: any) => ({ id: p.id, quantity: p.quantity })), cart_token: cartToken }, { auth: "optional" }).catch(() => null),
      ]);
      const list = Array.isArray(coupons) ? coupons : (coupons?.data ?? coupons);
      return {
        vendor_slug,
        items_in_cart_for_vendor: products.length,
        selected_coupon: cv?.vendor?.coupon ? { id: cv.vendor.coupon.id, title: cv.vendor.coupon.title } : null,
        coupons: Array.isArray(list)
          ? list.map((c: any) => ({ id: c.id, title: c.title, rule: c.rule_title, expires: c.expire_text, selectable: c.is_selectable, auto_select: c.is_auto_select, selected: c.is_selected, not_applicable_because: c.fail_reason, status: c.status }))
          : list,
        store_credit: storeCredit ? annotateMoney(storeCredit) : undefined,
        golden_off: golden ? annotateMoney(golden?.data ?? golden) : undefined,
      };
    },
  );

  defineTool(
    ctx,
    "zoodex_select_coupon",
    {
      title: "Select a vendor coupon",
      description: "Apply a vendor coupon (from zoodex_vendor_coupons) to the cart and return the recalculated cart. Use coupon_id=-1 to remove the coupon.",
      input: { vendor_slug: z.string(), coupon_id: z.number().int() },
      annotations: WRITE,
    },
    async ({ vendor_slug, coupon_id }) => {
      const cartToken = await ensureCartToken(ctx);
      const details: any = await client.get("v3/order-cart/details", {
        auth: "optional",
        query: { cart_token: cartToken, "coupons[0][id]": coupon_id, "coupons[0][vendor_slug]": vendor_slug },
      });
      return cartView(details);
    },
  );

  defineTool(
    ctx,
    "zoodex_check_offer_code",
    {
      title: "Check a discount code",
      description: "Check how much a discount (offer) code takes off the current cart before ordering. " + TOMAN_PER_RIAL_NOTE,
      input: { code: z.string().min(1) },
      annotations: READ_ONLY,
    },
    async ({ code }) => {
      const cartToken = await ensureCartToken(ctx);
      const details: any = await client.get("v3/order-cart/details", { auth: "required", query: { cart_token: cartToken } });
      const total = details?.totals?.total_price_pay ?? 0;
      const res: any = await client.get("v3/order-checkout/offer-code/calculate", { auth: "required", query: { cart_token: cartToken, code: code.trim(), total_price: total } });
      const discount = Number(res?.discount ?? 0);
      return {
        code: code.trim(),
        valid: discount > 0,
        discount_toman: Math.round(discount / 10),
        cart_total_before_toman: Math.round(total / 10),
        cart_total_after_toman: Math.round(Math.max(0, total - discount) / 10),
        message: res?.message,
      };
    },
  );
}
