<div dir="rtl">

# zoodex-mcp

[English](README.md) · **فارسی** · [مهارت‌ها](#مهارتها) · [نمونه‌ها](docs/EXAMPLES.md#نمونه-درخواستها) · [امتیازدهی](docs/SCORING.md#فرمول-امتیازدهی)

از دستیار هوش مصنوعی‌ات از **[زودکس](https://zoodex.ir)** غذا و خرید سوپرمارکت سفارش بده.

- **سرور**، سرور MCP خود زودکس در `https://api.zoodex.ir/mcp` است و درخواست‌ها رو انجام میده:
  جستجو، منو، تخفیف‌ها، سبد خرید، پرداخت، کیف پول، آدرس‌ها و سفارش‌ها.
- **این مخزن** بسته‌ی مهارت‌هاست: یک پلاگین Claude Code و Codex که مهارت‌هاش روی کامپیوتر خودت اجرا
  میشن. کارهایی که حافظه یا فکر لازم دارن با این مهارت‌هاست: پیشنهاد غذا، پروفایل سلیقه، امتیاز منصفانه‌ی
  غذا، رتبه‌بندی بهترین تخفیف‌ها، مقایسه‌ی قیمت هر کیلو، و سفارش لیست خرید از نزدیک‌ترین فروشگاهی که همه‌اش رو داره.

> «امشب چی بخورم؟ یه چیزی شبیه همونایی که همیشه سفارش میدم، زیر ۳۰۰ هزار تومن، با پیک.»

## ۱. سرور رو اضافه کن

| برنامه | روش اضافه کردن `https://api.zoodex.ir/mcp` |
| --- | --- |
| Claude (claude.ai / Desktop) | Settings ← Connectors ← **Add custom connector** ← آدرس رو بچسبون ← Connect |
| ChatGPT | Settings ← Apps & Connectors ← Advanced settings ← **Developer mode** ← Create ← آدرس رو بچسبون، Authentication: **OAuth** |
| Claude Code | پلاگین پایین رو نصب کن (سرور رو هم اضافه می‌کنه)، یا `claude mcp add --transport http zoodex https://api.zoodex.ir/mcp`. بعد `/mcp` ← zoodex ← *Authenticate* |
| Codex | پلاگین پایین رو نصب کن، یا `codex mcp add zoodex --url https://api.zoodex.ir/mcp`. بعد `codex mcp login zoodex` |
| Cursor | Settings ← MCP ← Add new server، یا در `~/.cursor/mcp.json`: `{"mcpServers": {"zoodex": {"url": "https://api.zoodex.ir/mcp"}}}` |
| بقیه | به‌عنوان سرور MCP راه دور (Streamable HTTP) با OAuth اضافه‌اش کن |

**یک بار وارد شو.** برنامه‌ات zoodex.ir رو باز می‌کنه؛ اگه وارد حساب زودکست نیستی وارد شو و **اجازه**
رو بزن. همین. نه کلیدی، نه رمزی، نه تنظیماتی. همیشه وارد می‌مونی، سبد خرید همون سبد حساب زودکست است
(همونی که در سایت و اپ می‌بینی) و سفارش‌ها به آدرس پیش‌فرضت ارسال میشن، مگه اینکه جای دیگه‌ای بگی.

## ۲. مهارت‌ها رو نصب کن

**Claude Code**

</div>

```
/plugin marketplace add MrMohebi/zoodex-mcp
/plugin install zoodex@zoodex-mcp
```

<div dir="rtl">

**Codex** (CLI، افزونه‌ی IDE و اپ)

</div>

```
codex plugin marketplace add MrMohebi/zoodex-mcp
codex plugin add zoodex@zoodex-mcp
```

<div dir="rtl">

پلاگین، سرور و شش مهارت رو اضافه می‌کنه. اسکریپت‌های مهارت‌ها **Node.js نسخه‌ی ۱۸ یا بالاتر** لازم دارن
و هیچ پکیجی نمی‌خوان.

**ChatGPT، Claude (claude.ai / Desktop)، Cursor و بقیه‌ی برنامه‌هایی که مهارت پلاگین ندارن، ابزارها رو
دارن ولی مهارت‌ها رو نه.** هر کاری که سرور انجام میده اونجا هم کار می‌کنه (جستجو، تخفیف‌ها، سبد، پرداخت،
سفارش‌ها…)، ولی پیشنهاد غذا، یادگیری سلیقه، امتیاز غذا، رتبه‌بندی یکجای تخفیف‌ها، مقایسه‌ی قیمت هر کیلو
و برنامه‌ی خرید از نزدیک‌ترین فروشگاه از مهارت‌ها میاد.

## مهارت‌ها

| مهارت | کارش | اسکریپت |
| --- | --- | --- |
| `zoodex-what-to-eat` | «چی بخورم؟»: هوس، بودجه و زمان رو می‌فهمه، گزینه‌ها رو رتبه‌بندی می‌کنه، سه پیشنهاد اول رو با دلیل میگه و بعد سبد و پیش‌نمایش پرداخت رو می‌سازه | از دو مهارت پایین استفاده می‌کنه |
| `zoodex-food-scoring` | امتیاز منصفانه‌ی ۰ تا ۱۰۰: امتیاز بیزی، محبوبیت از تعداد نظرات و برچسب پرفروش، سلیقه‌ی خودت، ارزش واقعی. [توضیح فرمول](docs/SCORING.md#فرمول-امتیازدهی) | `scripts/score.mjs` |
| `zoodex-taste-profile` | سلیقه‌ات رو از سفارش‌ها و علاقه‌مندی‌های خودت یاد می‌گیره؛ علاقه‌ها، چیزهایی که نمی‌خوای، حساسیت‌ها، فروشگاه‌هایی که نمی‌خوای و بودجه رو نگه می‌داره | `scripts/taste.mjs` |
| `zoodex-best-deals` | فود پارتی، آیتم‌های تخفیف‌دار، پیشنهادهای ویژه، کش‌بک، پک‌لند و گلدن آف (به‌علاوه‌ی جستجوی تخفیف‌دار یک غذا) رو جمع می‌کنه و بر اساس درصد تخفیف، مبلغ صرفه‌جویی یا قیمت نهایی رتبه‌بندی می‌کنه | `scripts/deals.mjs` |
| `zoodex-grocery-shopping` | ارزون‌ترین فروشگاه برای هر قلم بر اساس قیمت هر کیلو یا لیتر، دسته‌بندی‌های فروشگاه، موجودی و حداقل سفارش | `scripts/grocery.mjs compare` |
| `zoodex-shopping-list-photo` | عکس لیست خریدت رو می‌خونه، برندها و اندازه‌های هر قلم رو نشون میده و از نزدیک‌ترین سوپرمارکتی که همه‌اش رو داره سفارش میده | `grocery.mjs stores / options / plan` |

مهارت‌ها این‌طوری کار می‌کنن: دستیار ابزارهای زودکس رو صدا می‌زنه، نتیجه‌ها رو در یک فایل کاری ذخیره
می‌کنه، اسکریپت مهارت رو روی اون اجرا می‌کنه و خروجی رو توضیح میده. داده‌هات روی کامپیوتر خودت می‌مونه:

</div>

```
~/.zoodex/taste/<mobile>.json   پروفایل سلیقه (دسترسی 0600)
~/.zoodex/grocery/              موقعیت سوپرمارکت‌ها (تا یک هفته) و برنامه‌ی خرید فعلی؛ آدرس تو اینجا ذخیره نمیشه
~/.zoodex/work/                 نتیجه‌ی ابزارها برای اسکریپت‌ها؛ آخر کار پاک میشه
```

<div dir="rtl">

## ابزارها

سرور ۵۲ ابزار داره. قیمت‌ها **به تومان** هستن.

- **جستجو و فروشگاه‌ها:** `zoodex_search`، `zoodex_search_options`، `zoodex_list_vendors`، `zoodex_vendor_types`، `zoodex_vendor_details`، `zoodex_vendor_menu`، `zoodex_vendor_reviews`، `zoodex_product_details`، `zoodex_preorder_times`، `zoodex_favorites`، `zoodex_toggle_favorite`
- **تخفیف‌ها:** `zoodex_home_sections`، `zoodex_deal_section`، `zoodex_golden_off_vendors`، `zoodex_my_discount_codes`، `zoodex_check_offer_code`، `zoodex_vendor_coupons`، `zoodex_select_coupon`
- **سوپرمارکت:** `zoodex_market_list_stores`، `zoodex_market_categories`، `zoodex_market_browse`
- **سبد خرید:** `zoodex_cart_view`، `zoodex_cart_set_item`، `zoodex_cart_remove_item`، `zoodex_cart_remove_vendor`، `zoodex_cart_clear`، `zoodex_cart_set_preorder`، `zoodex_cart_vendor_note`، `zoodex_cart_shipping`، `zoodex_reorder`، `zoodex_plus`
- **پرداخت:** `zoodex_checkout_options`، `zoodex_place_order`، `zoodex_payment_status`
- **کیف پول:** `zoodex_wallet`، `zoodex_wallet_history`، `zoodex_increase_credit`، `zoodex_credit_providers`، `zoodex_credit_payment_status`
- **سفارش‌ها:** `zoodex_orders`، `zoodex_order_details`، `zoodex_order_support`، `zoodex_rate_order`
- **مکان و آدرس:** `zoodex_profile`، `zoodex_list_cities`، `zoodex_search_place`، `zoodex_check_location`، `zoodex_list_addresses`، `zoodex_select_address`، `zoodex_add_address`، `zoodex_update_address`، `zoodex_delete_address`

ابزارهایی که مکان لازم دارن `city`، `latitude` و `longitude` اختیاری می‌گیرن؛ بدون اون‌ها از آدرس
پیش‌فرضت استفاده می‌کنن (`zoodex_select_address` عوضش می‌کنه).

## امنیت

- **هر سفارش تأیید می‌خواد.** `zoodex_place_order` اول پیش‌نمایش رو نشون میده و فقط وقتی دوباره با
  `confirm=true` و `quote` همون پیش‌نمایش صدا زده بشه، بعد از اینکه خودت «بله» گفتی، سفارش رو ثبت می‌کنه. اگه
  از پیش‌نمایش به بعد چیزی عوض شده باشه، چیزی ثبت نمیشه و دوباره ازت پرسیده میشه. مهارت‌ها هیچ‌وقت این مرحله رو رد نمی‌کنن.
- **از داخل چت فقط پرداخت آنلاین ثبت میشه.** نقدی، اقساطی و کیف پول‌های همکار همیشه در صفحه‌ی پرداخت زودکس تموم میشن.
- **اول از کیف پول زودکس برداشت میشه.** اگه کافی باشه سفارش همون موقع ثبت میشه؛ وگرنه صفحه‌ی پرداخت
  زودکس (با همون سبد) بهت داده میشه تا اونجا پرداخت کنی، چون درگاه‌های بانکی فقط کسی رو قبول می‌کنن که از
  zoodex.ir بیاد. شارژ کیف پول هم در صفحه‌ی کیف پول زودکس انجام میشه.

## توسعه

</div>

```bash
node --test skills/scripts.test.mjs     # تست اسکریپت‌ها
for f in skills/*/scripts/*.mjs; do node --check "$f"; done
claude plugin validate .
```

<div dir="rtl">

راهنمای هر اسکریپت بالای فایلش نوشته شده و فراخوانی‌های ذخیره‌شده (هر خط یک
`{"tool", "args", "result"}`) رو از فایل یا stdin می‌خونه.

## مجوز

[MIT](LICENSE)

</div>
