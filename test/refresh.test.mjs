// Unit tests for token refresh, against a local mock of the Zoodex API.
import { test } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import fs from "node:fs";

const jwt = (expSecondsFromNow) => {
  const b64 = (o) => Buffer.from(JSON.stringify(o)).toString("base64url");
  return `${b64({ alg: "none" })}.${b64({ exp: Math.floor(Date.now() / 1000) + expSecondsFromNow })}.sig`;
};

const state = { valid: new Set(), refreshCalls: 0, seen: [], refreshValid: "R1" };
const server = http.createServer((req, res) => {
  let body = "";
  req.on("data", (c) => (body += c));
  req.on("end", () => {
    const url = new URL(req.url, "http://x");
    const send = (code, obj) => { res.writeHead(code, { "Content-Type": "application/json" }); res.end(JSON.stringify(obj)); };
    if (url.pathname === "/api/v3/login") {
      const b = JSON.parse(body || "{}");
      if (b.mobile !== "09120000000" || b.password !== "s3cret") return send(422, { message: ["رمز عبور اشتباه است"] });
      const access = jwt(3600);
      state.valid.add(access);
      state.passwordLogins = (state.passwordLogins ?? 0) + 1;
      return send(200, { status: 1, data: { access_token: access, refresh_token: "R-pw", identity: { mobile: b.mobile, full_name: "Test", cart_token: "cart-pw" } } });
    }
    if (url.pathname === "/api/v1/login") {
      state.refreshCalls++;
      const b = JSON.parse(body || "{}");
      if (b.grant_type !== "refresh_token" || b.refresh_token !== state.refreshValid || !b.client_id || !b.client_secret) return send(401, { message: "invalid refresh" });
      const access = jwt(3600);
      state.valid.add(access);
      state.refreshValid = `R${state.refreshCalls + 1}`;
      return setTimeout(() => send(200, { data: { access_token: access, refresh_token: state.refreshValid } }), 30);
    }
    const token = (req.headers.authorization ?? "").replace("Bearer ", "");
    state.seen.push({ method: req.method, path: url.pathname, body, token, cityslug: req.headers.cityslug, lat: req.headers["g-latitude"], query: url.search });
    if (!state.valid.has(token)) return send(401, { message: "Unauthenticated." });
    return send(200, { ok: true, method: req.method, body: body ? JSON.parse(body) : null });
  });
});
await new Promise((r) => server.listen(0, r));
const port = server.address().port;
process.env.ZOODEX_API_BASE = `http://127.0.0.1:${port}/api/`;

const { Session } = await import("../dist/session.js");
const { ZoodexClient } = await import("../dist/client.js");
const newSession = () => new Session(path.join(fs.mkdtempSync(path.join(os.tmpdir(), "zmcp-")), "s.json"));

test("401 triggers refresh and replays the original POST with its body", async () => {
  const session = newSession();
  session.setTokens("expired-opaque-token", state.refreshValid);
  const client = new ZoodexClient(session);
  const res = await client.post("v3/order-cart/product", { product_id: 7, quantity: 2 }, { auth: "required" });
  assert.equal(res.method, "POST");
  assert.deepEqual(res.body, { product_id: 7, quantity: 2 });
  assert.notEqual(session.state.accessToken, "expired-opaque-token");
  assert.equal(session.state.refreshToken, state.refreshValid, "rotated refresh token is stored");
  const last = state.seen.at(-1);
  assert.equal(last.cityslug, "kerman");
  assert.ok(last.lat, "G-Latitude header sent");
});

test("concurrent 401s share a single refresh", async () => {
  const session = newSession();
  session.setTokens("stale", state.refreshValid);
  const client = new ZoodexClient(session);
  const before = state.refreshCalls;
  const results = await Promise.all([1, 2, 3, 4].map((i) => client.get("v3/users/identity", { auth: "required", query: { i } })));
  assert.equal(results.length, 4);
  assert.equal(state.refreshCalls - before, 1);
});

