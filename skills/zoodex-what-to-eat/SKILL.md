---
name: zoodex-what-to-eat
description: >
  Recommend what to eat on Zoodex for the current user and help order it. It works out the craving,
  budget and timing, finds candidates (search, current deals, Food Party), ranks them with the fair
  food score (rating quality, review-based popularity, the user's taste, value), suggests the top 3
  with reasons, and then builds the cart and shows a checkout preview. Use when the user asks "what should
  I eat?", "I'm hungry", "suggest lunch/dinner/breakfast", "something cheap and good", "چی بخورم؟",
  "یه غذای خوب پیشنهاد بده", or wants a personal recommendation rather than a plain search. Requires
  the zoodex MCP server (tools named zoodex_*).
---

# What to eat on Zoodex

## 1. Understand the request (at most one question)

From the message, work out:
- **Craving:** a dish or a vague mood ("something light").
- **Budget:** per item or in total.
- **When:** now, or later (pre-order).
- **Delivery or pickup.**
- **Number of people.**

If something important is missing, ask once in a single short question; otherwise go with sensible
defaults: now, delivery, 1 person, no budget limit. Reply in the user's language.

## 2. Make sure the context belongs to this user

- `zoodex_session`: check the city, location or delivery address, and the login state.
- **Taste:** if the user is logged in, `zoodex_score_foods` learns or refreshes their taste profile
  automatically from their own orders. If this is a new user with no stated likes or dislikes, follow
  the `zoodex-taste-profile` skill's first-use step briefly. If they're not logged in, recommend anyway,
  without the taste part, and mention that logging in personalizes it.

## 3. Find and rank candidates

- **Specific craving:** call `zoodex_score_foods` with `query` (in Persian, e.g. "پیتزا", "کباب",
  "سالاد"), `only_open: true` for food now, `need_delivery: true` unless they'll pick it up, and
  `budget_toman` if given. For later ("tomorrow lunch"), don't set `only_open`: pre-order-only vendors
  are fine.
- **Vague mood or "surprise me":** call `zoodex_score_foods` with `use_deals: true`, and also run one or
  two queries based on the user's top dishes or vendor types. The profile's `top_dishes` and
  `vendor_types` come from `zoodex_taste_profile` action `view`.
- **"Cheapest" or "best deal":** raise the `value` weight, and cross-check with `zoodex_find_best_deals`.
  Food Party items are time-limited; check `sections.food_parties.active`.

**Food Party and Line Party can't be pre-ordered.** Food Party items (`food_parties`,
`pickup_parties`, فود پارتی) and Line Party items (the home-page campaign product lines,
`campaign_group_*`, e.g. سینگل پارتی, فروت پارتی) are for ordering **now** only. Results mark them
`preorder_allowed: false`.
- For a later meal ("tomorrow lunch", "tonight at 9"), leave these items out of the recommendations,
  or say plainly that the party price only works for an order placed now.
- Never call `zoodex_cart_set_preorder` for a vendor whose cart has one of these items. If the user
  wants that vendor later, offer a regular (non-party) item from its menu instead.
- Skip party items from vendors that are not open right now: they would need a pre-order.

## 4. Recommend the top 3

For each recommendation give:
- Dish
- Vendor
- Final price in toman, and the discount if there is one
- Score
- **One sentence on why it fits this user.** Use `reasons`, e.g. "similar to the shawarma you order
  often, 4.6★ fair rating from 120 reviews, 20% below the typical price".

Flag weak spots honestly: low-confidence ratings, pre-order only, a minimum order above the item price
(`vendor.min_order_toman`), and stock running out.

## 5. Order (only after the user picks)

1. Call `zoodex_product_details` if the dish has additionals. Then call `zoodex_cart_set_item` with the
   item's `variety_id` and the quantity.
2. **Timing.** For later ("tomorrow 13:00", "tonight"), or if the add result has `action_needed`
   (the vendor only takes pre-orders right now):
   - Call `zoodex_preorder_times`, then `zoodex_cart_set_preorder` with `day` + `time`.
   - Not for Food Party or Line Party items (`preorder_allowed: false`): those are order-now only.
     If such an item needs a slot, replace it with a regular menu item or order now.
   - Use `asap: true` to go back to as soon as possible.
3. Look for savings: `zoodex_vendor_coupons` (then `zoodex_select_coupon`) and `zoodex_my_discount_codes`.
4. Call `zoodex_checkout_options`, then `zoodex_place_order` with `confirm: false` to get a **preview**.
   Show the items, total, delivery fee, any scheduled time and the payment method. Resolve
   `blocking_issues` first (for example, a missing pre-order time).
5. **Payment:** the Zoodex wallet is used first (the default). Don't offer BNPL or partner wallets unless
   the user asks. Follow `payment.how` in the preview:
   - `placed_here` (the wallet covers everything, or cash): only after an explicit yes, call
     `zoodex_place_order` with `confirm: true`.
   - `zoodex_checkout_page`: give the user `checkout_url` and the `on_the_page` steps; they place and pay
     the order there (same cart). Nothing is ordered until then, so check `zoodex_orders` afterwards.
   - Never give out a bank gateway link: gateways reject visitors that don't come from zoodex.ir.

Never pay, top up the wallet or place an order without that explicit confirmation.
