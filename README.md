# zoodex-mcp

**English** · [فارسی](README.fa.md) · [Examples](docs/EXAMPLES.md) · [Scoring](docs/SCORING.md)

An [MCP](https://modelcontextprotocol.io) server for **[Zoodex](https://zoodex.ir)**, the food and grocery delivery app. It lets Claude (or any MCP client) search restaurants and food, find the best discounts, build a cart, log in, check out, top up the wallet, and track or rate orders. It covers the ordering features of the Zoodex web app.

It calls the Zoodex REST API (`https://api.zoodex.ir/api/`), with the same headers, query encoding and auth flow.

> "Find me the cheapest discounted pizza near Azadi Square, add two to my cart and show me the checkout."

## Features

- **Search**: food, products and vendors, with filters (discounted, Golden Off, specials, pickup, vendor type) and sorting (rating, newest, distance). Also browse vendor lists, read menus, search inside supermarkets, and see product details, reviews and pre-order slots.
- **Best discounts**: `zoodex_find_best_deals` scans Food Party, pickup parties, discounted items, specials, cash back, Pack Land and Golden Off in one call. With an optional query it also searches for discounted products. It ranks the results by discount %, money saved, or final price. Personal discount codes, vendor coupons for your cart, store credit and discount-code checks are separate tools.
- **Login**: SMS one-time code or password, with captcha support. You can also import an existing browser session. Items added to the cart while logged out are merged into your account when you log in.
- **Refresh tokens**: the access token is refreshed automatically shortly before it expires and whenever the API returns 401. Concurrent requests share one refresh, and the original request is replayed with its real method and body. If the refresh token is revoked, you get a clear "log in again" message.
- **Supermarket ordering**: list nearby supermarkets, browse city-wide or per-store categories, search inside a store, and compare one item across all supermarkets by **price per kg or litre**. Results skip closed stores and show stock, units and minimum orders. Groceries go into the same cart as food.
- **Shopping list → nearest store**: send a photo (or text) of your grocery list. Claude reads it, shows the different **brands and sizes** for each item with prices and the nearest store that has each one, then orders your choices from the **nearest supermarket that has everything in stock**. It splits across the fewest nearby stores only if it must, and checks stock and minimum orders.
- **Pre-ordering (scheduled delivery)**: see today's and tomorrow's 30-minute slots, schedule by day + time (`tomorrow 13:00`) or go back to ASAP. Vendors that only take pre-orders are flagged when you add an item, and checkout won't proceed until a slot is set.
- **Cart**: add, update or remove items (varieties, additionals, notes), remove a vendor, empty the cart, pre-order, vendor notes, delivery fee, order again, and Zoodex Plus.
- **Checkout**: lists payment options (online, cash, wallet keys), courier or pickup, discount codes, wallet use and store credit. `zoodex_place_order` shows a preview first and only places the order when called with `confirm=true`. Online payments return a `bank_url` that you open to pay; you can then check the payment status.
- **Wallet**: balances (Zoodex credit, other wallets, third-party and store credits), **top-up** through the bank gateway or a credit provider, top-up status, and history.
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

This installs the MCP server and the five skills.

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
4. **Log in**: "log me in with 0912xxxxxxx". An SMS code is sent; tell Claude the code.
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

## Tools

| Tool | What it does |
| --- | --- |
| **Auth** | |
| `zoodex_login_start` | Send an SMS code (or start password login) for a mobile number |
| `zoodex_get_captcha` | Get a captcha image when login asks for one |
| `zoodex_login_verify` | Verify the code or password and store tokens |
| `zoodex_session` | Login state, token expiry, city, location, address, cart |
| `zoodex_refresh_token` | Force a token refresh (normally automatic) |
| `zoodex_set_tokens` | Import tokens from a browser session |
| `zoodex_logout` | Forget tokens and cart |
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
| `zoodex_increase_credit` | Top up the wallet (returns a payment link) |
| `zoodex_credit_providers` / `zoodex_credit_payment_status` | Top-up providers and status |
| `zoodex_wallet_history` | Wallet transactions |
| **Scoring & taste** | |
| `zoodex_score_foods` | Fair 0–100 ranking of dishes (query, vendor menu or current deals) with a breakdown |
| `zoodex_taste_profile` | View, learn (from order history), edit or reset the per-account taste profile |

## Skills

| Skill | Use it for |
| --- | --- |
| `zoodex-food-scoring` | "Which pizza is best?", "rank these burgers", "score this menu". Explains the formula |
| `zoodex-taste-profile` | First-use taste learning, likes and dislikes, allergies, budget, custom weights |
| `zoodex-what-to-eat` | "What should I eat?": top 3 personal picks, then cart, pre-order time and checkout preview |
| `zoodex-grocery-shopping` | Shopping lists: cheapest store per item, minimum orders, stock, scheduled delivery |
| `zoodex-shopping-list-photo` | Photo of a shopping list → pick brands per item → order from the nearest store |

The skills are generic. Each user gets their own taste, learned from their own account.

## Safety

- The server never pays on its own. Orders need an explicit `confirm=true` after a preview. Online payments and wallet top-ups only return a bank link, and you complete the payment in your browser.
- Tokens are stored only on your machine, in `~/.zoodex-mcp/session.json` (file mode `0600`). Delete the file or call `zoodex_logout` to sign out.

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
- `skills/*`: Claude Code skills; `.claude-plugin/`: plugin and marketplace manifests
- `src/tools/*`: tool definitions, grouped by feature

## License

MIT
