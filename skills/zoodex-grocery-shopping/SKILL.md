---
name: zoodex-grocery-shopping
description: >
  Buy groceries from Zoodex supermarkets (سوپرمارکت). Find the cheapest store for each item, comparing
  price per kg or litre across pack sizes; browse a store's categories; build a grocery cart that
  respects stock, units and minimum orders; and optionally schedule delivery for a later time slot. Use
  when the user wants groceries or market items ("buy milk, eggs and bread", "cheapest rice", "شیر و
  ماست بخر", "از سوپرمارکت سفارش بده", "a weekly shopping list") or asks which supermarket is cheapest.
  Requires the Zoodex MCP server (tools named zoodex_*) and Node.js 18+.
---

# Grocery shopping on Zoodex

> If the user sends a **photo of a shopping list**, or wants to **pick brands and order from the
> nearest store**, use the `zoodex-shopping-list-photo` skill. This skill is for price-driven shopping
> ("cheapest per litre").

The comparison is done by `scripts/grocery.mjs` in this skill's folder (command `compare`). Save each
tool call as one line of a work file, e.g. `~/.zoodex/work/grocery.jsonl`:
`{"tool": "<name>", "args": {…}, "result": <the tool's JSON result, unchanged>}`.

## 1. Location and stores

- Groceries go to the **default saved address**. Check it with `zoodex_list_addresses`; switch with
  `zoodex_select_address`, or add one with `zoodex_add_address` (new addresses become the default).
- `zoodex_market_list_stores` lists the supermarkets that serve it: open status, rating, delivery time.

## 2. Find each item

**"Cheapest X" or a shopping list**, for each item in Persian ("شیر کم چرب", "تخم مرغ", "برنج طارم",
"نان تست"):
1. `zoodex_search` with `kind: "supermarket"`, `scope: "products"`, `limit: 100` (add
   `only_discounted: true` for deals). Save it.
2. Rank:
   ```
   node <this skill's folder>/scripts/grocery.mjs compare --item "شیر کم چرب" [--sort unit_price|price|discount] [--limit 15] ~/.zoodex/work/grocery.jsonl
   ```
   It ranks by **price per kg or litre** (so a 200 ml pack doesn't look cheaper than 1 L; items with an
   unknown size go last), keeps one row per variety and only buyable items.
3. For the stores the output lists under `missing_store_facts`, call `zoodex_vendor_details`
   (`level: "brief"`), save, and run `compare` again: that adds each store's minimum order and drops
   temporarily closed stores.

`--item` must be the same text you searched for: it keeps that search's results apart from the other items'.

**A specific store:** `zoodex_market_categories` with `vendor_slug` (each category has a `menu_id`),
then `zoodex_market_browse` with `vendor_slug` + `menu_id`. Or `zoodex_market_browse` with
`vendor_slug` + `query`. These results already carry `price_per_unit`.

**A category across the city:** `zoodex_market_categories` without a store, then
`zoodex_market_browse` with `category_id`. Add `only_discounted: true` and `sort: "price_asc"` for deals.

## 3. Pick a store

For a list of items, the cheapest store per item is often not the best overall:
- **Every store has its own minimum order** (`min_order_toman`) and delivery fee.
- Prefer one or two stores that carry most of the list and meet their minimum order.
- **Explain the trade-off**, e.g. "Store A is 8,000 toman cheaper on milk, but buying everything at
  Store B saves a second delivery fee."

## 4. Build the cart

The cart is the user's one Zoodex cart, shared with the website and app. Look at `zoodex_cart_view`
first and ask before removing anything already in it.
- **Add items:** `zoodex_cart_set_item` with the `variety_id` and the quantity (absolute, not a delta).
- **Stock:** keep the quantity within `in_stock`. Items with stock 0 can't be bought.
- **Weight items:** for items sold by weight (`unit` is کیلوگرم or گرم), follow `purchase_rules`
  (minimum, maximum, step).
- **Sold out:** if the cart says an item is sold out (تمام شده), offer the next row from the comparison.
- **Check:** `zoodex_cart_view` for totals and warnings, and `zoodex_cart_shipping` for the real delivery fee.

## 5. Delivery time (optional pre-order)

- **Default:** as soon as possible.
- **Later delivery** ("deliver tomorrow at 10", "for this evening"): `zoodex_preorder_times` for the
  store, then `zoodex_cart_set_preorder` with `day` + `time`. `asap: true` undoes it.
- **Pre-order only:** if a store returns `pre_order_required: true`, a slot must be set before checkout.
- **No pre-order for party items:** Food Party and Line Party items (campaign lines such as
  فروت پارتی, `preorder_allowed: false`) can only be ordered now. Don't schedule a store whose cart has
  one (a store's whole cart shares one delivery time): swap them for regular items, or deliver that store now.

## 6. Checkout

1. `zoodex_checkout_options`, then `zoodex_place_order` with `payment_type: "online"` and `confirm: false` for the **preview** (it returns a `quote`).
2. Show the items per store, the total, delivery, any scheduled time and the payment method. Resolve
   any `blocking_issues` (for example, a missing pre-order time) first.
3. **Payment:** use `payment_type: "online"`: the Zoodex wallet is used first, then the bank. Any other
   key from `zoodex_checkout_options` (cash, BNPL, partner wallets) always finishes on the Zoodex checkout
   page, so offer those only if the user asks. Follow `payment.how` in the preview:
   - `placed_here` (the wallet covers everything): only after an explicit yes, call `zoodex_place_order`
     again with the **same arguments**, `confirm: true` and the preview's `quote`. If that call fails
     because the cart, totals or arguments changed, nothing was placed: preview again (`confirm: false`),
     show the new summary and ask again before confirming with the new `quote`.
   - `zoodex_checkout_page`: nothing is placed by the tool. Give the user `checkout_url` and the
     `on_the_page` steps; they place and pay there (same cart). Check `zoodex_orders` afterwards.
   - Never give out a bank gateway link: gateways reject visitors that don't come from zoodex.ir.

When the task ends (the order is placed or handed to the checkout page, or the user stops), delete the
work file: `rm -f ~/.zoodex/work/grocery.jsonl`.

Never place an order or start a payment without that confirmation. Prices are in toman.
