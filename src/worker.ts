/**
 * Cloudflare Worker entry: the Zoodex MCP server over Streamable HTTP (stateless per request).
 * No secrets have to be configured on the Worker.
 *
 * How users connect (zero friction): add https://<host>/mcp to the client. The client discovers OAuth
 * (RFC 9728 / 8414), registers itself (DCR or Client ID Metadata Document) and opens the Zoodex
 * sign-in page (/authorize) in the browser. There the user enters their mobile number and an SMS code
 * or password. Done: the client keeps and refreshes the OAuth token by itself.
 *
 * What is stored: the user's Zoodex session (tokens, cart, location, taste profile, saved password)
 * lives in ZOODEX_KV, AES-256-GCM encrypted with a random per-user key. That key exists only inside
 * the OAuth grant's props, which the OAuth library encrypts with the user's own access token, so
 * nothing in KV can be read without a token held by the user's client.
 *
 * Also supported, for clients without OAuth:
 *  - personal key: /mcp/zx_..., "X-Zoodex-Key: zx_..." or "Authorization: Bearer zx_..."
 *  - credentials sent with each request: X-Zoodex-Mobile + X-Zoodex-Password (or Basic auth)
 */
import { OAuthProvider, type OAuthHelpers } from "@cloudflare/workers-oauth-provider";
import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js";
import { ZoodexClient } from "./client.js";
import { withHooks } from "./hooks.js";
import { buildServer, VERSION } from "./server.js";
import { Session } from "./session.js";
import { applyLogin, passwordLogin, rememberPassword } from "./tools/auth.js";
import { normalizeMobile, toLatinDigits } from "./tools/helpers.js";
import { MemoryVfs, withVfs } from "./vfs.js";
import { authErrorResponse, signInPage } from "./worker-signin.js";

interface KV {
  get(key: string): Promise<string | null>;
  put(key: string, value: string, options?: { expirationTtl?: number }): Promise<void>;
  delete(key: string): Promise<void>;
}

export interface Env {
  ZOODEX_KV: KV;
  OAUTH_KV: KV;
  OAUTH_PROVIDER: OAuthHelpers;
  /** Public origin, e.g. https://zoodex.m17i.xyz (OAuth resource identifier). Defaults to the request origin. */
  PUBLIC_URL?: string;
  /** "false" disables header logins (X-Zoodex-Mobile / X-Zoodex-Password). */
  ALLOW_HEADER_LOGIN?: string;
  ZOODEX_API_BASE?: string;
  ZOODEX_CITY?: string;
}

const SESSION_FILE = "/zoodex/session.json";
/** Unused accounts expire after this long; every saved change extends it. */
const STATE_TTL_SECONDS = 365 * 86_400;
const KEY_PREFIX = "zx_";
const SCOPE = "zoodex";
const enc = new TextEncoder();
const dec = new TextDecoder();

// ---------------------------------------------------------------- crypto helpers

const b64 = (u: Uint8Array) => btoa(String.fromCharCode(...u));
const unb64 = (s: string) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
const b64url = (u: Uint8Array) => b64(u).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");

async function sha256Hex(s: string): Promise<string> {
  const d = new Uint8Array(await crypto.subtle.digest("SHA-256", enc.encode(s)));
  return [...d].map((b) => b.toString(16).padStart(2, "0")).join("");
}

