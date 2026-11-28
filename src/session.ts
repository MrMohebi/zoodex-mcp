import fs from "node:fs";
import path from "node:path";
import { config, FALLBACK_CITY } from "./config.js";

export interface SessionCity {
  slug: string;
  title?: string;
  latitude?: string;
  longitude?: string;
}

export interface SessionLocation {
  latitude: string;
  longitude: string;
  label?: string;
}

export interface SessionUser {
  mobile?: string;
  full_name?: string;
  default_address_id?: number;
}

export interface SessionData {
  accessToken?: string;
  refreshToken?: string;
  /** Cart token. For logged-in users this comes from identity.cart_token. */
  cartToken?: string;
  /** Guest cart token kept so it can be merged into the account at login. */
  guestCartToken?: string;
  city: SessionCity;
  location?: SessionLocation;
  /** Address used for delivery at checkout. */
  addressId?: number;
  user?: SessionUser;
  /** Password saved in the OS credential store for automatic re-login (the password itself is never stored here). */
  rememberedLogin?: { mobile: string; store: "keychain" | "secret-service" | "file"; since: string };
  /** Last login step, so verify can be called without repeating the mobile number. */
  pendingLogin?: { mobile: string; isNew: boolean; codeLength?: number; at: string };
  updatedAt?: string;
}

/** Small JSON file store for everything that must survive between MCP client restarts. */
export class Session {
  private data: SessionData;
  /** mtime of the file when we last read or wrote it: another process (stdio + HTTP servers) may update it. */
  private seenMtime = 0;

  constructor(readonly file: string = config.sessionFile) {
    this.data = this.load();
    if (config.bootstrapAccessToken && !this.data.accessToken) {
      this.data.accessToken = config.bootstrapAccessToken;
      this.data.refreshToken = config.bootstrapRefreshToken ?? this.data.refreshToken;
      this.save();
    }
  }

  get state(): Readonly<SessionData> {
    this.syncFromDisk();
    return this.data;
  }

  /** Reload if another process wrote the session file since we last saw it (e.g. a login done in another client). */
  private syncFromDisk(): void {
    try {
      const m = fs.statSync(this.file).mtimeMs;
      if (m > this.seenMtime) this.data = this.load();
    } catch {
      /* no file yet */
    }
  }

  get isLoggedIn(): boolean {
    return !!this.state.accessToken;
  }

  get citySlug(): string {
    return this.state.city?.slug ?? config.defaultCity;
  }

  /** Coordinates sent as G-Latitude / G-Longitude and used for distance-based results. */
  get coordinates(): { latitude: string; longitude: string } {
    this.syncFromDisk();
    if (this.data.location) return this.data.location;
    if (this.data.city?.latitude && this.data.city?.longitude) {
      return { latitude: this.data.city.latitude, longitude: this.data.city.longitude };
    }
    return { latitude: FALLBACK_CITY.latitude, longitude: FALLBACK_CITY.longitude };
  }

  update(patch: Partial<SessionData>): void {
    this.syncFromDisk();
    this.data = { ...this.data, ...patch };
    this.save();
  }

  setTokens(accessToken: string, refreshToken?: string): void {
    this.syncFromDisk();
    this.update({ accessToken, refreshToken: refreshToken ?? this.data.refreshToken });
  }

  /** Full logout (user action). Pass keepRemembered to keep the saved-password link. */
  logout(keepRemembered = false): void {
    this.syncFromDisk();
    const { city, location, rememberedLogin } = this.data;
    this.data = { city, location, ...(keepRemembered && rememberedLogin ? { rememberedLogin } : {}) };
    this.save();
  }

  /** Tokens are no longer valid: drop them but keep the account, address and saved login for re-login. */
  clearTokens(): void {
    this.syncFromDisk();
    this.data = { ...this.data, accessToken: undefined, refreshToken: undefined, cartToken: undefined };
    this.save();
  }

  private load(): SessionData {
    const fallback: SessionData = { city: { slug: config.defaultCity } };
    try {
      const raw = fs.readFileSync(this.file, "utf8");
      this.seenMtime = fs.statSync(this.file).mtimeMs;
      const parsed = JSON.parse(raw) as SessionData;
      return { ...fallback, ...parsed, city: parsed.city ?? fallback.city };
    } catch {
      return fallback;
    }
  }

  private save(): void {
    this.data.updatedAt = new Date().toISOString();
    fs.mkdirSync(path.dirname(this.file), { recursive: true, mode: 0o700 });
    const tmp = `${this.file}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(this.data, null, 2), { mode: 0o600 });
    fs.renameSync(tmp, this.file);
    this.seenMtime = fs.statSync(this.file).mtimeMs;
  }
}
