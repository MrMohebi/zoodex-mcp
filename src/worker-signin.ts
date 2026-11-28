/**
 * The OAuth sign-in page (GET/POST /authorize) for the hosted server.
 * MCP clients (ChatGPT, Claude, Codex...) open it in the browser. The user signs in to Zoodex with
 * an SMS code or password and approves the client in one step. The library keeps the authorization
 * request server-side; the form only carries a one-time handle bound to this browser.
 */
import { AuthorizationError, CimdFetchError, type ConsentDescription, type OAuthHelpers } from "@cloudflare/workers-oauth-provider";

export const escapeHtml = (v: unknown) => String(v ?? "").replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

export interface SignInView {
  details: ConsentDescription;
  handle: string;
  step: "mobile" | "code" | "password";
  mobile?: string;
  error?: string;
  info?: string;
}

const STYLE = `
:root{--bg:#f6f6fa;--card:#fff;--fg:#1b1b21;--muted:#62626f;--line:#e3e3ec;--accent:#3b4cca;--accent-fg:#fff;--warn-bg:#fff5db;--warn:#7a5a00;--err-bg:#ffe8e8;--err:#a31919}
@media (prefers-color-scheme:dark){:root{--bg:#101015;--card:#1a1a22;--fg:#ececf1;--muted:#a4a4b3;--line:#2c2c38;--accent:#8a96ff;--accent-fg:#101015;--warn-bg:#3a3010;--warn:#ffd970;--err-bg:#3a1515;--err:#ff9d9d}}
*{box-sizing:border-box}body{margin:0;background:var(--bg);color:var(--fg);font:16px/1.6 system-ui,-apple-system,"Segoe UI",Vazirmatn,Tahoma,sans-serif}
main{max-width:440px;margin:0 auto;padding:32px 16px}
.card{background:var(--card);border:1px solid var(--line);border-radius:18px;padding:24px}
h1{font-size:22px;margin:0 0 4px}p{margin:8px 0;color:var(--muted)}.fa{direction:rtl;text-align:right}
label{display:block;font-weight:600;margin:16px 0 6px}
input{width:100%;padding:12px 14px;border:1px solid var(--line);border-radius:12px;background:transparent;color:var(--fg);font-size:18px;letter-spacing:.5px}
button{width:100%;margin-top:16px;padding:12px;border:0;border-radius:12px;background:var(--accent);color:var(--accent-fg);font-size:16px;font-weight:600;cursor:pointer}
button.link{background:none;color:var(--accent);margin-top:8px;padding:6px;font-weight:500}
.note{background:var(--warn-bg);color:var(--warn);padding:10px 12px;border-radius:10px;font-size:14px}
.err{background:var(--err-bg);color:var(--err);padding:10px 12px;border-radius:10px;font-size:14px}
.small{font-size:13px}.brand{display:flex;gap:10px;align-items:center;margin-bottom:12px}.dot{width:34px;height:34px;border-radius:10px;background:var(--accent)}
`;

export function signInPage(v: SignInView): string {
  const d = v.details;
  const client = escapeHtml(d.clientName);
  const origin = d.clientDomain ? `Published by <b>${escapeHtml(d.clientDomain)}</b>.` : "This app registered itself; its name is not verified.";
  const hidden = `<input type="hidden" name="handle" value="${escapeHtml(v.handle)}">${v.mobile ? `<input type="hidden" name="mobile" value="${escapeHtml(v.mobile)}">` : ""}`;
  let form = "";
  if (v.step === "mobile") {
    form = `
<form method="post">${hidden}
  <label for="m">Mobile number · شماره موبایل</label>
  <input id="m" name="mobile" inputmode="tel" autocomplete="tel" placeholder="09xxxxxxxxx" required autofocus>
  <button name="action" value="send_code">Send SMS code · ارسال کد</button>
  <button class="link" name="action" value="use_password">Use my password instead · ورود با رمز</button>
</form>`;
  } else if (v.step === "code") {
    form = `
<form method="post">${hidden}
  <p>Code sent to <b>${escapeHtml(v.mobile)}</b>. · کد به ${escapeHtml(v.mobile)} ارسال شد.</p>
  <label for="c">SMS code · کد پیامکی</label>
  <input id="c" name="code" inputmode="numeric" autocomplete="one-time-code" required autofocus>
  <button name="action" value="verify">Sign in &amp; allow · ورود و اجازه</button>
  <button class="link" name="action" value="send_code">Resend code · ارسال دوباره</button>
  <button class="link" name="action" value="use_password">Use my password instead · ورود با رمز</button>
</form>`;
  } else {
    form = `
<form method="post">${hidden}
  ${v.mobile ? `<p>Account: <b>${escapeHtml(v.mobile)}</b></p>` : `<label for="m">Mobile number · شماره موبایل</label><input id="m" name="mobile" inputmode="tel" placeholder="09xxxxxxxxx" required>`}
  <label for="p">Password · رمز عبور</label>
  <input id="p" name="password" type="password" autocomplete="current-password" required autofocus>
  <p class="small">Saved encrypted with your session so you stay logged in. · رمز به‌صورت رمزنگاری‌شده ذخیره میشه تا همیشه وارد بمونی.</p>
  <button name="action" value="verify">Sign in &amp; allow · ورود و اجازه</button>
  <button class="link" name="action" value="send_code">Use an SMS code instead · ورود با کد پیامکی</button>
</form>`;
  }
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Sign in to Zoodex</title><style>${STYLE}</style></head><body><main><div class="card">
<div class="brand"><div class="dot"></div><div><b>Zoodex MCP</b><br><span class="small">zoodex.m17i.xyz</span></div></div>
<h1>Connect ${client} to Zoodex</h1>
<p class="fa">اتصال ${client} به حساب زودکس</p>
<p class="small">${origin} Access will be sent to <b>${escapeHtml(d.redirectHost)}</b>. It can search, manage your cart, see your orders and wallet, and prepare orders. It always asks you before placing an order or a payment.</p>
${d.redirectIsLoopback ? `<p class="note">This sends access to an app on your computer. Continue only if you just started connecting from it.</p>` : ""}
${v.error ? `<p class="err">${escapeHtml(v.error)}</p>` : ""}${v.info ? `<p class="note">${escapeHtml(v.info)}</p>` : ""}
${form}
<form method="post"><input type="hidden" name="handle" value="${escapeHtml(v.handle)}"><button class="link" name="action" value="deny">Cancel · انصراف</button></form>
</div><p class="small" style="text-align:center">Your Zoodex session is stored encrypted; only this app's access token can open it.</p></main></body></html>`;
}

export function errorPage(message: string, status = 400): Response {
  return new Response(
    `<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Zoodex sign-in</title><style>${STYLE}</style><main><div class="card"><h1>Something went wrong</h1><p class="err">${escapeHtml(message)}</p><p>Start connecting again from your app.</p></div></main>`,
    { status, headers: { "Content-Type": "text/html; charset=utf-8" } },
  );
}

/** Map library errors to the right response (redirect back only when the client is validated). */
export function authErrorResponse(error: unknown): Response {
  if (error instanceof AuthorizationError && (error as any).redirectTo) return Response.redirect((error as any).redirectTo, 302);
  if (error instanceof AuthorizationError) return errorPage((error as any).description ?? error.message);
  if (error instanceof CimdFetchError) return errorPage("This app could not be verified.");
  throw error;
}

export type { OAuthHelpers };
