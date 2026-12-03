#!/usr/bin/env node
// Usage: node grocery.mjs <command> [options] CALLS ...
//   compare CALLS [--item TEXT] [--sort unit_price|price|discount] [--limit 15] [--include-closed]
//       one item across stores, from zoodex_search (kind=supermarket, scope=products), ranked by price per kg/litre
//   stores CALLS [--lat N --lng N]
//       supermarkets by distance, from zoodex_market_list_stores + zoodex_vendor_details (level=full for the
//       store location, brief for minimum order) + zoodex_list_addresses (default address) or zoodex_check_location
//   options CALLS --item TEXT [--exclude a,b] [--brand B] [--max 6]
//       brands and sizes for one shopping-list item, from zoodex_search (kind=supermarket, scope=products)
//   plan [CALLS] --items '[{"option_id":"m:768707","quantity":2},{"title":"نان تست","quantity":1}]'
//        [--max-stores 1] [--stores-to-check 8] [--prefer SLUG]
//       the nearest store that has everything (or the fewest stores); CALLS may add zoodex_market_browse results
//       (vendor_slug + query) for stores the output lists under to_check
// CALLS: saved tool calls, one {"tool", "args", "result"} per line or a JSON array (files or stdin).
// State (store locations, the options shown, the last store list) is kept in ~/.zoodex/grocery/ (--dir overrides).
// The delivery point is never saved there: pass zoodex_list_addresses (or --lat/--lng) to each stores run.

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { normalizeText, parseCalls, tokens } from "../../zoodex-food-scoring/scripts/score.mjs";

const STORE_COORDS_MAX_AGE_DAYS = 7;

// ---------------------------------------------------------------- pure helpers

/** Pack size from a title ("شیر 1 لیتری", "ماست 750 گرم", "200mlپگاه") in kg or litres. */
export function parseSize(title) {
  const t = String(title ?? "")
    .replace(/[۰-۹]/g, (d) => String("۰۱۲۳۴۵۶۷۸۹".indexOf(d)))
    .replace(/[٠-٩]/g, (d) => String("٠١٢٣٤٥٦٧٨٩".indexOf(d)))
    .replace(/[يى]/g, "ی")
    .replace(/ك/g, "ک")
    .replace(/٫/g, ".")
    .toLowerCase();
  const num = String.raw`(\d+(?:[.,/]\d+)?)`;
  const units = [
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
    const n = Number(m[1].replace(/[/,]/, ".")); // in Persian "1/5" and "1,5" mean 1.5
    if (Number.isFinite(n) && n > 0) return { amount: Math.round(n * factor * 10000) / 10000, unit, text: m[0].trim() };
  }
  return undefined;
}

export function unitPrice(finalPriceToman, size) {
  if (!size || !finalPriceToman || size.amount <= 0) return undefined;
  return { toman: Math.round(finalPriceToman / size.amount), per: size.unit === "kg" ? "kg" : "litre" };
}

