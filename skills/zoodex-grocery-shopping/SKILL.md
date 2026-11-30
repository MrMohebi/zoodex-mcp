---
name: zoodex-grocery-shopping
description: >
  Buy groceries from Zoodex supermarkets (سوپرمارکت). Find the cheapest store for each item, comparing
  price per kg or litre across pack sizes; browse a store's categories; build a grocery cart that
  respects stock, units and minimum orders; and optionally schedule delivery for a later time slot. Use
  when the user wants groceries or market items ("buy milk, eggs and bread", "cheapest rice", "شیر و
  ماست بخر", "از سوپرمارکت سفارش بده", "a weekly shopping list") or asks which supermarket is cheapest.
  Requires the zoodex MCP server (tools named zoodex_*).
---

# Grocery shopping on Zoodex

> If the user sends a **photo of a shopping list**, or wants to **pick brands and order from the
> nearest store**, use the `zoodex-shopping-list-photo` skill (tools `zoodex_grocery_item_options` and
> `zoodex_grocery_plan`). This skill is for price-driven shopping ("cheapest per litre").

## 1. Location and stores

- Call `zoodex_session`. Groceries are delivered to an address, so make sure one is selected
  (`zoodex_select_address`) or a location is set.
- Call `zoodex_market_list_stores` to see the supermarkets that serve the user: open status, rating
  and delivery time.

## 2. Find each item

**"Cheapest X" or a shopping list:** call `zoodex_market_compare` for each item, in Persian ("شیر کم چرب",
"تخم مرغ", "برنج طارم", "نان تست"). It:
- compares every supermarket near the user,
- ranks by **price per kg or litre** (`sort_by: "unit_price"`), so a 200 ml pack doesn't look cheaper than 1 L,
- skips temporarily closed stores,
- shows each store's minimum order.

**A specific store:** use `zoodex_market_categories` with `vendor_slug` (the categories have `menu_id`),
then `zoodex_market_browse` with `vendor_slug` + `menu_id`. Or use `zoodex_market_browse` with
`vendor_slug` + `query` (3+ characters).

**A category across the city:** use `zoodex_market_categories` without a store, then
`zoodex_market_browse` with `category_id`. Add `only_discounted: true` and `sort: "price_asc"` for
deals.

## 3. Pick a store

For a list of items, the cheapest store per item is often not the best overall:
- **Every store has its own minimum order** (`min_order_toman`) and delivery fee.
- Prefer one or two stores that carry most of the list and meet their minimum order.
- **Explain the trade-off**, e.g. "Store A is 8,000 toman cheaper on milk, but buying everything at
  Store B saves a second delivery fee."

## 4. Build the cart

- **Add items:** call `zoodex_cart_set_item` with the `variety_id` and the quantity.
- **Stock:** keep the quantity within `in_stock`. Items with stock 0 can't be bought.
- **Weight items:** for items sold by weight (`unit` is کیلوگرم or گرم), follow `purchase_rules`
  (minimum, maximum, step).
- **Sold out:** if the cart says an item is sold out (تمام شده), offer the next cheapest store from
  the comparison.
- **Check the cart:** call `zoodex_cart_view` to confirm the totals and each store's minimum order.

## 5. Delivery time (optional pre-order)

- **Default:** as soon as possible.
- **Later delivery** ("deliver tomorrow at 10", "for this evening"): call `zoodex_preorder_times` for
  the store, then `zoodex_cart_set_preorder` with `day` + `time`. Use `asap: true` to undo it.
- **Pre-order only:** if a store returns `pre_order_required: true`, it can only take scheduled orders
  right now. A slot must be set before checkout.
- **No pre-order for party items:** Food Party and Line Party items (campaign lines such as
  فروت پارتی, marked `preorder_allowed: false`) can only be ordered now. Don't schedule a
  store whose cart has one (a store's whole cart shares one delivery time). For later delivery, swap
  them for the store's regular items, or have that store deliver now.

## 6. Checkout

1. Call `zoodex_checkout_options`, then `zoodex_place_order` with `confirm: false` to get the
   **preview**.
2. Show the items per store, the total, delivery, any scheduled time and the payment method. Resolve
   any `blocking_issues` (for example, a missing pre-order time) first.
3. **Payment:** the Zoodex wallet is used first (the default). Don't offer BNPL or partner wallets unless
   the user asks. Follow `payment.how` in the preview:
   - `placed_here` (the wallet covers everything, or cash): only after an explicit yes, call
     `zoodex_place_order` with `confirm: true`.
   - `zoodex_checkout_page`: give the user `checkout_url` and the `on_the_page` steps; they place and pay
     the order there (same cart). Nothing is ordered until then, so check `zoodex_orders` afterwards.
   - Never give out a bank gateway link: gateways reject visitors that don't come from zoodex.ir.

Never place an order or start a payment without that confirmation. Prices are in toman.
