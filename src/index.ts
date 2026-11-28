#!/usr/bin/env node
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { ZoodexClient } from "./client.js";
import { startHttp } from "./http.js";
import { buildServer, VERSION } from "./server.js";
import { Session } from "./session.js";

/**
 * zoodex-mcp            stdio (Claude Code, Claude Desktop, Codex, Cursor, ...)
 * zoodex-mcp --http     Streamable HTTP on ZOODEX_HTTP_PORT (default 8787), for ChatGPT and other URL-based clients
 */
async function main() {
  const args = process.argv.slice(2);
  if (args.includes("--version")) {
    console.log(VERSION);
    return;
  }
  if (args.includes("--http") || process.env.ZOODEX_TRANSPORT === "http") {
    const portArg = args.find((a) => a.startsWith("--port="))?.split("=")[1];
    await startHttp({
      port: Number(portArg ?? process.env.ZOODEX_HTTP_PORT ?? process.env.PORT ?? 8787),
      host: process.env.ZOODEX_HTTP_HOST ?? (args.includes("--public") ? "0.0.0.0" : "127.0.0.1"),
    });
    return;
  }
  const session = new Session();
  const client = new ZoodexClient(session);
  const server = buildServer(session, client);
  await server.connect(new StdioServerTransport());
  console.error(`zoodex-mcp ${VERSION} running on stdio (session: ${session.file})`);
}

main().catch((e) => {
  console.error("zoodex-mcp failed to start:", e);
  process.exit(1);
});
