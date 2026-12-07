#!/usr/bin/env node
// Usage: node score.mjs [--user ID | --profile FILE] [--budget TOMAN] [--only-open] [--need-delivery]
//          [--keep-disliked] [--max-per-vendor 2] [--limit 10] [--weights quality=0.35,value=0.3] CALLS ...
//
// Ranks foods with the fair 0-100 score (see docs/SCORING.md). CALLS are files (or stdin) holding saved
// zoodex_* tool calls, one {"tool", "args", "result"} object per line or a JSON array of them:
//   candidates: zoodex_search, zoodex_vendor_menu, zoodex_deal_section
//   vendor facts: zoodex_vendor_details (level brief), zoodex_vendor_reviews (limit 1)
// The taste profile is ~/.zoodex/taste/<ID>.json (see the zoodex-taste-profile skill). Prints JSON.

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";

export const DEFAULT_WEIGHTS = { quality: 0.35, popularity: 0.2, taste: 0.3, value: 0.15 };
export const PRIOR_MEAN = 3.8; // Bayesian prior: every vendor "starts" with PRIOR_COUNT ratings of PRIOR_MEAN stars
export const PRIOR_COUNT = 20;
export const POPULARITY_REFERENCE = 1000; // review count at which popularity saturates (log scale)
export const BEST_SELLER_SHARE = 0.4;
export const DISCOUNT_CAP = 60; // discounts above this count the same (no reward for inflated base prices)
export const VALUE_DISCOUNT_SHARE = 0.35;

/** Vendor types that sell groceries, not meals: left out of meal rankings. */
export const NON_MEAL_VENDOR_TYPES = new Set(["supermarket", "morghvgosht", "fruits", "Pet_Shop", "Spicesandseasonings", "arayeshibehdashti", "Gift", "ajil", "Other"]);

export const clamp01 = (x) => (Number.isFinite(x) ? Math.min(1, Math.max(0, x)) : 0);

export function normalizeWeights(w) {
  const m = { ...DEFAULT_WEIGHTS, ...(w ?? {}) };
  for (const k of Object.keys(DEFAULT_WEIGHTS)) m[k] = Math.max(0, Number(m[k]) || 0);
  const sum = m.quality + m.popularity + m.taste + m.value;
  if (sum <= 0) return { ...DEFAULT_WEIGHTS };
  return { quality: m.quality / sum, popularity: m.popularity / sum, taste: m.taste / sum, value: m.value / sum };
}

// ---------------------------------------------------------------- quality

/** Mean rating recomputed from the star distribution ({"1": 12, ..., "5": 64} in percent) when present. */
export function observedMean(r) {
  if (r.stars && typeof r.stars === "object") {
    let total = 0;
    let weighted = 0;
    for (const [s, pct] of Object.entries(r.stars)) {
      const star = Number(s);
      const p = Number(pct) || 0;
      if (star >= 1 && star <= 5) {
        total += p;
        weighted += star * p;
      }
    }
    if (total > 0) return weighted / total;
  }
  const rate = Number(r.rate);
  return rate > 0 ? rate : undefined;
}

export function bayesianRating(r, priorMean = PRIOR_MEAN, priorCount = PRIOR_COUNT) {
  const observed = observedMean(r);
  const n = Math.max(0, Number(r.count) || 0);
  if (observed === undefined || n === 0) return { rating: priorMean, count: 0, observed };
  return { rating: (n * observed + priorCount * priorMean) / (n + priorCount), count: n, observed };
}

/** Quality in [0,1]: Bayesian vendor rating, blended 25% with the dish's own rating when it has one. */
export function quality(vendor, dishRate) {
  const b = bayesianRating(vendor);
  let rating = b.rating;
  const d = Number(dishRate);
  if (d > 0) rating = 0.75 * rating + 0.25 * d;
  return { value: clamp01((rating - 1) / 4), rating, count: b.count, observed: b.observed };
}

export const confidenceLabel = (n) => (n >= 100 ? "high" : n >= 20 ? "medium" : n > 0 ? "low" : "none");

// ---------------------------------------------------------------- popularity and value