test("token about to expire is refreshed before the request", async () => {
  const session = newSession();
  const soon = jwt(30);
  state.valid.add(soon);
  session.setTokens(soon, state.refreshValid);
  const client = new ZoodexClient(session);
  const before = state.refreshCalls;
  await client.get("v3/users/profile", { auth: "required" });
  assert.equal(state.refreshCalls - before, 1);
  assert.notEqual(session.state.accessToken, soon);
});

test("invalid refresh token logs the session out with a clear error", async () => {
  const session = newSession();
  session.setTokens("stale", "revoked");
  const client = new ZoodexClient(session);
  await assert.rejects(client.get("v3/users/identity", { auth: "required" }), /expired|log in/i);
  assert.equal(session.isLoggedIn, false);
});

test("optional-auth endpoints fall back to anonymous when refresh fails", async () => {
  const session = newSession();
  session.setTokens("stale", "revoked");
  const client = new ZoodexClient(session);
  await assert.rejects(client.get("v3/public", { auth: "optional" })); // mock rejects anonymous too
  const anon = state.seen.at(-1);
  assert.equal(anon.token, "", "retried without a token");
});

test("query uses qs bracket encoding like the web app", async () => {
  const session = newSession();
  const t = jwt(3600); state.valid.add(t);
  session.setTokens(t, "x");
  const client = new ZoodexClient(session);
  await client.get("v3/q", { auth: "required", query: { filters: { 0: { type: "off", value: 1 } }, skip: undefined, n: null } });
  assert.equal(decodeURIComponent(state.seen.at(-1).query), "?filters[0][type]=off&filters[0][value]=1");
});

test("dead refresh token: logs back in with the saved password and replays the request", async () => {
  const { enableAutoRelogin } = await import("../dist/tools/auth.js");
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "zmcp-"));
  const session = new Session(path.join(dir, "s.json"));
  // Use the file store in tests so nothing touches the real OS keychain.
  fs.writeFileSync(path.join(dir, "credentials.json"), JSON.stringify({ "09120000000": Buffer.from("s3cret").toString("base64") }));
  session.update({ user: { mobile: "09120000000" }, rememberedLogin: { mobile: "09120000000", store: "file", since: "x" } });
  session.setTokens("stale", "revoked");
  const client = new ZoodexClient(session);
  enableAutoRelogin({ client, session });
  const before = state.passwordLogins ?? 0;
  const res = await client.post("v3/order-cart/product", { q: 1 }, { auth: "required" });
  assert.deepEqual(res.body, { q: 1 }, "original POST replayed");
  assert.equal((state.passwordLogins ?? 0) - before, 1);
  assert.equal(session.state.refreshToken, "R-pw");
  assert.equal(session.state.cartToken, "cart-pw");
  assert.ok(session.state.rememberedLogin, "saved login kept");
});

test("logged out but password saved: a required-auth call logs in first", async () => {
  const { enableAutoRelogin } = await import("../dist/tools/auth.js");
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "zmcp-"));
  const session = new Session(path.join(dir, "s.json"));
  fs.writeFileSync(path.join(dir, "credentials.json"), JSON.stringify({ "09120000000": Buffer.from("s3cret").toString("base64") }));
  session.update({ rememberedLogin: { mobile: "09120000000", store: "file", since: "x" } });
  const client = new ZoodexClient(session);
  enableAutoRelogin({ client, session });
  const res = await client.get("v3/users/identity", { auth: "required" });
  assert.equal(res.ok, true);
  assert.equal(session.isLoggedIn, true);
});

test("wrong saved password: clear not-logged-in error, no loop", async () => {
  const { enableAutoRelogin } = await import("../dist/tools/auth.js");
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "zmcp-"));
  const session = new Session(path.join(dir, "s.json"));
  fs.writeFileSync(path.join(dir, "credentials.json"), JSON.stringify({ "09120000000": Buffer.from("old-password").toString("base64") }));
  session.update({ rememberedLogin: { mobile: "09120000000", store: "file", since: "x" } });
  const client = new ZoodexClient(session);
  enableAutoRelogin({ client, session });
  await assert.rejects(client.get("v3/users/identity", { auth: "required" }), /not logged in/i);
});

test.after(() => server.close());
