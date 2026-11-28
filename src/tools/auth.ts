import path from "node:path";
import { z } from "zod";
import { extractMessage } from "../client.js";
import { requestHooks } from "../hooks.js";
import { deletePassword, loadPassword, savePassword, storeDescription } from "../credentials.js";
import { address } from "../format.js";
import { type Ctx, defineTool, DESTRUCTIVE, normalizeMobile, RawContent, READ_ONLY, toLatinDigits, WRITE } from "./helpers.js";

/** Store tokens + account after any successful login (SMS code, password or automatic re-login). */
export function applyLogin(ctx: Ctx, res: any, mobile: string) {
  const { session } = ctx;
  const data = res?.data ?? res;
  if (!data?.access_token) throw new Error(`Login failed: ${extractMessage(res) ?? "no token returned"}`);
  const identity = data.identity ?? {};
  session.update({
    accessToken: data.access_token,
    refreshToken: data.refresh_token,
    cartToken: identity.cart_token ?? session.state.cartToken,
    guestCartToken: undefined,
    pendingLogin: undefined,
    user: { mobile: identity.mobile ?? mobile, full_name: identity.full_name ?? session.state.user?.full_name, default_address_id: identity.default_address_id },
    addressId: session.state.addressId ?? identity.default_address_id ?? undefined,
  });
  if (identity.default_address?.latitude && !session.state.location) {
    session.update({ location: { latitude: String(identity.default_address.latitude), longitude: String(identity.default_address.longitude), label: identity.default_address.title } });
  }
  return identity;
}

/** Log in with mobile + password (POST v3/login, same as the web app's password mode). */
export async function passwordLogin(ctx: Ctx, mobile: string, password: string) {
  const res: any = await ctx.client.post("v3/login", {
    mobile,
    password,
    card_token: ctx.session.state.guestCartToken ?? null,
    invitation_code: null,
  });
  return applyLogin(ctx, res, mobile);
}

/** Save the password in the OS credential store and remember that auto re-login is on. */
export function rememberPassword(ctx: Ctx, mobile: string, password: string) {
  const store = savePassword(path.dirname(ctx.session.file), mobile, password);
  ctx.session.update({ rememberedLogin: { mobile, store, since: new Date().toISOString() } });
  return store;
}

export function forgetPassword(ctx: Ctx) {
  const r = ctx.session.state.rememberedLogin;
  if (r) deletePassword(path.dirname(ctx.session.file), r.mobile, r.store);
  ctx.session.update({ rememberedLogin: undefined });
  return !!r;
}

/** Registered on the client: log back in with the saved password when tokens can't be refreshed. */
export function enableAutoRelogin(ctx: Ctx) {
  ctx.client.setRelogin(async () => {
    const r = ctx.session.state.rememberedLogin;
    if (!r) return false;
    const pw = loadPassword(path.dirname(ctx.session.file), r.mobile, r.store);
    if (!pw) return false;
    try {
      await passwordLogin(ctx, r.mobile, pw);
      return true;
    } catch {
      // Password changed elsewhere, captcha required, network...: report "not logged in" and let the user log in again.
      return false;
    }
  });
}

const loginResult = (ctx: Ctx, identity: any, mobile: string, extra: Record<string, unknown> = {}) => ({
  ...(requestHooks().loginExtras?.() ?? {}),
  logged_in: true,
  mobile: identity.mobile ?? mobile,
  full_name: identity.full_name || null,
  needs_name: !identity.full_name,
  default_address: identity.default_address ? address(identity.default_address) : null,
  token_expires_at: ctx.client.tokenExpiry()?.toISOString() ?? null,
  ...extra,
  note: identity.full_name ? undefined : "The account has no name yet. Zoodex requires a name before placing an order (set it in the app's profile page).",
});

