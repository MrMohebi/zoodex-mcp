// Unit tests for shopping-list helpers (brand detection, relevance, cross-store identity).
import { test } from "node:test";
import assert from "node:assert/strict";
const G = await import("../dist/tools/grocery.js");

test("brand detection: known brands, dash suffix, none", () => {
  assert.equal(G.guessBrand("کاله شیر کم چرب 1 لیتری"), "کاله");
  assert.equal(G.guessBrand("ماست پرچرب پروبیوتیک 750 گرم - دامداران"), "دامداران");
  assert.equal(G.guessBrand("ماست 900 پرچرب هامون"), "هامون");
  assert.equal(G.guessBrand("ماست ماني ماس 5% قرمز"), "مانی ماس", "Arabic ي is normalized");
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
  const a = { images: [{ path: "https://cdn/x/MasterItem/73793/abc.jpg" }] };
  const b = { images: [{ path: null }, { path: "https://cdn/y/MasterItem/73793/def.jpg" }] };
  assert.equal(G.masterId(a), "73793");
  assert.equal(G.masterId(a), G.masterId(b));
  assert.equal(G.masterId({ images: [{ path: "https://cdn/StoreAttribute/1/a.jpg" }] }), undefined);
});
