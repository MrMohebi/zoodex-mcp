# zoodex-mcp

**English** · [فارسی](README.fa.md) · [Hosted](#hosted-server-zoodexm17ixyz) · [Skills](#skills) · [Examples](docs/EXAMPLES.md) · [Scoring](docs/SCORING.md)

An [MCP](https://modelcontextprotocol.io) server for **[Zoodex](https://zoodex.ir)**, the food and grocery delivery app. It works with **Claude Code, Codex, ChatGPT**, Claude Desktop and any other MCP client. It lets the assistant search restaurants and food, find the best discounts, build a cart, log in, check out, top up the wallet, and track or rate orders. It covers the ordering features of the Zoodex web app.

It calls the Zoodex REST API (`https://api.zoodex.ir/api/`), with the same headers, query encoding and auth flow.

> "Find me the cheapest discounted pizza near Azadi Square, add two to my cart and show me the checkout."

## Hosted server: zoodex.m17i.xyz

A public instance runs on Cloudflare Workers, so you don't have to install anything. **Add one URL,
sign in once, and you stay logged in:**

```
https://zoodex.m17i.xyz/mcp
```

Your AI app opens a **Zoodex sign-in page** in the browser. Enter your mobile number and an SMS code
(or your password), and you're done. The app keeps and renews its access by itself. There are no keys
to copy and no settings to change later.

| Client | How to add it |
| --- | --- |
| ChatGPT | Settings → Apps & Connectors → Advanced settings → **Developer mode** → Create. URL `https://zoodex.m17i.xyz/mcp`, Authentication: **OAuth** |
| Claude (claude.ai / Desktop) | Settings → Connectors → **Add custom connector** → `https://zoodex.m17i.xyz/mcp` → Connect |
| Claude Code | `claude mcp add --transport http zoodex https://zoodex.m17i.xyz/mcp`, then run `/mcp` and choose *Authenticate* |
| Codex | `codex mcp add zoodex --url https://zoodex.m17i.xyz/mcp`, then `codex mcp login zoodex` |
| Cursor, VS Code, others | Add it as a remote / Streamable HTTP MCP server; the client handles the sign-in |

**How it works**
- **Standard sign-in.** The server is a standard MCP OAuth 2.1 server: protected-resource metadata,
  dynamic client registration or client ID metadata documents, PKCE, and rotating refresh tokens.
- **Your Zoodex session** (tokens, cart, location, taste profile and, if you signed in with a password,
  the saved password) is stored in Cloudflare KV, **AES-256-GCM encrypted with a random per-user key**.
- **That key exists only inside your app's grant**, which is itself encrypted with your app's own
  access token. So nothing stored on the server can be read without a token held by your app, and the
  server has no secrets of its own.
- **Staying signed in.** Your app keeps you signed in for as long as you use it. The grant renews on
  every refresh and expires after 90 days without use. Logging in with a password also lets the server
  log back in to Zoodex by itself if Zoodex ever drops the session.
- **Every order is confirmed.** The app always asks you before placing an order or starting a payment.

**Clients without OAuth.** For apps that can't do the sign-in, two fallbacks remain:
- **Credentials in headers:** send `X-Zoodex-Mobile` and `X-Zoodex-Password` (or Basic auth) with every
  request. The password stays in your local config.
- **Personal URL:** a personal URL `https://zoodex.m17i.xyz/mcp/zx_…` from an earlier version keeps
  working.

### Self-host with Docker

A prebuilt image is published for every release on GitHub Container Registry, for amd64 and arm64:
`ghcr.io/mrmohebi/zoodex-mcp` (tags `latest`, `0.7.0`, `0.7`, …).

```bash
docker run -d --name zoodex --restart unless-stopped -p 8787:8787 -v zoodex-data:/data \
  -e ZOODEX_HTTP_TOKEN="$(openssl rand -base64 32 | tr -d '/+=')" \
  ghcr.io/mrmohebi/zoodex-mcp:latest
docker logs zoodex        # prints your MCP URL: http://localhost:8787/mcp/<token>
```

Or use Compose with the [`docker-compose.yml`](docker-compose.yml) in this repo:

```bash
curl -O https://raw.githubusercontent.com/MrMohebi/zoodex-mcp/main/docker-compose.yml
ZOODEX_HTTP_TOKEN="$(openssl rand -base64 32 | tr -d '/+=')" docker compose up -d
```

- **Data:** the session, taste profile and saved login live in the `/data` volume, owned by the
  unprivileged `node` user.
- **Several users:** set `ZOODEX_HTTP_USERS="ali:<token1>,sara:<token2>"`. Each token gets its own
  Zoodex login.
- **ChatGPT:** it needs HTTPS, so put the container behind a reverse proxy (Caddy, nginx, Traefik) or a
  tunnel (`cloudflared tunnel --url http://localhost:8787`), then add `https://<host>/mcp/<token>` as a
  connector.
- **Health check:** `GET /healthz`. The image also defines a Docker `HEALTHCHECK`.

### Deploy your own Cloudflare Worker

```bash
git clone https://github.com/MrMohebi/zoodex-mcp.git && cd zoodex-mcp && npm install
npx wrangler kv namespace create ZOODEX_KV    # put the id into wrangler.toml
# edit routes in wrangler.toml (your domain), then:
npm run worker:deploy
```

No secrets are needed. `src/worker.ts` is the Worker entry point. It runs the same tools as the local
server, with state in KV instead of files.

## Features

- **Search**: food, products and vendors, with filters (discounted, Golden Off, specials, pickup, vendor type) and sorting (rating, newest, distance). Also browse vendor lists, read menus, search inside supermarkets, and see product details, reviews and pre-order slots.
- **Best discounts**: `zoodex_find_best_deals` scans Food Party, pickup parties, discounted items, specials, cash back, Pack Land and Golden Off in one call. With an optional query it also searches for discounted products. It ranks the results by discount %, money saved, or final price. Personal discount codes, vendor coupons for your cart, store credit and discount-code checks are separate tools.
- **Login**: SMS one-time code, or **password**. With a password you can **stay logged in**: the password is saved in the OS keychain (macOS Keychain or the Linux system keyring, never in the session file). Whenever the session can't be refreshed, the server logs back in by itself and retries the request. You can also set or reset a password with an SMS code, use a captcha when asked, or import an existing browser session. Items added to the cart while logged out are merged into your account when you log in.
- **Refresh tokens**: the access token is refreshed automatically shortly before it expires and whenever the API returns 401. Concurrent requests share one refresh, and the original request is replayed with its real method and body. If the refresh token is revoked, you get a clear "log in again" message.
- **Supermarket ordering**: list nearby supermarkets, browse city-wide or per-store categories, search inside a store, and compare one item across all supermarkets by **price per kg or litre**. Results skip closed stores and show stock, units and minimum orders. Groceries go into the same cart as food.
- **Shopping list → nearest store**: send a photo (or text) of your grocery list. Claude reads it, shows the different **brands and sizes** for each item with prices and the nearest store that has each one, then orders your choices from the **nearest supermarket that has everything in stock**. It splits across the fewest nearby stores only if it must, and checks stock and minimum orders.
- **Pre-ordering (scheduled delivery)**: see today's and tomorrow's 30-minute slots, schedule by day + time (`tomorrow 13:00`) or go back to ASAP. Vendors that only take pre-orders are flagged when you add an item, and checkout won't proceed until a slot is set.
- **Cart**: add, update or remove items (varieties, additionals, notes), remove a vendor, empty the cart, pre-order, vendor notes, delivery fee, order again, and Zoodex Plus.
- **Checkout**: lists payment options (online, cash, wallet keys), courier or pickup, discount codes, wallet use and store credit. `zoodex_place_order` shows a preview first and only places the order when called with `confirm=true`. Your Zoodex wallet is used first. If it covers the order, it's placed right away; otherwise you get a link to the Zoodex checkout page with the same cart, because bank gateways only accept visitors coming from zoodex.ir.
- **Wallet**: balances (Zoodex credit, other wallets, third-party and store credits), **top-up** on the Zoodex wallet page, top-up status, and history.
- **Orders**: current and past orders, details and tracking, support topics and tickets, and rating the vendor, courier and Zoodex.
- **Location**: cities, place search (geocoding), set your location (with a service-area check), and manage saved addresses.
- **Fair food scoring and skills**: `zoodex_score_foods` ranks dishes 0–100. It combines a Bayesian rating (a few 5★ votes can't win), popularity from review counts (log-scaled), your taste learned from your own order history, and value (real price first, discount capped). Every result explains its score. The taste profile is saved per account next to the session, and a new user's profile is built automatically on first use. Three Claude Code skills (`zoodex-food-scoring`, `zoodex-taste-profile`, `zoodex-what-to-eat`) use these tools. See [docs/SCORING.md](docs/SCORING.md).

All prices returned by the tools are in **toman**. The API itself uses rials (1 toman = 10 rials), and the tools convert for you.

## Install

Requires Node.js 18.17 or newer.

### Claude Code plugin (MCP server + skills)

```bash
/plugin install zoodex --marketplace MrMohebi/zoodex-mcp
```

On older Claude Code versions, add the marketplace first:

```bash
/plugin marketplace add MrMohebi/zoodex-mcp
/plugin install zoodex@zoodex-mcp
```

This installs the MCP server and the five skills (see [Skills](#skills)).

### Codex (plugin: MCP server + skills)

```bash
codex plugin marketplace add MrMohebi/zoodex-mcp
codex plugin add zoodex@zoodex-mcp
```

This installs the MCP server and all five skills into Codex (CLI, IDE extension and app). For the MCP
server only, without skills:

```bash
codex mcp add zoodex -- npx -y github:MrMohebi/zoodex-mcp
```

The same thing in `~/.codex/config.toml`:

```toml
[mcp_servers.zoodex]
command = "npx"
args = ["-y", "github:MrMohebi/zoodex-mcp"]
```

### ChatGPT (remote connector)

The easiest way is the hosted server: see [Hosted server](#hosted-server-zoodexm17ixyz). To run your own HTTP
server instead (on your machine or a VPS), use the steps below. ChatGPT connects only to **remote** MCP
servers over HTTPS, so run zoodex-mcp in HTTP mode and give ChatGPT its URL.

1. **Start the HTTP server** on your machine or a server:

   ```bash
   npx -y github:MrMohebi/zoodex-mcp --http          # listens on 127.0.0.1:8787
   ```

   It prints the MCP URL, `http://localhost:8787/mcp/<token>`. The token is generated on first start and
   saved in `~/.zoodex-mcp/http-token`. You can also set your own with `ZOODEX_HTTP_TOKEN`. **The token
   is the password to your Zoodex account; keep the URL secret.**

   Or with Docker. See [Self-host with Docker](#self-host-with-docker).

2. **Give it a public HTTPS address.** Deploy it behind HTTPS on a server, or tunnel from your machine,
   for example `cloudflared tunnel --url http://localhost:8787` or `ngrok http 8787`.
3. **Add it to ChatGPT.** Open **Settings → Apps & Connectors → Advanced settings**, turn on
   **Developer mode**, then **Create** a connector:
   - URL: `https://<your-public-host>/mcp/<token>`
   - Authentication: **No authentication**. The secret token in the URL protects it.
4. **Use it in a chat.** Enable the connector, then ask: "What are the best food deals right now?",
   "چی بخورم؟", or attach a photo of your shopping list.

ChatGPT doesn't load `SKILL.md` files, so the server exposes the same workflows through the
**`zoodex_guide`** tool (and as MCP prompts). The model calls it before multi-step tasks.

**Several users on one server:** set `ZOODEX_HTTP_USERS="ali:<token1>,sara:<token2>"`. Each token gets its
own Zoodex login, cart and taste profile under `~/.zoodex-mcp/users/<name>/`.

The same HTTP URL also works for other clients that take a remote MCP URL, such as claude.ai custom
connectors or remote agents. You can send the token as `/mcp/<token>`, as `Authorization: Bearer <token>`,
or as `?token=`.

### Claude Code (MCP server only)

```bash
claude mcp add zoodex -- npx -y github:MrMohebi/zoodex-mcp
```

### Claude Desktop / other MCP clients

```json
{
  "mcpServers": {
    "zoodex": {
      "command": "npx",
      "args": ["-y", "github:MrMohebi/zoodex-mcp"],
      "env": { "ZOODEX_CITY": "kerman" }
    }
  }
}
```

### From source

```bash
git clone https://github.com/MrMohebi/zoodex-mcp.git
cd zoodex-mcp
npm install        # also builds dist/
node dist/index.js # stdio server
```

Then point your client at `node /path/to/zoodex-mcp/dist/index.js`.

## Usage

1. **Location**: "set my city to Kerman" / "I'm at Azadi Square". This uses `zoodex_set_city`, `zoodex_search_place` and `zoodex_set_location`.
2. **Find food**: "what are the best food deals right now?" or "cheapest burger with a discount".
3. **Cart**: "add 2 of the first one". Browsing and the cart work without logging in.
4. **Log in**: "log me in with 0912xxxxxxx". An SMS code is sent; tell Claude the code. Or "log in with my password" and type it in the chat: it's saved in your keychain and you stay logged in.
5. **Checkout**: "check out with online payment to my home address". You see a preview and confirm, then you get a payment link.
6. **Wallet**: "add 200,000 toman to my Zoodex wallet". You get a payment link.

The server also provides an `order_food` prompt that runs this whole flow.

### More example prompts

- "What's in Food Party today and until when?"
- "Cheapest discounted pizza under 300,000 toman, sorted by final price."
- "Show the menu of `cafeafel`, only discounted items."
- "Find kebab places with Golden Off that also allow pickup, top rated first."
- "Do I have any discount codes? Is code `ABC123` valid on my cart?"
- "Add 2 pistachio waffles with the note 'extra syrup' and apply the best coupon."
- "Pay from my company credit wallet instead of online."
- "Reorder my last order and show the new total. Don't pay yet."
- "Where is my order? It's late, what support options do I have?"
- "Rate my last order 5 stars for the restaurant and 4 for the courier."
- Persian works too: «بهترین تخفیف‌های غذا الان چیه؟», «۲۰۰ هزار تومن کیف پولم رو شارژ کن.»

See **[docs/EXAMPLES.md](docs/EXAMPLES.md)** for many more prompts (English and Persian) and worked tool-call flows with sample responses.

### Using your existing browser login

You can skip SMS login. On zoodex.ir, open DevTools → Application → Local Storage → `token` and copy `accessToken` and `refreshToken`. Then ask Claude to call `zoodex_set_tokens` with them, or set `ZOODEX_ACCESS_TOKEN` / `ZOODEX_REFRESH_TOKEN`.

## Configuration

| Variable | Default | Description |
| --- | --- | --- |
| `ZOODEX_API_BASE` | `https://api.zoodex.ir/api/` | API base URL |
| `ZOODEX_WEB_URL` | `https://zoodex.ir` | Web app URL that payment gateways redirect back to |
| `ZOODEX_CITY` | `kerman` | Initial city slug |
| `ZOODEX_SESSION_FILE` | `~/.zoodex-mcp/session.json` | Where tokens, cart token, city and location are stored |
| `ZOODEX_ACCESS_TOKEN` / `ZOODEX_REFRESH_TOKEN` | – | Optional tokens to start the session with |
| `ZOODEX_CLIENT_ID` / `ZOODEX_CLIENT_SECRET` | web app's public client | OAuth client used for `grant_type=refresh_token` |
| `ZOODEX_DEVICE` | `1` | `device` header (1 = desktop web, 2 = mobile web) |
| `ZOODEX_TIMEOUT_MS` | `20000` | Request timeout |
| `ZOODEX_TRANSPORT` | `stdio` | `http` is the same as `--http` |
| `ZOODEX_HTTP_PORT` / `ZOODEX_HTTP_HOST` | `8787` / `127.0.0.1` | HTTP mode listen address (`--public` or `0.0.0.0` to accept outside connections) |
| `ZOODEX_HTTP_TOKEN` | generated, saved in `~/.zoodex-mcp/http-token` | Secret token for HTTP mode (single user) |
| `ZOODEX_HTTP_USERS` | – | `name:token,…` for several users, each with their own session |

## Tools

| Tool | What it does |
| --- | --- |
| **Auth** | |
| `zoodex_login_start` | Send an SMS code (or start password login) for a mobile number |
| `zoodex_get_captcha` | Get a captcha image when login asks for one |
| `zoodex_login_verify` | Verify the code or password and store tokens |
| `zoodex_login_password` | Log in with mobile + password in one step, and stay logged in (password saved in the OS keychain for automatic re-login) |
| `zoodex_set_password` | Set or reset the account password with an SMS code |
| `zoodex_session` | Login state, token expiry, city, location, address, cart |
| `zoodex_refresh_token` | Force a token refresh (normally automatic) |
| `zoodex_set_tokens` | Import tokens from a browser session |
| `zoodex_logout` | Forget tokens, cart and the saved password (`keep_password` to keep it) |
| `zoodex_profile` | Identity and profile |
| **Location & addresses** | |
| `zoodex_list_cities` / `zoodex_set_city` | Cities and city selection |
| `zoodex_search_place` | Geocode a place name |
| `zoodex_set_location` | Set location (reverse geocode + service-area check) |
| `zoodex_list_addresses` / `zoodex_select_address` | Saved addresses and the delivery address |
| `zoodex_add_address` / `zoodex_update_address` / `zoodex_delete_address` | Manage addresses |
| **Discovery** | |
| `zoodex_search` | Search food, products or vendors (filters, sorts, paging) |
| `zoodex_search_options` | Popular and recent searches, available filters and sorts |
| `zoodex_vendor_types` / `zoodex_list_vendors` | Browse vendors by type |
| `zoodex_vendor_details` | Status, hours, minimum order, delivery fee |
| `zoodex_vendor_menu` | Menu with prices and discounts (filterable) |
| `zoodex_market_list_stores` | Supermarkets serving your location |
| `zoodex_market_categories` | City-wide or per-store grocery categories |
| `zoodex_market_browse` | Products by store category, city category or in-store search |
| `zoodex_market_compare` | Cheapest item across all supermarkets (price per kg/litre) |
| `zoodex_grocery_nearest_stores` | Supermarkets by real distance from you (km) |
| `zoodex_grocery_item_options` | Brands and sizes for one shopping-list item, with price range and nearest store |
| `zoodex_grocery_plan` | Put the chosen products in the nearest store that has them all (or the fewest stores), then add them to the cart |
| `zoodex_product_details` | Varieties and additionals |
| `zoodex_vendor_reviews` | Reviews |
| `zoodex_preorder_times` | Pre-order slots (today / tomorrow) and whether pre-order is required |
| `zoodex_favorites` / `zoodex_toggle_favorite` | Favorites |
| **Deals & discounts** | |
| `zoodex_find_best_deals` | Ranked best deals across all discount sections |
| `zoodex_deal_section` / `zoodex_home_sections` | Browse Food Party, Golden Off, campaigns… |
| `zoodex_golden_off_vendors` | Vendors with Golden Off |
| `zoodex_my_discount_codes` | Personal discount codes and prizes |
| `zoodex_vendor_coupons` / `zoodex_select_coupon` | Vendor coupons for the cart |
| `zoodex_check_offer_code` | How much a discount code saves |
| **Cart** | |
| `zoodex_cart_view` | Cart with totals |
| `zoodex_cart_set_item` / `zoodex_cart_remove_item` | Add, update or remove items |
| `zoodex_cart_remove_vendor` / `zoodex_cart_clear` | Remove a vendor's items or empty the cart |
| `zoodex_cart_set_preorder` | Schedule a vendor's order (day + time, or ASAP) |
| `zoodex_cart_vendor_note` | Note for the vendor |
| `zoodex_cart_shipping` | Delivery fee to an address |
| `zoodex_reorder` | Order again |
| `zoodex_plus` | Zoodex Plus plans, status, add or remove in cart, savings |
| **Checkout** | |
| `zoodex_checkout_options` | Payment methods, delivery options, wallet, addresses |
| `zoodex_place_order` | Preview, then place the order (`confirm=true`) |
| `zoodex_payment_status` | Payment result for an order |
| **Orders** | |
| `zoodex_orders` / `zoodex_order_details` | Order history and tracking |
| `zoodex_order_support` | Support options, answers and tickets |
| `zoodex_rate_order` | Rate the vendor, courier or Zoodex |
| **Wallet** | |
| `zoodex_wallet` | All balances |
| `zoodex_increase_credit` | Top up the wallet (returns the Zoodex wallet page) |
| `zoodex_credit_providers` / `zoodex_credit_payment_status` | Top-up providers and status |
| `zoodex_wallet_history` | Wallet transactions |
| **Scoring & taste** | |
| `zoodex_score_foods` | Fair 0–100 ranking of dishes (query, vendor menu or current deals) with a breakdown |
| `zoodex_taste_profile` | View, learn (from order history), edit or reset the per-account taste profile |
| **Guide** | |
| `zoodex_guide` | Step-by-step workflow for a task (the skills, for clients without Agent Skills) |

## Skills

The MCP tools give Claude access to Zoodex. The **skills** in [`skills/`](skills/) tell Claude how to use those
tools well for common tasks: which tools to call in which order, what to ask you, how to present the
results, and where to stop for your confirmation. Claude loads a skill automatically when your request
matches it, in Persian or English.

All skills are **generic**:
- Nothing personal is written into them.
- Each user's taste is learned from their own Zoodex account and saved next to their own session
  (`~/.zoodex-mcp/taste/`).
- No skill ever places an order or starts a payment without your explicit confirmation.

| Skill | Use it for | Example |
| --- | --- | --- |
| [`zoodex-shopping-list-photo`](skills/zoodex-shopping-list-photo/SKILL.md) | Photo of a shopping list → choose brands → order from the nearest store | *(photo)* «این لیست رو بخر» |
| [`zoodex-grocery-shopping`](skills/zoodex-grocery-shopping/SKILL.md) | Price-first grocery shopping: cheapest per kg/litre, store categories | "Where is milk cheapest per litre?" |
| [`zoodex-what-to-eat`](skills/zoodex-what-to-eat/SKILL.md) | Personal meal recommendations, then cart and checkout | «چی بخورم؟», "something cheap for lunch" |
| [`zoodex-food-scoring`](skills/zoodex-food-scoring/SKILL.md) | Fair 0–100 ranking of dishes, with the reasons behind each score | "Which pizza is best for me?" |
| [`zoodex-taste-profile`](skills/zoodex-taste-profile/SKILL.md) | Learn and edit your taste: likes, dislikes, allergies, budget | "I don't eat eggplant", "what do you know about my taste?" |

### `zoodex-shopping-list-photo`: shopping list photo → nearest store

Send a photo or screenshot of your list, handwritten or typed, in Persian or English.

1. **Reads the list.** Claude reads the items, quantities ("۲ تا", "نیم کیلو", "یه شونه") and any brand
   or size you wrote. It shows the list back so you can fix misreads. Unreadable words are marked "?"
   instead of guessed.
2. **Shows the brands for each item.** `zoodex_grocery_item_options` finds the products that match each
   item across nearby supermarkets. It groups the same product across stores (using Zoodex's MasterItem
   id), ranks real matches first (yogurt before yogurt-flavoured chips), and gives each option its brand,
   size, price range and nearest store with stock. Options are lettered, so you can answer "1a 2c 3b",
   or say "any".
3. **Orders from the nearest store.** `zoodex_grocery_plan` finds the **closest supermarket that has
   every chosen product in stock**. Distance is measured from your address, because Zoodex's store list
   isn't sorted by distance. If no store has everything, it tells you where the missing item is and lets
   you switch brand, split across 2 stores, or skip it. It also checks each store's minimum order.
4. **Cart and checkout.** After you approve the plan: optional scheduled delivery, a checkout preview,
   and your confirmation.

### `zoodex-grocery-shopping`: price-first groceries

Use this one when price matters more than distance.
- **Compare prices.** `zoodex_market_compare` compares one item across all supermarkets **per kg or
  litre**, so a 200 ml carton isn't mistaken for the cheapest milk. It skips temporarily closed stores
  and shows minimum orders.
- **Browse.** You can browse city-wide or per-store categories, or search inside one store.
- **Build the cart.** The cart respects stock, units and purchase rules (for example 250 g steps), and
  the skill explains trade-offs like "cheaper milk at A, but one delivery from B".

### `zoodex-what-to-eat`: what should I eat?

- **Understands the request.** It works out your craving, budget, timing (now or later) and delivery or
  pickup, asking at most one question.
- **Finds candidates.** These come from search, the current deals and Food Party.
- **Ranks and suggests.** It ranks them with the fair food score and suggests **3 options with one
  personal reason each**, e.g. "similar to the shawarma you often order, 4.6★ from 120 ratings, 20% below
  the usual price".
- **Orders your pick.** It adds your choice to the cart, sets a pre-order time if needed, finds coupons,
  and shows a checkout preview.

### `zoodex-food-scoring`: fair food scores

Ranks dishes 0–100 with a breakdown, using `zoodex_score_foods`:

```
score = 100 × (0.35·Quality + 0.20·Popularity + 0.30·Taste + 0.15·Value) − penalties
```

- **Quality:** a Bayesian rating, so 5★ from 3 votes doesn't beat 4.8★ from 92 votes.
- **Popularity:** the vendor's review count (log-scaled) plus the dish's own best-seller tag (پرفروش).
- **Taste:** how close the dish is to what *you* order, how recent those orders are, and your likes.
  It's neutral for new users.
- **Value:** the real price against similar dishes counts more than the discount, which is capped at 60%.
- **Penalties:** for dislikes, over budget, pre-order only, and no delivery when you need it. Closed
  vendors and grocery stores are left out, and at most 2 results come from one vendor.

The full formula and the reasoning behind it are in [docs/SCORING.md](docs/SCORING.md).

### `zoodex-taste-profile`: your taste

- **New users:** on first use it learns your taste from your order history. That covers dishes, favourite
  vendors, vendor types and typical spend. Cancelled orders and grocery shopping are skipped, and recent
  orders count more. It then asks once for likes, dislikes, allergies and budget.
- **Changes later:** you can update it any time ("I don't eat eggplant", "price matters more to me"),
  look at what it knows, or reset it.
- **Storage:** each account has its own file. It refreshes every 14 days and survives logout.

### Installing the skills

- **Claude Code plugin (recommended):** `/plugin install zoodex --marketplace MrMohebi/zoodex-mcp`
  installs the MCP server and all skills.
- **Manually, if you added the MCP server yourself:** link or copy the skill folders into your
  personal skills directory.

  ```bash
  git clone https://github.com/MrMohebi/zoodex-mcp.git
  mkdir -p ~/.claude/skills
  for d in zoodex-mcp/skills/*/; do ln -sfn "$PWD/$d" ~/.claude/skills/"$(basename "$d")"; done
  ```

  Symlinks keep the skills up to date with `git pull`. Use `cp -R` instead if you prefer a copy. Put
  them in a project's `.claude/skills/` to enable them for that project only.
- **Codex:** `codex plugin add zoodex@zoodex-mcp` installs them (see [Codex](#codex-plugin-mcp-server--skills)). They're
  the same `skills/` folder.
- **ChatGPT, Claude Desktop and other clients without Agent Skills:** nothing to install. The server
  provides the same workflows through the `zoodex_guide` tool, and as MCP prompts (`zoodex_what_to_eat`,
  `zoodex_shopping_list_photo`, …).
- **Other clients with Agent Skills:** each skill is a plain folder with a `SKILL.md`, so they can load
  it directly. The skills need the zoodex MCP server to be connected.

## Safety

- The server never pays on its own. Orders need an explicit `confirm=true` after a preview. With `confirm=true` it can spend your Zoodex wallet balance (or place a cash order). Bank payments and top-ups only return a Zoodex page, and you pay there yourself.
- Tokens are stored only on your machine, in `~/.zoodex-mcp/session.json` (file mode `0600`). Delete the file or call `zoodex_logout` to sign out.
- A saved password (`zoodex_login_password`) goes into the **OS credential store**: the macOS Keychain item `zoodex-mcp`, or the system keyring on Linux. It is never written to the session file. Only on systems without a keychain does it fall back to `~/.zoodex-mcp/credentials.json` (mode `0600`), and the tool says so. It is used only to log back in to Zoodex. `zoodex_logout` deletes it.

## Development

```bash
npm run build                 # compile to dist/
npm test                      # unit tests (token refresh, query encoding) against a mock API
node test/smoke.mjs           # live end-to-end smoke test (public endpoints + a guest cart)
```

The code is organised like this:

- `src/client.ts`: HTTP client (headers, `qs` bracket encoding, Bearer auth, refresh flow)
- `src/session.ts`: the stored session
- `src/format.ts`: compact views of API responses (rial → toman)
- `src/scoring.ts`: the food-scoring formula (pure functions) and `src/taste.ts`: per-account taste storage
- `skills/*`: the skills (Claude Code, Codex, and `zoodex_guide` for other clients)
- `.claude-plugin/`: Claude Code plugin and marketplace manifests
- `.codex-plugin/` and `.agents/plugins/`: Codex plugin and marketplace manifests
- `src/http.ts`: HTTP mode (ChatGPT / remote); `src/server.ts`: shared server setup; `Dockerfile`
- `src/worker.ts` + `wrangler.toml`: Cloudflare Worker (zoodex.m17i.xyz); `src/vfs.ts`: file API (disk on Node, encrypted KV state on Workers)
- `.github/workflows/`: CI (tests) and the Docker image release (on `v*` tags)

Releases: push a tag `vX.Y.Z`. The Docker workflow publishes `ghcr.io/mrmohebi/zoodex-mcp:X.Y.Z` and `:latest`. See [CHANGELOG.md](CHANGELOG.md).
- `src/tools/*`: tool definitions, grouped by feature

## License

MIT
