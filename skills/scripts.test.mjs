// Tests for the skill scripts. Run: node --test skills/scripts.test.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import * as S from "./zoodex-food-scoring/scripts/score.mjs";
import * as T from "./zoodex-taste-profile/scripts/taste.mjs";
import * as G from "./zoodex-grocery-shopping/scripts/grocery.mjs";
import * as D from "./zoodex-best-deals/scripts/deals.mjs";

const variety = (id, price, final = price, extra = {}) => ({ variety_id: id, price_toman: price, final_price_toman: final, discount_percent: Math.round((100 * (price - final)) / price), saving_toman: price - final, can_buy: true, ...extra });

// ---------------------------------------------------------------- scoring formula

test("Bayesian rating: 5★ from 3 votes ranks below 4.8★ from 92 votes", () => {
  const few = S.quality({ rate: 5, count: 3, stars: { 1: 33, 5: 67 } });
  const many = S.quality({ rate: 4.8, count: 92, stars: { 1: 1, 3: 1, 4: 12, 5: 86 } });
  assert.ok(many.value > few.value, `${many.rating} should beat ${few.rating}`);
  assert.ok(Math.abs(few.observed - 3.68) < 0.01, "mean recomputed from the star distribution");
});

test("Bayesian rating: no ratings means the prior, not zero or five", () => {
  assert.equal(S.bayesianRating({ rate: 0, count: 0 }).rating, S.PRIOR_MEAN);
});

test("popularity is log-scaled, saturates, and rewards best sellers", () => {
  assert.ok(S.popularity(10) < S.popularity(100));
  assert.ok(S.popularity(100) - S.popularity(10) > S.popularity(5000) - S.popularity(1000));
  assert.equal(S.popularity(5000), 1);
  assert.equal(S.popularity(0), 0);
  assert.ok(S.popularity(100, true) > S.popularity(100, false));
  assert.equal(S.popularity(100), S.popularity(100, undefined), "unknown menu = vendor part only");
  assert.ok(S.popularity(10, true) > S.popularity(1000, false), "a small vendor's best seller is not buried by a big chain");
});

test("value caps discounts and rewards cheaper-than-median prices", () => {
  assert.equal(S.value(90, 100, 100).discount, S.value(60, 100, 100).discount);
  assert.ok(S.value(0, 50, 100).value > S.value(0, 150, 100).value);
  assert.ok(S.value(20, 90, 100).value >= S.value(70, 200, 100).value - 0.01, "an inflated '70% off' loses to a fair price");
});

test("Persian normalization unifies Arabic letters, ZWNJ and emoji", () => {
  assert.equal(S.normalizeText("پيتزا‌ي ويژه🍕"), "پیتزا ی ویژه");
  assert.ok(S.dishSimilarity("پیتزا پپرونی", "پيتزا پپروني بزرگ") > 0.8);
  assert.equal(S.dishSimilarity("پیتزا مخصوص", "کباب کوبیده"), 0);
});

test("taste: history, likes, dislikes, allergies and the neutral cold start", () => {
  const p = S.emptyProfile();
  const cold = S.taste(p, { title: "پیتزا" });
  assert.equal(cold.neutral, true);
  assert.equal(cold.value, 0.5);
  p.orders_scanned = 10;
  p.dishes["پیتزا پپرونی"] = { title: "پیتزا پپرونی", weight: 3, count: 3, last: "1405/09/01" };
  p.vendors.v1 = { title: "V1", weight: 3, count: 3, last: "1405/09/01" };
  p.vendor_types.fastfood = { weight: 3, count: 3 };
  p.likes = ["قارچ"];
  p.dislikes = ["بادمجان"];
  p.allergies = ["بادام زمینی"];
  assert.ok(S.taste(p, { title: "پیتزا پپرونی", vendorSlug: "v1", vendorType: "fastfood" }).value > S.taste(p, { title: "کباب کوبیده", vendorSlug: "v2" }).value);
  assert.ok(S.taste(p, { title: "پیتزا قارچ و گوشت" }).matched_like);
  assert.equal(S.taste(p, { title: "کشک بادمجان" }).disliked, true);
  assert.equal(S.taste(p, { title: "سالاد با سس بادام زمینی" }).disliked, true);
});

