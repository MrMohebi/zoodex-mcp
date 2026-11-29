import qs from "qs";
import { config } from "./config.js";
import { Session } from "./session.js";

export type AuthMode = "none" | "optional" | "required";
export type HttpMethod = "GET" | "POST" | "PATCH" | "DELETE";

export interface RequestOptions {
  query?: Record<string, unknown>;
  body?: unknown;
  /** none: never send a token. optional: send it if logged in. required: fail fast when logged out. */
  auth?: AuthMode;
  headers?: Record<string, string>;
  /** Skip the G-Latitude / G-Longitude / cityslug headers (some map endpoints don't want them). */
  skipGlobalHeaders?: boolean;
}

export class ZoodexApiError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly body?: unknown,
    readonly path?: string,
  ) {
    super(message);
    this.name = "ZoodexApiError";
  }
}

export class NotLoggedInError extends Error {
  constructor() {
    super("You are not logged in to Zoodex. Call zoodex_login_start with your mobile number, then zoodex_login_verify with the SMS code (or password).");
    this.name = "NotLoggedInError";
  }
}

/** Seconds before expiry at which the access token is refreshed proactively. */
const REFRESH_LEEWAY_SECONDS = 120;

/**
 * HTTP client for the Zoodex API. Mirrors the web app's fetch layer
 * (`useZoodexApi` + `useFetchApi`): same headers, same `qs` bracket encoding,
 * Bearer auth, and a refresh-token flow on 401 — except that the original request
 * is retried with its real method and body (the web layer always retries as GET).
 */
export class ZoodexClient {
  private refreshing: Promise<boolean> | null = null;
  private relogging: Promise<boolean> | null = null;
  private reloginFn?: () => Promise<boolean>;

  constructor(readonly session: Session) {}

  /** Register a way to log in again without the user (saved password). Used when the refresh token is dead. */
  setRelogin(fn: () => Promise<boolean>): void {
    this.reloginFn = fn;
  }

  /** Log in again with the saved password, once at a time. */
  relogin(): Promise<boolean> {
    if (!this.reloginFn || !this.session.state.rememberedLogin) return Promise.resolve(false);
    if (this.relogging) return this.relogging;
    this.relogging = this.reloginFn()
      .catch(() => false)
      .finally(() => {
        this.relogging = null;
      });
    return this.relogging;
  }

  get(path: string, opts: Omit<RequestOptions, "body"> = {}) {
    return this.request("GET", path, opts);
  }
  post(path: string, body?: unknown, opts: Omit<RequestOptions, "body"> = {}) {
    return this.request("POST", path, { ...opts, body });
  }
  patch(path: string, body?: unknown, opts: Omit<RequestOptions, "body"> = {}) {
    return this.request("PATCH", path, { ...opts, body });
  }
  delete(path: string, body?: unknown, opts: Omit<RequestOptions, "body"> = {}) {
    return this.request("DELETE", path, { ...opts, body });
  }

  async request<T = any>(method: HttpMethod, path: string, opts: RequestOptions = {}): Promise<T> {
    // Cart writes are serialized per cart: the backend locks the cart, so parallel adds pile up and time out.
    if (method !== "GET" && /^\/?v3\/order-cart\//.test(path)) {
      const cartToken = (opts.body as any)?.cart_token ?? (opts.query as any)?.cart_token ?? this.session.state.cartToken ?? this.session.file;
      return withCartLock(String(cartToken), () => this.requestOnce<T>(method, path, opts));
    }
    if (method !== "GET") return this.requestOnce<T>(method, path, opts);
    // Reads are safe to repeat: retry once on a network error / timeout.
    try {
      return await this.requestOnce<T>(method, path, opts);
    } catch (e) {
      if (e instanceof ZoodexApiError && e.status === 0) return this.requestOnce<T>(method, path, opts);
      throw e;
    }
  }

  private async requestOnce<T = any>(method: HttpMethod, path: string, opts: RequestOptions = {}): Promise<T> {
    const auth = opts.auth ?? "none";
    if (auth === "required" && !this.session.isLoggedIn && !(await this.relogin())) throw new NotLoggedInError();

    if (auth !== "none" && this.session.isLoggedIn && this.tokenExpiresSoon()) {
      await this.refreshAccessToken();
    }

    const first = await this.send(method, path, opts, auth);
    if (first.status !== 401 || auth === "none" || !this.session.isLoggedIn) {
      return this.handle<T>(first, path);
    }
    if (!this.session.state.refreshToken) {
      // Token rejected and nothing to refresh with: try the saved password, else public endpoints work anonymously.
      if (await this.relogin()) return this.handle<T>(await this.send(method, path, opts, auth), path);
      if (auth === "optional") return this.handle<T>(await this.send(method, path, opts, "none"), path);
      return this.handle<T>(first, path);
    }

    // Access token rejected: refresh once (or log in again with the saved password) and replay the same request.
    const refreshed = (await this.refreshAccessToken()) || (await this.relogin());
    if (!refreshed) {
      if (auth === "optional") {
        // Public endpoint: retry anonymously instead of failing.
        return this.handle<T>(await this.send(method, path, opts, "none"), path);
      }
      throw new ZoodexApiError("Your Zoodex session expired and could not be refreshed. Please log in again with zoodex_login_start.", 401, undefined, path);
    }
    return this.handle<T>(await this.send(method, path, opts, auth), path);
  }