/** Common Iranian grocery brands, matched in titles (best effort). */
const BRANDS = [
  "دامداران", "کاله", "میهن", "پگاه", "هراز", "رامک", "روزانه", "مانی ماس", "هامون", "پاک", "دومینو", "عالیس", "سن ایچ", "مهرام",
  "چی توز", "مزمز", "تردیلا", "لینا", "گلستان", "طبیعت", "برتر", "بهروز", "لادن", "اویلا", "فامیلا", "غنچه پرور", "شیرین عسل",
  "آیدین", "نستله", "سحر", "تبرک", "الیت", "مینو", "زر ماکارون", "تک ماکارون", "مانا", "کامبیز", "دلپذیر", "یک و یک", "سمیرا",
  "اشی مشی", "گلها", "شاهسوند", "چین چین", "کوپل", "پرسیل", "داریا", "اکتیو", "گلرنگ", "صحت", "تاژ", "اکسیر", "نوشین", "فرخنده",
  "پاکسان", "سافتلن", "تافته", "زرین", "پمینا", "ریف", "دنت", "آریا", "بیک", "مهرگان", "هانی", "سانی", "رویال", "ارس",
  "شیر رضا", "مارال", "پاکبان", "ساینا", "سپید", "بیژن", "هایلی", "کوکا کولا", "پپسی", "زمزم", "دماوند", "اکوادور", "ماهیدس",
  "شیلتون", "طلایی", "مکنزی", "فرمند", "بهنوش", "ساندیس", "تکدانه", "دشت", "خوشبخت", "لیقوان", "خیرالله شاهی", "پیتک", "گلبرگ",
  "ستاره", "کامچین", "رب ناب", "مهسان", "شاهد", "ماجان", "سیمرغ", "سی مرغ", "تلاونگ", "فونیکس", "سه نان", "گندم زار", "آلیما",
  "پرسیس", "سمن", "بهار", "شادلی", "کوشا", "نیک", "پیام", "وطن", "صباح", "مهرسان", "بیتا", "روژین", "هومان", "آیسا", "بهپاک",
  "لادن طلایی", "غزال", "فرامرز", "شیررضا", "پاکسا", "جوانه", "کندو", "ارگانیک", "ساحل", "دلوسه", "ایلیکا",
].map(normalizeText);

export function guessBrand(title) {
  const t = ` ${normalizeText(title)} `;
  const hit = BRANDS.filter((b) => b && t.includes(` ${b} `)).sort((a, b) => b.length - a.length)[0];
  if (hit) return hit;
  const dash = String(title).split(/\s[-–]\s/); // "... - دامداران"
  if (dash.length > 1) {
    const tail = normalizeText(dash[dash.length - 1]);
    if (tail && tail.split(" ").length <= 3 && !/\d/.test(tail)) return tail;
  }
  return undefined;
}

/** MasterItem id from the image path: the same packaged product shares it across stores. */
export function masterId(p) {
  for (const src of [p?.image, ...(p?.images ?? []).map((i) => i?.path)]) {
    const m = /MasterItem\/(\d+)/.exec(String(src ?? ""));
    if (m) return m[1];
  }
  return undefined;
}

const identity = (p) => (masterId(p) ? `m:${masterId(p)}` : `t:${normalizeText(p?.title)}`);

/** 2 = title starts with the item, 1 = item right after a brand, 0.5 = all words elsewhere, 0 = no match. */
export function relevance(title, item) {
  const tt = normalizeText(title).split(" ");
  const it = tokens(item);
  if (!it.length || !it.every((w) => tt.includes(w))) return 0;
  const first = tt.indexOf(it[0]);
  if (first === 0) return 2;
  if (first > 0 && first <= 2 && guessBrand(tt.slice(0, first).join(" "))) return 1;
  return 0.5;
}

export function haversineKm(a, b) {
  const r = (x) => (x * Math.PI) / 180;
  const h = Math.sin(r(b.lat - a.lat) / 2) ** 2 + Math.cos(r(a.lat)) * Math.cos(r(b.lat)) * Math.sin(r(b.lng - a.lng) / 2) ** 2;
  return Math.round(2 * 6371 * Math.asin(Math.sqrt(h)) * 100) / 100;
}

/** The first buyable variety of a product view. */
const offerOf = (p) => {
  const v = (p.varieties ?? []).find((x) => x.can_buy !== false) ?? null;
  return v && { variety_id: v.variety_id, final_price_toman: v.final_price_toman, price_toman: v.price_toman, discount_percent: v.discount_percent || 0, in_stock: v.in_stock, can_buy: v.can_buy !== false };
};

const productsOf = (result) => result?.results ?? result?.products ?? [];
const num = (x) => (x === undefined || x === null || x === "" ? NaN : Number(x));

// ---------------------------------------------------------------- commands

