/**
 * Food scoring: pure functions, no I/O, so the formula is easy to test and audit.
 *
 *   score = 100 × (wq·Quality + wp·Popularity + wt·Taste + wv·Value) − penalties
 *
 * Every component is in [0, 1]; weights are normalized to sum to 1.
 * See docs/SCORING.md for the reasoning behind each part.
 */

export interface Weights {
  quality: number;
  popularity: number;
  taste: number;
  value: number;
}

export const DEFAULT_WEIGHTS: Weights = { quality: 0.35, popularity: 0.2, taste: 0.3, value: 0.15 };

/** Bayesian prior: a vendor "starts" with PRIOR_COUNT ratings of PRIOR_MEAN stars. */
export const PRIOR_MEAN = 3.8;
export const PRIOR_COUNT = 20;
/** Order-volume proxy at which popularity saturates at 1.0 (log scale). */
export const POPULARITY_REFERENCE = 1000;
/** Discounts above this are treated as equal (avoid rewarding inflated base prices). */
export const DISCOUNT_CAP = 60;
/** Half-life of an old order's influence on taste, in days. */
export const TASTE_HALF_LIFE_DAYS = 120;

export const clamp01 = (x: number) => (Number.isFinite(x) ? Math.min(1, Math.max(0, x)) : 0);

export function normalizeWeights(w: Partial<Weights> | undefined): Weights {
  const merged = { ...DEFAULT_WEIGHTS, ...(w ?? {}) };
  for (const k of Object.keys(merged) as (keyof Weights)[]) merged[k] = Math.max(0, Number(merged[k]) || 0);
  const sum = merged.quality + merged.popularity + merged.taste + merged.value;
  if (sum <= 0) return { ...DEFAULT_WEIGHTS };
  return { quality: merged.quality / sum, popularity: merged.popularity / sum, taste: merged.taste / sum, value: merged.value / sum };
}

// ---------------------------------------------------------------- quality

export interface RatingStats {
  /** Displayed average (0-5) as the API reports it. */
  rate?: number | null;
  /** Number of star ratings behind the average. */
  count?: number | null;
  /** Star distribution in percent, e.g. {"1": 12, ..., "5": 64}. */
  stars?: Record<string, number> | null;
}