/** AES-256-GCM key from a secret. Random personal keys use HKDF; passwords get PBKDF2. */
async function deriveKey(secret: string, salt: string, slow: boolean): Promise<CryptoKey> {
  const info = enc.encode(`zoodex-mcp:${salt}`);
  if (!slow) {
    const base = await crypto.subtle.importKey("raw", enc.encode(secret), "HKDF", false, ["deriveKey"]);
    return crypto.subtle.deriveKey({ name: "HKDF", hash: "SHA-256", salt: info, info }, base, { name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"]);
  }
  const base = await crypto.subtle.importKey("raw", enc.encode(secret), "PBKDF2", false, ["deriveKey"]);
  return crypto.subtle.deriveKey({ name: "PBKDF2", hash: "SHA-256", salt: info, iterations: 100_000 }, base, { name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"]);
}

async function encryptJson(key: CryptoKey, value: unknown): Promise<string> {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ct = new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv }, key, enc.encode(JSON.stringify(value))));
  return `v1.${b64(iv)}.${b64(ct)}`;
}

async function decryptJson<T>(key: CryptoKey, blob: string): Promise<T> {
  const [v, iv, ct] = blob.split(".");
  if (v !== "v1") throw new Error("unknown state format");
  const pt = await crypto.subtle.decrypt({ name: "AES-GCM", iv: unb64(iv) }, key, unb64(ct));
  return JSON.parse(dec.decode(pt)) as T;
}

function json(status: number, body: unknown, headers: Record<string, string> = {}) {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json", ...headers } });
}

const newPersonalKey = () => KEY_PREFIX + b64url(crypto.getRandomValues(new Uint8Array(32)));

function configureEnv(env: Env) {
  // Configuration the shared server code reads from process.env.
  process.env.ZOODEX_SESSION_FILE = SESSION_FILE;
  process.env.ZOODEX_CREDENTIALS = "file";
  process.env.ZOODEX_CREDENTIALS_LABEL = "your encrypted session on this server (only your app's access token can open it)";
  if (env.ZOODEX_API_BASE) process.env.ZOODEX_API_BASE = env.ZOODEX_API_BASE;
  if (env.ZOODEX_CITY) process.env.ZOODEX_CITY = env.ZOODEX_CITY;
}

// ---------------------------------------------------------------- accounts

interface Account {
  kind: "key" | "password";
  stateKey: string;
  key: CryptoKey;
  creds?: { mobile: string; password: string };
}

async function keyAccount(personalKey: string): Promise<Account> {
  const id = await sha256Hex(`zoodex-mcp:key:${personalKey}`);
  return { kind: "key", stateKey: `state:k:${id}`, key: await deriveKey(personalKey, id, false) };
}

/** Personal-key and header logins (clients without OAuth). Returns null when the request carries neither. */
async function legacyAccount(req: Request, url: URL, env: Env): Promise<Account | Response | null> {
  const seg = decodeURIComponent(url.pathname.replace(/^\/mcp\/?/, "").split("/")[0] ?? "");
  const auth = req.headers.get("authorization") ?? "";
  const personal = [seg, req.headers.get("x-zoodex-key") ?? "", auth.startsWith("Bearer ") ? auth.slice(7).trim() : "", url.searchParams.get("key") ?? ""].find((k) => k.startsWith(KEY_PREFIX));
  if (personal) return keyAccount(personal);
  if (seg) return json(404, { error: "Unknown path. Connect to /mcp: your client will open the Zoodex sign-in page." });

  let mobile = req.headers.get("x-zoodex-mobile") ?? "";
  let password = req.headers.get("x-zoodex-password") ?? "";
  if ((!mobile || !password) && auth.startsWith("Basic ")) {
    const raw = atob(auth.slice(6).trim());
    const i = raw.indexOf(":");
    if (i > 0) [mobile, password] = [raw.slice(0, i), raw.slice(i + 1)];
  }
  if (!mobile || !password) return null;
  if (env.ALLOW_HEADER_LOGIN === "false") return json(403, { error: "Header login is disabled on this server." });
  let m: string;
  try {
    m = normalizeMobile(mobile);
  } catch (e: any) {
    return json(400, { error: e.message });
  }
  const id = await sha256Hex(`zoodex-mcp:mobile:${m}`);
  return { kind: "password", stateKey: `state:p:${id}`, key: await deriveKey(`${m}:${password}`, id, true), creds: { mobile: m, password } };
}

// ---------------------------------------------------------------- MCP request

async function handleMcp(req: Request, env: Env, account: Account): Promise<Response> {
  if (req.method !== "POST") return new Response(null, { status: 405, headers: { Allow: "POST" } });
  configureEnv(env);

  let files: Record<string, { data: string; mtime: number }> = {};
  const blob = await env.ZOODEX_KV.get(account.stateKey);
  if (blob) {
    try {
      files = await decryptJson(account.key, blob);
    } catch {
      if (account.kind === "key") return json(401, { error: "This session can't be opened any more. Reconnect the app to sign in again." });
      // Password changed: start fresh; this request logs in with the new password.
    }
  } else if (account.kind === "key") {
    return json(401, { error: "Session expired. Reconnect the app to sign in to Zoodex again." }, { "WWW-Authenticate": `Bearer error="invalid_token"` });
  }

  const mem = new MemoryVfs(files);
  const response = await withHooks({}, () =>
    withVfs(mem, async () => {
      const session = new Session(SESSION_FILE);
      const client = new ZoodexClient(session);
      const server = buildServer(session, client);
      if (account.creds) {
        const { mobile, password } = account.creds;
        const ctx = { server, client, session };
        client.setRelogin(async () => {
          try {
            await passwordLogin(ctx, mobile, password);
            return true;
          } catch {
            return false;
          }
        });
        if (!session.isLoggedIn) {
          try {
            await passwordLogin(ctx, mobile, password);
          } catch (e: any) {
            return json(401, { error: `Zoodex login failed for ${mobile}: ${e?.message ?? e}` });
          }
        }
      }
      const transport = new WebStandardStreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
      await server.connect(transport);
      const res = await transport.handleRequest(req);
      await transport.close().catch(() => undefined);
      return res;
    }),
  );
  if (mem.dirty) await env.ZOODEX_KV.put(account.stateKey, await encryptJson(account.key, mem.files), { expirationTtl: STATE_TTL_SECONDS });
  return response;
}

// ---------------------------------------------------------------- sign-in (/authorize)

/** Zoodex login on the sign-in page; on success stores a fresh encrypted session and returns its key. */
async function zoodexSignIn(env: Env, mobile: string, secret: { code?: string; password?: string }): Promise<{ personalKey: string; mobile: string }> {
  configureEnv(env);
  const mem = new MemoryVfs();
  await withVfs(mem, async () => {
    const session = new Session(SESSION_FILE);
    const client = new ZoodexClient(session);
    const ctx = { server: undefined as any, client, session };
    if (secret.password) {
      await passwordLogin(ctx, mobile, secret.password);
      rememberPassword(ctx, mobile, secret.password); // inside the encrypted state: lets the server log back in
    } else {
      const res = await client.post("v3/login", { mobile, code: toLatinDigits(secret.code ?? "").trim(), card_token: null, invitation_code: null });
      applyLogin(ctx, res, mobile);
    }
  });
  const personalKey = newPersonalKey();
  const acc = await keyAccount(personalKey);
  await env.ZOODEX_KV.put(acc.stateKey, await encryptJson(acc.key, mem.files), { expirationTtl: STATE_TTL_SECONDS });
  return { personalKey, mobile };
}

async function sendCode(env: Env, mobile: string) {
  configureEnv(env);
  await withVfs(new MemoryVfs(), async () => {
    const client = new ZoodexClient(new Session(SESSION_FILE));
    await client.post("v3/login/check", { mobile }, { query: { need_sms: 1 } });
  });
}

async function authorize(req: Request, env: Env): Promise<Response> {
  const oauth = env.OAUTH_PROVIDER;
  try {
    const authRequest = await oauth.parseAuthRequest(req);
    const details = await oauth.describeConsent(authRequest);
    if (req.method === "GET") {
      const consent = await oauth.beginConsent(authRequest);
      consent.headers.set("Content-Type", "text/html; charset=utf-8");
      return new Response(signInPage({ details, handle: consent.handle, step: "mobile" }), { headers: consent.headers });
    }
    if (req.method !== "POST") return new Response(null, { status: 405 });

    const form = await req.formData();
    const handle = String(form.get("handle") ?? "");
    const action = String(form.get("action") ?? "");
    const rawMobile = String(form.get("mobile") ?? "");
    const page = (step: "mobile" | "code" | "password", extra: { mobile?: string; error?: string; info?: string } = {}) =>
      new Response(signInPage({ details, handle, step, ...extra }), { headers: { "Content-Type": "text/html; charset=utf-8", "X-Frame-Options": "DENY", "Cache-Control": "no-store" } });

    if (action === "deny") {
      const denied = await oauth.denyConsent(req, handle);
      return new Response(null, { status: 302, headers: denied.headers });
    }

    let mobile = "";
    if (rawMobile) {
      try {
        mobile = normalizeMobile(rawMobile);
      } catch (e: any) {
        return page("mobile", { error: e.message });
      }
    }

    if (action === "use_password") return page("password", { mobile: mobile || undefined });
    if (action === "send_code") {
      if (!mobile) return page("mobile", { error: "Enter your mobile number. · شماره موبایل رو وارد کن." });
      try {
        await sendCode(env, mobile);
      } catch (e: any) {
        return page("mobile", { mobile, error: `Couldn't send the code: ${e?.message ?? e}. You can use your password instead.` });
      }
      return page("code", { mobile });
    }
    if (action === "verify") {
      const code = String(form.get("code") ?? "");
      const password = String(form.get("password") ?? "");
      if (!mobile) return page("mobile", { error: "Enter your mobile number." });
      let signedIn: { personalKey: string; mobile: string };
      try {
        signedIn = await zoodexSignIn(env, mobile, password ? { password } : { code });
      } catch (e: any) {
        return page(password ? "password" : "code", { mobile, error: `Zoodex didn't accept that: ${e?.message ?? e}` });
      }
      const approved = await oauth.approveConsent(req, handle, { scope: authRequest.scope.length ? authRequest.scope : [SCOPE] });
      const { redirectTo } = await oauth.completeAuthorization({
        request: approved.request,
        userId: await sha256Hex(`zoodex-mcp:mobile:${signedIn.mobile}`),
        metadata: { mobile_hint: `${signedIn.mobile.slice(0, 4)}***${signedIn.mobile.slice(-4)}` },
        scope: approved.request.scope.length ? approved.request.scope : [SCOPE],
        props: { personalKey: signedIn.personalKey },
      });
      approved.headers.set("Location", redirectTo);
      return new Response(null, { status: 302, headers: approved.headers });
    }
    return page("mobile");
  } catch (e) {
    return authErrorResponse(e);
  }
}

// ---------------------------------------------------------------- landing page

const LANDING = (host: string) => `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Zoodex MCP</title><style>
:root{--bg:#fff;--fg:#1b1b21;--muted:#5d5d6b;--card:#f4f4f8;--accent:#3b4cca}
@media (prefers-color-scheme:dark){:root{--bg:#121218;--fg:#ececf1;--muted:#a3a3b2;--card:#1d1d26;--accent:#8a96ff}}
body{margin:0;background:var(--bg);color:var(--fg);font:16px/1.6 system-ui,-apple-system,"Segoe UI",sans-serif}
main{max-width:720px;margin:0 auto;padding:40px 16px}h1{margin:0 0 4px}p,li{color:var(--muted)}
pre{background:var(--card);padding:14px;border-radius:10px;overflow-x:auto;font-size:14px}code{font-size:14px}a{color:var(--accent)}
</style></head><body><main>
<h1>Zoodex MCP</h1>
<p>MCP server for <a href="https://zoodex.ir">Zoodex</a>: food &amp; grocery search, best deals, cart, checkout, wallet, orders, shopping-list photos and fair food scores. Version ${VERSION}.</p>
<h2>Connect</h2>
<p>Add this URL to your AI app. It opens a Zoodex sign-in page (SMS code or password), and you stay logged in:</p>
<pre>https://${host}/mcp</pre>
<p><b>ChatGPT</b>: Settings → Apps &amp; Connectors → Advanced → Developer mode → Create → paste the URL, Authentication: <b>OAuth</b>.</p>
<p><b>Claude</b> (claude.ai / Desktop): Settings → Connectors → Add custom connector → paste the URL.</p>
<p><b>Claude Code</b>:</p>
<pre>claude mcp add --transport http zoodex https://${host}/mcp</pre>
<p><b>Codex</b>:</p>
<pre>codex mcp add zoodex --url https://${host}/mcp
codex mcp login zoodex</pre>
<p>Source, local install and docs: <a href="https://github.com/MrMohebi/zoodex-mcp">github.com/MrMohebi/zoodex-mcp</a></p>
</main></body></html>`;

// ---------------------------------------------------------------- wiring

let provider: OAuthProvider<Env> | undefined;
let providerOrigin = "";

function getProvider(origin: string): OAuthProvider<Env> {
  if (provider && providerOrigin === origin) return provider;
  providerOrigin = origin;
  provider = new OAuthProvider<Env>({
    apiRoute: "/mcp",
    apiHandler: {
      async fetch(req: Request, env: Env, ctx: any) {
        const key = ctx?.props?.personalKey;
        if (typeof key !== "string") return json(401, { error: "Invalid grant." });
        return handleMcp(req, env, await keyAccount(key));
      },
    },
    defaultHandler: {
      async fetch(req: Request, env: Env) {
        const url = new URL(req.url);
        if (url.pathname === "/authorize") return authorize(req, env);
        if (req.method === "GET" && url.pathname === "/") return new Response(LANDING(url.host), { headers: { "Content-Type": "text/html; charset=utf-8" } });
        return json(404, { error: "not found" });
      },
    } as any,
    authorizeEndpoint: "/authorize",
    tokenEndpoint: "/oauth/token",
    clientRegistrationEndpoint: "/oauth/register",
    clientIdMetadataDocumentEnabled: true,
    scopesSupported: [SCOPE, "offline_access"],
    requiredScopes: [SCOPE],
    resourceMetadata: { resource: `${origin}/mcp`, authorization_servers: [origin] },
    // Stay signed in: a grant lives while the client keeps using it (refreshed at least every 90 days).
    refreshTokenTTL: 365 * 86_400,
    refreshTokenIdleTTL: 90 * 86_400,
  } as any);
  return provider;
}

export default {
  async fetch(req: Request, env: Env, ctx: any): Promise<Response> {
    const url = new URL(req.url);
    if (url.pathname === "/healthz") return json(200, { name: "zoodex-mcp", version: VERSION, runtime: "cloudflare-workers", auth: "oauth" });
    if (url.pathname.startsWith("/mcp")) {
      const legacy = await legacyAccount(req, url, env);
      if (legacy instanceof Response) return legacy;
      if (legacy) return handleMcp(req, env, legacy);
    }
    const origin = (env.PUBLIC_URL ?? url.origin).replace(/\/+$/, "");
    try {
      return await getProvider(origin).fetch(req, env, ctx);
    } catch (e) {
      console.error("worker error", e instanceof Error ? e.stack : e);
      return json(500, { error: "server_error", error_description: e instanceof Error ? e.message : String(e) });
    }
  },
};