/** One item across stores, cheapest per kg/litre first. */
export function compare(calls, { item, sort = "unit_price", limit = 15, includeClosed = false } = {}) {
  const facts = storeFacts(calls);
  const offers = [];
  for (const { tool, args, result } of calls) {
    if (tool !== "zoodex_search" && tool !== "zoodex_market_browse") continue;
    if (item && normalizeText(args.query) !== normalizeText(item)) continue;
    for (const p of productsOf(result)) {
      const o = offerOf(p);
      if (!o || !p.vendor?.slug) continue;
      const size = p.size ?? parseSize(p.title);
      offers.push({ title: p.title, ...o, store: { slug: p.vendor.slug, title: p.vendor.title, status: p.vendor.status, ...(facts.get(p.vendor.slug) ?? {}) }, size: size?.text, price_per_unit: unitPrice(o.final_price_toman, size), unit: p.unit, purchase_rules: p.purchase_rules });
    }
  }
  const key = (o) => (sort === "discount" ? -o.discount_percent : sort === "price" ? o.final_price_toman : (o.price_per_unit?.toman ?? 1e12 + o.final_price_toman));
  const seen = new Set();
  const ranked = offers.filter((o) => !seen.has(o.variety_id) && seen.add(o.variety_id)).sort((a, b) => key(a) - key(b));
  const closed = ranked.filter((o) => o.store.temporarily_closed);
  const shown = (includeClosed ? ranked : ranked.filter((o) => !o.store.temporarily_closed)).slice(0, limit);
  const unknown = [...new Set(shown.filter((o) => o.store.min_order_toman === undefined).map((o) => o.store.slug))];
  return {
    sort,
    compared: ranked.length,
    ...(closed.length && !includeClosed ? { skipped_closed_stores: closed.length } : {}),
    results: shown,
    ...(unknown.length ? { missing_store_facts: unknown, hint: "zoodex_vendor_details (brief) for these stores gives the minimum order and closed status; add it and run again." } : {}),
    note: "Pack sizes differ: compare price_per_unit. Each store has its own minimum order and delivery fee.",
  };
}

/** Minimum order, closed status and location per store, from zoodex_vendor_details calls. */
function storeFacts(calls) {
  const facts = new Map();
  for (const { tool, args, result } of calls) {
    if (tool !== "zoodex_vendor_details" || !args.vendor_slug || !result?.vendor) continue;
    const v = result.vendor;
    const f = facts.get(args.vendor_slug) ?? {};
    if (v.minimum_price_order_toman !== undefined) f.min_order_toman = v.minimum_price_order_toman;
    if (v.close_store_reason) f.temporarily_closed = v.close_store_reason;
    if (v.is_pre_order_required) f.pre_order_required = true;
    const lat = num(v.address?.latitude ?? v.latitude);
    const lng = num(v.address?.longitude ?? v.longitude);
    if (Number.isFinite(lat) && Number.isFinite(lng) && lat && lng) f.location = { lat, lng };
    facts.set(args.vendor_slug, f);
  }
  return facts;
}

/** The delivery point: explicit, a checked location, or the default saved address. */
function homeOf(calls, flags = {}) {
  if (flags.lat && flags.lng) return { lat: Number(flags.lat), lng: Number(flags.lng) };
  for (const { tool, args, result } of [...calls].reverse()) {
    if (tool === "zoodex_check_location" && args.latitude) return { lat: Number(args.latitude), lng: Number(args.longitude) };
    if (tool === "zoodex_list_addresses") {
      const list = result?.addresses ?? [];
      const a = list.find((x) => x.address_id === result.default_address_id) ?? list[0];
      if (a?.latitude) return { lat: Number(a.latitude), lng: Number(a.longitude), address_id: a.address_id, title: a.title };
    }
  }
  return undefined;
}

