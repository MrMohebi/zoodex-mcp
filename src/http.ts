import crypto from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { ZoodexClient } from "./client.js";
import { config } from "./config.js";
import { buildServer, VERSION } from "./server.js";
import { Session } from "./session.js";

/**
 * Remote MCP over Streamable HTTP, for clients that only take a URL (ChatGPT connectors / apps,
 * claude.ai custom connectors, remote agents).
 *
 * Access is protected by secret tokens; each token is one Zoodex account with its own session:
 *   ZOODEX_HTTP_TOKEN=...                one user, uses the normal session file (same login as stdio)
 *   ZOODEX_HTTP_USERS=ali:tok1,sara:tok2 several users, each in ~/.zoodex-mcp/users/<name>/
 * No token configured: one is generated, saved in ~/.zoodex-mcp/http-token and printed.
 * The token can be sent as the last path segment (/mcp/<token>, handy for ChatGPT "No authentication"
 * connectors), as "Authorization: Bearer <token>", or as ?token=<token>.
 */

interface User {
  name: string;
  session: Session;
  client: ZoodexClient;
}

function loadUsers(): Map<string, User> {
  const users = new Map<string, User>();
  const baseDir = path.dirname(config.sessionFile);
  const multi = (process.env.ZOODEX_HTTP_USERS ?? "").split(",").map((x) => x.trim()).filter(Boolean);
  for (const entry of multi) {
    const i = entry.lastIndexOf(":");
    const name = entry.slice(0, i).replace(/[^\w.-]/g, "_");
    const token = entry.slice(i + 1);
    if (!name || token.length < 16) throw new Error(`ZOODEX_HTTP_USERS entry "${entry}": use name:token with a token of 16+ characters.`);
    const session = new Session(path.join(baseDir, "users", name, "session.json"));
    users.set(token, { name, session, client: new ZoodexClient(session) });
  }
  if (!multi.length) {
    let token = process.env.ZOODEX_HTTP_TOKEN;
    const tokenFile = path.join(baseDir, "http-token");
    if (!token) {
      try {
        token = fs.readFileSync(tokenFile, "utf8").trim();
      } catch {
        token = crypto.randomBytes(24).toString("base64url");
        fs.mkdirSync(baseDir, { recursive: true, mode: 0o700 });
        fs.writeFileSync(tokenFile, token, { mode: 0o600 });
      }
    }
    if (token.length < 16) throw new Error("ZOODEX_HTTP_TOKEN must be at least 16 characters.");
    const session = new Session();
    users.set(token, { name: "owner", session, client: new ZoodexClient(session) });
  }
  return users;
}

function safeEqual(a: string, b: string): boolean {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && crypto.timingSafeEqual(x, y);
}

function findUser(users: Map<string, User>, req: http.IncomingMessage, url: URL): User | undefined {
  const candidates: string[] = [];
  const seg = url.pathname.replace(/^\/mcp\/?/, "").split("/")[0];
  if (seg) candidates.push(decodeURIComponent(seg));
  const auth = req.headers.authorization;
  if (auth?.startsWith("Bearer ")) candidates.push(auth.slice(7).trim());
  const q = url.searchParams.get("token");
  if (q) candidates.push(q);
  for (const c of candidates) for (const [token, user] of users) if (safeEqual(c, token)) return user;
  return undefined;
}

async function readBody(req: http.IncomingMessage): Promise<unknown> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const c of req) {
    size += (c as Buffer).length;
    if (size > 4 * 1024 * 1024) throw new Error("Request body too large");
    chunks.push(c as Buffer);
  }
  const text = Buffer.concat(chunks).toString("utf8");
  return text ? JSON.parse(text) : undefined;
}

export async function startHttp(opts: { port: number; host: string }) {
  const users = loadUsers();

  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url ?? "/", "http://localhost");
    try {
      if (req.method === "GET" && (url.pathname === "/" || url.pathname === "/healthz")) {
        res.writeHead(200, { "Content-Type": "application/json" }).end(JSON.stringify({ name: "zoodex-mcp", version: VERSION, mcp: "/mcp/<token>" }));
        return;
      }
      if (!url.pathname.startsWith("/mcp")) {
        res.writeHead(404).end();
        return;
      }
      const user = findUser(users, req, url);
      if (!user) {
        res.writeHead(401, { "Content-Type": "application/json", "WWW-Authenticate": "Bearer" }).end(JSON.stringify({ error: "invalid or missing token" }));
        return;
      }
      if (req.method !== "POST") {
        // Stateless server: no server-initiated streams or sessions to resume/delete.
        res.writeHead(405, { Allow: "POST" }).end();
        return;
      }
      const body = await readBody(req);
      // Stateless Streamable HTTP: a fresh MCP server per request, bound to this user's Zoodex session.
      const mcp = buildServer(user.session, user.client);
      const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
      res.on("close", () => {
        transport.close().catch(() => undefined);
        mcp.close().catch(() => undefined);
      });
      await mcp.connect(transport);
      await transport.handleRequest(req, res, body);
    } catch (e: any) {
      if (!res.headersSent) res.writeHead(400, { "Content-Type": "application/json" }).end(JSON.stringify({ error: e?.message ?? String(e) }));
    }
  });

  await new Promise<void>((resolve) => server.listen(opts.port, opts.host, resolve));
  const shown = [...users.entries()].map(([token, u]) => `  ${u.name}: http://${opts.host === "0.0.0.0" ? "localhost" : opts.host}:${opts.port}/mcp/${token}`);
  console.error(`zoodex-mcp ${VERSION} listening on http://${opts.host}:${opts.port} (Streamable HTTP)\nMCP URLs (keep them secret, the token is the password):\n${shown.join("\n")}`);
  return server;
}