/** 0.6 x log-scaled review count + 0.4 x best-seller tag; vendor part only when the tag is unknown. */
export function popularity(reviews, bestSeller, reference = POPULARITY_REFERENCE) {
  const vendorPart = clamp01(Math.log1p(Math.max(0, Number(reviews) || 0)) / Math.log1p(reference));
  if (bestSeller === undefined) return vendorPart;
  return clamp01((1 - BEST_SELLER_SHARE) * vendorPart + BEST_SELLER_SHARE * (bestSeller ? 1 : 0));
}

export function median(xs) {
  const s = xs.filter((x) => Number.isFinite(x) && x > 0).sort((a, b) => a - b);
  if (!s.length) return undefined;
  const mid = Math.floor(s.length / 2);
  return s.length % 2 ? s[mid] : (s[mid - 1] + s[mid]) / 2;
}

/** 0.35 x capped discount + 0.65 x price vs. the median of comparable items. */
export function value(discountPercent, finalPrice, medianPrice) {
  const discount = clamp01(Math.min(Math.max(0, discountPercent), DISCOUNT_CAP) / DISCOUNT_CAP);
  const price = medianPrice && finalPrice > 0 ? clamp01(0.5 + (0.5 * (medianPrice - finalPrice)) / medianPrice) : 0.5;
  return { value: VALUE_DISCOUNT_SHARE * discount + (1 - VALUE_DISCOUNT_SHARE) * price, discount, price };
}

// ---------------------------------------------------------------- taste

const STOPWORDS = new Set(["با", "و", "به", "از", "در", "یک", "عدد", "گرم", "پرس", "نفره", "ویژه", "مخصوص", "سایز", "کوچک", "بزرگ", "متوسط", "جدید", "اضافه"]);

/** Unify ی/ک, drop diacritics, ZWNJ, emoji and punctuation. */
export function normalizeText(s) {
  return String(s ?? "")
    .replace(/[يى]/g, "ی")
    .replace(/ك/g, "ک")
    .replace(/ة/g, "ه")
    .replace(/[أإآ]/g, "ا")
    .replace(/[ً-ٰٟـ]/g, "")
    .replace(/[‌‍]/g, " ")
    .replace(/[^\p{L}\p{N}\s]/gu, " ")
    .toLowerCase()
    .replace(/\s+/g, " ")
    .trim();
}

export function tokens(s) {
  return [...new Set(normalizeText(s).split(" ").filter((t) => t.length >= 2 && !STOPWORDS.has(t) && !/^\d+$/.test(t)))];
}

/** Similarity of two dish names in [0,1]: Jaccard, shared-word overlap, containment, same first word. */
export function dishSimilarity(a, b) {
  const ta = tokens(a);
  const tb = tokens(b);
  if (!ta.length || !tb.length) return 0;
  const setB = new Set(tb);
  const inter = ta.filter((t) => setB.has(t)).length;
  const jaccard = inter / (ta.length + tb.length - inter);
  const overlap = (0.6 * inter) / Math.min(ta.length, tb.length);
  const [short, long] = ta.length <= tb.length ? [ta, setB] : [tb, new Set(ta)];
  const contains = short.length >= 2 && short.every((t) => long.has(t)) ? 0.85 : 0;
  const head = ta[0] === tb[0] ? 0.5 * (0.6 + 0.4 * jaccard) : 0;
  return clamp01(Math.max(jaccard, overlap, contains, head));
}

export const emptyProfile = () => ({ version: 2, orders_scanned: 0, dishes: {}, vendors: {}, vendor_types: {}, favorite_vendors: [], favorite_products: [], likes: [], dislikes: [], allergies: [], avoid_vendors: [] });

export const hasTasteSignal = (p) => p.orders_scanned >= 3 || p.likes.length > 0 || p.favorite_vendors.length > 0 || p.favorite_products.length > 0;

function keywordHit(text, words) {
  const t = ` ${normalizeText(text)} `;
  return words.find((w) => {
    const n = normalizeText(w);
    return n.length >= 2 && t.includes(` ${n}`);
  });
}