export function stores(calls, state, flags = {}) {
  const home = homeOf(calls, flags);
  const facts = storeFacts(calls);
  const listed = new Map(state.stores?.map((s) => [s.slug, s]) ?? []);
  for (const { tool, result } of calls) if (tool === "zoodex_market_list_stores") for (const s of result?.stores ?? []) listed.set(s.slug, { slug: s.slug, title: s.title, status: s.status, rate: s.rate, avg_delivery_minutes: s.avg_delivery_minutes });
  const coords = state.coords ?? {};
  for (const [slug, f] of facts) if (f.location) coords[slug] = { ...f.location, at: new Date().toISOString() };
  const fresh = (c) => c && Date.now() - new Date(c.at).getTime() < STORE_COORDS_MAX_AGE_DAYS * 86_400_000;
  const out = [...listed.values()].map((s) => {
    const f = facts.get(s.slug) ?? {};
    const c = coords[s.slug];
    return { ...s, ...(home && c ? { distance_km: haversineKm(home, c) } : {}), ...pickDefined(f, ["min_order_toman", "temporarily_closed", "pre_order_required"]) };
  });
  out.sort((a, b) => (a.distance_km ?? 1e9) - (b.distance_km ?? 1e9));
  state.coords = coords;
  state.stores = out;
  const needCoords = out.filter((s) => !fresh(coords[s.slug])).map((s) => s.slug);
  const needFacts = out.slice(0, 10).filter((s) => s.distance_km !== undefined && s.min_order_toman === undefined).map((s) => s.slug);
  return {
    home: home ?? null,
    ...(home ? {} : { hint: "No delivery point: add zoodex_list_addresses (or zoodex_check_location, or --lat/--lng)." }),
    stores: out.filter((s) => !s.temporarily_closed && s.status !== "CLOSE"),
    ...(needCoords.length ? { need_location: needCoords, hint_location: "Call zoodex_vendor_details with level=full for these stores (the address has the coordinates), then run again." } : {}),
    ...(needFacts.length ? { need_min_order: needFacts, hint_min_order: "zoodex_vendor_details (brief) gives the minimum order and closed status for these nearest stores." } : {}),
  };
}

const pickDefined = (o, keys) => Object.fromEntries(keys.filter((k) => o[k] !== undefined).map((k) => [k, o[k]]));

