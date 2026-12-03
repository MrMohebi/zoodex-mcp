# Examples

[English](#prompts) · [فارسی](#نمونه-درخواستها)

This page has two parts:
- **Prompts** you can give Claude, ChatGPT, Codex or any MCP client, grouped by task.
- **Worked flows** showing the tool calls the assistant makes, trimmed sample responses and, for the
  skills, the script they run on your machine.

Prices are always in **toman**.

---

## Prompts

### Getting started

- Add `https://api.zoodex.ir/mcp` to your app. It opens zoodex.ir once, you tap **Allow**, and after that you just ask: "What are the best deals right now?"

- "Which cities does Zoodex cover?"
- "Is Azadi Square in Kerman inside the delivery area?"
- "Save Azadi Square as my Work address." *(A new address becomes the default.)*
- "Use my saved Home address for delivery."
- "Who am I signed in as on Zoodex?"

### Finding food

- "Search for pizza near me."
- "Show me the top-rated burger places."
- "What fast food places are open near me?"
- "Show me the menu of `cafeafel` and only the items with a discount."
- "Find kebab restaurants with Golden Off."
- "Which restaurants deliver with Zoodex Plus?"
- "Search for milk and bread in a supermarket near me."
- "What do people say about this restaurant? Show the latest reviews."
- "Can I pre-order from this restaurant for tomorrow lunch? What times are available?"

### Best deals and discounts

- "Find me the best food deals right now." *(skill: zoodex-best-deals)*
- "What's in Food Party today and until when?"
- "Cheapest discounted pizza under 300,000 toman."
- "Show deals sorted by how much money I save, not by percent."
- "Which vendors have a discount on their whole menu?"
- "Do I have any discount codes or prize coupons?"
- "Is code `ABC123` valid on my cart and how much does it take off?"
- "Are there any coupons for the restaurant in my cart? Pick the best one."

### Cart

- "Add 2 of the pistachio waffle to my cart."
- "Add a large pizza with extra cheese and a note 'no olives'."
- "What's in my cart and what's the total?"
- "Remove the omelette from my cart."
- "Remove everything from کله پزی آزادگان."
- "Empty my cart."
- "Schedule this order for 13:00 tomorrow."
- "Order again what I ordered last Friday."
- "How much is delivery to my Home address?"

### Checkout and payment

- "What payment methods can I use for this cart?"
- "Check out with online payment to my home address, use my wallet balance first." *(Claude shows a preview and waits for your OK.)*
- "Pay from my company credit wallet instead."
- "I'll pick it up myself, is there a pickup discount?"
- "Did the payment for my last order go through?"

### Supermarket (groceries)

- "Which supermarkets deliver to me?"
- "Where is low-fat milk cheapest per litre?" *(skill: zoodex-grocery-shopping)*
- "Buy 2 litres of milk, a dozen eggs and toast bread from the cheapest store that has all of them."
- "Show discounted dairy across the city, cheapest first."
- "What categories does هایپر مارکت دومیس have? Show me its cleaning products."

### Shopping list photo

- *(attach a photo of your list)* "Buy this list." *(skill: zoodex-shopping-list-photo)*
- *(attach a photo)* "Show me the brands for each item, then order from the nearest store."
- "My list: 2 low-fat milk, yogurt, Lighvan cheese, a tray of eggs, toast bread. Let me pick brands."
- "Pick any brand that's in stock at the nearest store, except Kaleh for milk."

### Pre-order (scheduled delivery)

- "Order this for tomorrow at 13:00."
- "What delivery times does this restaurant have tonight?"
- "Deliver my groceries tomorrow morning at 10."
- "Actually, send it as soon as possible."

### Wallet

- "What's my Zoodex wallet balance?"
- "Add 200,000 toman to my wallet." *(You get a link to the Zoodex wallet page.)*
- "Show my last 10 wallet transactions."
- "Did my wallet top-up succeed?"

### Orders

- "Where is my order?"
- "Show my last 5 orders."
- "Show the details of order 9604907."
- "My order is late, what support options do I have?"
- "Rate my last order 5 stars for the restaurant and 4 for the courier."

### Taste and recommendations (skills)

- "What should I eat tonight? Something like what I usually order." *(zoodex-what-to-eat)*
- "Rank the burgers near me." / "Score this restaurant's menu." *(zoodex-food-scoring)*
- "I don't eat eggplant and I'm allergic to walnuts." *(zoodex-taste-profile)*
- "What do you know about my taste?" / "Forget my taste."

### Full flows in one message

- "I'm hungry, find something good and cheap for breakfast with a discount, compare the top 3 and let me pick."
- "Find the cheapest discounted burger near me, add one to my cart, apply the best coupon and show me the checkout. Don't pay yet."
- "Reorder my last order, check whether everything is still available and show the new total."

---

## Worked flows

### 1. Find the best deals (skill: zoodex-best-deals)

**User:** "Find me the best food deals right now."

The server lists each deal section on its own; the skill collects them and ranks them on your machine.

```jsonc
// tools (in parallel): zoodex_home_sections, then zoodex_deal_section for each product section
{ "section": "food_parties", "limit": 50 }
{ "section": "zoodex_offers", "limit": 50 }
{ "section": "specials", "limit": 50 }
// …cash_back, packland, golden, and any campaign_group_* from the home sections
```

Each call is saved as one line of `~/.zoodex/work/deals.jsonl` (`{"tool", "args", "result"}`), then:

```bash
node skills/zoodex-best-deals/scripts/deals.mjs --min-discount 10 --limit 10 ~/.zoodex/work/deals.jsonl
```

Output (trimmed):

```json
{
  "sort": "discount_percent",
  "product_deals": [
    {
      "product_id": 3864322,
      "variety_id": 3864322,
      "title": "وافل شاتوت بستنی",
      "vendor": { "slug": "cafeafel", "title": "کافه وافل" },
      "price_toman": 327000,
      "final_price_toman": 163500,
      "discount_percent": 50,
      "saving_toman": 163500,
      "can_buy": true,
      "source": "food_parties",
      "preorder_allowed": false,
      "in_stock": 9
    }
  ],
  "total_product_deals_found": 12,
  "discounted_vendors": [
    { "slug": "CityCafe", "title": "کافه شهر", "discount_percent": 20, "rate": 4.8, "source": "golden" }
  ],
  "sections": {
    "food_parties": { "title": "فود پارتی", "subtitle": "تا 60٪ تخفیف هیجان انگیز", "active": { "from": "2026-11-28 08:00:00", "to": "2026-11-28 11:00:00" }, "items": 15 }
  }
}
```

To look for one dish, the skill also saves a discounted search and ranks by final price:

```jsonc
// tool: zoodex_search
{ "query": "پیتزا", "scope": "products", "only_discounted": true, "limit": 100 }
```

```bash
node skills/zoodex-best-deals/scripts/deals.mjs --query "پیتزا" --max-price 300000 --sort final_price ~/.zoodex/work/deals.jsonl
```

### 2. Fair food scores (skill: zoodex-food-scoring)

```jsonc
// tool: zoodex_profile: the mobile number names the taste file
{}
// tool: zoodex_search
{ "query": "برگر", "scope": "products", "limit": 60 }
// for the top vendors: zoodex_vendor_details (level brief) and zoodex_vendor_reviews
{ "vendor_slug": "cafeafel", "limit": 1 }
```

```bash
node skills/zoodex-food-scoring/scripts/score.mjs --user 0912xxxxxxx --need-delivery --only-open ~/.zoodex/work/score.jsonl
```

```json
{
  "personalized": true,
  "results": [
    {
      "score": 78.4,
      "title": "برگر ذغالی",
      "variety_id": 257743,
      "vendor": { "slug": "cafeafel", "title": "کافه وافل", "courier": "zoodex" },
      "final_price_toman": 240000,
      "components": { "quality": 0.9, "popularity": 0.71, "taste": 0.62, "value": 0.55 },
      "reasons": ["vendor 4.7★ from 312 ratings → fair rating 4.64★ (high confidence)", "similar to \"برگر کلاسیک\" you ordered before"]
    }
  ]
}
```

### 3. From search to the cart

```jsonc
// tool: zoodex_search
{ "query": "برگر", "scope": "products", "only_discounted": true, "limit": 5 }
```

```jsonc
// tool: zoodex_vendor_menu
{ "vendor_slug": "cafeafel", "only_discounted": true }
```

```jsonc
// tool: zoodex_cart_set_item: quantity is absolute (0 removes the item)
{ "variety_id": 3864322, "quantity": 2, "note": "بدون شکلات اضافه" }
```

```jsonc
// tool: zoodex_product_details: for items with additionals (extras)
{ "product_id": 257743 }
```

```jsonc
// tool: zoodex_cart_set_item: with additionals
{ "variety_id": 257743, "quantity": 1, "additionals": [9911, 9912] }
```

### 4. Use coupons and codes

```jsonc
// tool: zoodex_vendor_coupons
{ "vendor_slug": "cafeafel" }
```

```jsonc
// tool: zoodex_select_coupon (coupon_id -1 removes it)
{ "vendor_slug": "cafeafel", "coupon_id": 54175 }
```

```jsonc
// tool: zoodex_check_offer_code
{ "code": "ABC123" }
```

```json
{ "code": "ABC123", "valid": true, "discount_toman": 50000, "cart_total_before_toman": 327000, "cart_total_after_toman": 277000 }
```

### 5. Check out (always preview first)

```jsonc
// tool: zoodex_checkout_options
{}
```

This lists the payment types (`online`, `cash`, or wallet keys such as `bnpl_219`), the pickup option and its discount, your wallet balance and your addresses. Only `online` can be placed from the chat; any other type always finishes on the Zoodex checkout page.

```jsonc
// tool: zoodex_place_order: preview, nothing is submitted
{ "payment_type": "online", "delivery": "courier", "use_wallet": true, "offer_code": "ABC123", "confirm": false }
```

The preview returns the summary and a `quote` (trimmed): `{ "quote": "q_7f3a…", "payment": { "how": "placed_here", … }, … }`.

After the user confirms, the same arguments plus `confirm: true` and that exact `quote`:

```jsonc
// tool: zoodex_place_order
{ "payment_type": "online", "delivery": "courier", "use_wallet": true, "offer_code": "ABC123", "confirm": true, "quote": "q_7f3a…" }
```

If the cart, totals or arguments changed since the preview, nothing is placed: preview again, show the
new summary and ask the user again.

```jsonc
// the Zoodex wallet covers everything
{ "placed": true, "order_id": 9700001, "payment": { "paid_from_zoodex_wallet_toman": 251000, "remaining_toman": 0, "how": "placed_here" } }
// the bank is needed: nothing is placed, finish on the Zoodex checkout page
{ "placed": false, "needs_browser": true, "checkout_url": "https://zoodex.ir/checkout", "on_the_page": ["…"] }
```

After paying on the page, `zoodex_orders` shows the order.

### 6. Top up the wallet

```jsonc
// tool: zoodex_increase_credit: amount in toman
{ "amount_toman": 200000 }
```

```json
{ "amount_toman": 200000, "current_balance_toman": 51000, "wallet_url": "https://zoodex.ir/user/wallet", "on_the_page": ["…"] }
```

After paying on the page, `zoodex_wallet` shows the new balance.

### 7. Track and rate an order

```jsonc
// tool: zoodex_orders
{ "status": "current" }
```

```jsonc
// tool: zoodex_order_details
{ "order_id": 9604907 }
```

```jsonc
// tool: zoodex_rate_order: first get vendor slug, courier id and reason ids
{ "order_id": 9604907, "target": "details" }
```

```jsonc
// tool: zoodex_rate_order
{ "order_id": 9604907, "target": "vendor", "vendor_slug": "caferesturanviliam", "rate": 5, "comment": "عالی بود" }
```

### 8. Supermarket

```jsonc
// tool: zoodex_market_list_stores
{ "limit": 5 }
```

```jsonc
// tool: zoodex_market_categories: city-wide tree (omit vendor_slug)
{}
```

```jsonc
// tool: zoodex_market_browse: a city-wide category, discounted, cheapest first
{ "category_id": 4504, "only_discounted": true, "sort": "price_asc" }
```

```jsonc
// tool: zoodex_market_browse: search inside one store (3+ characters)
{ "vendor_slug": "DOMIS", "query": "ماست" }
```

### 9. Groceries: cheapest per litre, then add to the cart (skill: zoodex-grocery-shopping)

```jsonc
// tool: zoodex_search
{ "query": "شیر کم چرب", "kind": "supermarket", "scope": "products", "limit": 100 }
```

```bash
node skills/zoodex-grocery-shopping/scripts/grocery.mjs compare --item "شیر کم چرب" --sort unit_price --limit 5 ~/.zoodex/work/grocery.jsonl
```

Output (trimmed):

```json
{
  "skipped_closed_stores": 1,
  "results": [
    { "title": "شير کم چرب مدت دار پگاه 1 ليتري", "variety_id": 1234567, "store": { "slug": "karizmarket", "title": "کاریز مارکت", "min_order_toman": 70000 }, "final_price_toman": 120000, "size": "1 ليتري", "price_per_unit": { "toman": 120000, "per": "litre" }, "in_stock": 2 }
  ]
}
```

```jsonc
// tool: zoodex_cart_set_item: keep quantity within in_stock
{ "variety_id": 1234567, "quantity": 2 }
```

To browse one store's categories (each has a `menu_id`):

```jsonc
// tool: zoodex_market_categories
{ "vendor_slug": "DOMIS" }
```

```jsonc
// tool: zoodex_market_browse
{ "vendor_slug": "DOMIS", "menu_id": 64424 }
```

### 10. Pre-order (scheduled delivery)

```jsonc
// tool: zoodex_preorder_times
{ "vendor_slug": "ketringmaroof" }
```

```json
{ "pre_order_required": true, "today": [{ "specified_date": "1405/09/07 12:00:00", "time": "12:00", "label": "از 12:00:00 تا 12:30:00" }], "tomorrow": [] }
```

Adding an item from a vendor that only takes pre-orders returns a hint:

```json
{ "message": ["به سبد خرید اضافه شد"], "action_needed": "کترینگ معروف only takes pre-orders right now. Ask the user for a time and call zoodex_cart_set_preorder (next slots: today 12:00, …)" }
```

```jsonc
// tool: zoodex_cart_set_preorder
{ "vendor_slug": "ketringmaroof", "day": "tomorrow", "time": "13:00" }
```

```json
{ "message": ["ثبت شد"], "scheduled_for": "1405/09/08 13:00:00" }
```

```jsonc
// tool: zoodex_cart_set_preorder: back to as soon as possible
{ "vendor_slug": "karizmarket", "asap": true }
```

### 11. Shopping list photo → brands → nearest store (skill: zoodex-shopping-list-photo)

Claude reads the photo itself and builds the list, e.g. `شیر کم چرب ×2، ماست، تخم مرغ، نان تست`. Then,
with every call saved to `~/.zoodex/work/list.jsonl`:

```jsonc
// tools: zoodex_list_addresses, zoodex_market_list_stores { "limit": 20 } (then offset 20, 40… while has_more),
// and zoodex_vendor_details { "vendor_slug": "DOMIS", "level": "full" } for stores whose location isn't known yet
```

```bash
G=skills/zoodex-grocery-shopping/scripts/grocery.mjs
node $G stores ~/.zoodex/work/list.jsonl                   # nearest supermarkets (locations kept for a week)
```

```jsonc
// tool: zoodex_search (one call per item)
{ "query": "ماست", "kind": "supermarket", "scope": "products", "limit": 100 }
```

```bash
node $G options --item "ماست" --exclude "چیپس,پفک,موسیر,چاشنی" --max 6 ~/.zoodex/work/list.jsonl
```

Output (trimmed):

```json
{
  "brands": ["کاله", "هامون", "هراز", "دامداران"],
  "options": [
    { "option_id": "m:768707", "title": "ماست 900 پرچرب هامون", "brand": "هامون", "size": "900 گرم", "price_toman": { "min": 170000, "max": 177000 }, "stores_in_stock": 3, "nearest_store": { "title": "هایپر مارکت دومیس", "distance_km": 0.73, "price_toman": 170000 } }
  ]
}
```

After the user picks (e.g. "1a 2c 3b 4a"):

```bash
node $G plan --items '[{"option_id":"m:768707","quantity":1},{"option_id":"m:147040","quantity":2}]' --max-stores 1 ~/.zoodex/work/list.jsonl
```

If nearer stores haven't been checked for an item yet, the plan says `"status": "need_more_data"` with
`to_check` entries; the assistant calls `zoodex_market_browse` with each `vendor_slug` + `query`, saves
them and runs `plan` again:

```json
{ "status": "ok", "summary": "Everything is at هایپر مارکت دومیس (0.73 km), the nearest store that has all 2 items.", "total_toman": 410000, "plan": [{ "store": { "title": "هایپر مارکت دومیس", "distance_km": 0.73, "min_order_toman": 150000 }, "meets_minimum_order": true, "items": ["…"] }], "cart_lines": [{ "variety_id": 4101, "quantity": 1 }, { "variety_id": 4102, "quantity": 2 }] }
```

After the user approves the plan, each `cart_lines` entry goes to `zoodex_cart_set_item`. If no single
store has everything, `not_found` says where each missing item is. You can then choose another brand,
allow `--max-stores 2`, or skip the item.

### 12. Search filters

Get the filters and sorts the API accepts:

```jsonc
// tool: zoodex_search_options
{}
```

Then pass them through:

```jsonc
// tool: zoodex_search: vendors with Golden Off and pickup, top rated first
{
  "query": "کباب",
  "scope": "vendors",
  "filters": [{ "type": "golden", "value": 1 }, { "type": "in_person_delivery", "value": 1 }],
  "sorts": [{ "type": "rate", "order": "desc" }]
}
```

---

## نمونه درخواست‌ها

<div dir="rtl">

### شروع

- آدرس `https://api.zoodex.ir/mcp` رو به برنامه‌ات اضافه کن. یک بار zoodex.ir باز میشه، **اجازه** رو می‌زنی و تمام.
- «زودکس تو چه شهرهایی هست؟»
- «میدان آزادی کرمان تو محدوده‌ی ارسال هست؟»
- «میدان آزادی رو به اسم «محل کار» به آدرس‌هام اضافه کن.»
- «آدرس خونه‌ام رو برای ارسال انتخاب کن.»

### پیدا کردن غذا

- «پیتزا نزدیک من پیدا کن.»
- «بهترین برگری‌ها از نظر امتیاز کدومان؟»
- «منوی کافه وافل رو نشونم بده، فقط آیتم‌های تخفیف‌دار.»
- «رستوران‌های کبابی که گلدن آف دارن رو پیدا کن.»
- «از سوپرمارکت نزدیکم شیر و نون پیدا کن.»
- «نظرات مشتری‌های این رستوران چیه؟»

### بهترین تخفیف‌ها

- «بهترین تخفیف‌های غذا الان چیه؟»
- «فود پارتی امروز چی داره و تا کِی؟»
- «ارزون‌ترین پیتزای تخفیف‌دار زیر ۳۰۰ هزار تومن.»
- «کد تخفیف یا جایزه‌ای دارم؟»
- «کد ABC123 روی سبدم چقدر تخفیف میده؟»
- «برای رستورانی که تو سبدمه کوپنی هست؟ بهترینش رو انتخاب کن.»

### سبد خرید

- «دو تا وافل پسته‌ای بذار تو سبدم.»
- «یه پیتزای بزرگ با پنیر اضافه، توضیح: زیتون نذارید.»
- «سبدم چی داره و جمعش چقدره؟»
- «املت رو از سبدم حذف کن.»
- «سبدم رو خالی کن.»
- «همون سفارش جمعه‌ی گذشته رو دوباره بده.»
- «هزینه‌ی ارسال به آدرس خونه چقدره؟»

### پرداخت و ثبت سفارش

- «برای این سبد چه روش‌های پرداختی دارم؟»
- «با پرداخت آنلاین به آدرس خونه ثبتش کن، اول از اعتبار کیف پولم کم کن.» *(Claude اول پیش‌نمایش رو نشون میده و منتظر تأیید تو می‌مونه.)*
- «از اعتبار سازمانیم پرداخت کن.»
- «خودم حضوری تحویل می‌گیرم، تخفیف تحویل حضوری داره؟»
- «پرداخت سفارش آخرم موفق بود؟»

### سوپرمارکت

- «کدوم سوپرمارکت‌ها به من سرویس میدن؟»
- «شیر کم چرب لیتری کجا ارزون‌تره؟»
- «دو لیتر شیر، یه شونه تخم مرغ و نون تست از ارزون‌ترین فروشگاهی که همه رو داره بخر.»
- «لبنیات تخفیف‌دار کل شهر رو از ارزون به گرون نشون بده.»

### عکس لیست خرید

- *(عکس لیستت رو بفرست)* «این لیست رو بخر.»
- *(عکس)* «برای هر قلم برندها رو نشونم بده، بعد از نزدیک‌ترین فروشگاه سفارش بده.»
- «لیستم: دو تا شیر کم چرب، ماست، پنیر لیقوان، یه شونه تخم مرغ، نون تست. بذار برند رو خودم انتخاب کنم.»
- «هر برندی که نزدیک‌ترین فروشگاه موجود داره بردار، فقط شیر کاله نباشه.»

### پیش‌سفارش

- «اینو برای فردا ساعت ۱۳ سفارش بده.»
- «این رستوران امشب چه ساعت‌هایی برای ارسال داره؟»
- «خرید سوپرمارکتم رو فردا ساعت ۱۰ صبح بفرست.»
- «نه، در سریع‌ترین زمان بفرست.»

### کیف پول

- «موجودی کیف پول زودکسم چقدره؟»
- «۲۰۰ هزار تومن کیف پولم رو شارژ کن.» *(لینک صفحه‌ی کیف پول زودکس بهت داده میشه.)*
- «۱۰ تا تراکنش آخر کیف پولم رو نشون بده.»

### سفارش‌ها

- «سفارشم کجاست؟»
- «۵ تا سفارش آخرم رو نشون بده.»
- «سفارشم دیر کرده، چه گزینه‌های پشتیبانی دارم؟»
- «به رستوران سفارش آخرم ۵ ستاره و به پیک ۴ ستاره بده.»

### سلیقه و پیشنهاد (مهارت‌ها)

- «امشب چی بخورم؟ یه چیزی شبیه همونایی که همیشه سفارش میدم.»
- «برگرهای نزدیکم رو رتبه‌بندی کن.»
- «بادمجون نمی‌خورم و به گردو حساسیت دارم.»
- «از سلیقه‌ی من چی می‌دونی؟»

### یک‌جا

- «گرسنمه، یه صبحانه‌ی خوب و ارزون با تخفیف پیدا کن، سه تای اول رو مقایسه کن تا انتخاب کنم.»
- «ارزون‌ترین برگر تخفیف‌دار نزدیکم رو پیدا کن، یکی بذار تو سبد، بهترین کوپن رو اعمال کن و پیش‌نمایش پرداخت رو نشونم بده. هنوز پرداخت نکن.»

</div>
