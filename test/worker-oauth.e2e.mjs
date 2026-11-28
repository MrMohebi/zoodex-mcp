// End-to-end OAuth test of the Cloudflare Worker (run: node test/worker-oauth.e2e.mjs).
// Starts a mock Zoodex API and `wrangler dev` pointed at it, then plays an MCP client:
// discovery -> dynamic registration -> /authorize sign-in -> token (PKCE) -> MCP calls -> refresh.
import http from "node:http";
import { spawn } from "node:child_process";
import crypto from "node:crypto";
import assert from "node:assert/strict";
import fs from "node:fs";

const MOBILE = "09120000000", PASSWORD = "s3cret-pass";
const api = http.createServer((req, res) => {
  let body = "";
  req.on("data", (c) => (body += c));
  req.on("end", () => {
    const u = new URL(req.url, "http://x");
    const send = (s, o) => { res.writeHead(s, { "Content-Type": "application/json" }); res.end(JSON.stringify(o)); };
    const b = body ? JSON.parse(body) : {};
    if (u.pathname === "/api/v3/login") {
      if (b.mobile === MOBILE && b.password === PASSWORD) return send(200, { status: 1, data: { access_token: "AT-1", refresh_token: "RT-1", identity: { mobile: MOBILE, full_name: "Test User", cart_token: "cart-1" } } });
      return send(422, { message: ["رمز عبور اشتباه است"] });
    }
    if (u.pathname === "/api/v3/users/identity") {
      if (req.headers.authorization !== "Bearer AT-1") return send(401, { message: "Unauthenticated." });
      return send(200, { mobile: MOBILE, full_name: "Test User", cart_token: "cart-1" });
    }
    if (u.pathname === "/api/v3/users/profile") return send(200, { order_count: 3 });
    return send(404, { message: "mock: not found" });
  });
});
await new Promise((r) => api.listen(18990, "127.0.0.1", r));

const cfg = fs.readFileSync("wrangler.toml", "utf8").replace(', "global_fetch_strictly_public"', "").replace(/routes = .*\n/, "");
fs.writeFileSync(".wrangler-test.toml", cfg.replace("[vars]\n", '[vars]\nZOODEX_API_BASE = "http://127.0.0.1:18990/api/"\n'));
const dev = spawn("npx", ["wrangler", "dev", "--config", ".wrangler-test.toml", "--port", "18991", "--local", "--persist-to", "/tmp/zx-oauth-test-state"], { stdio: ["ignore", "pipe", "pipe"] });
let log = "";
dev.stdout.on("data", (d) => (log += d));
dev.stderr.on("data", (d) => (log += d));
const B = "http://localhost:18991";
for (let i = 0; i < 60; i++) { try { if ((await fetch(B + "/healthz")).ok) break; } catch {} await new Promise((r) => setTimeout(r, 1000)); }