export function options(calls, state, { item, exclude = [], brand, max = 6 }) {
  const searches = calls.filter((c) => c.tool === "zoodex_search");
  const mine = searches.filter((c) => normalizeText(c.args.query) === normalizeText(item));
  const rows = (mine.length ? mine : searches).flatMap((c) => productsOf(c.result));
  const ex = exclude.map(normalizeText).filter(Boolean);
  const wantBrand = brand ? normalizeText(brand) : undefined;
  const dist = new Map((state.stores ?? []).filter((s) => s.distance_km !== undefined && !s.temporarily_closed).map((s) => [s.slug, s.distance_km]));
  const groups = new Map();
  for (const p of rows) {
    const rel = relevance(p.title, item);
    const nt = ` ${normalizeText(p.title)} `;
    if (!rel || ex.some((w) => nt.includes(` ${w}`))) continue;
    const b = guessBrand(p.title);
    if (wantBrand && b !== wantBrand && !nt.includes(` ${wantBrand} `)) continue;
    const o = offerOf(p) ?? { ...(p.varieties?.[0] ?? {}), can_buy: false };
    if (!p.vendor?.slug || o.variety_id === undefined) continue;
    const id = identity(p);
    const count = /(\d+)\s*(عددی|عدد|تایی|تکه)/.exec(normalizeText(p.title).replace(/[۰-۹]/g, (d) => String("۰۱۲۳۴۵۶۷۸۹".indexOf(d))));
    const size = p.size ?? parseSize(p.title);
    const g = groups.get(id) ?? { id, rel, title: p.title, brand: b, size: size?.text ?? (count ? `${count[1]} ${count[2]}` : undefined), sizeObj: size, master: masterId(p), offers: {} };
    g.rel = Math.max(g.rel, rel);
    g.brand ??= b;
    g.size ??= size?.text;
    g.sizeObj ??= size;
    g.offers[p.vendor.slug] = { store_title: p.vendor.title, title: p.title, variety_id: o.variety_id, final_price_toman: o.final_price_toman, discount_percent: o.discount_percent, in_stock: o.in_stock, can_buy: o.can_buy, unit: p.unit, purchase_rules: p.purchase_rules };
    groups.set(id, g);
  }
  state.options ??= {};
  const list = [...groups.values()].map((g) => {
    state.options[g.id] = { title: g.title, master: g.master, offers: g.offers };
    const buyable = Object.entries(g.offers).filter(([, o]) => o.can_buy);
    const prices = buyable.map(([, o]) => o.final_price_toman).filter((x) => x > 0);
    const near = buyable.filter(([s]) => dist.has(s)).sort(([a], [b]) => dist.get(a) - dist.get(b))[0];
    const cheapest = prices.length ? Math.min(...prices) : undefined;
    const anyOffer = Object.values(g.offers)[0];
    return {
      option_id: g.id,
      title: g.title,
      brand: g.brand ?? null,
      size: g.size ?? null,
      price_toman: prices.length ? { min: cheapest, max: Math.max(...prices) } : null,
      ...(cheapest && g.sizeObj ? { price_per_unit: unitPrice(cheapest, g.sizeObj) } : {}),
      best_discount_percent: Math.max(0, ...buyable.map(([, o]) => o.discount_percent || 0)) || undefined,
      stores_in_stock: buyable.length,
      nearest_store: near ? { slug: near[0], title: near[1].store_title, distance_km: dist.get(near[0]), price_toman: near[1].final_price_toman, in_stock: near[1].in_stock } : null,
      ...(anyOffer?.unit ? { unit: anyOffer.unit } : {}),
      ...(anyOffer?.purchase_rules ? { purchase_rules: anyOffer.purchase_rules } : {}),
      _rel: g.rel,
    };
  });
  list.sort((a, b) => b._rel - a._rel || b.stores_in_stock - a.stores_in_stock || (a.price_toman?.min ?? 9e15) - (b.price_toman?.min ?? 9e15));
  const shown = list.filter((o) => o.stores_in_stock > 0).slice(0, max).map(({ _rel, ...o }) => o);
  return {
    item,
    options_found: list.length,
    brands: [...new Set(shown.map((o) => o.brand).filter(Boolean))],
    options: shown,
    ...(dist.size ? {} : { hint_distance: "No store distances yet: run the stores command first to get nearest_store." }),
    ...(shown.length ? {} : { hint: "Nothing matched. Search a shorter or more common name (e.g. 'شیر'), or check the spelling." }),
  };
}

/** Does a product from a store search match a wanted item? Chosen options must be the same product. */
function sameProduct(p, w) {
  if (w.option) return (w.option.master && masterId(p) === w.option.master) || normalizeText(p.title) === normalizeText(w.option.title);
  const have = new Set(normalizeText(p.title).split(" "));
  const want = tokens(w.title);
  return want.length > 0 && want.every((t) => have.has(t));
}

