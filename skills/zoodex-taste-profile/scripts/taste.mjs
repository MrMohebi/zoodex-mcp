#!/usr/bin/env node
// Usage: node taste.mjs <command> --user ID [options]
//   show                         print the profile summary (and whether the learned part is stale)
//   learn CALLS ... [--keep-input] rebuild the learned part from saved zoodex_orders (status history),
//                                zoodex_order_details and zoodex_favorites calls; keeps explicit preferences.
//                                The profile keeps only dish/vendor names, counts, dates and prices; the CALLS
//                                files (raw order details: addresses, phone numbers) are deleted afterwards
//                                unless --keep-input is given.
//   prefs [--add-likes a,b] [--remove-likes a] [--add-dislikes ...] [--remove-dislikes ...]
//         [--add-allergies ...] [--remove-allergies ...] [--add-avoid-vendors slug] [--remove-avoid-vendors slug]
//         [--budget TOMAN (0 clears)] [--notes TEXT] [--weights quality=0.3,value=0.3]
//   reset                        delete this user's profile
//   path                         print the profile file path
// ID is the mobile number (or user id) from zoodex_profile. Profiles live in ~/.zoodex/taste/<ID>.json
// (--dir overrides the folder). CALLS: one {"tool", "args", "result"} per line, or a JSON array.

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { emptyProfile, hasTasteSignal, loadProfile, median, NON_MEAL_VENDOR_TYPES, normalizeText, normalizeWeights, parseCalls, tasteFile } from "../../zoodex-food-scoring/scripts/score.mjs";

export const TASTE_HALF_LIFE_DAYS = 120; // an order's influence halves every 120 days
export const TASTE_MAX_AGE_DAYS = 14; // relearn the history part after this many days

export const recencyWeight = (ageDays, halfLife = TASTE_HALF_LIFE_DAYS) => Math.pow(0.5, Math.max(0, ageDays) / halfLife);

/** Approximate day number of a Jalali date "1405/09/05 18:02" (only differences matter). */
export function jalaliDayNumber(s) {
  const m = /^(\d{4})\/(\d{1,2})\/(\d{1,2})/.exec(String(s ?? "").trim());
  if (!m) return undefined;
  const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])];
  return Math.floor(y * 365.2422) + (mo <= 7 ? (mo - 1) * 31 : 186 + (mo - 7) * 30) + d;
}

/** Today's Jalali date "YYYY/MM/DD" in Tehran. */
export function todayJalali(now = new Date()) {
  const parts = new Intl.DateTimeFormat("en-u-ca-persian-nu-latn", { year: "numeric", month: "2-digit", day: "2-digit", timeZone: "Asia/Tehran" }).formatToParts(now);
  const get = (t) => parts.find((p) => p.type === t)?.value ?? "";
  return `${get("year").replace(/\D/g, "")}/${get("month")}/${get("day")}`;
}

export function ageInDays(jalali, today = todayJalali()) {
  const a = jalaliDayNumber(jalali);
  const b = jalaliDayNumber(today);
  return a === undefined || b === undefined ? 365 : Math.max(0, b - a);
}

const toman = (o, key) => (o?.[`${key}_toman`] != null ? Number(o[`${key}_toman`]) : o?.[key] != null ? Number(o[key]) / 10 : 0);
const cancelled = (o) => o?.status_type === 0 || /لغو|cancel/i.test(o?.status_text ?? "");

/** Rebuild the learned part of `keep` from saved order and favorites calls. */
export function learn(calls, keep = emptyProfile(), { today = todayJalali(), maxOrders = 50 } = {}) {
  const summaries = [];
  const details = new Map();
  const fav = { vendors: undefined, products: undefined };
  for (const { tool, args, result } of calls) {
    if (!result || typeof result !== "object") continue;
    if (tool === "zoodex_orders" && (args.status ?? result.status) === "history") summaries.push(...(result.orders ?? []));
    else if (tool === "zoodex_order_details") details.set(Number(args.order_id ?? result.order?.order?.order_id), result.order ?? result);
    else if (tool === "zoodex_favorites") fav[(args.kind ?? result.kind) === "products" ? "products" : "vendors"] = result.items ?? [];
  }
  const p = { ...emptyProfile(), ...pick(keep, ["likes", "dislikes", "allergies", "avoid_vendors", "budget_toman", "notes", "weights"]) };
  const seen = new Set();
  const orders = summaries.filter((o) => o?.order?.order_id && !cancelled(o.order) && !seen.has(o.order.order_id) && seen.add(o.order.order_id)).slice(0, maxOrders);
  const prices = [];
  let skippedGrocery = 0;
  for (const o of orders) {
    const d = details.get(Number(o.order.order_id));
    const date = d?.order?.created_at ?? o.order.date ?? today;
    const w = recencyWeight(ageInDays(date, today));
    for (const v of d?.vendors ?? o.vendors ?? []) {
      const type = v.vendor?.vendor_type?.slug ?? v.vendor?.vendor_type;
      if (NON_MEAL_VENDOR_TYPES.has(type)) {
        skippedGrocery++;
        continue;
      }
      const slug = v.vendor?.slug;
      if (slug) bump(p.vendors, slug, { title: v.vendor.title }, w, date);
      if (typeof type === "string") bump(p.vendor_types, type, { title: v.vendor?.vendor_type?.title }, w);
      for (const it of v.products ?? []) {
        const key = normalizeText(it.title);
        if (!key) continue;
        // Items sold by weight report grams in `count`: treat anything implausible as one purchase.
        const raw = Number(it.count) || 1;
        const qty = raw >= 1 && raw <= 20 ? Math.round(raw) : 1;
        const unit = Math.round((toman(it, "price_off") || toman(it, "price")) / (raw <= 20 ? Math.max(1, raw) : 1));
        if (unit > 0) prices.push(unit);
        const cur = p.dishes[key] ?? { title: it.title, weight: 0, count: 0, last: date, vendor: slug };
        if (unit > 0) cur.avg_price_toman = Math.round(((cur.avg_price_toman ?? unit) * cur.count + unit * qty) / (cur.count + qty));
        cur.weight += w * qty;
        cur.count += qty;
        cur.last = cur.last > date ? cur.last : date;
        p.dishes[key] = cur;
      }
    }
  }
  p.orders_scanned = orders.length;
  p.grocery_orders_skipped = skippedGrocery;
  p.typical_item_price_toman = median(prices);
  p.favorite_vendors = (fav.vendors ?? keep.favorite_vendors ?? []).map((v) => v.slug ?? v).filter((x) => typeof x === "string");
  p.favorite_products = (fav.products ?? keep.favorite_products ?? []).map((x) => String(x.product_id ?? x)).filter((x) => x && x !== "undefined");
  p.built_at = new Date().toISOString();
  return p;
}

