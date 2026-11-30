// Wallet-first payment, and no bank gateway links: drives the real tools against a mock Zoodex API.
import { test, after, beforeEach } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import fs from "node:fs";

const api = {};
const reset = () => Object.assign(api, { balance: 0, shipping: 500_000, total: 2_000_000, credit: 1, bankUrl: "", identityCart: "C1", products: [{ id: 1, product_cart_id: 1, title: "x", quantity: 1 }], purchases: [], topups: 0 });
reset();
const server = http.createServer((req, res) => {
  let body = "";
  req.on("data", (c) => (body += c));
  req.on("end", () => {
    const send = (o) => { res.writeHead(200, { "Content-Type": "application/json" }); res.end(JSON.stringify(o)); };
    const u = req.url;
    if (u.includes("order-checkout/purchase")) { api.purchases.push(JSON.parse(body)); return send({ status: true, order_id: 7, bank_url: api.bankUrl, message: "ok" }); }
    if (u.includes("credits/increase")) { api.topups++; return send({ bank_url: "https://bank.example/pay" }); }
    if (u.includes("order-cart/details")) return send({ cart_token: "C1", cart: [{ id: 1, specified_date: "1405/09/10 12:30:00", vendor: { slug: "v", title: "V" }, products: api.products }], totals: { total_price_pay: api.total } });
    if (u.includes("order-checkout/details")) return send({ payment_types: { online: 1, cash: 1, credit: api.credit }, ordering: { status: 1 }, service_shipping: 0, cash_extra_shipping_amount: 100_000 });
    if (u.includes("shipping/calculate")) return send({ total_shipping_price: api.shipping, vendor_shipping: [] });
    if (u.includes("credits/balance")) return send({ balance: api.balance });
    if (u.includes("users/identity")) return send({ cart_token: api.identityCart });
    if (u.includes("v3/addresses")) return send([{ id: 5, title: "Home" }]);
    send([]);
  });
});
await new Promise((r) => server.listen(0, "127.0.0.1", r));
process.env.ZOODEX_API_BASE = `http://127.0.0.1:${server.address().port}/api/`;
process.env.ZOODEX_SESSION_FILE = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "zoodex-pay-")), "session.json");

const { Session } = await import("../dist/session.js");
const { ZoodexClient } = await import("../dist/client.js");
const { buildServer } = await import("../dist/server.js");
const { Client } = await import("@modelcontextprotocol/sdk/client/index.js");
const { InMemoryTransport } = await import("@modelcontextprotocol/sdk/inMemory.js");

const session = new Session();
session.update({ accessToken: "t", cartToken: "C1", addressId: 5, city: { slug: "kerman" } });
const mcp = buildServer(session, new ZoodexClient(session));
const client = new Client({ name: "t", version: "0" });
const [a, b] = InMemoryTransport.createLinkedPair();
await Promise.all([mcp.connect(a), client.connect(b)]);
const call = async (name, args = {}) => {
  const r = await client.callTool({ name, arguments: args });
  assert.ok(!r.isError, r.content[0].text);
  assert.ok(!/bank_url|bank\.example/.test(r.content[0].text), "no bank link may reach the model");
  return JSON.parse(r.content[0].text);
};
beforeEach(reset);
after(async () => { await client.close(); server.closeAllConnections?.(); server.close(); });

test("wallet covers everything: placed here with the wallet, by default", async () => {
  api.balance = 3_000_000;
  const p = await call("zoodex_place_order");
  assert.equal(p.payment.how, "placed_here");
  assert.equal(p.payment.paid_from_zoodex_wallet_toman, 250_000);
  assert.equal(p.checkout_url, undefined);
  assert.equal(api.purchases.length, 0, "a preview never purchases");
  assert.equal((await call("zoodex_place_order", { confirm: true })).placed, true);
  assert.equal(api.purchases.length, 1);
  assert.equal(api.purchases[0].use_wallet, 1);
});

test("wallet covers part: nothing is purchased, the checkout page is returned", async () => {
  api.balance = 1_000_000;
  for (const confirm of [false, true]) {
    const r = await call("zoodex_place_order", { confirm });
    assert.equal(r.checkout_url, "https://zoodex.ir/checkout");
    assert.equal(r.payment.remaining_toman, 150_000);
    assert.ok(r.on_the_page.some((x) => x.includes("کیف پول")));
  }
  assert.equal(api.purchases.length, 0);
});

test("empty, disallowed or declined wallet, unknown fee and zero totals all go to the checkout page", async () => {
  const cases = [{}, { balance: -500_000 }, { balance: 9e6, credit: 0 }, { balance: 9e6, shipping: -1 }, { balance: 9e6, total: 0 }];
  for (const c of cases) {
    reset();
    Object.assign(api, c);
    const r = await call("zoodex_place_order", { confirm: true });
    assert.equal(r.needs_browser, true, JSON.stringify(c));
    assert.equal(api.purchases.length, 0, JSON.stringify(c));
  }
  reset();
  api.balance = 9e6;
  assert.equal((await call("zoodex_place_order", { confirm: true, use_wallet: false })).needs_browser, true);
  assert.equal(api.purchases.length, 0);
});

test("cash: wallet first, the rest (with the cash fee) to the courier", async () => {
  api.balance = 1_000_000;
  const p = await call("zoodex_place_order", { payment_type: "cash" });
  assert.equal(p.payment.order_total_toman, 260_000);
  assert.equal(p.payment.remaining_toman, 160_000);
  assert.equal((await call("zoodex_place_order", { payment_type: "cash", confirm: true })).placed, true);
  assert.equal(api.purchases[0].use_wallet, 1);
});

test("a user-chosen partner wallet isn't mixed with the Zoodex wallet", async () => {
  api.balance = 9e6;
  await call("zoodex_place_order", { payment_type: "bnpl", confirm: true });
  assert.equal(api.purchases[0].use_wallet, 0);
});

test("backend still asks for the bank: reported as unpaid, link withheld", async () => {
  Object.assign(api, { balance: 3_000_000, bankUrl: "https://bank.example/pay" });
  const r = await call("zoodex_place_order", { confirm: true });
  assert.equal(r.placed, false);
  assert.equal(r.order_id, 7);
  assert.equal(r.checkout_url, "https://zoodex.ir/checkout");
});

test("warns when the account's web cart is a different cart", async () => {
  api.identityCart = "OTHER";
  assert.match((await call("zoodex_place_order", { confirm: true })).warning, /different cart/);
});

test("an empty cart is refused and an unknown total claims no wallet amount", async () => {
  Object.assign(api, { balance: 9e6, shipping: -1 });
  assert.equal((await call("zoodex_place_order")).payment.paid_from_zoodex_wallet_toman, null);
  api.products = [];
  for (const confirm of [false, true]) {
    const r = await client.callTool({ name: "zoodex_place_order", arguments: { confirm } });
    assert.ok(r.isError && /empty/.test(r.content[0].text));
  }
  assert.equal(api.purchases.length, 0);
});

test("top-up returns the wallet page and starts no payment", async () => {
  const r = await call("zoodex_increase_credit", { amount_toman: 200000 });
  assert.equal(r.wallet_url, "https://zoodex.ir/user/wallet");
  assert.equal(api.topups, 0);
});