export function plan(calls, state, { items, maxStores = 1, storesToCheck = 8, prefer }) {
  const wanted = items.map((it, idx) => {
    const option = it.option_id ? state.options?.[it.option_id] : undefined;
    const title = option?.title ?? it.title ?? (it.option_id?.startsWith("t:") ? it.option_id.slice(2) : undefined);
    if (!title) throw new Error(`Item ${idx + 1}: unknown option_id ${it.option_id}. Run the options command for it first, or pass a title.`);
    return { idx, title, option, quantity: Number(it.quantity) || 1 };
  });
  let candidates = (state.stores ?? []).filter((s) => !s.temporarily_closed && s.status !== "CLOSE" && s.distance_km !== undefined);
  if (!candidates.length) throw new Error("No stores with a distance yet: run the stores command first.");
  if (prefer) candidates.sort((a, b) => (a.slug === prefer ? -1 : b.slug === prefer ? 1 : 0));
  candidates = candidates.slice(0, storesToCheck);

  const browse = calls.filter((c) => c.tool === "zoodex_market_browse" && c.args.vendor_slug);
  /** found offer, null = checked and not there, undefined = not checked yet */
  const lookup = (store, w) => {
    const known = w.option?.offers?.[store.slug];
    if (known?.can_buy && (known.in_stock === undefined || known.in_stock >= w.quantity)) return { ...known };
    const searched = browse.filter((c) => c.args.vendor_slug === store.slug && c.args.query && tokens(c.args.query).every((t) => tokens(w.title).includes(t)));
    let best = null;
    for (const p of searched.flatMap((c) => c.result?.products ?? [])) {
      const o = offerOf(p);
      if (!o || !sameProduct(p, w) || (o.in_stock !== undefined && o.in_stock < w.quantity)) continue;
      if (!best || o.final_price_toman < best.final_price_toman) best = { ...o, title: p.title };
    }
    if (best) return best;
    if (searched.length || known) return null; // searched this store and it isn't there, or it is out of stock
    return undefined;
  };
  const avail = new Map(candidates.map((s) => [s.slug, new Map(wanted.map((w) => [w.idx, lookup(s, w)]))]));
  const has = (s, i) => !!avail.get(s.slug).get(i);
  const unknown = (s, i) => avail.get(s.slug).get(i) === undefined;
  const queryFor = (w) => (w.option ? tokens(w.title).slice(0, 4).join(" ") : w.title).slice(0, 60);

  const full = candidates.find((s) => wanted.every((w) => has(s, w.idx)));
  const nearer = full ? candidates.slice(0, candidates.indexOf(full)) : candidates;
  // Only stores nearer than the best full store can still beat it: check those first.
  const toCheck = nearer.flatMap((s) => wanted.filter((w) => unknown(s, w.idx)).map((w) => ({ vendor_slug: s.slug, store: s.title, distance_km: s.distance_km, query: queryFor(w) })));

  const chosen = [];
  const remaining = new Set(wanted.map((w) => w.idx));
  if (full) {
    chosen.push({ store: full, items: [...remaining] });
    remaining.clear();
  } else {
    while (remaining.size && chosen.length < maxStores) {
      let best;
      for (const s of candidates) {
        if (chosen.some((c) => c.store.slug === s.slug)) continue;
        const covers = [...remaining].filter((i) => has(s, i));
        if (covers.length && (!best || covers.length > best.items.length)) best = { store: s, items: covers };
      }
      if (!best) break;
      chosen.push(best);
      best.items.forEach((i) => remaining.delete(i));
    }
  }

  const planOut = chosen.map(({ store, items: idxs }) => {
    const lines = idxs.map((i) => {
      const w = wanted[i];
      const f = avail.get(store.slug).get(i);
      return { item: w.title, product: f.title, variety_id: f.variety_id, quantity: w.quantity, unit_price_toman: f.final_price_toman, line_total_toman: f.final_price_toman * w.quantity, in_stock: f.in_stock, ...(f.purchase_rules ? { purchase_rules: f.purchase_rules } : {}) };
    });
    const subtotal = lines.reduce((s, l) => s + l.line_total_toman, 0);
    return { store: pickDefined(store, ["slug", "title", "distance_km", "min_order_toman", "avg_delivery_minutes", "pre_order_required"]), items: lines, subtotal_toman: subtotal, meets_minimum_order: store.min_order_toman ? subtotal >= store.min_order_toman : null };
  });
  const notFound = [...remaining].map((i) => ({ item: wanted[i].title, quantity: wanted[i].quantity, available_at: candidates.filter((s) => has(s, i)).slice(0, 3).map((s) => ({ store: s.title, slug: s.slug, distance_km: s.distance_km })) }));
  const complete = !toCheck.length;
  return {
    status: complete ? (notFound.length ? "partial" : "ok") : "need_more_data",
    summary: !complete
      ? `Check ${toCheck.length} item(s) in stores nearer than the current best: call zoodex_market_browse with each to_check vendor_slug + query, add the results and run plan again.`
      : !notFound.length && planOut.length === 1
        ? `Everything is at ${planOut[0].store.title} (${planOut[0].store.distance_km} km), the nearest store that has all ${wanted.length} items.`
        : notFound.length
          ? `No plan covers everything with ${maxStores} store(s): ${notFound.map((m) => (m.available_at.length ? `"${m.item}" is at ${m.available_at[0].store} (${m.available_at[0].distance_km} km)` : `"${m.item}" wasn't found nearby`)).join("; ")}.`
          : `Split across ${planOut.length} stores (no single nearby store had everything).`,
    ...(toCheck.length ? { to_check: toCheck.slice(0, 12) } : {}),
    plan: planOut,
    ...(notFound.length ? { not_found: notFound } : {}),
    total_toman: planOut.reduce((s, p) => s + p.subtotal_toman, 0),
    warnings: planOut.filter((p) => p.meets_minimum_order === false).map((p) => `${p.store.title}: subtotal ${p.subtotal_toman} is below its minimum order ${p.store.min_order_toman} toman.`),
    cart_lines: planOut.flatMap((p) => p.items.map((l) => ({ variety_id: l.variety_id, quantity: l.quantity }))),
  };
}

