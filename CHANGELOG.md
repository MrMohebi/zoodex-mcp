# Changelog

## 1.0.0 (2026-12-03)

**Breaking: this repo is now a skills package for Zoodex's own MCP server.** The TypeScript server, the
Cloudflare Worker, the Docker image and the npm package are gone.

- **Server:** add `https://api.zoodex.ir/mcp` (Streamable HTTP, OAuth). You sign in once on zoodex.ir and
  tap Allow; there are no login tools, tokens, passwords or self-hosting any more. Tools that need a place
  take optional `city` / `latitude` / `longitude` and otherwise use the default saved address
  (`zoodex_select_address`, `zoodex_check_location` replace `zoodex_set_city` / `zoodex_set_location`).
  The cart is the account's one cart, shared with the website and app.
- **Plugin:** `.mcp.json` points Claude Code and Codex at the hosted server (`"type": "http"`); the plugin
  ships only skills and their scripts.
- **The server only handles requests, so the reasoning moved into the skills**, as small dependency-free
  Node scripts that run on your machine on saved tool results:
  - `zoodex-food-scoring/scripts/score.mjs`: the fair food score (was `zoodex_score_foods`).
  - `zoodex-taste-profile/scripts/taste.mjs`: taste learned from `zoodex_orders` / `zoodex_order_details`
    and `zoodex_favorites`, plus likes, dislikes, a new allergies list, avoided vendors, budget and weights,
    stored in `~/.zoodex/taste/<mobile>.json` (was `zoodex_taste_profile`).
  - New skill `zoodex-best-deals` with `scripts/deals.mjs`: merges the deal sections, Golden Off and
    discounted searches and ranks them by discount, saving or final price (was `zoodex_find_best_deals`).
  - `zoodex-grocery-shopping/scripts/grocery.mjs`: `compare` ranks one item across stores by price per
    kg or litre (was `zoodex_market_compare`); `stores`, `options` and `plan` find the brands for each
    shopping-list item and the nearest store that has everything (were `zoodex_grocery_nearest_stores`,
    `zoodex_grocery_item_options`, `zoodex_grocery_plan`).
  - The `zoodex_guide` workflows are the skills themselves.
- All skills rewritten for the new tool names. Every one still previews before ordering and never
  places an order or starts a payment without an explicit yes.
- Tests for the scripts: `node --test skills/scripts.test.mjs` (the scoring and grocery tests carried over).
- ChatGPT, claude.ai custom connectors, Cursor and other clients without plugin skills get the tools,
  not the skills.

## 0.8.3 (2026-11-30)

- **No more bank gateway links.** Gateways check the Referer, so a link opened from a chat is rejected. When an order
  needs the bank, `zoodex_place_order` places nothing and returns `checkout_url` (the Zoodex checkout page, same cart)
  with the steps to follow there. `zoodex_increase_credit` returns the Zoodex wallet page.
- **The Zoodex wallet is used first** (`use_wallet` is now true by default). If it covers the whole order,
  `confirm=true` places it without the bank. BNPL and partner wallets are used only if the user asks.
- The preview shows the order total, the wallet part and what remains. Placing an empty cart is refused.

## 0.8.2 (2026-11-29)

- **Food Party and Line Party items can't be pre-ordered.** This covers Food Party (`food_parties`,
  `pickup_parties`) and Line Party, the home-page campaign product lines (`campaign_group_*`, e.g. سینگل پارتی,
  فروت پارتی). These items are now marked `preorder_allowed: false` in `zoodex_find_best_deals`,
  `zoodex_deal_section` and `zoodex_score_foods`.
- The skills (what-to-eat, food-scoring, grocery-shopping, shopping-list-photo), the server instructions and
  `zoodex_cart_set_preorder` now say: order these items now only, and never schedule a vendor whose cart has one.
  For a later meal, the model leaves them out or offers a regular menu item instead.

## 0.8.1 (2026-11-29)

- **Fix: vendors were reported as "can't deliver" when the app delivers fine.** `can_delivery` only says whether a
  restaurant runs its own courier (پیک رستوران). When it's false, Zoodex's own courier (پیک زودکس) delivers. The
  per-vendor `price: -1` / "امکان ارسال وجود ندارد" rows of `shipping/calculate` describe that own courier too, and
  the web app ignores them. Vendors and cart lines now show `courier: "zoodex" | "vendor"`.
  `zoodex_cart_shipping` and the checkout preview report `deliverable` and `delivery_fee_toman` from
  `total_shipping_price`, which is what the app charges.
- Courier delivery is reported as blocked only when the web app blocks it: checkout `ordering.status` is false, or the
  address gets no quote at all. `zoodex_vendor_details` gives a range check only for restaurants with their own
  courier ("خارج از محدوده").
- Scoring: the `need_delivery` −15 penalty now applies only when a restaurant's own courier doesn't reach you.
  Before, it hit almost every vendor.
- **Fix: timeouts on parallel cart adds.** Cart writes are queued per cart. A write that times out re-reads the cart
  and reports success if the change landed, so it isn't added twice. Reads are retried once after a timeout.

## 0.8.0 (2026-11-28)

- **One-step sign-in for the hosted server.** Add `https://zoodex.m17i.xyz/mcp` to ChatGPT, Claude, Claude Code or
  Codex. The app opens a Zoodex sign-in page (SMS code or password) and stays logged in. There's no personal URL or
  key to copy. It's built on Cloudflare's OAuth 2.1 provider: dynamic client registration and client ID metadata
  documents, PKCE, and rotating refresh tokens that renew while in use (expiring after 90 days idle).
- The per-user encryption key now lives only inside the OAuth grant, which is encrypted with the app's own access
  token.
- Personal-key URLs and header logins still work for clients without OAuth.
- An end-to-end OAuth test against a local Worker and a mock Zoodex API (`npm run test:worker`).

## 0.7.0 (2026-11-28)

First tagged release.

- **Hosted server** on Cloudflare Workers: https://zoodex.m17i.xyz/mcp. Log in through the MCP to get a personal
  URL. Each user's state is encrypted in KV with a key derived from their personal key, and the server needs no
  secrets of its own.
- **Docker image** `ghcr.io/mrmohebi/zoodex-mcp` (amd64 and arm64) and `docker-compose.yml` for self-hosting the
  HTTP server.
- **ChatGPT**: HTTP mode (`--http`, Streamable HTTP), secret-token URLs, a separate session per user.
- **Codex**: Codex plugin and marketplace (`codex plugin add zoodex@zoodex-mcp`).
- **`zoodex_guide`** tool and MCP prompts, so clients without Agent Skills get the same workflows.
- **Password login that keeps you logged in**: the password is saved in the OS keychain and used to log back in
  automatically. Setting or resetting a password by SMS is supported.
- **Shopping-list photo flow**: brand and size options per item, then ordering from the nearest store that has
  everything.
- **Supermarket ordering**: store categories, in-store search, cheapest item per kg or litre across stores.
- **Pre-ordering**: today and tomorrow slots, scheduling by day and time, ASAP, and checks before checkout.
- **Fair food scoring** (Bayesian rating, review-based popularity plus the best-seller tag, personal taste, value)
  with per-account taste profiles.
- **Skills**: what-to-eat, shopping-list-photo, grocery-shopping, food-scoring, taste-profile.
- **Core**: search, deals (Food Party, Golden Off, …), cart, coupons, checkout, wallet top-up, orders, ratings,
  addresses and automatic token refresh.
