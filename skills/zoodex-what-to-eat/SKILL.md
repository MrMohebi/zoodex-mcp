---
name: zoodex-what-to-eat
description: >
  Recommend what to eat on Zoodex for the signed-in user and help order it. It works out the craving,
  budget and timing, finds candidates (search, current deals, Food Party), ranks them with the fair
  food score (rating quality, review-based popularity, the user's taste, value), suggests the top 3
  with reasons, and then builds the cart and shows a checkout preview. Use when the user asks "what should
  I eat?", "I'm hungry", "suggest lunch/dinner/breakfast", "something cheap and good", "چی بخورم؟",
  "یه غذای خوب پیشنهاد بده", or wants a personal recommendation rather than a plain search. Requires
  the Zoodex MCP server (tools named zoodex_*) and Node.js 18+.
---

# What to eat on Zoodex

This skill uses two sibling skills' scripts: `zoodex-food-scoring/scripts/score.mjs` for the ranking
and `zoodex-taste-profile/scripts/taste.mjs` for the user's taste. Both sit next to this skill's folder.

## 1. Understand the request (at most one question)

From the message, work out:
- **Craving:** a dish or a vague mood ("something light").
- **Budget:** per item or in total.
- **When:** now, or later (pre-order).
- **Delivery or pickup.**
- **Number of people.**

If something important is missing, ask once in a single short question; otherwise go with sensible
defaults: now, delivery, 1 person, no budget limit. Reply in the user's language.

## 2. Context

- **Who:** `zoodex_profile` gives the mobile number used as the taste-profile id. The user is always
  signed in.
- **Where:** tools use the default saved address. If the user wants food somewhere else, either make a
  saved address the default (`zoodex_list_addresses`, then `zoodex_select_address`) or pass `city`,
  `latitude`, `longitude` to the search and deal tools (`zoodex_search_place` finds coordinates,
  `zoodex_check_location` checks the service area).
- **Taste:** `taste.mjs show --user <id>`. If it is `stale`, refresh it as the `zoodex-taste-profile`
  skill describes (a handful of order calls). For a new user with no stated likes or dislikes, ask that
  skill's one short question, but don't block on it.

## 3. Find and rank candidates

Save every call as one line of a work file (`~/.zoodex/work/what-to-eat.jsonl`), as the
`zoodex-food-scoring` skill describes, then run its script:

- **Specific craving:** `zoodex_search` with `query` in Persian ("پیتزا", "کباب", "سالاد"),
  `scope: "products"`, `limit: 60`.
- **Vague mood or "surprise me":** the deal sections (`zoodex_deal_section` with `food_parties`,
  `zoodex_offers`, `specials`), plus one or two searches for the user's top dishes or vendor types from
  the profile summary.
- **"Cheapest" or "best deal":** raise the value weight (`--weights value=0.35`), or use the
  `zoodex-best-deals` skill to cross-check.
- Add vendor facts for the vendors the script lists under `missing_vendor_facts`
  (`zoodex_vendor_details`, `zoodex_vendor_reviews` with `limit: 1`), then run it again.

```
node <skills folder>/zoodex-food-scoring/scripts/score.mjs --user <id> --need-delivery [--only-open] [--budget N] ~/.zoodex/work/what-to-eat.jsonl
```

Use `--only-open` for food now. For later ("tomorrow lunch") leave it off: pre-order-only vendors are
fine. Leave `--need-delivery` off for pickup.

**Food Party and Line Party can't be pre-ordered.** Food Party items (`food_parties`, `pickup_parties`,
فود پارتی) and Line Party items (home-page campaign product lines, `campaign_group_*`, e.g. سینگل پارتی,
فروت پارتی) are for ordering **now** only; the script marks them `preorder_allowed: false`.
- For a later meal, leave these items out, or say plainly that the party price only works for an order
  placed now.
- Never call `zoodex_cart_set_preorder` for a vendor whose cart has one of these items. If the user wants
  that vendor later, offer a regular (non-party) item from its menu instead.
- Skip party items from vendors that are not open right now: they would need a pre-order.

## 4. Recommend the top 3

For each recommendation give:
- Dish
- Vendor
- Final price in toman, and the discount if there is one
- Score
- **One sentence on why it fits this user**, from `reasons`, e.g. "similar to the shawarma you order
  often, 4.6★ fair rating from 120 reviews, 20% below the typical price".

Flag weak spots honestly: low-confidence ratings, pre-order only, a minimum order above the item price
(`vendor.min_order_toman`), and stock running out.

## 5. Order (only after the user picks)

The cart is the user's one Zoodex cart, shared with the website and app. Check `zoodex_cart_view`
first: if it already holds other items, ask whether to keep them.

1. Call `zoodex_product_details` if the dish has additionals. Then `zoodex_cart_set_item` with the
   item's `variety_id` and the quantity (absolute, not a delta).
2. **Timing.** For later ("tomorrow 13:00", "tonight"), or if the add result has `action_needed`
   (the vendor only takes pre-orders right now):
   - `zoodex_preorder_times`, then `zoodex_cart_set_preorder` with `day` + `time`.
   - Not for Food Party or Line Party items: replace such an item with a regular menu item, or order now.
   - `asap: true` goes back to as soon as possible.
3. Look for savings: `zoodex_vendor_coupons` (then `zoodex_select_coupon`) and
   `zoodex_my_discount_codes` (check a code with `zoodex_check_offer_code`).
4. `zoodex_checkout_options`, then `zoodex_place_order` with `payment_type: "online"` and `confirm: false` for a **preview** (it returns a `quote`). Show the
   items, total, delivery fee, any scheduled time and the payment method. Resolve `blocking_issues`
   first (for example, a missing pre-order time).
5. **Payment:** use `payment_type: "online"`: the Zoodex wallet is used first, then the bank. Any other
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
work files: `rm -f ~/.zoodex/work/what-to-eat.jsonl ~/.zoodex/work/taste.jsonl`. Keep the taste profile.

Never pay, top up the wallet or place an order without that explicit confirmation. Prices are in toman.