// ---------------------------------------------------------------- CLI

function main() {
  const [cmd, ...rest] = process.argv.slice(2);
  const flags = {};
  const files = [];
  for (let i = 0; i < rest.length; i++) {
    if (!rest[i].startsWith("--")) files.push(rest[i]);
    else if (rest[i] === "--include-closed") flags["include-closed"] = true;
    else flags[rest[i].slice(2)] = rest[++i];
  }
  const dir = flags.dir ?? path.join(os.homedir(), ".zoodex", "grocery");
  const stateFile = path.join(dir, "state.json");
  let state = {};
  try {
    state = JSON.parse(fs.readFileSync(stateFile, "utf8"));
  } catch {
    /* first run */
  }
  const calls = files.length ? files.flatMap((f) => parseCalls(fs.readFileSync(f, "utf8"))) : cmd === "plan" || process.stdin.isTTY ? [] : parseCalls(fs.readFileSync(0, "utf8"));
  const list = (v) => (v ? String(v).split(/[,،]/).map((s) => s.trim()).filter(Boolean) : []);
  let out;
  if (cmd === "compare") out = compare(calls, { item: flags.item, sort: flags.sort, limit: flags.limit ? Number(flags.limit) : undefined, includeClosed: flags["include-closed"] });
  else if (cmd === "stores") out = stores(calls, state, flags);
  else if (cmd === "options" && flags.item) out = options(calls, state, { item: flags.item, exclude: list(flags.exclude), brand: flags.brand, max: flags.max ? Number(flags.max) : undefined });
  else if (cmd === "plan" && flags.items) out = plan(calls, state, { items: JSON.parse(flags.items), maxStores: Number(flags["max-stores"] ?? 1), storesToCheck: Number(flags["stores-to-check"] ?? 8), prefer: flags.prefer });
  else {
    process.stderr.write("Usage: node grocery.mjs compare|stores|options|plan ... (see the top of this file)\n");
    process.exit(2);
  }
  if (cmd !== "compare") {
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    fs.writeFileSync(stateFile, JSON.stringify(state), { mode: 0o600 });
  }
  process.stdout.write(JSON.stringify(out, null, 2) + "\n");
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) main();
