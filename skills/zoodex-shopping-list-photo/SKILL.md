---
name: zoodex-shopping-list-photo
description: >
  Turn a photo or screenshot of a grocery shopping list (handwritten or typed, Persian or English)
  into a Zoodex order. Read the items and quantities from the image, show the different brands and
  sizes available for each item, let the user choose, then order everything from the NEAREST
  supermarket that has all the chosen products (splitting across the fewest nearby stores only if
  needed). Use when the user uploads or pastes an image of a shopping list ("this is my list",
  "لیست خریدم رو بخر", "از روی این عکس خرید کن") or types a list and wants to pick brands, then order
  from the closest store. Requires the Zoodex MCP server (tools named zoodex_*) and Node.js 18+.
---

# Shopping list photo → nearest-store order

The user cares about two things: **choosing the brand** for each item, and **getting it from the
nearest store**. Price is shown, but it isn't the deciding factor unless the user says so.

The planning is done by `grocery.mjs` in the sibling skill's folder,
`<skills folder>/zoodex-grocery-shopping/scripts/grocery.mjs` (below: `grocery.mjs`). It keeps store
locations (for a week), the options you showed and the store list in `~/.zoodex/grocery/`, so each step
only needs the new calls. Save each call as one line of a work file, e.g. `~/.zoodex/work/list.jsonl`:
`{"tool": "<name>", "args": {…}, "result": <the tool's JSON result, unchanged>}`.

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

## 2. Nearest stores

"Nearest" is measured from the **default saved address** (change it with `zoodex_select_address`).
1. Save `zoodex_list_addresses` and `zoodex_market_list_stores` (`limit: 20`, the maximum; while
   `has_more` is true, call it again with `offset` 20, 40… and save each page).
2. `node grocery.mjs stores ~/.zoodex/work/list.jsonl`
3. For the stores it lists under `need_location`, call `zoodex_vendor_details` with `level: "full"` (its
   address has the coordinates), save, and run `stores` again. Locations are remembered for a week, so
   later lists need few or none of these calls. For `need_min_order`, `zoodex_vendor_details` with
   `level: "brief"` adds the minimum order and closed status.

## 3. Show the brands for each item

For each item (in parallel when possible): save `zoodex_search` with the item, `kind: "supermarket"`,
`scope: "products"`, `limit: 100`, then

```
node grocery.mjs options --item "ماست" --exclude "چیپس,پفک,موسیر,چاشنی" [--brand "کاله"] [--max 6] ~/.zoodex/work/list.jsonl
```

- **`--exclude`** words that mark a different product. For "ماست": `چیپس,پفک,موسیر,چاشنی`. For "پنیر":
  `پیتزا,چیپس,پفک`. For "شیر": `کاکائو,موز,قهوه` unless the list asks for flavored milk.
- **Brand already written** on the list: pass `--brand` and show only that brand's sizes.

Present each item as a compact numbered block, grouped by brand, with a letter per option:

```
2. ماست (۱ عدد)
   a) کاله: ماست پرچرب ۹۰۰ گرم, ۱۴۵–۱۶۰ هزار, nearest: دومیس 0.7 km
   b) هراز: ماست دلال ۷۵۰ گرم, ۱۸۹ هزار, nearest: الماس 7.4 km
   c) دامداران: ماست کم چرب ۹۰۰ گرم, ۱۳۰ هزار, nearest: وال مارکت 1.2 km
```

- **Brand inference:** when `brand` is null, read it from the title yourself; if you can't, label the
  option by its type.
- **3–6 options per item:** prefer different brands, and say if more exist (`options_found`).
- **Fresh produce and bulk items** (گوجه, سیب‌زمینی, میوه, نان سنتی) usually have no brand. Show 2–3
  choices (type, quality, `price_per_unit`), and respect `unit` / `purchase_rules`: a store that sells in
  250 g steps needs a quantity in those steps.
- **One question for the whole list:** "Pick a letter per item (e.g. 1a 2c 3b), or say 'any' to let me
  choose the one that's in stock at the nearest store."

## 4. Plan from the nearest store

```
node grocery.mjs plan --items '[{"option_id":"m:768707","quantity":1},{"option_id":"m:147040","quantity":2}]' --max-stores 1 ~/.zoodex/work/list.jsonl
```

Use the `option_id`s the user chose. For an item without an option (e.g. "any bread"), pass
`{"title": "نان تست", "quantity": 1}`. For "any", choose the option whose `nearest_store` is closest
and in stock, and say which brand you picked.

- **`status: "need_more_data"`**: some stores nearer than the current best haven't been checked for some
  items. For each `to_check` entry, call `zoodex_market_browse` with its `vendor_slug` and `query`, save,
  and run `plan` again. Lower `--stores-to-check` (default 8) to make fewer calls.
- **`status: "ok"`**: one store has everything. Show the store, its distance, each item with its price,
  the total and the minimum order check (`meets_minimum_order`).
- **`status: "partial"`**: `not_found` says where each missing item is. Offer:
  - (a) a different brand for the missing item, from step 3, that the nearest full-coverage store has;
  - (b) splitting across 2 stores (`--max-stores 2`), which means a second delivery and fee;
  - (c) skipping the item.
- **Below the minimum order** (`meets_minimum_order: false`, see `warnings`): say so and suggest adding
  something, or another store.

## 5. Add to the cart and check out

After the user approves the plan:
1. The cart is the user's one Zoodex cart, shared with the website and app: check `zoodex_cart_view`
   and ask before touching what's already in it.
2. Add each `cart_lines` entry with `zoodex_cart_set_item` (`variety_id`, `quantity`). Report anything
   that failed: stock can change, so offer the next option for those items.
3. **Delivery time:** ask only if the user mentioned it. `zoodex_preorder_times`, then
   `zoodex_cart_set_preorder` with `day` + `time`. Food Party and Line Party items
   (`preorder_allowed: false`) can't be pre-ordered: deliver that store now or swap the item.
4. `zoodex_checkout_options`, then `zoodex_place_order` with `payment_type: "online"` and `confirm: false` for a **preview** (it returns a `quote`), and show
   it. Resolve any `blocking_issues`.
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

## Clean up

The work file holds your address and order data. When the task ends (the order is placed or handed to
the checkout page, or the user stops), delete it: `rm -f ~/.zoodex/work/list.jsonl`. The store
locations in `~/.zoodex/grocery/` stay; your address isn't kept there.

## Rules

- Never add to the cart before the user has chosen and seen the plan.
- Never pay or place the order without explicit confirmation.
- Keep the user's list order and quantities. Don't silently swap brands. If a chosen product is
  unavailable, ask.
- Prices are in toman. Quote them that way (e.g. "۱۴۵ هزار تومان").