/** Taste in [0,1]: 0.45 dish + 0.20 vendor + 0.15 vendor type + 0.20 likes + 0.15 favorite. Neutral 0.5 without signal. */
export function taste(p, item) {
  const text = `${item.title} ${item.description ?? ""}`;
  const matchedDislike = keywordHit(text, [...p.dislikes, ...(p.allergies ?? [])]);
  const base = { disliked: !!matchedDislike, avoidedVendor: !!item.vendorSlug && p.avoid_vendors.includes(item.vendorSlug), matched_dislike: matchedDislike };
  if (!hasTasteSignal(p)) return { value: 0.5, neutral: true, parts: { dish: 0, vendor: 0, category: 0, likes: 0, favorite: 0 }, ...base };

  const maxOf = (rec) => Math.max(1e-9, ...Object.values(rec).map((d) => d.weight));
  const maxDish = maxOf(p.dishes);
  let dish = 0;
  let matchedDish;
  for (const d of Object.values(p.dishes)) {
    const sim = dishSimilarity(item.title, d.title);
    const s = sim > 0 ? sim * (0.5 + 0.5 * (d.weight / maxDish)) : 0;
    if (s > dish) [dish, matchedDish] = [s, d.title];
  }
  const vendor = item.vendorSlug && p.vendors[item.vendorSlug] ? p.vendors[item.vendorSlug].weight / maxOf(p.vendors) : 0;
  const category = item.vendorType && p.vendor_types[item.vendorType] ? p.vendor_types[item.vendorType].weight / maxOf(p.vendor_types) : 0;
  const matchedLike = keywordHit(text, p.likes);
  const likes = matchedLike ? 1 : 0;
  const favorite = (item.vendorSlug && p.favorite_vendors.includes(item.vendorSlug)) || (item.productId != null && p.favorite_products.includes(String(item.productId))) ? 1 : 0;
  const v = clamp01(0.45 * dish + 0.2 * vendor + 0.15 * category + 0.2 * likes + 0.15 * favorite);
  return { value: v, neutral: false, parts: { dish, vendor, category, likes, favorite }, matched_dish: matchedDish, matched_like: matchedLike, ...base };
}

// ---------------------------------------------------------------- final score

/** Combine components; a neutral taste gives its weight to the other three. */
export function finalScore(input, weights) {
  let w = { ...weights };
  if (input.taste.neutral && w.taste > 0) {
    const rest = w.quality + w.popularity + w.value;
    if (rest > 0) w = { quality: w.quality / rest, popularity: w.popularity / rest, value: w.value / rest, taste: 0 };
  }
  const raw = w.quality * input.quality + w.popularity * input.popularity + w.taste * input.taste.value + w.value * input.value;
  const penalties = [];
  if (input.taste.disliked) penalties.push({ reason: `contains something you avoid (${input.taste.matched_dislike})`, points: 40 });
  if (input.taste.avoidedVendor) penalties.push({ reason: "vendor is on your avoid list", points: 40 });
  if (!input.isOpen) penalties.push({ reason: "vendor is not open now (pre-order only)", points: 5 });
  if (input.overBudget) penalties.push({ reason: "over your budget", points: 15 });
  if (input.noDelivery) penalties.push({ reason: "outside the restaurant courier's range (pickup only)", points: 15 });
  const score = Math.max(0, Math.min(100, 100 * raw - penalties.reduce((s, p) => s + p.points, 0)));
  const r2 = (x) => Math.round(x * 100) / 100;
  return {
    score: Math.round(score * 10) / 10,
    components: { quality: r2(input.quality), popularity: r2(input.popularity), taste: r2(input.taste.value), value: r2(input.value) },
    weights_used: { quality: r2(w.quality), popularity: r2(w.popularity), taste: r2(w.taste), value: r2(w.value) },
    penalties,
  };
}

// ---------------------------------------------------------------- reading saved tool calls

/** Saved calls: JSON array, one object, or JSON lines. A result may be the tool's text (a JSON string). */
export function parseCalls(text) {
  let rows;
  try {
    const j = JSON.parse(text);
    rows = Array.isArray(j) ? j : [j];
  } catch {
    rows = text.split("\n").filter((l) => l.trim()).map((l) => JSON.parse(l));
  }
  return rows.map((c) => {
    const call = c && typeof c === "object" && "result" in c ? c : { tool: undefined, args: {}, result: c };
    let r = call.result;
    if (r && Array.isArray(r.content) && r.content[0]?.text) r = r.structuredContent ?? r.content[0].text;
    if (typeof r === "string") {
      try {
        r = JSON.parse(r);
      } catch {
        /* keep text */
      }
    }
    return { tool: call.tool, args: call.args ?? {}, result: r };
  });
}

