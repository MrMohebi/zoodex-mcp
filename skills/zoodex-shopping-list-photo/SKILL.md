---
name: zoodex-shopping-list-photo
description: >
  Turn a photo or screenshot of a grocery shopping list (handwritten or typed, Persian or English)
  into a Zoodex order. Read the items and quantities from the image, show the different brands and
  sizes available for each item, let the user choose, then order everything from the NEAREST
  supermarket that has all the chosen products (splitting across the fewest nearby stores only if
  needed). Use when the user uploads or pastes an image of a shopping list ("this is my list",
  "لیست خریدم رو بخر", "از روی این عکس خرید کن") or types a list and wants to pick brands, then order
  from the closest store. Requires the zoodex MCP server (tools named zoodex_*).
---

# Shopping list photo → nearest-store order

The user cares about two things: **choosing the brand** for each item, and **getting it from the
nearest store**. Price is shown, but it isn't the deciding factor unless the user says so.

## 1. Read the list from the image

Read every line of the photo yourself. For each line, capture:
- **item**: in Persian, as a store would name it. Write "شیر کم چرب", not "milk low fat".
- **quantity**: "۲ تا", "2x", "1 kg", "یه شونه" (a tray), "نیم کیلو" (half a kilo).
- **notes**: any brand or size already written ("ماست کاله ۹۰۰ گرمی").

Then:
- Fix obvious misspellings in handwriting.
- Mark unreadable words with "?" instead of guessing.
- Ignore crossed-out lines.
- Show the parsed list back as a short numbered list, and ask the user to correct anything **in the
  same message** as the brand options (step 3), unless half the list is unreadable.

If the user typed the list instead of sending a photo, use it as is.

## 2. Location

Call `zoodex_session`. "Nearest" is measured from the delivery address or location, so make sure one
is set (`zoodex_select_address`, or `zoodex_set_location`). Optionally call
`zoodex_grocery_nearest_stores` to mention which stores are closest.

## 3. Show the brands for each item

Call `zoodex_grocery_item_options` for each item, in parallel when possible:
- **Pass `exclude`** for words that mark a different product. For "ماست" use
  `["چیپس","پفک","موسیر","چاشنی"]`. For "پنیر" use `["پیتزا","چیپس","پفک"]`. For "شیر" use
  `["کاکائو","موز","قهوه"]` unless the list asks for flavored milk.
- **Brand already written** on the list: pass `brand` and show only that brand's sizes.

Present each item as a compact numbered block, grouped by brand. Give each option a letter so the user
can answer quickly:

```
2. ماست (۱ عدد)
   a) کاله: ماست پرچرب ۹۰۰ گرم, ۱۴۵–۱۶۰ هزار, nearest: دومیس 0.7 km
   b) هراز: ماست دلال ۷۵۰ گرم, ۱۸۹ هزار, nearest: الماس 7.4 km
   c) دامداران: ماست کم چرب ۹۰۰ گرم, ۱۳۰ هزار, nearest: وال مارکت 1.2 km
```

Then:
- **Brand inference:** when `brand` is null, read the brand from the title yourself. If you can't, label the option by its type.
- **Show 3–6 options per item:** prefer different brands, and say if more exist.
- **Fresh produce and bulk items** (گوجه, سیب‌زمینی, میوه, نان سنتی) usually have no brand. Show 2–3 choices
  (type, quality, price per kg), and respect `unit` / `purchase_rules`. For example, a store that sells
  by the 250 g step needs a quantity in those steps.
- **One question for the whole list:** "Pick a letter per item (e.g. 1a 2c 3b), or say 'any' to let me
  choose the one that's in stock at the nearest store."

## 4. Plan from the nearest store

Call `zoodex_grocery_plan` with the chosen `option_id`s and quantities. Use `max_stores: 1` first.
- **One store has everything:** the result says so. Show the store, its distance, each item with its
  price, the total, and the minimum order check.
- **No single store has everything:** `not_found` says where each missing item is. Offer the user:
  - (a) a different brand for the missing item, from the options in step 3, that the nearest
    full-coverage store has;
  - (b) splitting across 2 stores (`max_stores: 2`), which means a second delivery and fee;
  - (c) skipping the item.
- **"any" items:** choose the option whose `nearest_store` is closest and in stock. Mention which brand you picked.
- **Below minimum order:** if a store's subtotal is under its minimum order (`meets_minimum_order: false`),
  say so and suggest adding something, or another store.

## 5. Add to the cart and check out

After the user approves the plan:
1. Call `zoodex_grocery_plan` again with the same items and `add_to_cart: true`. Report anything that
   failed: stock can change, so offer the next option for those items.
2. **Delivery time:** ask only if the user mentioned it. Use `zoodex_preorder_times` and then
   `zoodex_cart_set_preorder` with `day` + `time` for later delivery. Food Party and Line Party
   items (`preorder_allowed: false`) can't be pre-ordered: if one is in a store's cart, deliver that
   store now or swap the item for a regular one.
3. Call `zoodex_checkout_options`, then `zoodex_place_order` with `confirm: false` for a **preview**,
   and show it. Resolve any `blocking_issues`.
4. **Payment:** the Zoodex wallet is used first (the default). Don't offer BNPL or partner wallets unless
   the user asks. Follow `payment.how` in the preview:
   - `placed_here` (the wallet covers everything, or cash): only after an explicit yes, call
     `zoodex_place_order` with `confirm: true`.
   - `zoodex_checkout_page`: give the user `checkout_url` and the `on_the_page` steps; they place and pay
     the order there (same cart). Nothing is ordered until then, so check `zoodex_orders` afterwards.
   - Never give out a bank gateway link: gateways reject visitors that don't come from zoodex.ir.

## Rules

- Never add to the cart before the user has chosen and seen the plan.
- Never pay or place the order without explicit confirmation.
- Keep the user's list order and quantities. Don't silently swap brands. If a chosen product is
  unavailable, ask.
- Prices from the tools are in toman. Quote them that way (e.g. "۱۴۵ هزار تومان").
