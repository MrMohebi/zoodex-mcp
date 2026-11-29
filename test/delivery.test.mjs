// Delivery interpretation (mirrors the web app) and cart-write serialization.
import { test } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import fs from "node:fs";

// Mock API: cart writes take 50 ms; record overlap and fail the first GET with a timeout-like hang.
const state = { active: 0, maxActive: 0, writes: 0, gets: 0 };
const server = http.createServer((req, res) => {
  req.resume();
  req.on("end", () => {
    const send = (obj) => { res.writeHead(200, { "Content-Type": "application/json" }); res.end(JSON.stringify(obj)); };
    if (req.method === "POST" && req.url.includes("order-cart/product")) {
      state.writes++;
      state.active++;
      state.maxActive = Math.max(state.maxActive, state.active);
      setTimeout(() => { state.active--; send({ message: "ok" }); }, 50);
      return;
    }
    if (req.method === "GET" && req.url.includes("flaky")) {
      state.gets++;
      if (state.gets === 1) return; // never answers: the client times out, then retries
      return send({ ok: true });
    }
    send({});
  });
});
await new Promise((r) => server.listen(0, "127.0.0.1", r));
process.env.ZOODEX_API_BASE = `http://127.0.0.1:${server.address().port}/api/`;
process.env.ZOODEX_TIMEOUT_MS = "300";
process.env.ZOODEX_SESSION_FILE = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "zoodex-delivery-")), "session.json");

const { courierOf, shippingView } = await import("../dist/delivery.js");
const { Session } = await import("../dist/session.js");
const { ZoodexClient } = await import("../dist/client.js");

test("can_delivery=false means Zoodex's courier, not 'cannot deliver'", () => {
  assert.equal(courierOf(false), "zoodex");
  assert.equal(courierOf(true), "vendor");
  assert.equal(courierOf(undefined), undefined);
});

test("shipping: per-vendor -1 rows don't hide the real cart fee (bug report payload)", () => {
  const v = shippingView({
    plus_discount: 0,
    shipping_price: 5950000,
    vendor_shipping: [
      { title: "ساندویچ  برش", id: 6296, price: -1, error_text: "امکان ارسال وجود ندارد", shipping_time: "30", preparation_time_extended: false },
      { title: "ساندویچ خلیفه 137", id: 8033, price: -1, error_text: "خارج محدوده", shipping_time: "30", preparation_time_extended: true, preparation_time_extended_message: "شلوغ" },
    ],
    total_shipping_price: 5950000,
  });
  assert.equal(v.deliverable, true);
  assert.equal(v.delivery_fee_toman, 595000);
  assert.equal(JSON.stringify(v).includes("امکان ارسال وجود ندارد"), false);
  assert.equal(v.vendors[1].preparation_delay, "شلوغ");
  assert.equal(v.vendors[0].eta_minutes, 30);
});

test("shipping: zero fee is deliverable, negative total is not", () => {
  assert.equal(shippingView({ shipping_price: 0, vendor_shipping: [], total_shipping_price: 0 }).deliverable, true);
  const no = shippingView({ total_shipping_price: -1, vendor_shipping: [] });
  assert.equal(no.deliverable, false);
  assert.equal(no.delivery_fee_toman, null);
});

test("parallel cart writes are serialized per cart token", async () => {
  const client = new ZoodexClient(new Session());
  await Promise.all([1, 2, 3, 4].map((q) => client.post("v3/order-cart/product", { cart_token: "C1", product_id: q, quantity: 1 })));
  assert.equal(state.writes, 4);
  assert.equal(state.maxActive, 1);
});

test("reads are retried once after a timeout", async () => {
  const client = new ZoodexClient(new Session());
  const res = await client.get("v3/flaky");
  assert.deepEqual(res, { ok: true });
  assert.equal(state.gets, 2);
  server.closeAllConnections?.();
  server.close();
});
