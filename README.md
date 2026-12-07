# zoodex-mcp

**English** · [فارسی](README.fa.md) · [Skills](#skills) · [Examples](docs/EXAMPLES.md) · [Scoring](docs/SCORING.md)

Order food and groceries on **[Zoodex](https://zoodex.ir)** from your AI assistant.

- **The server** is Zoodex's own MCP server at `https://api.zoodex.ir/mcp`. It handles requests:
  search, menus, deals, cart, checkout, wallet, addresses and orders.
- **This repo** is the skills package: a Claude Code and Codex plugin whose skills run on your machine.
  They do what needs memory or reasoning: recommendations, your taste profile, fair food scores, the
  best-deals ranking, price-per-kg comparison, and ordering a shopping list from the nearest store that
  has everything.

> "What should I eat tonight? Something like what I usually order, under 300k, delivered."

## 1. Add the server

| App | How to add `https://api.zoodex.ir/mcp` |
| --- | --- |
| Claude (claude.ai / Desktop) | Settings → Connectors → **Add custom connector** → paste the URL → Connect |
| ChatGPT | Settings → Apps & Connectors → Advanced settings → **Developer mode** → Create → paste the URL, Authentication: **OAuth** |
| Claude Code | Install the plugin below (it adds the server), or `claude mcp add --transport http zoodex https://api.zoodex.ir/mcp`. Then run `/mcp` → zoodex → *Authenticate* |
| Codex | Install the plugin below, or `codex mcp add zoodex --url https://api.zoodex.ir/mcp`. Then `codex mcp login zoodex` |
| Cursor | Settings → MCP → Add new server, or in `~/.cursor/mcp.json`: `{"mcpServers": {"zoodex": {"url": "https://api.zoodex.ir/mcp"}}}` |
| Others | Add it as a remote (Streamable HTTP) MCP server with OAuth |

**Sign in once.** Your app opens zoodex.ir; sign in to your Zoodex account if you aren't already and
tap **Allow**. That's all: no keys, passwords or settings. You stay signed in, the cart is your one
Zoodex cart (the same as on the website and app), and deliveries go to your default saved address
unless you name another place.

## 2. Install the skills

**Claude Code**

```
/plugin marketplace add MrMohebi/zoodex-mcp
/plugin install zoodex@zoodex-mcp
```

**Codex** (CLI, IDE extension and app)

```
codex plugin marketplace add MrMohebi/zoodex-mcp
codex plugin add zoodex@zoodex-mcp
```

The plugin adds the server and the six skills. The skills' scripts need **Node.js 18 or newer** and no
packages.

**ChatGPT, Claude (claude.ai / Desktop), Cursor and other apps without plugin skills get the tools but
not the skills.** Everything the server does works there (search, deals, cart, checkout, orders…), but
recommendations, taste learning, food scores, the merged deals ranking, price-per-kg comparison and the
nearest-store shopping-list plan come from the skills.

## Skills

| Skill | What it does | Script |
| --- | --- | --- |
| `zoodex-what-to-eat` | "What should I eat?": works out craving, budget and timing, ranks candidates, suggests the top 3 with reasons, then builds the cart and a checkout preview | uses the two below |
| `zoodex-food-scoring` | A fair 0–100 score: Bayesian rating, review-based popularity and best-seller tag, your taste, real value. [How it works](docs/SCORING.md) | `scripts/score.mjs` |
| `zoodex-taste-profile` | Learns your taste from your own orders and favorites; keeps likes, dislikes, allergies, avoided vendors and budget | `scripts/taste.mjs` |
| `zoodex-best-deals` | Collects Food Party, discounted items, specials, cash back, Pack Land and Golden Off (plus a discounted search for one dish) and ranks them by discount %, money saved or final price | `scripts/deals.mjs` |
| `zoodex-grocery-shopping` | Cheapest store per item by price per kg or litre, store categories, stock and minimum orders | `scripts/grocery.mjs compare` |
| `zoodex-shopping-list-photo` | Reads a photo of your shopping list, shows the brands and sizes for each item, and orders from the nearest supermarket that has everything | `grocery.mjs stores / options / plan` |

How the skills work: the assistant calls the Zoodex tools, saves their results to a work file, runs the
skill's script on it and explains the output. Your data stays on your machine:

```
~/.zoodex/taste/<mobile>.json   your taste profile (mode 0600)
~/.zoodex/grocery/              supermarket locations (kept for a week) and the current shopping plan; not your address
~/.zoodex/work/                 tool results saved for the scripts, deleted when the task ends
```

## Tools

The server has 52 tools. Prices are in **toman**.

- **Discovery:** `zoodex_search`, `zoodex_search_options`, `zoodex_list_vendors`, `zoodex_vendor_types`, `zoodex_vendor_details`, `zoodex_vendor_menu`, `zoodex_vendor_reviews`, `zoodex_product_details`, `zoodex_preorder_times`, `zoodex_favorites`, `zoodex_toggle_favorite`
- **Deals:** `zoodex_home_sections`, `zoodex_deal_section`, `zoodex_golden_off_vendors`, `zoodex_my_discount_codes`, `zoodex_check_offer_code`, `zoodex_vendor_coupons`, `zoodex_select_coupon`
- **Supermarkets:** `zoodex_market_list_stores`, `zoodex_market_categories`, `zoodex_market_browse`
- **Cart:** `zoodex_cart_view`, `zoodex_cart_set_item`, `zoodex_cart_remove_item`, `zoodex_cart_remove_vendor`, `zoodex_cart_clear`, `zoodex_cart_set_preorder`, `zoodex_cart_vendor_note`, `zoodex_cart_shipping`, `zoodex_reorder`, `zoodex_plus`
- **Checkout:** `zoodex_checkout_options`, `zoodex_place_order`, `zoodex_payment_status`
- **Wallet:** `zoodex_wallet`, `zoodex_wallet_history`, `zoodex_increase_credit`, `zoodex_credit_providers`, `zoodex_credit_payment_status`
- **Orders:** `zoodex_orders`, `zoodex_order_details`, `zoodex_order_support`, `zoodex_rate_order`
- **Places and addresses:** `zoodex_profile`, `zoodex_list_cities`, `zoodex_search_place`, `zoodex_check_location`, `zoodex_list_addresses`, `zoodex_select_address`, `zoodex_add_address`, `zoodex_update_address`, `zoodex_delete_address`

Tools that need a place take optional `city`, `latitude` and `longitude`; without them they use your
default saved address (`zoodex_select_address` changes it).

## Safety

- **Every order is confirmed.** `zoodex_place_order` shows a preview first and places the order only
  when called again with `confirm=true` and that preview's `quote`, after you say yes. If anything
  changed since the preview, nothing is placed and you're asked again. The skills never skip that step.
- **Only online payment is placed from the chat.** Cash, BNPL and partner wallets always finish on the
  Zoodex checkout page.
- **Your Zoodex wallet is used first.** If it covers the order, the order is placed right away;
  otherwise you get the Zoodex checkout page (same cart) to pay there, because bank gateways only accept
  visitors coming from zoodex.ir. Wallet top-ups also happen on the Zoodex wallet page.

## Development

```bash
node --test skills/scripts.test.mjs     # the scripts' tests
for f in skills/*/scripts/*.mjs; do node --check "$f"; done
claude plugin validate .
```

Each script prints its usage at the top of the file and reads saved tool calls (one
`{"tool", "args", "result"}` per line) from files or stdin.

## License

[MIT](LICENSE)