function bump(rec, key, init, w, date) {
  const cur = rec[key] ?? { ...init, weight: 0, count: 0, ...(date ? { last: date } : {}) };
  cur.weight += w;
  cur.count += 1;
  if (date) cur.last = cur.last > date ? cur.last : date;
  rec[key] = cur;
}

const pick = (o, keys) => Object.fromEntries(keys.filter((k) => o?.[k] !== undefined).map((k) => [k, o[k]]));

export const isStale = (p, now = Date.now()) => !p.built_at || now - new Date(p.built_at).getTime() > TASTE_MAX_AGE_DAYS * 86_400_000;

export function summarize(p, file) {
  const top = (rec, n) => Object.values(rec).sort((a, b) => b.weight - a.weight).slice(0, n);
  return {
    file,
    built_at: p.built_at ?? null,
    stale: isStale(p),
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
    allergies: p.allergies ?? [],
    avoid_vendors: p.avoid_vendors,
    budget_toman: p.budget_toman ?? null,
    notes: p.notes ?? null,
    weights: normalizeWeights(p.weights),
  };
}

/** Apply --add-X / --remove-X list edits and scalar settings. */
export function applyPrefs(p, flags) {
  const list = (v) => (v ? String(v).split(/[,،]/).map((s) => s.trim()).filter(Boolean) : []);
  for (const [field, name] of [["likes", "likes"], ["dislikes", "dislikes"], ["allergies", "allergies"], ["avoid_vendors", "avoid-vendors"]]) {
    const cur = new Set(p[field] ?? []);
    list(flags[`add-${name}`]).forEach((x) => cur.add(x));
    list(flags[`remove-${name}`]).forEach((x) => cur.delete(x));
    p[field] = [...cur];
  }
  if (flags.budget !== undefined) p.budget_toman = Number(flags.budget) > 0 ? Number(flags.budget) : undefined;
  if (flags.notes !== undefined) p.notes = flags.notes || undefined;
  if (flags.weights) p.weights = { ...(p.weights ?? {}), ...Object.fromEntries(flags.weights.split(",").map((kv) => kv.split("=")).map(([k, v]) => [k.trim(), Number(v)])) };
  return p;
}

function save(file, p) {
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  fs.writeFileSync(file, JSON.stringify(p, null, 2), { mode: 0o600 });
}

function main() {
  const [cmd, ...rest] = process.argv.slice(2);
  const flags = {};
  const files = [];
  for (let i = 0; i < rest.length; i++) {
    if (!rest[i].startsWith("--")) files.push(rest[i]);
    else if (rest[i] === "--keep-input") flags["keep-input"] = true;
    else flags[rest[i].slice(2)] = rest[++i];
  }
  if (!flags.user || !["show", "learn", "prefs", "reset", "path"].includes(cmd)) {
    process.stderr.write("Usage: node taste.mjs show|learn|prefs|reset|path --user ID [...] (see the top of this file)\n");
    process.exit(2);
  }
  const file = tasteFile(flags.user, flags.dir ?? path.join(os.homedir(), ".zoodex", "taste"));
  let p = loadProfile(file);
  if (cmd === "path") return void process.stdout.write(file + "\n");
  if (cmd === "reset") {
    fs.rmSync(file, { force: true });
    p = emptyProfile();
  } else if (cmd === "learn") {
    const calls = files.length ? files.flatMap((f) => parseCalls(fs.readFileSync(f, "utf8"))) : parseCalls(fs.readFileSync(0, "utf8"));
    p = learn(calls, p, { today: flags.today, maxOrders: flags["max-orders"] ? Number(flags["max-orders"]) : 50 });
    save(file, p);
    if (!("keep-input" in flags)) for (const f of files) fs.rmSync(f, { force: true });
  } else if (cmd === "prefs") {
    save(file, applyPrefs(p, flags));
  }
  process.stdout.write(JSON.stringify(summarize(p, file), null, 2) + "\n");
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) main();
