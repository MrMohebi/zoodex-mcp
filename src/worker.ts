/**
 * Cloudflare Worker entry: the Zoodex MCP server over Streamable HTTP, stateless per request.
 * No secrets have to be configured on the Worker.
 *
 * How users connect:
 *  1. Open https://<host>/mcp (no key) in any MCP client and log in with the normal tools
 *     (zoodex_login_password, or zoodex_login_start + zoodex_login_verify).
 *  2. On a successful login the Worker creates a random personal key and returns the personal URL
 *     https://<host>/mcp/<key>. The user keeps that key on their side (ChatGPT connector URL,
 *     Claude Code / Codex config, or an "X-Zoodex-Key" / "Authorization: Bearer" header).
 *  3. Every request carries the key. The Worker loads that user's state from KV, decrypts it with a
 *     key derived from the personal key, runs the tools (tokens are refreshed and rotated as needed)
 *     and saves the state back, encrypted. KV holds nothing readable without the user's key.
 *
 * Optional: clients that can send headers may instead send X-Zoodex-Mobile + X-Zoodex-Password
 * (or Basic auth) on every request; the password then stays on the user's PC.
 */
import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js";
import { ZoodexClient } from "./client.js";
import { withHooks } from "./hooks.js";
import { buildServer, VERSION } from "./server.js";
import { Session } from "./session.js";
import { passwordLogin } from "./tools/auth.js";
import { normalizeMobile } from "./tools/helpers.js";
import { MemoryVfs, withVfs } from "./vfs.js";

interface KV {
  get(key: string): Promise<string | null>;
  put(key: string, value: string, options?: { expirationTtl?: number }): Promise<void>;
  delete(key: string): Promise<void>;
}

export interface Env {
  ZOODEX_KV: KV;
  /** "false" disables header logins (X-Zoodex-Mobile / X-Zoodex-Password). */
  ALLOW_HEADER_LOGIN?: string;
  ZOODEX_API_BASE?: string;
  ZOODEX_CITY?: string;
}

const SESSION_FILE = "/zoodex/session.json";
/** Unused accounts expire after this long; every saved change extends it. */
const STATE_TTL_SECONDS = 180 * 86_400;
const KEY_PREFIX = "zx_";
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

/** AES-256-GCM key from a secret. The personal key is 256 random bits, so plain HKDF is enough; passwords get PBKDF2. */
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

// ---------------------------------------------------------------- accounts

interface Account {
  kind: "key" | "anonymous" | "password";
  stateKey?: string;
  key?: CryptoKey;
  /** Personal key (only for new logins on anonymous requests, to hand back to the user). */
  newKey?: string;
  creds?: { mobile: string; password: string };
}

async function keyAccount(personalKey: string): Promise<Account> {
  const id = await sha256Hex(`zoodex-mcp:key:${personalKey}`);
  return { kind: "key", stateKey: `state:k:${id}`, key: await deriveKey(personalKey, id, false) };
}

