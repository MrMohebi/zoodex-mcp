# Examples

[English](#prompts) · [فارسی](#نمونه-درخواستها)

This page has two parts:
- **Prompts** you can give Claude (or any MCP client), grouped by task.
- **Worked flows** showing the tool calls the assistant makes and trimmed sample responses.

Prices are always in **toman**.

---

## Prompts

### Getting started

- "Which cities does Zoodex cover? Set mine to Kerman."
- "I'm at Azadi Square in Kerman, use that as my location."
- "Log me in with 0912xxxxxxx." *(Claude asks you for the SMS code.)*
- "Am I logged in? When does my token expire?"
- "Use my saved Home address for delivery."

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

- "Find me the best food deals right now."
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

### Wallet

- "What's my Zoodex wallet balance?"
- "Add 200,000 toman to my wallet." *(You get a bank link.)*
- "Show my last 10 wallet transactions."
- "Did my wallet top-up succeed?"

### Orders

- "Where is my order?"
- "Show my last 5 orders."
- "Show the details of order 9604907."
- "My order is late, what support options do I have?"
- "Rate my last order 5 stars for the restaurant and 4 for the courier."

### Full flows in one message

- "I'm hungry, find something good and cheap for breakfast with a discount, compare the top 3 and let me pick."
- "Find the cheapest discounted burger near me, add one to my cart, apply the best coupon and show me the checkout. Don't pay yet."
- "Reorder my last order, check whether everything is still available and show the new total."

---

## Worked flows

### 1. Find the best deals

**User:** "Find me the best food deals right now."

```jsonc
// tool: zoodex_find_best_deals
{ "min_discount_percent": 10, "limit": 10 }
```

Response (trimmed):

```json
{
  "city": "kerman",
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
      "in_stock": 9
    }
  ],
  "total_product_deals_found": 12,
  "discounted_vendors": [
    { "slug": "CityCafe", "title": "کافه شهر", "discount_percent": 20, "rate": 4.8, "source": "zoodex_offers" }
  ],
  "sections": {
    "food_parties": { "title": "فود پارتی", "subtitle": "تا 60٪ تخفیف هیجان انگیز", "active": { "from": "2026-11-28 08:00:00", "to": "2026-11-28 11:00:00" }, "items": 15 }
  }
}
```

To look for one dish, add `query`. Use `sort_by` to rank by `saving` or `final_price`:

```jsonc
// tool: zoodex_find_best_deals
{ "query": "پیتزا", "max_price_toman": 300000, "sort_by": "final_price" }
```

### 2. Log in with an SMS code

```jsonc
// tool: zoodex_login_start
{ "mobile": "09121234567" }
```

```json
{ "mobile": "09121234567", "is_new_user": false, "sms_code_sent": true, "code_length": 4, "code_expires_in_seconds": 120 }
```

```jsonc
// tool: zoodex_login_verify
{ "code": "1234" }
```

```json
{ "logged_in": true, "full_name": "…", "default_address": { "address_id": 123, "title": "Home" }, "token_expires_at": "2026-12-05T07:08:02.915Z" }
```

The tokens are saved and refresh automatically, so you don't need to log in again for later requests.

To use your existing browser login instead, open DevTools on zoodex.ir and copy the `token` entry from localStorage:

```jsonc
// tool: zoodex_set_tokens
{ "access_token": "eyJ0eXAiOiJKV1Qi…", "refresh_token": "def50200…" }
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

This lists the payment types (`online`, `cash`, or wallet keys such as `bnpl_219`), the pickup option and its discount, your wallet balance and your addresses.

```jsonc
// tool: zoodex_place_order: preview, nothing is submitted
{ "payment_type": "online", "delivery": "courier", "use_wallet": true, "offer_code": "ABC123", "confirm": false }
```

After the user confirms:

```jsonc
// tool: zoodex_place_order
{ "payment_type": "online", "delivery": "courier", "use_wallet": true, "offer_code": "ABC123", "confirm": true }
```

```json
{ "placed": true, "order_id": 9700001, "bank_url": "https://…", "next_step": "Give the user bank_url to complete payment…" }
```

```jsonc
// tool: zoodex_payment_status: after paying in the browser
{ "order_id": 9700001 }
```

### 6. Top up the wallet

```jsonc
// tool: zoodex_increase_credit: amount in toman
{ "amount_toman": 200000 }
```

```json
{ "amount_toman": 200000, "bank_url": "https://…", "payment_item_id": 555 }
```

```jsonc
// tool: zoodex_credit_payment_status
{ "payment_item_id": 555 }
```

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
// tool: zoodex_list_vendors
{ "type": "supermarket", "limit": 5 }
```

```jsonc
// tool: zoodex_market_search: list categories (omit query)
{ "vendor_slug": "some-market" }
```

```jsonc
// tool: zoodex_market_search
{ "vendor_slug": "some-market", "query": "شیر" }
```

### 9. Search filters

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

- «زودکس تو چه شهرهایی هست؟ شهرم رو کرمان بذار.»
- «من نزدیک میدان آزادی کرمانم، اینجا رو موقعیتم بذار.»
- «با شماره ۰۹۱۲xxxxxxx وارد حسابم شو.» *(Claude کد پیامکی رو ازت می‌پرسه.)*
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

### کیف پول

- «موجودی کیف پول زودکسم چقدره؟»
- «۲۰۰ هزار تومن کیف پولم رو شارژ کن.» *(لینک درگاه بانک بهت داده میشه.)*
- «۱۰ تا تراکنش آخر کیف پولم رو نشون بده.»

### سفارش‌ها

- «سفارشم کجاست؟»
- «۵ تا سفارش آخرم رو نشون بده.»
- «سفارشم دیر کرده، چه گزینه‌های پشتیبانی دارم؟»
- «به رستوران سفارش آخرم ۵ ستاره و به پیک ۴ ستاره بده.»

### یک‌جا

- «گرسنمه، یه صبحانه‌ی خوب و ارزون با تخفیف پیدا کن، سه تای اول رو مقایسه کن تا انتخاب کنم.»
- «ارزون‌ترین برگر تخفیف‌دار نزدیکم رو پیدا کن، یکی بذار تو سبد، بهترین کوپن رو اعمال کن و پیش‌نمایش پرداخت رو نشونم بده. هنوز پرداخت نکن.»

</div>