const isParty = (source) => /^(food_parties|pickup_parties|campaign_group_\d+)$/.test(source ?? "");

/** Find the first value under `key` anywhere in a tool result. */
function findKey(obj, key, depth = 0) {
  if (!obj || typeof obj !== "object" || depth > 6) return undefined;
  if (key in obj && obj[key] && typeof obj[key] === "object") return obj[key];
  for (const v of Object.values(obj)) {
    const hit = findKey(v, key, depth + 1);
    if (hit) return hit;
  }
  return undefined;
}

/** Collect products (objects with product_id and varieties) anywhere in a result. */
function collectProducts(obj, out = [], depth = 0) {
  if (!obj || typeof obj !== "object" || depth > 8) return out;
  if (Array.isArray(obj)) obj.forEach((x) => collectProducts(x, out, depth + 1));
  else if (Array.isArray(obj.varieties) && obj.product_id != null) out.push(obj);
  else Object.values(obj).forEach((x) => collectProducts(x, out, depth + 1));
  return out;
}

/** Candidates and vendor facts from saved calls. */
export function gather(calls) {
  const cands = [];
  const stats = new Map();
  const bestSellers = new Map(); // vendor slug -> Set of best-selling product ids (from its menu)
  const reach = new Map(); // vendor slug -> review count shown in vendor lists
  const st = (slug) => stats.get(slug) ?? (stats.set(slug, {}), stats.get(slug));
  for (const { tool, args, result } of calls) {
    if (!result || typeof result !== "object") continue;
    if (tool === "zoodex_vendor_details") {
      const v = result.vendor ?? {};
      const slug = args.vendor_slug ?? v.slug;
      if (!slug) continue;
      Object.assign(st(slug), {
        title: v.title,
        type: typeof v.vendor_type === "object" ? v.vendor_type?.slug : v.vendor_type,
        rate: v.rate,
        comment_count: Number(v.comment_count ?? 0),
        status: v.status,
        min_order_toman: v.minimum_price_order_toman,
        courier: result.delivery?.courier,
        in_range: result.delivery?.in_range,
        closed: v.close_store_reason || undefined,
      });
      continue;
    }
    if (tool === "zoodex_vendor_reviews") {
      if (args.vendor_slug) st(args.vendor_slug).rates = findKey(result, "rates");
      continue;
    }
    for (const list of [result.vendors, result.stores, result.results, result.items]) {
      for (const v of Array.isArray(list) ? list : []) if (v?.slug && v.reviews) reach.set(v.slug, Number(v.reviews) || 0);
    }
    const source = tool === "zoodex_deal_section" ? (args.section ?? result.section) : tool === "zoodex_vendor_menu" ? `menu:${args.vendor_slug}` : tool === "zoodex_search" ? `search:${args.query}` : (tool ?? "input");
    const products = collectProducts(result);
    if (tool === "zoodex_vendor_menu" && args.vendor_slug) {
      bestSellers.set(args.vendor_slug, new Set(products.filter((p) => p.best_seller).map((p) => p.product_id)));
      products.forEach((p) => (p.vendor ??= { slug: args.vendor_slug }));
    }
    products.forEach((p) => cands.push({ p, source }));
  }
  return { cands, stats, bestSellers, reach };
}