export function registerAuthTools(ctx: Ctx) {
  const { client, session } = ctx;

  defineTool(
    ctx,
    "zoodex_login_start",
    {
      title: "Start Zoodex login",
      description:
        "Step 1 of login. Checks the mobile number and (by default) sends an SMS one-time code. " +
        "Then call zoodex_login_verify with the code. Use method='password' for an existing account that has a password (no SMS sent). " +
        "If the API asks for a captcha, call zoodex_get_captcha and pass its key and the solved text here.",
      input: {
        mobile: z.string().describe("Iranian mobile number, e.g. 09121234567 (Persian digits and +98 are accepted)."),
        method: z.enum(["otp", "password"]).default("otp").describe("otp = send SMS code (default). password = log in with the account password."),
        referrer: z.string().optional().describe("Optional invitation/referrer code for new users."),
        captcha: z.string().optional().describe("Solved captcha text, only if the API required one."),
        captcha_key: z.string().optional().describe("The `key` returned by zoodex_get_captcha."),
      },
      annotations: WRITE,
    },
    async ({ mobile, method, referrer, captcha, captcha_key }) => {
      const m = normalizeMobile(mobile);
      const res: any = await client.post(
        "v3/login/check",
        { mobile: m, ...(referrer ? { referrer } : {}) },
        { query: { need_sms: method === "otp" ? 1 : 0, captcha, key: captcha_key } },
      );
      const data = res?.data ?? {};
      session.update({ pendingLogin: { mobile: m, isNew: !!data.is_new, codeLength: data.code_length, at: new Date().toISOString() } });
      const smsSent = method === "otp" || !!data.is_new;
      return {
        mobile: m,
        is_new_user: !!data.is_new,
        sms_code_sent: smsSent,
        code_length: data.code_length,
        code_expires_in_seconds: data.expire_seconds,
        message: res?.message,
        next_step: smsSent
          ? "Ask the user for the SMS code and call zoodex_login_verify with { code }."
          : "Ask the user for their password and call zoodex_login_verify with { password }.",
      };
    },
  );

  defineTool(
    ctx,
    "zoodex_get_captcha",
    {
      title: "Get login captcha",
      description: "Fetch a captcha image. Only needed when zoodex_login_start fails asking for a captcha. Show the image to the user, then pass the text and the key to zoodex_login_start.",
      input: {},
      annotations: READ_ONLY,
    },
    async () => {
      const res: any = await client.get("v2/captcha/default");
      const img: string = res?.img ?? "";
      const match = /^data:(image\/[\w+.-]+);base64,(.*)$/s.exec(img);
      const content: any[] = [{ type: "text", text: JSON.stringify({ captcha_key: res?.key, hint: "Pass captcha_key and the solved text to zoodex_login_start." }) }];
      if (match) content.push({ type: "image", mimeType: match[1], data: match[2] });
      else if (img) content.push({ type: "text", text: `Captcha image: ${img.slice(0, 2000)}` });
      return new RawContent(content);
    },
  );

  defineTool(
    ctx,
    "zoodex_login_verify",
    {
      title: "Finish Zoodex login",
      description:
        "Step 2 of login. Verifies the SMS code (or password) and stores the access + refresh tokens in the local session. " +
        "Any items added to the cart while logged out are merged into the account cart.",
      input: {
        code: z.string().optional().describe("The SMS one-time code."),
        password: z.string().optional().describe("Account password (when zoodex_login_start used method='password')."),
        mobile: z.string().optional().describe("Mobile number. Defaults to the one used in zoodex_login_start."),
        invitation_code: z.string().optional().describe("Invitation code for new users, if any."),
        remember_password: z.boolean().default(true).describe("With a password: save it in the OS keychain so the server can log back in by itself and keep you logged in."),
      },
      annotations: WRITE,
    },
    async ({ code, password, mobile, invitation_code, remember_password }) => {
      if (!code && !password) throw new Error("Provide either `code` (SMS) or `password`.");
      const m = mobile ? normalizeMobile(mobile) : session.state.pendingLogin?.mobile;
      if (!m) throw new Error("No mobile number. Call zoodex_login_start first or pass `mobile`.");
      const body: Record<string, unknown> = {
        mobile: m,
        card_token: session.state.guestCartToken ?? session.state.cartToken ?? null,
        invitation_code: invitation_code ?? null,
      };
      if (code) body.code = toLatinDigits(code).trim();
      else body.password = password;

      const res: any = await client.post("v3/login", body);
      const identity = applyLogin(ctx, res, m);
      const store = password && remember_password ? rememberPassword(ctx, m, password) : undefined;
      return loginResult(ctx, identity, m, store ? { stay_logged_in: `Password saved in ${storeDescription[store]}; the server logs back in automatically when needed.` } : {});
    },
  );

  defineTool(
    ctx,
    "zoodex_login_password",
    {
      title: "Log in with password (stay logged in)",
      description:
        "Log in with mobile number + password in one step (no SMS). Ask the user for the password in the chat. " +
        "By default the password is saved in the OS keychain (macOS Keychain / system keyring, never in the session file), and from then on the " +
        "server logs back in by itself whenever the tokens expire or are revoked, so the user stays logged in. " +
        "If the account has no password yet, use zoodex_set_password.",
      input: {
        mobile: z.string().optional().describe("Iranian mobile number. Defaults to the last one used."),
        password: z.string().min(1).describe("The account password, as the user typed it."),
        remember: z.boolean().default(true).describe("Save the password for automatic re-login (keeps the user logged in)."),
      },
      annotations: WRITE,
    },
    async ({ mobile, password, remember }) => {
      const m = mobile ? normalizeMobile(mobile) : (session.state.rememberedLogin?.mobile ?? session.state.user?.mobile ?? session.state.pendingLogin?.mobile);
      if (!m) throw new Error("Which mobile number? Pass `mobile`.");
      let identity: any;
      try {
        identity = await passwordLogin(ctx, m, password);
      } catch (e: any) {
        throw new Error(`${e?.message ?? e} If the account has no password (or it was forgotten), use zoodex_set_password to set one with an SMS code.`);
      }
      const store = remember ? rememberPassword(ctx, m, password) : undefined;
      if (!remember) forgetPassword(ctx);
      return loginResult(ctx, identity, m, {
        stay_logged_in: store ? `On: password saved in ${storeDescription[store]}. Expired sessions are renewed automatically.` : "Off: you'll need to log in again when the session expires.",
      });
    },
  );

  defineTool(
    ctx,
    "zoodex_set_password",
    {
      title: "Set or reset password",
      description:
        "Set a password for the account (or reset a forgotten one) with an SMS code. Step 1: action='send_code' sends the code. " +
        "Step 2: action='set' with the code and the new password; then the server logs in with it and (by default) remembers it to keep the user logged in.",
      input: {
        action: z.enum(["send_code", "set"]),
        mobile: z.string().optional(),
        code: z.string().optional().describe("set: the SMS code."),
        password: z.string().min(6).optional().describe("set: the new password (at least 6 characters)."),
        remember: z.boolean().default(true),
      },
      annotations: WRITE,
    },
    async ({ action, mobile, code, password, remember }) => {
      const m = mobile ? normalizeMobile(mobile) : (session.state.user?.mobile ?? session.state.pendingLogin?.mobile ?? session.state.rememberedLogin?.mobile);
      if (!m) throw new Error("Which mobile number? Pass `mobile`.");
      if (action === "send_code") {
        const res: any = await client.get("v3/password/edit", { auth: "optional", query: { mobile: m } });
        return { mobile: m, code_sent: true, message: extractMessage(res) ?? res?.message, next_step: "Ask the user for the SMS code and the new password, then call zoodex_set_password with action='set'." };
      }
      if (!code || !password) throw new Error("action='set' needs `code` and `password`.");
      const res: any = await client.post(
        "v3/password/edit",
        { mobile: m, password, password_confirmation: password, code: toLatinDigits(code).trim() },
        { auth: "optional" },
      );
      const identity = await passwordLogin(ctx, m, password);
      const store = remember ? rememberPassword(ctx, m, password) : undefined;
      return loginResult(ctx, identity, m, {
        password_set: true,
        message: extractMessage(res) ?? res?.message,
        stay_logged_in: store ? `On: password saved in ${storeDescription[store]}.` : "Off.",
      });
    },
  );

  defineTool(
    ctx,
    "zoodex_session",
    {
      title: "Show session status",
      description: "Show login state, token expiry, selected city, location, delivery address and cart token stored by this MCP server.",
      input: {},
      annotations: READ_ONLY,
    },
    async () => {
      const s = session.state;
      const exp = client.tokenExpiry();
      return {
        logged_in: session.isLoggedIn,
        user: s.user ?? null,
        access_token_expires_at: exp?.toISOString() ?? (session.isLoggedIn ? "unknown (not a JWT)" : null),
        access_token_expired: exp ? exp.getTime() < Date.now() : null,
        has_refresh_token: !!s.refreshToken,
        stay_logged_in: s.rememberedLogin ? { on: true, mobile: s.rememberedLogin.mobile, stored_in: storeDescription[s.rememberedLogin.store], since: s.rememberedLogin.since } : { on: false, how: "zoodex_login_password (saves the password for automatic re-login)" },
        city: s.city,
        location: s.location ?? null,
        delivery_address_id: s.addressId ?? null,
        cart_token: s.cartToken ?? null,
        session_file: session.file,
      };
    },
  );

  defineTool(
    ctx,
    "zoodex_refresh_token",
    {
      title: "Refresh access token",
      description: "Force a refresh of the access token using the stored refresh token. Normally not needed: tokens are refreshed automatically before expiry and on any 401.",
      input: {},
      annotations: WRITE,
    },
    async () => {
      if (!session.state.refreshToken) throw new Error("No refresh token stored. Log in first.");
      const ok = await client.refreshAccessToken();
      if (!ok) throw new Error("Refresh failed; the refresh token is probably expired or revoked. Log in again with zoodex_login_start.");
      return { refreshed: true, access_token_expires_at: client.tokenExpiry()?.toISOString() ?? null };
    },
  );

  defineTool(
    ctx,
    "zoodex_set_tokens",
    {
      title: "Import tokens",
      description:
        "Use an existing web session instead of SMS login: paste the accessToken/refreshToken from the zoodex.ir browser localStorage key `token`. " +
        "The token is validated by fetching the identity.",
      input: {
        access_token: z.string().min(10),
        refresh_token: z.string().optional(),
      },
      annotations: WRITE,
    },
    async ({ access_token, refresh_token }) => {
      session.update({ accessToken: access_token, refreshToken: refresh_token, cartToken: undefined });
      const identity: any = await client.get("v3/users/identity", { auth: "required" });
      session.update({
        cartToken: identity?.cart_token,
        user: { mobile: identity?.mobile, full_name: identity?.full_name, default_address_id: identity?.default_address_id },
        addressId: session.state.addressId ?? identity?.default_address_id,
      });
      return { ...(requestHooks().loginExtras?.() ?? {}), logged_in: true, mobile: identity?.mobile, full_name: identity?.full_name, token_expires_at: client.tokenExpiry()?.toISOString() ?? null };
    },
  );

  defineTool(
    ctx,
    "zoodex_logout",
    {
      title: "Log out",
      description: "Log out: forget the tokens and cart token (city and location are kept). Also deletes the saved password unless keep_password=true.",
      input: { keep_password: z.boolean().default(false).describe("Keep the saved password (the server would log back in automatically on the next request).") },
      annotations: DESTRUCTIVE,
    },
    async ({ keep_password }) => {
      const removed = keep_password ? false : forgetPassword(ctx);
      session.logout(keep_password);
      return { logged_out: true, saved_password_deleted: removed, ...(keep_password ? { note: "The saved password was kept: the next request that needs login will log back in automatically." } : {}) };
    },
  );

  defineTool(
    ctx,
    "zoodex_profile",
    {
      title: "Get my profile",
      description: "Get the logged-in user's identity and profile (name, mobile, default address, Zoodex Plus status, order count, invitation info).",
      input: {},
      annotations: READ_ONLY,
    },
    async () => {
      const [identity, profile] = await Promise.all([
        client.get("v3/users/identity", { auth: "required" }),
        client.get("v3/users/profile", { auth: "required" }).catch(() => null),
      ]);
      if ((identity as any)?.cart_token) session.update({ cartToken: (identity as any).cart_token });
      return { identity, profile };
    },
  );
}