  /**
   * Exchange the refresh token for a new token pair (same call as the web app's
   * `useRefreshTokenService`). Concurrent callers share one in-flight refresh.
   */
  refreshAccessToken(): Promise<boolean> {
    if (this.refreshing) return this.refreshing;
    const refreshToken = this.session.state.refreshToken;
    if (!refreshToken) return Promise.resolve(false);

    this.refreshing = (async () => {
      try {
        const res = await this.send(
          "POST",
          "v1/login",
          {
            body: {
              grant_type: "refresh_token",
              refresh_token: refreshToken,
              client_id: config.oauthClientId,
              client_secret: config.oauthClientSecret,
            },
          },
          "none",
        );
        if (!res.ok) {
          // Refresh token expired/revoked: drop the tokens but keep the account so a saved password can log back in.
          if (res.status === 400 || res.status === 401) this.session.clearTokens();
          return false;
        }
        const json: any = await res.json().catch(() => ({}));
        const data = json?.data ?? json;
        if (!data?.access_token) return false;
        this.session.setTokens(data.access_token, data.refresh_token ?? refreshToken);
        return true;
      } catch {
        return false;
      } finally {
        this.refreshing = null;
      }
    })();
    return this.refreshing;
  }

  /** Decoded `exp` of the current access token (JWT), or undefined if it isn't a JWT. */
  tokenExpiry(): Date | undefined {
    const token = this.session.state.accessToken;
    if (!token) return undefined;
    const exp = decodeJwtExp(token);
    return exp ? new Date(exp * 1000) : undefined;
  }

  private tokenExpiresSoon(): boolean {
    const exp = this.tokenExpiry();
    if (!exp || !this.session.state.refreshToken) return false;
    return exp.getTime() - Date.now() < REFRESH_LEEWAY_SECONDS * 1000;
  }

  private async send(method: HttpMethod, path: string, opts: RequestOptions, auth: AuthMode): Promise<Response> {
    const headers: Record<string, string> = { Accept: "application/json", ...(opts.headers ?? {}) };
    if (!opts.skipGlobalHeaders) {
      const { latitude, longitude } = this.session.coordinates;
      headers.cityslug = this.session.citySlug;
      headers.device = config.device;
      headers["G-Latitude"] = String(latitude);
      headers["G-Longitude"] = String(longitude);
    }
    if (auth !== "none" && this.session.state.accessToken) {
      headers.Authorization = `Bearer ${this.session.state.accessToken}`;
    }

    let body: string | undefined;
    if (opts.body !== undefined && method !== "GET") {
      headers["Content-Type"] = "application/json";
      body = JSON.stringify(opts.body);
    }

    const query = opts.query ? qs.stringify(opts.query, { arrayFormat: "brackets", skipNulls: true }) : "";
    const url = config.apiBase + path.replace(/^\/+/, "") + (query ? `?${query}` : "");

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), config.timeoutMs);
    try {
      return await fetch(url, { method, headers, body, signal: controller.signal });
    } catch (e: any) {
      const reason = e?.name === "AbortError" ? `timed out after ${config.timeoutMs}ms` : e?.message ?? String(e);
      throw new ZoodexApiError(`Network error calling ${method} ${path}: ${reason}`, 0, undefined, path);
    } finally {
      clearTimeout(timer);
    }
  }

  private async handle<T>(res: Response, path: string): Promise<T> {
    const text = await res.text();
    let json: any = undefined;
    if (text) {
      try {
        json = JSON.parse(text);
      } catch {
        json = text;
      }
    }
    if (!res.ok) {
      if (res.status === 401) {
        throw new ZoodexApiError("Unauthenticated: please log in with zoodex_login_start / zoodex_login_verify.", 401, json, path);
      }
      throw new ZoodexApiError(extractMessage(json) ?? `HTTP ${res.status} from ${path}`, res.status, json, path);
    }
    return json as T;
  }
}

/** One queue of writes per cart token (shared by every client in this process). */
const cartLocks = new Map<string, Promise<unknown>>();

function withCartLock<T>(key: string, fn: () => Promise<T>): Promise<T> {
  const prev = cartLocks.get(key) ?? Promise.resolve();
  const run = prev.then(fn, fn);
  const tail = run.catch(() => undefined);
  cartLocks.set(key, tail);
  tail.then(() => {
    if (cartLocks.get(key) === tail) cartLocks.delete(key);
  });
  return run;
}

/** True for a network error or timeout (the request may or may not have reached the server). */
export function isNetworkError(e: unknown): boolean {
  return e instanceof ZoodexApiError && e.status === 0;
}

/** Pull a human-readable message out of Laravel-style error bodies. */
export function extractMessage(body: any): string | undefined {
  if (!body) return undefined;
  if (typeof body === "string") return body.slice(0, 500);
  const parts: string[] = [];
  const push = (v: unknown) => {
    if (typeof v === "string" && v.trim()) parts.push(v.trim());
    else if (Array.isArray(v)) v.forEach(push);
    else if (v && typeof v === "object") Object.values(v).forEach(push);
  };
  push(body.message);
  if (body.errors) push(body.errors);
  return parts.length ? [...new Set(parts)].join(" | ") : undefined;
}

function decodeJwtExp(token: string): number | undefined {
  const parts = token.split(".");
  if (parts.length !== 3) return undefined;
  try {
    const payload = JSON.parse(Buffer.from(parts[1].replace(/-/g, "+").replace(/_/g, "/"), "base64").toString("utf8"));
    return typeof payload.exp === "number" ? payload.exp : undefined;
  } catch {
    return undefined;
  }
}
