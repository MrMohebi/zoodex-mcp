---
name: zoodex-best-deals
description: >
  Find and rank the best current discounts on Zoodex: Food Party, pickup parties, discounted items,
  specials, cash back, Pack Land bundles, Golden Off vendors and discounted search results for one dish,
  merged and ranked by discount %, money saved or final price. Use when the user asks "what are the best
  deals?", "what's in Food Party?", "cheapest discounted pizza under 300k", "which restaurants have a
  discount on the whole menu?", "بهترین تخفیف‌ها چیه؟", "فود پارتی چی داره؟", or wants deals sorted by
  how much they save. Requires the Zoodex MCP server (tools named zoodex_*) and Node.js 18+.
---

# Best deals on Zoodex

The server lists each deal section separately; this skill collects them and ranks them with
`scripts/deals.mjs` in this skill's folder. Tools use the customer's default saved address; pass
`city`, `latitude`, `longitude` to look somewhere else.

## 1. What to look for

From the message, work out:
- **A dish or not:** "best deals" in general, or "discounted pizza".
- **Ranking:** biggest discount % (default), most money saved (`saving`), or cheapest (`final_price`).
- **Limits:** a maximum price, a minimum discount, one vendor.
- **Delivery or pickup**, and **now or later**.

## 2. Collect the deals

Start an empty work file, e.g. `~/.zoodex/work/deals.jsonl`. After each call, append one line
`{"tool": "<name>", "args": {…}, "result": <the tool's JSON result, unchanged>}`. Run the calls in
parallel when you can.

1. `zoodex_home_sections`: the city's live sections, including campaign lines (`campaign_group_*`).
2. `zoodex_deal_section` for each product section: `food_parties`, `zoodex_offers`, `specials`,
   `cash_back`, `packland`, plus `pickup_parties` if they'll pick it up, and any `campaign_group_*`
   the home sections list. `limit: 50` is enough.
3. Vendor-wide discounts: `zoodex_deal_section` with `golden`, and/or `zoodex_golden_off_vendors`
   (`vendor_type` e.g. `resturant`, `fastfood`, `cafe` or `all`).
4. **A dish:** `zoodex_search` with the dish in Persian, `scope: "products"`, `only_discounted: true`,
   `limit: 100` (page with `offset` for more).
5. **One vendor:** `zoodex_vendor_menu` with `vendor_slug` and `only_discounted: true`.

## 3. Rank

```
node <this skill's folder>/scripts/deals.mjs [--sort discount_percent|saving|final_price] [--max-price 300000] \
  [--min-discount 10] [--query "پیتزا"] [--vendor SLUG] [--limit 25] ~/.zoodex/work/deals.jsonl
```

The script keeps each variety once, drops what can't be bought now (`--include-unavailable` keeps it),
and with `--query` keeps the search results plus section items whose title contains the dish. It
returns `product_deals` (each with `variety_id`, prices in toman, `discount_percent`, `saving_toman`,
`source`), `discounted_vendors` and each section's title and active time window (`sections.*.active`).

## 4. Present

A short table: dish, vendor, price → final price (toman), discount, and where it came from (Food Party,
specials…). Then:
- **Time limits:** Food Party is time- and stock-limited; give the window from `sections` and stock from
  `in_stock`.
- **Order now only:** Food Party and Line Party items (`preorder_allowed: false`) can't be pre-ordered.
  For a later meal, leave them out or say so, and never call `zoodex_cart_set_preorder` for a vendor whose
  cart has one.
- **Plus only:** `only_plus` items need Zoodex Plus (`zoodex_plus`).
- **Cash back** is money back to the wallet, not a lower price.
- The best few `discounted_vendors` (Golden Off is vendor-wide and time-limited).
- More savings: `zoodex_my_discount_codes`, and `zoodex_vendor_coupons` once items are in the cart.

To rank the deals by quality and the user's taste instead of discount alone, hand the same work file
to the `zoodex-food-scoring` skill.

## 5. Order (only after the user picks)

The cart is the user's one Zoodex cart, shared with the website and app.
1. `zoodex_cart_set_item` with the `variety_id` (pass `zoodex_plus_only: true` for `only_plus` items).
2. Coupons: `zoodex_vendor_coupons`, then `zoodex_select_coupon`. Codes: `zoodex_check_offer_code`.
3. `zoodex_checkout_options`, then `zoodex_place_order` with `payment_type: "online"` and `confirm: false` for a **preview** (it returns a `quote`); resolve
   `blocking_issues`.
4. **Payment:** use `payment_type: "online"`: the Zoodex wallet is used first, then the bank. Any other
   key from `zoodex_checkout_options` (cash, BNPL, partner wallets) always finishes on the Zoodex checkout
   page, so offer those only if the user asks. Follow `payment.how` in the preview:
   - `placed_here` (the wallet covers everything): only after an explicit yes, call `zoodex_place_order`
     again with the **same arguments**, `confirm: true` and the preview's `quote`. If that call fails
     because the cart, totals or arguments changed, nothing was placed: preview again (`confirm: false`),
     show the new summary and ask again before confirming with the new `quote`.
   - `zoodex_checkout_page`: nothing is placed by the tool. Give the user `checkout_url` and the
     `on_the_page` steps; they place and pay there (same cart). Check `zoodex_orders` afterwards.
   - Never give out a bank gateway link: gateways reject visitors that don't come from zoodex.ir.

When the task ends, delete the work file: `rm -f ~/.zoodex/work/deals.jsonl`.

Never place an order or start a payment without explicit confirmation. Prices are in toman.