/** Score saved candidates. Returns the ranked, vendor-diverse list with reasons. */
export function scoreFoods(calls, profile = emptyProfile(), opts = {}) {
  const { cands, stats, bestSellers, reach } = gather(calls);
  const weights = normalizeWeights({ ...(profile.weights ?? {}), ...(opts.weights ?? {}) });
  const budget = opts.budget_toman ?? profile.budget_toman;
  const singleVendor = cands.length > 0 && cands.every((c) => c.source.startsWith("menu:")) && new Set(cands.map((c) => c.p.vendor?.slug)).size === 1;

  // One row per product: its cheapest buyable variety.
  const seen = new Set();
  const rows = [];
  for (const { p, source } of cands) {
    const buyable = p.varieties.filter((v) => v.can_buy !== false && v.final_price_toman > 0);
    const vendorSlug = p.vendor?.slug;
    if (!buyable.length || !vendorSlug || seen.has(p.product_id)) continue;
    seen.add(p.product_id);
    const variety = buyable.reduce((a, b) => (a.final_price_toman <= b.final_price_toman ? a : b));
    rows.push({ p, source, variety, vendorSlug, vendorStatus: p.vendor?.status ?? stats.get(vendorSlug)?.status });
  }
  if (!rows.length) return { scored: 0, message: "No buyable candidates in the saved calls. Search again or open a deal section." };

  const med = median(rows.map((r) => r.variety.final_price_toman));
  const scored = [];
  let skippedClosed = 0;
  for (const r of rows) {
    const s = stats.get(r.vendorSlug) ?? {};
    if (!singleVendor && NON_MEAL_VENDOR_TYPES.has(s.type)) continue;
    if (s.closed) {
      skippedClosed++;
      continue;
    }
    const ratingCount = Number(s.rates?.total_count ?? 0);
    const q = quality({ rate: s.rates?.total_rate ?? s.rate, count: ratingCount || s.comment_count, stars: s.rates?.stars }, r.p.rate);
    const reviews = s.comment_count || ratingCount || reach.get(r.vendorSlug) || 0;
    const menuSet = bestSellers.get(r.vendorSlug);
    const bestSeller = menuSet ? menuSet.has(r.p.product_id) || !!r.p.best_seller : r.p.best_seller ? true : undefined;
    const pop = popularity(reviews, bestSeller);
    const t = taste(profile, { title: r.p.title, description: r.p.description, vendorSlug: r.vendorSlug, vendorType: s.type, productId: r.p.product_id });
    const v = value(r.variety.discount_percent ?? 0, r.variety.final_price_toman, med);
    const isOpen = !r.vendorStatus || r.vendorStatus === "OPEN";
    if (opts.only_open && !isOpen) continue;
    if (!opts.keep_disliked && (t.disliked || t.avoidedVendor)) continue;
    const outOfRange = s.courier === "vendor" && s.in_range === false;
    const overBudget = !!budget && r.variety.final_price_toman > budget;
    const fs_ = finalScore({ quality: q.value, popularity: pop, taste: t, value: v.value, isOpen, overBudget, noDelivery: opts.need_delivery && outOfRange }, weights);

    const reasons = [q.count ? `vendor ${q.observed?.toFixed(1)}★ from ${q.count} ratings → fair rating ${q.rating.toFixed(2)}★ (${confidenceLabel(q.count)} confidence)` : "vendor ratings not known (treated as average)"];
    if (reviews) reasons.push(`${reviews} customer reviews (popularity)`);
    if (bestSeller) reasons.push("best seller at this vendor (پرفروش)");
    if (t.matched_dish && t.parts.dish >= 0.3) reasons.push(`similar to "${t.matched_dish}" you ordered before`);
    if (t.parts.vendor > 0) reasons.push("you've ordered from this vendor before");
    if (t.matched_like) reasons.push(`matches your like "${t.matched_like}"`);
    if (t.parts.favorite) reasons.push("in your favorites");
    if (r.variety.discount_percent) reasons.push(`${r.variety.discount_percent}% off`);
    if (med) reasons.push(`price ${r.variety.final_price_toman} vs. median ${Math.round(med)} toman`);
    if (outOfRange) reasons.push("outside this restaurant courier's range for your address (pickup may still work)");
    if (isParty(r.source)) reasons.push("Food/Line Party item: order now only, it can't be pre-ordered");
    else if (!isOpen) reasons.push("pre-order only right now: choose a time with zoodex_cart_set_preorder");

    scored.push({
      score: fs_.score,
      title: r.p.title,
      variety_id: r.variety.variety_id,
      product_id: r.p.product_id,
      vendor: { slug: r.vendorSlug, title: s.title ?? r.p.vendor?.title, status: r.vendorStatus, min_order_toman: s.min_order_toman, courier: s.courier, ...(outOfRange ? { out_of_delivery_range: true } : {}) },
      best_seller: bestSeller,
      price_toman: r.variety.price_toman,
      final_price_toman: r.variety.final_price_toman,
      discount_percent: r.variety.discount_percent,
      source: r.source,
      ...(isParty(r.source) ? { preorder_allowed: false } : {}),
      ...(r.variety.additionals?.length ? { has_additionals: true } : {}),
      components: fs_.components,
      ...(fs_.penalties.length ? { penalties: fs_.penalties } : {}),
      reasons,
    });
  }
  scored.sort((a, b) => b.score - a.score);
  const perVendor = new Map();
  const maxPer = opts.max_per_vendor ?? (singleVendor ? 50 : 2);
  const diverse = scored.filter((r) => {
    const n = perVendor.get(r.vendor.slug) ?? 0;
    perVendor.set(r.vendor.slug, n + 1);
    return n < maxPer;
  });
  const noVendorFacts = [...new Set(diverse.slice(0, opts.limit ?? 10).map((r) => r.vendor.slug))].filter((slug) => !stats.get(slug)?.rates && stats.get(slug)?.comment_count === undefined);
  return {
    formula: "score = 100 × (wq·quality + wp·popularity + wt·taste + wv·value) − penalties",
    weights_used: finalScore({ quality: 0, popularity: 0, value: 0, isOpen: true, overBudget: false, taste: taste(profile, { title: "" }) }, weights).weights_used,
    personalized: hasTasteSignal(profile),
    ...(hasTasteSignal(profile) ? {} : { note: "No taste profile yet: taste is ignored. Learn it with the zoodex-taste-profile skill." }),
    median_price_toman: med ? Math.round(med) : undefined,
    candidates_scored: scored.length,
    ...(skippedClosed ? { skipped_temporarily_closed: skippedClosed } : {}),
    ...(noVendorFacts.length ? { missing_vendor_facts: noVendorFacts, hint: "Call zoodex_vendor_details and zoodex_vendor_reviews (limit 1) for these vendors, add them to the calls file and run again for fair ratings." } : {}),
    results: diverse.slice(0, opts.limit ?? 10),
  };
}