const rpc = (method, params = {}) => JSON.stringify({ jsonrpc: "2.0", id: 1, method, params });
const H = { "content-type": "application/json", accept: "application/json, text/event-stream" };
try {
  // 1. Unauthenticated MCP request -> 401 challenge pointing at resource metadata
  const r1 = await fetch(B + "/mcp", { method: "POST", headers: H, body: rpc("tools/list") });
  assert.equal(r1.status, 401);
  const challenge = r1.headers.get("www-authenticate");
  assert.match(challenge, /resource_metadata="([^"]+)"/);
  const prm = await (await fetch(challenge.match(/resource_metadata="([^"]+)"/)[1])).json();
  const asMeta = await (await fetch(prm.authorization_servers[0] + "/.well-known/oauth-authorization-server")).json();
  console.log("1. discovery ok:", { resource: prm.resource, authorize: asMeta.authorization_endpoint, register: asMeta.registration_endpoint });

  // 2. Dynamic client registration
  const redirect = "http://localhost:9/callback";
  const reg = await (await fetch(asMeta.registration_endpoint, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ client_name: "Test Client", redirect_uris: [redirect], token_endpoint_auth_method: "none", grant_types: ["authorization_code", "refresh_token"] }) })).json();
  assert.ok(reg.client_id);
  console.log("2. registered client:", reg.client_id.slice(0, 12) + "…");

  // 3. Authorize page with PKCE
  const verifier = crypto.randomBytes(32).toString("base64url");
  const challengeS256 = crypto.createHash("sha256").update(verifier).digest("base64url");
  const q = new URLSearchParams({ response_type: "code", client_id: reg.client_id, redirect_uri: redirect, code_challenge: challengeS256, code_challenge_method: "S256", state: "st123", scope: "zoodex", resource: prm.resource });
  const authUrl = asMeta.authorization_endpoint + "?" + q;
  const page = await fetch(authUrl);
  assert.equal(page.status, 200);
  const cookie = page.headers.getSetCookie().map((c) => c.split(";")[0]).join("; ");
  const html = await page.text();
  const handle = html.match(/name="handle" value="([^"]+)"/)[1];
  assert.match(html, /Test Client/);
  console.log("3. sign-in page ok (shows client name, redirect host)");

  const post = (fields) => fetch(authUrl, { method: "POST", redirect: "manual", headers: { cookie, "content-type": "application/x-www-form-urlencoded" }, body: new URLSearchParams({ handle, ...fields }) });
  const wrong = await post({ action: "verify", mobile: MOBILE, password: "nope" });
  assert.equal(wrong.status, 200);
  assert.match(await wrong.text(), /didn&#39;t accept|didn't accept/);
  console.log("   wrong password -> stays on page with an error");
  const ok = await post({ action: "verify", mobile: MOBILE, password: PASSWORD });
  assert.equal(ok.status, 302);
  const loc = new URL(ok.headers.get("location"));
  assert.equal(loc.searchParams.get("state"), "st123");
  const code = loc.searchParams.get("code");
  console.log("4. signed in, redirected back with code");

  // 4. Token exchange
  const tok = await (await fetch(asMeta.token_endpoint, { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body: new URLSearchParams({ grant_type: "authorization_code", code, redirect_uri: redirect, client_id: reg.client_id, code_verifier: verifier, resource: prm.resource }) })).json();
  assert.ok(tok.access_token && tok.refresh_token, JSON.stringify(tok));
  console.log("5. tokens issued (access + refresh)");

  // 5. MCP with the OAuth token
  const call = async (token, name, args = {}) => {
    const r = await fetch(B + "/mcp", { method: "POST", headers: { ...H, authorization: "Bearer " + token }, body: rpc("tools/call", { name, arguments: args }) });
    return { status: r.status, body: await r.json() };
  };
  const s = await call(tok.access_token, "zoodex_session");
  const sess = JSON.parse(s.body.result.content[0].text);
  assert.equal(sess.logged_in, true);
  assert.equal(sess.stay_logged_in.on, true, "password remembered for auto re-login");
  const prof = await call(tok.access_token, "zoodex_profile");
  assert.equal(JSON.parse(prof.body.result.content[0].text).identity.full_name, "Test User");
  console.log("6. MCP calls with OAuth token: logged in as Test User, stay_logged_in on");

  // 6. Refresh token -> new access token, same session
  const ref = await (await fetch(asMeta.token_endpoint, { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body: new URLSearchParams({ grant_type: "refresh_token", refresh_token: tok.refresh_token, client_id: reg.client_id }) })).json();
  assert.ok(ref.access_token && ref.access_token !== tok.access_token);
  const s2 = JSON.parse((await call(ref.access_token, "zoodex_session")).body.result.content[0].text);
  assert.equal(s2.logged_in, true);
  console.log("7. refreshed token opens the same session");

  // 7. Legacy personal-key path still routes outside OAuth; random bearer is rejected
  const bad = await fetch(B + "/mcp", { method: "POST", headers: { ...H, authorization: "Bearer garbage" }, body: rpc("tools/list") });
  assert.equal(bad.status, 401);
  console.log("8. invalid bearer rejected; ALL OK");
} catch (e) {
  console.error("FAILED:", e);
  console.error(log.split("\n").filter((l) => /error|✘|Error/i.test(l)).slice(-15).join("\n"));
  process.exitCode = 1;
} finally {
  dev.kill();
  api.close();
  fs.rmSync(".wrangler-test.toml", { force: true });
  fs.rmSync("/tmp/zx-oauth-test-state", { recursive: true, force: true });
}
