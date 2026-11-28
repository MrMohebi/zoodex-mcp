import { z } from "zod";
import { address } from "../format.js";
import { type Ctx, defineTool, DESTRUCTIVE, normalizeMobile, RawContent, READ_ONLY, toLatinDigits, WRITE } from "./helpers.js";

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
      },
      annotations: WRITE,
    },
    async ({ code, password, mobile, invitation_code }) => {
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
      const data = res?.data ?? res;
      if (!data?.access_token) throw new Error(`Login failed: ${res?.message ?? "no token returned"}`);
      const identity = data.identity ?? {};
      session.update({
        accessToken: data.access_token,
        refreshToken: data.refresh_token,
        cartToken: identity.cart_token ?? session.state.cartToken,
        guestCartToken: undefined,
        pendingLogin: undefined,
        user: { mobile: identity.mobile ?? m, full_name: identity.full_name, default_address_id: identity.default_address_id },
        addressId: session.state.addressId ?? identity.default_address_id ?? undefined,
      });
      if (identity.default_address?.latitude && !session.state.location) {
        session.update({ location: { latitude: String(identity.default_address.latitude), longitude: String(identity.default_address.longitude), label: identity.default_address.title } });
      }
      return {
        logged_in: true,
        mobile: identity.mobile ?? m,
        full_name: identity.full_name || null,
        needs_name: !identity.full_name,
        default_address: identity.default_address ? address(identity.default_address) : null,
        token_expires_at: client.tokenExpiry()?.toISOString() ?? null,
        note: identity.full_name ? undefined : "The account has no name yet. Zoodex requires a name before placing an order (set it in the app's profile page).",
      };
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
      return { logged_in: true, mobile: identity?.mobile, full_name: identity?.full_name, token_expires_at: client.tokenExpiry()?.toISOString() ?? null };
    },
  );

  defineTool(
    ctx,
    "zoodex_logout",
    {
      title: "Log out",
      description: "Forget the stored tokens and cart token. City and location are kept.",
      input: {},
      annotations: DESTRUCTIVE,
    },
    async () => {
      session.logout();
      return { logged_out: true };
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