/** Mean rating recomputed from the star distribution when available (the displayed "rate" can be rounded or stale). */
export function observedMean(r: RatingStats): number | undefined {
  if (r.stars) {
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

/** Bayesian average: shrinks ratings with few votes toward the prior mean. */
export function bayesianRating(r: RatingStats, priorMean = PRIOR_MEAN, priorCount = PRIOR_COUNT): { rating: number; count: number; observed?: number } {
  const observed = observedMean(r);
  const n = Math.max(0, Number(r.count) || 0);
  if (observed === undefined || n === 0) return { rating: priorMean, count: 0, observed };
  return { rating: (n * observed + priorCount * priorMean) / (n + priorCount), count: n, observed };
}

/** Quality in [0,1] from the Bayesian vendor rating, lightly blended with a dish rating when the dish has one. */
export function quality(vendor: RatingStats, dishRate?: number | null): { value: number; rating: number; count: number; observed?: number } {
  const b = bayesianRating(vendor);
  let rating = b.rating;
  const d = Number(dishRate);
  if (d > 0) rating = 0.75 * rating + 0.25 * d;
  return { value: clamp01((rating - 1) / 4), rating, count: b.count, observed: b.observed };
}

export function confidenceLabel(count: number): "high" | "medium" | "low" | "none" {
  if (count >= 100) return "high";
  if (count >= 20) return "medium";
  if (count > 0) return "low";
  return "none";
}

// ---------------------------------------------------------------- popularity

/** Share of Popularity that comes from the dish's own best-seller tag, when the menu is known. */
export const BEST_SELLER_SHARE = 0.4;

/**
 * Popularity in [0,1].
 * Vendor part: log-scaled review count (10 → 0.33, 100 → 0.67, 1000+ → 1), so big chains can't dominate linearly.
 * Dish part: the vendor menu's "پرفروش" (best seller) tag, the only per-dish sales signal the API exposes.
 * When the menu wasn't checked (bestSeller undefined) only the vendor part is used.
 */
export function popularity(orderProxy: number | null | undefined, bestSeller?: boolean, reference = POPULARITY_REFERENCE): number {
  const n = Math.max(0, Number(orderProxy) || 0);
  const vendorPart = clamp01(Math.log1p(n) / Math.log1p(reference));
  if (bestSeller === undefined) return vendorPart;
  return clamp01((1 - BEST_SELLER_SHARE) * vendorPart + BEST_SELLER_SHARE * (bestSeller ? 1 : 0));
}

// ---------------------------------------------------------------- value

export function median(xs: number[]): number | undefined {
  const s = xs.filter((x) => Number.isFinite(x) && x > 0).sort((a, b) => a - b);
  if (!s.length) return undefined;
  const mid = Math.floor(s.length / 2);
  return s.length % 2 ? s[mid] : (s[mid - 1] + s[mid]) / 2;
}

/** Share of Value that comes from the discount; the rest comes from the real price vs. comparable items. */
export const VALUE_DISCOUNT_SHARE = 0.35;

/**
 * Value in [0,1] = 0.35 × discount (capped at 60%) + 0.65 × price vs. the median of comparable items.
 * The real final price weighs more than the advertised discount, so "70% off" an inflated price
 * can't beat a fairly priced item.
 */
export function value(discountPercent: number, finalPrice: number, medianPrice: number | undefined): { value: number; discount: number; price: number } {
  const discount = clamp01(Math.min(Math.max(0, discountPercent), DISCOUNT_CAP) / DISCOUNT_CAP);
  const price = medianPrice && finalPrice > 0 ? clamp01(0.5 + (0.5 * (medianPrice - finalPrice)) / medianPrice) : 0.5;
  return { value: VALUE_DISCOUNT_SHARE * discount + (1 - VALUE_DISCOUNT_SHARE) * price, discount, price };
}

// ---------------------------------------------------------------- taste

const STOPWORDS = new Set(["با", "و", "به", "از", "در", "یک", "عدد", "گرم", "پرس", "نفره", "ویژه", "مخصوص", "سایز", "کوچک", "بزرگ", "متوسط", "جدید", "اضافه"]);

/** Normalize Persian/Arabic text: unify ی/ک, drop diacritics, ZWNJ, emoji and punctuation. */
export function normalizeText(s: string): string {
  return String(s ?? "")
    .replace(/[يى]/g, "ی")
    .replace(/ك/g, "ک")
    .replace(/[ة]/g, "ه")
    .replace(/[أإآ]/g, "ا")
    .replace(/[ً-ٰٟـ]/g, "")
    .replace(/[‌‍]/g, " ")
    .replace(/[^\p{L}\p{N}\s]/gu, " ")
    .toLowerCase()
    .replace(/\s+/g, " ")
    .trim();
}

export function tokens(s: string): string[] {
  return [...new Set(normalizeText(s).split(" ").filter((t) => t.length >= 2 && !STOPWORDS.has(t) && !/^\d+$/.test(t)))];
}

/** Similarity of two dish names in [0,1]: token Jaccard, boosted when one name contains the other. */
export function dishSimilarity(a: string, b: string): number {
  const ta = tokens(a);
  const tb = tokens(b);
  if (!ta.length || !tb.length) return 0;
  const setB = new Set(tb);
  const inter = ta.filter((t) => setB.has(t)).length;
  const jaccard = inter / (ta.length + tb.length - inter);
  // Overlap relative to the shorter name: "برگر" vs "مینی جویسی برگر" share the key word.
  const overlap = (0.6 * inter) / Math.min(ta.length, tb.length);
  // One whole multi-word name inside the other ("پیتزا پپرونی" in "پیتزا پپرونی ایتالیایی").
  const [short, long] = ta.length <= tb.length ? [ta, setB] : [tb, new Set(ta)];
  const contains = short.length >= 2 && short.every((t) => long.has(t)) ? 0.85 : 0;
  // Sharing the first word (usually the dish type in Persian, e.g. "پیتزا ...") is a decent signal.
  const head = ta[0] === tb[0] ? 0.5 * (0.6 + 0.4 * jaccard) : 0;
  return clamp01(Math.max(jaccard, overlap, contains, head));
}

export const recencyWeight = (ageDays: number, halfLife = TASTE_HALF_LIFE_DAYS) => Math.pow(0.5, Math.max(0, ageDays) / halfLife);

export interface TasteProfile {
  version: 1;
  built_at?: string;
  orders_scanned: number;
  /** Vendor orders from grocery-type stores that were left out of the food profile. */
  grocery_orders_skipped?: number;
  /** Dish name → recency-weighted count. */
  dishes: Record<string, { title: string; weight: number; count: number; last: string; vendor?: string; avg_price_toman?: number }>;
  vendors: Record<string, { title: string; weight: number; count: number; last: string }>;
  vendor_types: Record<string, { title?: string; weight: number; count: number }>;
  favorite_vendors: string[];
  favorite_products: string[];
  /** Explicit preferences the user told us. */
  likes: string[];
  dislikes: string[];
  avoid_vendors: string[];
  budget_toman?: number;
  typical_item_price_toman?: number;
  notes?: string;
  weights?: Partial<Weights>;
}

export const emptyProfile = (): TasteProfile => ({
  version: 1,
  orders_scanned: 0,
  dishes: {},
  vendors: {},
  vendor_types: {},
  favorite_vendors: [],
  favorite_products: [],
  likes: [],
  dislikes: [],
  avoid_vendors: [],
});

export interface TasteInput {
  title: string;
  description?: string;
  vendorSlug?: string;
  vendorType?: string;
  productId?: number;
}

export interface TasteResult {
  value: number;
  neutral: boolean;
  disliked: boolean;
  avoidedVendor: boolean;
  parts: { dish: number; vendor: number; category: number; likes: number; favorite: number };
  matched_dish?: string;
  matched_like?: string;
  matched_dislike?: string;
}

/** Does the profile have enough signal to personalize? */
export function hasTasteSignal(p: TasteProfile): boolean {
  return p.orders_scanned >= 3 || p.likes.length > 0 || p.favorite_vendors.length > 0 || p.favorite_products.length > 0;
}

function keywordHit(text: string, words: string[]): string | undefined {
  const t = ` ${normalizeText(text)} `;
  return words.find((w) => {
    const n = normalizeText(w);
    return n.length >= 2 && t.includes(` ${n}`) ;
  });
}

/**
 * Taste in [0,1]:
 *   0.45·dish match (similar dishes you ordered, frequency + recency weighted)
 * + 0.20·vendor affinity (share of your orders from this vendor)
 * + 0.15·category affinity (share of your orders from this vendor type)
 * + 0.20·likes (explicit liked ingredients/foods)
 * + favorites bonus (+0.15), then clipped.
 * With no history it returns a neutral 0.5 so it neither helps nor hurts.
 */
export function taste(p: TasteProfile, item: TasteInput): TasteResult {
  const text = `${item.title} ${item.description ?? ""}`;
  const matchedDislike = keywordHit(text, p.dislikes);
  const avoidedVendor = !!item.vendorSlug && p.avoid_vendors.includes(item.vendorSlug);
  const base = { disliked: !!matchedDislike, avoidedVendor, matched_dislike: matchedDislike };

  if (!hasTasteSignal(p)) {
    return { value: 0.5, neutral: true, parts: { dish: 0, vendor: 0, category: 0, likes: 0, favorite: 0 }, ...base };
  }

  const dishEntries = Object.values(p.dishes);
  const maxDishW = Math.max(1e-9, ...dishEntries.map((d) => d.weight));
  let dish = 0;
  let matchedDish: string | undefined;
  for (const d of dishEntries) {
    const sim = dishSimilarity(item.title, d.title);
    if (sim <= 0) continue;
    const s = sim * (0.5 + 0.5 * (d.weight / maxDishW));
    if (s > dish) {
      dish = s;
      matchedDish = d.title;
    }
  }

  const vendorEntries = Object.values(p.vendors);
  const maxVendorW = Math.max(1e-9, ...vendorEntries.map((v) => v.weight));
  const vendor = item.vendorSlug && p.vendors[item.vendorSlug] ? p.vendors[item.vendorSlug].weight / maxVendorW : 0;

  const typeEntries = Object.values(p.vendor_types);
  const maxTypeW = Math.max(1e-9, ...typeEntries.map((v) => v.weight));
  const category = item.vendorType && p.vendor_types[item.vendorType] ? p.vendor_types[item.vendorType].weight / maxTypeW : 0;

  const matchedLike = keywordHit(text, p.likes);
  const likes = matchedLike ? 1 : 0;

  const favorite =
    (item.vendorSlug && p.favorite_vendors.includes(item.vendorSlug)) || (item.productId !== undefined && p.favorite_products.includes(String(item.productId))) ? 1 : 0;

  const value = clamp01(0.45 * dish + 0.2 * vendor + 0.15 * category + 0.2 * likes + 0.15 * favorite);
  return { value, neutral: false, parts: { dish, vendor, category, likes, favorite }, matched_dish: matchedDish, matched_like: matchedLike, ...base };
}

// ---------------------------------------------------------------- final score

export interface ScoreInput {
  quality: number;
  popularity: number;
  taste: TasteResult;
  value: number;
  isOpen: boolean;
  overBudget: boolean;
  /** Set when the user needs delivery and the restaurant's own courier doesn't reach them. */
  noDelivery?: boolean;
}

export interface ScoreResult {
  score: number;
  components: { quality: number; popularity: number; taste: number; value: number };
  weights_used: Weights;
  penalties: { reason: string; points: number }[];
}

/**
 * Combine components. When taste is neutral (no history), its weight is spread over the
 * other components so a new user isn't scored on a meaningless 0.5.
 */
export function finalScore(input: ScoreInput, weights: Weights): ScoreResult {
  let w = { ...weights };
  if (input.taste.neutral && w.taste > 0) {
    const rest = w.quality + w.popularity + w.value;
    w = rest > 0 ? { quality: w.quality / rest, popularity: w.popularity / rest, value: w.value / rest, taste: 0 } : w;
  }
  const raw = w.quality * input.quality + w.popularity * input.popularity + w.taste * input.taste.value + w.value * input.value;
  const penalties: { reason: string; points: number }[] = [];
  if (input.taste.disliked) penalties.push({ reason: `contains something you dislike (${input.taste.matched_dislike})`, points: 40 });
  if (input.taste.avoidedVendor) penalties.push({ reason: "vendor is on your avoid list", points: 40 });
  if (!input.isOpen) penalties.push({ reason: "vendor is not open now (pre-order only)", points: 5 });
  if (input.overBudget) penalties.push({ reason: "over your budget", points: 15 });
  if (input.noDelivery) penalties.push({ reason: "outside the restaurant courier's range (pickup only)", points: 15 });
  const score = Math.max(0, Math.min(100, 100 * raw - penalties.reduce((s, p) => s + p.points, 0)));
  const round = (x: number) => Math.round(x * 100) / 100;
  return {
    score: Math.round(score * 10) / 10,
    components: { quality: round(input.quality), popularity: round(input.popularity), taste: round(input.taste.value), value: round(input.value) },
    weights_used: { quality: round(w.quality), popularity: round(w.popularity), taste: round(w.taste), value: round(w.value) },
    penalties,
  };
}

// ---------------------------------------------------------------- dates

/** Approximate day number for a Jalali date string "1405/09/05 18:02" (only differences matter). */
export function jalaliDayNumber(s: string): number | undefined {
  const m = /^(\d{4})\/(\d{1,2})\/(\d{1,2})/.exec(String(s ?? "").trim());
  if (!m) return undefined;
  const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])];
  const monthOffset = mo <= 7 ? (mo - 1) * 31 : 186 + (mo - 7) * 30;
  return Math.floor(y * 365.2422) + monthOffset + d;
}

/** Today's Jalali date as "YYYY/MM/DD", using the runtime's Persian calendar. */
export function todayJalali(now = new Date()): string {
  const parts = new Intl.DateTimeFormat("en-u-ca-persian-nu-latn", { year: "numeric", month: "2-digit", day: "2-digit", timeZone: "Asia/Tehran" }).formatToParts(now);
  const get = (t: string) => parts.find((p) => p.type === t)?.value ?? "";
  return `${get("year").replace(/\D/g, "")}/${get("month")}/${get("day")}`;
}

export function ageInDays(jalali: string, today = todayJalali()): number {
  const a = jalaliDayNumber(jalali);
  const b = jalaliDayNumber(today);
  return a === undefined || b === undefined ? 365 : Math.max(0, b - a);
}