test("final score: neutral taste weight is redistributed; penalties apply", () => {
  const w = S.normalizeWeights();
  const neutral = S.taste(S.emptyProfile(), { title: "x" });
  const r = S.finalScore({ quality: 1, popularity: 1, value: 1, taste: neutral, isOpen: true, overBudget: false }, w);
  assert.equal(r.score, 100);
  assert.equal(r.weights_used.taste, 0);
  assert.equal(S.finalScore({ quality: 1, popularity: 1, value: 1, taste: neutral, isOpen: false, overBudget: true }, w).score, 80);
});

test("weights normalize to 1 and ignore junk", () => {
  const w = S.normalizeWeights({ quality: 2, popularity: 0, taste: 2, value: -5 });
  assert.equal(w.quality + w.popularity + w.taste + w.value, 1);
  assert.equal(w.value, 0);
});

test("scoreFoods ranks saved calls: fair rating wins, closed vendors and grocery stores drop out", () => {
  const calls = [
    { tool: "zoodex_search", args: { query: "پیتزا" }, result: { results: [
      { product_id: 1, title: "پیتزا پپرونی", vendor: { slug: "good", status: "OPEN" }, varieties: [variety(11, 300000)] },
      { product_id: 2, title: "پیتزا مخصوص", vendor: { slug: "lucky", status: "OPEN" }, varieties: [variety(21, 300000)] },
      { product_id: 3, title: "پیتزا قارچ", vendor: { slug: "closed" }, varieties: [variety(31, 200000)] },
      { product_id: 4, title: "خمیر پیتزا", vendor: { slug: "market" }, varieties: [variety(41, 90000)] },
    ] } },
    { tool: "zoodex_vendor_details", args: { vendor_slug: "good" }, result: { vendor: { title: "Good", rate: 4.8, comment_count: 400, vendor_type: "fastfood" }, delivery: { courier: "zoodex" } } },
    { tool: "zoodex_vendor_reviews", args: { vendor_slug: "good" }, result: { rates: { total_rate: 4.8, total_count: 92, stars: { 4: 14, 5: 86 } } } },
    { tool: "zoodex_vendor_details", args: { vendor_slug: "lucky" }, result: JSON.stringify({ vendor: { rate: 5, comment_count: 3 } }) },
    { tool: "zoodex_vendor_reviews", args: { vendor_slug: "lucky" }, result: { rates: { total_count: 3, stars: { 1: 33, 5: 67 } } } },
    { tool: "zoodex_vendor_details", args: { vendor_slug: "closed" }, result: { vendor: { close_store_reason: "تعطیل موقت" } } },
    { tool: "zoodex_vendor_details", args: { vendor_slug: "market" }, result: { vendor: { vendor_type: "supermarket" } } },
  ];
  const out = S.scoreFoods(S.parseCalls(JSON.stringify(calls)));
  assert.deepEqual(out.results.map((r) => r.vendor.slug), ["good", "lucky"]);
  assert.equal(out.skipped_temporarily_closed, 1);
  assert.equal(out.personalized, false);
});

test("party items are marked order-now-only", () => {
  const calls = [{ tool: "zoodex_deal_section", args: { section: "food_parties" }, result: { items: [{ product_id: 9, title: "وافل", vendor: { slug: "v" }, varieties: [variety(91, 200000, 100000)] }] } }];
  assert.equal(S.scoreFoods(calls).results[0].preorder_allowed, false);
  assert.equal(D.rankDeals(calls).product_deals[0].preorder_allowed, false);
});

// ---------------------------------------------------------------- taste learning

test("Jalali dates and recency", () => {
  assert.equal(T.ageInDays("1405/09/01", "1405/09/08"), 7);
  assert.equal(T.ageInDays("1405/06/31", "1405/07/01"), 1);
  assert.match(T.todayJalali(new Date("2026-11-28T08:00:00Z")), /^1405\/09\/07$/);
  assert.ok(Math.abs(T.recencyWeight(T.TASTE_HALF_LIFE_DAYS) - 0.5) < 1e-9);
});

