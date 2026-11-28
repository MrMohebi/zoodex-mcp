import { spawnSync } from "node:child_process";
import path from "node:path";
import { vfs } from "./vfs.js";

/**
 * Saved login password, so the server can log back in by itself when the refresh token
 * is expired or revoked. Stored in the OS credential store, never in session.json:
 *   - macOS: Keychain (`security`), service "zoodex-mcp", account = mobile
 *   - Linux: Secret Service (`secret-tool`), attributes service=zoodex-mcp account=<mobile>
 *   - otherwise: ~/.zoodex-mcp/credentials.json with file mode 0600 (reported as "file")
 */

const SERVICE = "zoodex-mcp";
export type CredentialStore = "keychain" | "secret-service" | "file" | "external";

/**
 * "external": credentials are supplied by the deployment (Cloudflare Worker secrets or request headers),
 * so nothing is saved by the server itself.
 */
const externalMode = () => process.env.ZOODEX_CREDENTIALS === "external";
/** "file": always use the file store (the Cloudflare Worker, where that file lives in the user's encrypted state). */
const fileOnlyMode = () => process.env.ZOODEX_CREDENTIALS === "file";

function run(cmd: string, args: string[], input?: string) {
  const r = spawnSync(cmd, args, { input, encoding: "utf8", timeout: 10_000 });
  return { ok: r.status === 0 && !r.error, out: (r.stdout ?? "").trim() };
}

const hasCmd = (cmd: string) => run("/usr/bin/env", ["which", cmd]).ok;

function fileStore(dir: string) {
  const file = path.join(dir, "credentials.json");
  const read = (): Record<string, string> => {
    try {
      return JSON.parse(vfs().read(file) ?? "{}");
    } catch {
      return {};
    }
  };
  const write = (data: Record<string, string>) => vfs().write(file, JSON.stringify(data));
  return { file, read, write };
}

export function savePassword(dir: string, mobile: string, password: string): CredentialStore {
  if (externalMode()) return "external";
  if (!fileOnlyMode() && process.platform === "darwin" && hasCmd("security")) {
    // -U updates an existing item. The password is passed as an argument (not through a shell).
    if (run("security", ["add-generic-password", "-U", "-s", SERVICE, "-a", mobile, "-l", "Zoodex MCP login", "-w", password]).ok) return "keychain";
  }
  if (!fileOnlyMode() && process.platform === "linux" && hasCmd("secret-tool")) {
    if (run("secret-tool", ["store", "--label=Zoodex MCP login", "service", SERVICE, "account", mobile], password).ok) return "secret-service";
  }
  const fsStore = fileStore(dir);
  const data = fsStore.read();
  data[mobile] = Buffer.from(password, "utf8").toString("base64");
  fsStore.write(data);
  return "file";
}

export function loadPassword(dir: string, mobile: string, store: CredentialStore): string | undefined {
  if (store === "external") return undefined;
  if (store === "keychain") {
    const r = run("security", ["find-generic-password", "-s", SERVICE, "-a", mobile, "-w"]);
    return r.ok && r.out ? r.out : undefined;
  }
  if (store === "secret-service") {
    const r = run("secret-tool", ["lookup", "service", SERVICE, "account", mobile]);
    return r.ok && r.out ? r.out : undefined;
  }
  const v = fileStore(dir).read()[mobile];
  return v ? Buffer.from(v, "base64").toString("utf8") : undefined;
}

export function deletePassword(dir: string, mobile: string, store: CredentialStore): void {
  if (store === "external") return;
  if (store === "keychain") run("security", ["delete-generic-password", "-s", SERVICE, "-a", mobile]);
  else if (store === "secret-service") run("secret-tool", ["clear", "service", SERVICE, "account", mobile]);
  else {
    const fsStore = fileStore(dir);
    const data = fsStore.read();
    delete data[mobile];
    fsStore.write(data);
  }
}

const FILE_LABEL = () => process.env.ZOODEX_CREDENTIALS_LABEL;

export const storeDescription: Record<CredentialStore, string> = {
  keychain: "macOS Keychain (item 'zoodex-mcp')",
  "secret-service": "the system keyring (Secret Service)",
  get file() {
    return FILE_LABEL() ?? "~/.zoodex-mcp/credentials.json (file mode 0600; no OS keychain was available)";
  },
  external: "the server configuration (Worker secrets or your request headers); the server stores no password itself",
};