async function resolveAccount(req: Request, url: URL, env: Env): Promise<Account | Response> {
  const seg = decodeURIComponent(url.pathname.replace(/^\/mcp\/?/, "").split("/")[0] ?? "");
  const auth = req.headers.get("authorization") ?? "";
  const personal = [seg, req.headers.get("x-zoodex-key") ?? "", auth.startsWith("Bearer ") ? auth.slice(7).trim() : "", url.searchParams.get("key") ?? ""].find((k) => k.startsWith(KEY_PREFIX));
  if (personal) return keyAccount(personal);
  if (seg) return json(401, { error: "Unknown key in URL. Connect to /mcp without a key and log in to get a personal URL." });

  // Optional: credentials sent with each request.
  let mobile = req.headers.get("x-zoodex-mobile") ?? "";
  let password = req.headers.get("x-zoodex-password") ?? "";
  if ((!mobile || !password) && auth.startsWith("Basic ")) {
    const raw = atob(auth.slice(6).trim());
    const i = raw.indexOf(":");
    if (i > 0) [mobile, password] = [raw.slice(0, i), raw.slice(i + 1)];
  }
  if (mobile && password) {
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

  // No key yet: browsing works; logging in creates a personal key.
  const raw = crypto.getRandomValues(new Uint8Array(32));
  return { kind: "anonymous", newKey: KEY_PREFIX + b64url(raw) };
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
<h2>Connect in 2 steps</h2>
<ol>
<li>Add <code>https://${host}/mcp</code> to your client and ask it to <b>log you in to Zoodex</b> (password or SMS code).</li>
<li>The login answer contains your <b>personal URL</b> <code>https://${host}/mcp/zx_…</code>. Replace the first URL with it. That's it: you stay logged in.</li>
</ol>
<h2>Clients</h2>
<p><b>ChatGPT</b>: Settings → Apps &amp; Connectors → Advanced → Developer mode → Create. URL as above, Authentication: No authentication.</p>
<p><b>Claude Code</b>:</p>
<pre>claude mcp add --transport http zoodex https://${host}/mcp/zx_…</pre>
<p><b>Codex</b> (<code>~/.codex/config.toml</code>):</p>
<pre>[mcp_servers.zoodex]
url = "https://${host}/mcp/zx_…"</pre>
<p>Your personal key works like a password: keep it private. Zoodex tokens are stored encrypted with it and can't be read without it.</p>
<p>Source, local install and docs: <a href="https://github.com/MrMohebi/zoodex-mcp">github.com/MrMohebi/zoodex-mcp</a></p>
</main></body></html>`;

// ---------------------------------------------------------------- handler

export default {
  async fetch(req: Request, env: Env): Promise<Response> {
    const url = new URL(req.url);
    if (req.method === "GET" && url.pathname === "/") return new Response(LANDING(url.host), { headers: { "Content-Type": "text/html; charset=utf-8" } });
    if (url.pathname === "/healthz") return json(200, { name: "zoodex-mcp", version: VERSION, runtime: "cloudflare-workers" });
    if (!url.pathname.startsWith("/mcp")) return json(404, { error: "not found" });
    if (req.method !== "POST") return new Response(null, { status: 405, headers: { Allow: "POST" } });

    // Configuration the shared server code reads from process.env.
    process.env.ZOODEX_SESSION_FILE = SESSION_FILE;
    process.env.ZOODEX_CREDENTIALS = "file";
    process.env.ZOODEX_CREDENTIALS_LABEL = "your encrypted session on this server (readable only with your personal key)";
    if (env.ZOODEX_API_BASE) process.env.ZOODEX_API_BASE = env.ZOODEX_API_BASE;
    if (env.ZOODEX_CITY) process.env.ZOODEX_CITY = env.ZOODEX_CITY;

    let account = await resolveAccount(req, url, env);
    if (account instanceof Response) return account;

    let files: Record<string, { data: string; mtime: number }> = {};
    if (account.stateKey && account.key) {
      const blob = await env.ZOODEX_KV.get(account.stateKey);
      if (blob) {
        try {
          files = await decryptJson(account.key, blob);
        } catch {
          if (account.kind === "key") return json(401, { error: "This personal key can't open its session. Log in again at /mcp to get a new personal URL." });
          // Password changed: start fresh; the request logs in with the new password.
        }
      } else if (account.kind === "key") {
        return json(401, { error: "Unknown or expired personal key. Connect to /mcp without a key and log in to get a new personal URL." });
      }
    }

    const host = url.host;
    const mem = new MemoryVfs(files);
    const acc = account;
    const hooks = {
      loginExtras: (): Record<string, unknown> => {
        if (acc.kind !== "anonymous" || !acc.newKey) return {};
        return {
          personal_mcp_url: `https://${host}/mcp/${acc.newKey}`,
          personal_key: acc.newKey,
          important:
            "Tell the user to replace the server URL in their client with personal_mcp_url (or send personal_key as an 'X-Zoodex-Key' header). " +
            "It keeps them logged in. It works like a password: keep it private. Without it the login is not kept.",
        };
      },
    };

    let loggedInAnonymously = false;
    const response = await withHooks(hooks, () =>
      withVfs(mem, async () => {
        const session = new Session(SESSION_FILE);
        const client = new ZoodexClient(session);
        const server = buildServer(session, client);
        if (acc.creds) {
          const { mobile, password } = acc.creds;
          const ctx = { server, client, session };
          client.setRelogin(async () => {
            try {
              await passwordLogin(ctx, mobile, password);
              return true;
            } catch {
              return false;
            }
          });
          // First use (or new password): prove the credentials before keeping any state.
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
        loggedInAnonymously = acc.kind === "anonymous" && session.isLoggedIn;
        return res;
      }),
    );

    // Anonymous request that logged in: its state becomes the new personal account.
    if (loggedInAnonymously && acc.newKey) {
      account = await keyAccount(acc.newKey);
      acc.stateKey = account.stateKey;
      acc.key = account.key;
    }
    if (acc.stateKey && acc.key && (mem.dirty || loggedInAnonymously)) {
      await env.ZOODEX_KV.put(acc.stateKey, await encryptJson(acc.key, mem.files), { expirationTtl: STATE_TTL_SECONDS });
    }
    return response;
  },
};