test("learn: orders build dishes and vendors; cancelled and grocery orders are skipped; preferences are kept", () => {
  const order = (id, vendor, type, products, extra = {}) => ({ order: { order_id: id, date: "1405/09/01 12:00", status_text: "تحویل شد", ...extra }, vendors: [{ vendor: { slug: vendor, title: vendor, vendor_type: { slug: type } }, products }] });
  const calls = [
    { tool: "zoodex_orders", args: { status: "history" }, result: { orders: [
      order(1, "pizzeria", "fastfood", [{ title: "پیتزا پپرونی", count: 2, price: 3000000, price_toman: 300000 }]),
      order(2, "pizzeria", "fastfood", [{ title: "پیتزا پپرونی", count: 1, price: 1500000 }]),
      order(3, "kebab", "resturant", [{ title: "کباب", count: 1, price: 2000000 }], { status_text: "لغو شده" }),
      order(4, "market", "supermarket", [{ title: "شیر", count: 1, price: 500000 }]),
    ] } },
    { tool: "zoodex_favorites", args: { kind: "vendors" }, result: { items: [{ slug: "pizzeria" }] } },
  ];
  const keep = { ...S.emptyProfile(), dislikes: ["بادمجان"], budget_toman: 400000 };
  const p = T.learn(calls, keep, { today: "1405/09/08" });
  assert.equal(p.orders_scanned, 3);
  assert.equal(p.grocery_orders_skipped, 1);
  assert.equal(p.dishes["پیتزا پپرونی"].count, 3);
  assert.equal(p.dishes["پیتزا پپرونی"].avg_price_toman, 150000);
  assert.deepEqual(p.favorite_vendors, ["pizzeria"]);
  assert.deepEqual(p.dislikes, ["بادمجان"]);
  assert.equal(p.budget_toman, 400000);
  assert.equal(T.isStale(p), false);
});

test("prefs: add and remove list items, clear the budget", () => {
  const p = T.applyPrefs({ ...S.emptyProfile(), likes: ["قارچ"], budget_toman: 1 }, { "add-likes": "تند،پیتزا", "remove-likes": "قارچ", "add-allergies": "گردو", budget: "0" });
  assert.deepEqual(p.likes, ["تند", "پیتزا"]);
  assert.deepEqual(p.allergies, ["گردو"]);
  assert.equal(p.budget_toman, undefined);
});

// ---------------------------------------------------------------- groceries

test("brand detection: known brands, dash suffix, none", () => {
  assert.equal(G.guessBrand("کاله شیر کم چرب 1 لیتری"), "کاله");
  assert.equal(G.guessBrand("ماست پرچرب پروبیوتیک 750 گرم - دامداران"), "دامداران");
  assert.equal(G.guessBrand("ماست 900 پرچرب هامون"), "هامون");
  assert.equal(G.guessBrand("ماست ماني ماس 5% قرمز"), "مانی ماس");
  assert.equal(G.guessBrand("تخم مرغ سيمرغ 9 عددي"), "سیمرغ");
  assert.equal(G.guessBrand("نان باگت"), undefined);
});

test("relevance: the product itself beats products that only mention it", () => {
  assert.equal(G.relevance("ماست پرچرب هامون", "ماست"), 2);
  assert.equal(G.relevance("کاله شیر کم چرب", "شیر کم چرب"), 1);
  assert.equal(G.relevance("چیپس ماست و موسیر مزمز", "ماست"), 0.5);
  assert.equal(G.relevance("پنیر لاکتیکی رامک", "ماست"), 0);
});

test("MasterItem id identifies the same product across stores", () => {
  assert.equal(G.masterId({ image: "https://cdn/x/MasterItem/73793/abc.jpg" }), "73793");
  assert.equal(G.masterId({ images: [{ path: null }, { path: "https://cdn/y/MasterItem/73793/def.jpg" }] }), "73793");
  assert.equal(G.masterId({ image: "https://cdn/StoreAttribute/1/a.jpg" }), undefined);
});

test("pack sizes and price per kg/litre", () => {
  assert.deepEqual(G.parseSize("شیر کم چرب ۱/۵ لیتری"), { amount: 1.5, unit: "l", text: "1/5 لیتری" });
  assert.equal(G.parseSize("ماست 750 گرم").amount, 0.75);
  assert.equal(G.parseSize("200mlپگاه").amount, 0.2);
  assert.deepEqual(G.unitPrice(90000, G.parseSize("ماست 750 گرم")), { toman: 120000, per: "kg" });
});

test("compare ranks by price per litre, not pack price", () => {
  const calls = [{ tool: "zoodex_search", args: { query: "شیر" }, result: { results: [
    { product_id: 1, title: "شیر 200 میلی", vendor: { slug: "a" }, varieties: [variety(1, 30000)] },
    { product_id: 2, title: "شیر 1 لیتری", vendor: { slug: "b" }, varieties: [variety(2, 100000)] },
  ] } }];
  assert.deepEqual(G.compare(calls).results.map((r) => r.variety_id), [2, 1]);
});

