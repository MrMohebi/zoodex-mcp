// Unit tests for the food-scoring formula (pure functions in dist/scoring.js).
import { test } from "node:test";
import assert from "node:assert/strict";
const S = await import("../dist/scoring.js");

test("Bayesian rating: 5★ from 3 votes ranks below 4.8★ from 92 votes", () => {
  const few = S.quality({ rate: 5, count: 3, stars: { 1: 33, 5: 67 } });
  const many = S.quality({ rate: 4.8, count: 92, stars: { 1: 1, 3: 1, 4: 12, 5: 86 } });
  assert.ok(many.value > few.value, `${many.rating} should beat ${few.rating}`);
  assert.ok(Math.abs(few.observed - 3.68) < 0.01, "mean recomputed from the star distribution");
});

test("Bayesian rating: no ratings means the prior, not zero or five", () => {
  assert.equal(S.bayesianRating({ rate: 0, count: 0 }).rating, S.PRIOR_MEAN);
});

test("popularity is log-scaled and saturates", () => {
  assert.ok(S.popularity(10) < S.popularity(100));
  assert.ok(S.popularity(100) - S.popularity(10) > S.popularity(5000) - S.popularity(1000));
  assert.equal(S.popularity(5000), 1);
  assert.equal(S.popularity(0), 0);
});

test("popularity: a best-selling dish beats a non-best-seller from the same vendor", () => {
  assert.ok(S.popularity(100, true) > S.popularity(100, false));
  assert.equal(S.popularity(100), S.popularity(100, undefined), "unknown menu = vendor part only");
  assert.ok(S.popularity(10, true) > S.popularity(1000, false), "a small vendor's best seller is not buried by a big chain");
});

test("value caps discounts and rewards cheaper-than-median prices", () => {
  assert.equal(S.value(90, 100, 100).discount, S.value(60, 100, 100).discount, "discount above the cap counts the same");
  assert.ok(S.value(0, 50, 100).value > S.value(0, 150, 100).value);
  // An inflated '70% off' that still costs 2× the median loses to a fair price with 20% off.
  assert.ok(S.value(20, 90, 100).value >= S.value(70, 200, 100).value - 0.01);
});

test("Persian normalization unifies Arabic letters, ZWNJ and emoji", () => {
  assert.equal(S.normalizeText("پيتزا‌ي ويژه🍕"), "پیتزا ی ویژه");
  assert.ok(S.dishSimilarity("پیتزا پپرونی", "پيتزا پپروني بزرگ") > 0.8);
  assert.ok(S.dishSimilarity("پیتزا مخصوص", "کباب کوبیده") === 0);
});

test("taste: history, likes, dislikes and the neutral cold start", () => {
  const p = S.emptyProfile();
  const cold = S.taste(p, { title: "پیتزا" });
  assert.equal(cold.neutral, true);
  assert.equal(cold.value, 0.5);

  p.orders_scanned = 10;
  p.dishes["پیتزا پپرونی"] = { title: "پیتزا پپرونی", weight: 3, count: 3, last: "1405/09/01" };
  p.vendors["v1"] = { title: "V1", weight: 3, count: 3, last: "1405/09/01" };
  p.vendor_types["fastfood"] = { weight: 3, count: 3 };
  p.likes = ["قارچ"];
  p.dislikes = ["بادمجان"];
  const fav = S.taste(p, { title: "پیتزا پپرونی", vendorSlug: "v1", vendorType: "fastfood" });
  const other = S.taste(p, { title: "کباب کوبیده", vendorSlug: "v2", vendorType: "resturant" });
  assert.ok(fav.value > other.value);
  assert.ok(S.taste(p, { title: "پیتزا قارچ و گوشت" }).matched_like);
  assert.equal(S.taste(p, { title: "کشک بادمجان" }).disliked, true);
});

test("final score: neutral taste weight is redistributed; penalties apply", () => {
  const w = S.normalizeWeights();
  const neutral = S.taste(S.emptyProfile(), { title: "x" });
  const r = S.finalScore({ quality: 1, popularity: 1, value: 1, taste: neutral, isOpen: true, overBudget: false }, w);
  assert.equal(r.score, 100, "a perfect item scores 100 even without a taste profile");
  assert.equal(r.weights_used.taste, 0);
  const closed = S.finalScore({ quality: 1, popularity: 1, value: 1, taste: neutral, isOpen: false, overBudget: true }, w);
  assert.equal(closed.score, 80);
});

test("weights normalize to 1 and ignore junk", () => {
  const w = S.normalizeWeights({ quality: 2, popularity: 0, taste: 2, value: -5 });
  assert.equal(w.quality + w.popularity + w.taste + w.value, 1);
  assert.equal(w.value, 0);
});

test("Jalali dates: age in days", () => {
  assert.equal(S.ageInDays("1405/09/01", "1405/09/08"), 7);
  assert.equal(S.ageInDays("1405/06/31", "1405/07/01"), 1);
  assert.match(S.todayJalali(new Date("2026-11-28T08:00:00Z")), /^1405\/09\/07$/);
  assert.ok(Math.abs(S.recencyWeight(S.TASTE_HALF_LIFE_DAYS) - 0.5) < 1e-9);
});
