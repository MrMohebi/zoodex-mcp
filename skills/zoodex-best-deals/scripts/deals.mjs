#!/usr/bin/env node
// Usage: node deals.mjs [--sort discount_percent|saving|final_price] [--min-discount 1] [--max-price TOMAN]
//          [--vendor SLUG] [--query TEXT] [--include-unavailable] [--limit 25] CALLS ...
//
// Merges and ranks deals from saved zoodex_* tool calls (one {"tool", "args", "result"} per line, or a JSON
// array; files or stdin): zoodex_deal_section, zoodex_search (only_discounted), zoodex_vendor_menu
// (only_discounted), zoodex_golden_off_vendors, zoodex_list_vendors. Prints JSON.

import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { normalizeText, parseCalls } from "../../zoodex-food-scoring/scripts/score.mjs";

export const isParty = (source) => /^(food_parties|pickup_parties|campaign_group_\d+)$/.test(source ?? "");

const SORTS = {
  discount_percent: (a, b) => b.discount_percent - a.discount_percent || b.saving_toman - a.saving_toman,
  saving: (a, b) => b.saving_toman - a.saving_toman || b.discount_percent - a.discount_percent,
  final_price: (a, b) => (a.final_price_toman ?? Infinity) - (b.final_price_toman ?? Infinity),
};

/** One deal per discounted (or cash-back) variety of a product view. */
function productDeals(p, source, vendorSlug) {
  const vendor = p.vendor?.slug ? { slug: p.vendor.slug, title: p.vendor.title } : vendorSlug ? { slug: vendorSlug } : undefined;
  return (p.varieties ?? [])
    .filter((v) => v.discount_percent > 0 || v.cash_back)
    .map((v) => ({
      product_id: p.product_id,
      variety_id: v.variety_id,
      title: v.title && v.title !== p.title ? `${p.title} (${v.title})` : p.title,
      vendor,
      price_toman: v.price_toman,
      final_price_toman: v.final_price_toman,
      discount_percent: v.discount_percent ?? 0,
      saving_toman: v.saving_toman ?? Math.max(0, (v.price_toman ?? 0) - (v.final_price_toman ?? 0)),
      can_buy: v.can_buy !== false,
      source,
      ...(isParty(source) ? { preorder_allowed: false } : {}),
      ...(v.in_stock !== undefined ? { in_stock: v.in_stock } : {}),
      ...(v.only_plus ? { only_plus: true } : {}),
      ...(v.cash_back ? { cash_back: v.cash_back } : {}),
    }));
}

function walkProducts(obj, out = [], depth = 0) {
  if (!obj || typeof obj !== "object" || depth > 8) return out;
  if (Array.isArray(obj)) obj.forEach((x) => walkProducts(x, out, depth + 1));
  else if (Array.isArray(obj.varieties) && obj.product_id != null) out.push(obj);
  else Object.values(obj).forEach((x) => walkProducts(x, out, depth + 1));
  return out;
}

export function rankDeals(calls, opts = {}) {
  const deals = [];
  const vendors = [];
  const sections = {};
  for (const { tool, args, result } of calls) {
    if (!result || typeof result !== "object") continue;
    if (tool === "zoodex_golden_off_vendors" || tool === "zoodex_list_vendors") {
      for (const v of result.vendors ?? result.results ?? []) if (v?.slug) vendors.push({ ...v, source: tool === "zoodex_golden_off_vendors" ? "golden" : `list:${args.type ?? "all"}` });
      continue;
    }
    const source = tool === "zoodex_deal_section" ? (args.section ?? result.section) : tool === "zoodex_search" ? `search:${args.query}` : tool === "zoodex_vendor_menu" ? `menu:${args.vendor_slug}` : (tool ?? "input");
    if (tool === "zoodex_deal_section") {
      sections[source] = { title: result.title, subtitle: result.subtitle, active: result.active, items: (result.items ?? []).length };
      for (const it of result.items ?? []) if (it?.slug && !it.varieties) vendors.push({ ...it, source });
    }
    for (const p of walkProducts(result)) deals.push(...productDeals(p, source, tool === "zoodex_vendor_menu" ? args.vendor_slug : undefined));
  }

  const q = opts.query ? normalizeText(opts.query) : undefined;
  const min = opts.min_discount ?? 1;
  const seen = new Set();
  const filtered = deals
    .filter((d) => d.discount_percent >= min || (min <= 1 && d.cash_back))
    .filter((d) => opts.include_unavailable || d.can_buy)
    .filter((d) => opts.max_price === undefined || (d.final_price_toman ?? Infinity) <= opts.max_price)
    .filter((d) => !opts.vendor || d.vendor?.slug === opts.vendor)
    .filter((d) => !q || d.source.startsWith("search:") || normalizeText(d.title).includes(q))
    .filter((d) => !seen.has(d.variety_id) && seen.add(d.variety_id));
  filtered.sort(SORTS[opts.sort ?? "discount_percent"] ?? SORTS.discount_percent);

  const vSeen = new Set();
  const discountedVendors = vendors
    .filter((v) => !opts.vendor || v.slug === opts.vendor)
    .filter((v) => v.discount_percent || v.golden_off || v.coupon_text)
    .filter((v) => !vSeen.has(v.slug) && vSeen.add(v.slug))
    .sort((a, b) => (b.discount_percent ?? 0) - (a.discount_percent ?? 0));

  return {
    sort: opts.sort ?? "discount_percent",
    product_deals: filtered.slice(0, opts.limit ?? 25),
    total_product_deals_found: filtered.length,
    discounted_vendors: discountedVendors.slice(0, 20),
    sections,
    notes: [
      "Food Party / Line Party items (preorder_allowed: false) can only be ordered now, never pre-ordered.",
      "Also check zoodex_my_discount_codes, and zoodex_vendor_coupons once items are in the cart.",
    ],
  };
}

function main() {
  const argv = process.argv.slice(2);
  const flags = {};
  const files = [];
  for (let i = 0; i < argv.length; i++) {
    if (!argv[i].startsWith("--")) files.push(argv[i]);
    else if (argv[i] === "--include-unavailable") flags["include-unavailable"] = true;
    else flags[argv[i].slice(2)] = argv[++i];
  }
  const calls = files.length ? files.flatMap((f) => parseCalls(fs.readFileSync(f, "utf8"))) : parseCalls(fs.readFileSync(0, "utf8"));
  const out = rankDeals(calls, {
    sort: flags.sort,
    min_discount: flags["min-discount"] !== undefined ? Number(flags["min-discount"]) : undefined,
    max_price: flags["max-price"] !== undefined ? Number(flags["max-price"]) : undefined,
    vendor: flags.vendor,
    query: flags.query,
    include_unavailable: flags["include-unavailable"],
    limit: flags.limit ? Number(flags.limit) : undefined,
  });
  process.stdout.write(JSON.stringify(out, null, 2) + "\n");
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) main();