test("stores, options and plan: nearest store that has everything", () => {
  const state = {};
  const home = { tool: "zoodex_list_addresses", args: {}, result: { default_address_id: 7, addresses: [{ address_id: 7, latitude: 30.28, longitude: 57.05 }] } };
  const listed = { tool: "zoodex_market_list_stores", args: {}, result: { stores: [{ slug: "near", title: "Near" }, { slug: "far", title: "Far" }] } };
  const loc = (slug, lat, min) => ({ tool: "zoodex_vendor_details", args: { vendor_slug: slug, level: "full" }, result: { vendor: { address: { latitude: lat, longitude: 57.05 }, minimum_price_order_toman: min } } });
  const st = G.stores([home, listed, loc("near", 30.285, 100000), loc("far", 30.4, 50000)], state);
  assert.deepEqual(st.stores.map((s) => s.slug), ["near", "far"]);

  const milk = (slug, id) => ({ product_id: id, title: "شیر کم چرب کاله 1 لیتری", image: "x/MasterItem/555/a.jpg", vendor: { slug, title: slug }, varieties: [variety(id, 60000)] });
  const yogurt = (slug, id) => ({ product_id: id, title: "ماست پرچرب هامون 900 گرم", image: "x/MasterItem/777/a.jpg", vendor: { slug, title: slug }, varieties: [variety(id, 170000)] });
  const o1 = G.options([{ tool: "zoodex_search", args: { query: "شیر" }, result: { results: [milk("near", 1), milk("far", 2)] } }], state, { item: "شیر" });
  assert.equal(o1.options[0].option_id, "m:555");
  assert.equal(o1.options[0].nearest_store.slug, "near");
  G.options([{ tool: "zoodex_search", args: { query: "ماست" }, result: { results: [yogurt("far", 3)] } }], state, { item: "ماست" });

  const items = [{ option_id: "m:555", quantity: 2 }, { option_id: "m:777", quantity: 1 }];
  const first = G.plan([], state, { items });
  assert.equal(first.status, "need_more_data", "the nearer store wasn't checked for yogurt yet");
  assert.equal(first.to_check[0].vendor_slug, "near");

  const browse = { tool: "zoodex_market_browse", args: { vendor_slug: "near", query: first.to_check[0].query }, result: { products: [yogurt("near", 4)] } };
  const done = G.plan([browse], state, { items });
  assert.equal(done.status, "ok");
  assert.equal(done.plan[0].store.slug, "near");
  assert.deepEqual(done.cart_lines, [{ variety_id: 1, quantity: 2 }, { variety_id: 4, quantity: 1 }]);
  assert.equal(done.plan[0].meets_minimum_order, true);
});

// ---------------------------------------------------------------- deals

test("deals: merged, de-duplicated and ranked three ways", () => {
  const calls = [
    { tool: "zoodex_deal_section", args: { section: "zoodex_offers" }, result: { title: "تخفیف‌ها", items: [
      { product_id: 1, title: "A", vendor: { slug: "x" }, varieties: [variety(1, 100000, 50000)] },
      { product_id: 2, title: "B", vendor: { slug: "y" }, varieties: [variety(2, 1000000, 700000)] },
      { slug: "gold", title: "Gold", discount_percent: 25 },
    ] } },
    { tool: "zoodex_search", args: { query: "C", only_discounted: true }, result: { results: [
      { product_id: 1, title: "A", vendor: { slug: "x" }, varieties: [variety(1, 100000, 50000)] },
      { product_id: 3, title: "C", vendor: { slug: "z" }, varieties: [variety(3, 40000, 36000)] },
    ] } },
  ];
  assert.deepEqual(D.rankDeals(calls).product_deals.map((d) => d.variety_id), [1, 2, 3]);
  assert.deepEqual(D.rankDeals(calls, { sort: "saving" }).product_deals.map((d) => d.variety_id), [2, 1, 3]);
  assert.deepEqual(D.rankDeals(calls, { sort: "final_price" }).product_deals.map((d) => d.variety_id), [3, 1, 2]);
  assert.deepEqual(D.rankDeals(calls, { max_price: 60000, min_discount: 20 }).product_deals.map((d) => d.variety_id), [1]);
  assert.equal(D.rankDeals(calls).discounted_vendors[0].slug, "gold");
});
