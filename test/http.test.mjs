// HTTP (Streamable HTTP) mode: token auth, per-user sessions, tools/prompts over the wire.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "zmcp-http-"));
const port = 18000 + Math.floor(Math.random() * 1000);
const TOKEN_A = "aaaaaaaaaaaaaaaaaaaaaaaa", TOKEN_B = "bbbbbbbbbbbbbbbbbbbbbbbb";
const proc = spawn(process.execPath, ["dist/index.js", "--http", `--port=${port}`], {
  env: { ...process.env, ZOODEX_SESSION_FILE: path.join(dir, "session.json"), ZOODEX_HTTP_USERS: `ali:${TOKEN_A},sara:${TOKEN_B}` },
  stdio: ["ignore", "ignore", "pipe"],
});
await new Promise((resolve, reject) => {
  proc.stderr.on("data", (d) => String(d).includes("listening") && resolve());
  proc.on("exit", (c) => reject(new Error(`server exited ${c}`)));
  setTimeout(() => reject(new Error("server did not start")), 10000);
});
const connect = async (url, headers) => {
  const c = new Client({ name: "t", version: "0" });
  await c.connect(new StreamableHTTPClientTransport(new URL(url), headers ? { requestInit: { headers } } : undefined));
  return c;
};

test("rejects missing or wrong tokens", async () => {
  const r1 = await fetch(`http://127.0.0.1:${port}/mcp`, { method: "POST", body: "{}" });
  assert.equal(r1.status, 401);
  const r2 = await fetch(`http://127.0.0.1:${port}/mcp/wrong-token-wrong-token`, { method: "POST", body: "{}" });
  assert.equal(r2.status, 401);
  const h = await fetch(`http://127.0.0.1:${port}/healthz`);
  assert.equal(h.status, 200);
});

test("token in path: tools, guide and prompts work", async () => {
  const c = await connect(`http://127.0.0.1:${port}/mcp/${TOKEN_A}`);
  const { tools } = await c.listTools();
  assert.ok(tools.length > 60);
  assert.ok(tools.some((t) => t.name === "zoodex_guide"));
  const g = await c.callTool({ name: "zoodex_guide", arguments: { topic: "shopping_list_photo" } });
  assert.match(g.content[0].text, /nearest/i);
  const { prompts } = await c.listPrompts();
  assert.ok(prompts.some((p) => p.name === "zoodex_what_to_eat"));
  await c.close();
});

test("bearer header works and each token has its own session", async () => {
  const a = await connect(`http://127.0.0.1:${port}/mcp`, { Authorization: `Bearer ${TOKEN_A}` });
  await a.callTool({ name: "zoodex_set_city", arguments: { city_slug: "kerman" } });
  const b = await connect(`http://127.0.0.1:${port}/mcp/${TOKEN_B}`);
  const sa = JSON.parse((await a.callTool({ name: "zoodex_session", arguments: {} })).content[0].text);
  const sb = JSON.parse((await b.callTool({ name: "zoodex_session", arguments: {} })).content[0].text);
  assert.match(sa.session_file, /users\/ali\/session\.json$/);
  assert.match(sb.session_file, /users\/sara\/session\.json$/);
  await a.close();
  await b.close();
});

test.after(() => {
  proc.kill();
  fs.rmSync(dir, { recursive: true, force: true });
});
