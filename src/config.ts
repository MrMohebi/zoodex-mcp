import os from "node:os";
import path from "node:path";

const env = process.env;

/**
 * Runtime configuration. Everything can be overridden with environment variables
 * so the same build works against production, staging or a local backend.
 */
export const config = {
  /** Base URL of the Zoodex REST API (must end with a slash). */
  apiBase: withTrailingSlash(env.ZOODEX_API_BASE ?? "https://api.zoodex.ir/api/"),
  /** Public web app. Payment gateways redirect back here after a payment. */
  webUrl: (env.ZOODEX_WEB_URL ?? "https://zoodex.ir").replace(/\/+$/, ""),
  /** Where tokens, cart token, city and location are persisted between runs. */
  get sessionFile(): string {
    return env.ZOODEX_SESSION_FILE ?? path.join(os.homedir(), ".zoodex-mcp", "session.json");
  },
  /** City used until the user picks one. */
  defaultCity: env.ZOODEX_CITY ?? "kerman",
  /** 1 = desktop web, 2 = mobile web (same value the web app sends in the `device` header). */
  device: env.ZOODEX_DEVICE ?? "1",
  /**
   * OAuth client used by the web app to exchange a refresh token for a new access token
   * (POST v1/login, grant_type=refresh_token). These are the public browser-client
   * credentials the zoodex.ir web app itself uses.
   */
  oauthClientId: env.ZOODEX_CLIENT_ID ?? "2",
  oauthClientSecret: env.ZOODEX_CLIENT_SECRET ?? "OmUDTTZbpbAqDuVTauWlvhZrpAXTM27160NGonZY",
  /** Optional: seed the session with tokens copied from the browser (localStorage "token"). */
  bootstrapAccessToken: env.ZOODEX_ACCESS_TOKEN,
  bootstrapRefreshToken: env.ZOODEX_REFRESH_TOKEN,
  /** Request timeout in ms. */
  timeoutMs: Number(env.ZOODEX_TIMEOUT_MS ?? 20000),
};

function withTrailingSlash(url: string): string {
  return url.endsWith("/") ? url : `${url}/`;
}

/** Defaults for the city of Kerman, used when nothing else is known about the location. */
export const FALLBACK_CITY = {
  slug: "kerman",
  title: "کرمان",
  latitude: "30.287625",
  longitude: "57.052691",
};