// ---------------------------------------------------------------- CLI

export function tasteFile(user, dir = path.join(os.homedir(), ".zoodex", "taste")) {
  return path.join(dir, `${String(user).replace(/[^\w.+-]/g, "_")}.json`);
}

export function loadProfile(file) {
  try {
    return { ...emptyProfile(), ...JSON.parse(fs.readFileSync(file, "utf8")) };
  } catch {
    return emptyProfile();
  }
}

function parseArgv(argv) {
  const flags = {};
  const files = [];
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (!a.startsWith("--")) files.push(a);
    else if (["--only-open", "--need-delivery", "--keep-disliked"].includes(a)) flags[a.slice(2)] = true;
    else flags[a.slice(2)] = argv[++i];
  }
  return { flags, files };
}

function main() {
  const { flags, files } = parseArgv(process.argv.slice(2));
  const calls = files.length ? files.flatMap((f) => parseCalls(fs.readFileSync(f, "utf8"))) : parseCalls(fs.readFileSync(0, "utf8"));
  const profileFile = flags.profile ?? (flags.user ? tasteFile(flags.user) : undefined);
  const profile = profileFile ? loadProfile(profileFile) : emptyProfile();
  const weights = flags.weights ? Object.fromEntries(flags.weights.split(",").map((kv) => kv.split("=")).map(([k, v]) => [k.trim(), Number(v)])) : undefined;
  const out = scoreFoods(calls, profile, {
    budget_toman: flags.budget ? Number(flags.budget) : undefined,
    only_open: flags["only-open"],
    need_delivery: flags["need-delivery"],
    keep_disliked: flags["keep-disliked"],
    max_per_vendor: flags["max-per-vendor"] ? Number(flags["max-per-vendor"]) : undefined,
    limit: flags.limit ? Number(flags.limit) : 10,
    weights,
  });
  process.stdout.write(JSON.stringify({ profile: profileFile ?? null, ...out }, null, 2) + "\n");
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) main();
