# Fair food scoring

[English](#how-it-works) · [فارسی](#فرمول-امتیازدهی)

The `zoodex-food-scoring` skill gives each dish a **0–100 score** you can audit. Each result comes with
its component values, any penalties, and plain-language reasons. The Zoodex MCP server only returns
data; the score is computed on your machine by
[`skills/zoodex-food-scoring/scripts/score.mjs`](../skills/zoodex-food-scoring/scripts/score.mjs)
(dependency-free Node, pure functions), covered by [`skills/scripts.test.mjs`](../skills/scripts.test.mjs).
The assistant saves the tool results it collected (search, menu or deal sections, vendor details and
reviews) and runs the script on them.

## How it works

```
score = 100 × (wq·Quality + wp·Popularity + wt·Taste + wv·Value) − penalties
```

Default weights: **Quality 0.35, Popularity 0.20, Taste 0.30, Value 0.15**. Each user can change
them; they are always normalized to sum to 1.

### Signals available from the Zoodex tools

| Signal | Available? | Used as |
|---|---|---|
| Vendor rating + star distribution + number of ratings | yes (`zoodex_vendor_details`, `zoodex_vendor_reviews`) | Quality |
| Number of customer reviews per vendor | yes (`zoodex_vendor_details`) | Popularity (vendor part) |
| Best-seller tag per dish (پرفروش, from the vendor menu) | yes (`zoodex_vendor_menu`) | Popularity (dish part) |
| Dish rating | field exists, almost always 0 | Quality (25% blend when present) |
| Orders per dish or vendor | **not exposed** | Replaced by review count plus the best-seller tag, the closest public measures of how many people ordered. |
| Restaurant courier out of range / temporarily closed | yes (`zoodex_vendor_details`: `delivery.in_range`, `close_store_reason`) | Penalty or filter |
| The user's own past orders (dishes, vendors, prices, dates) | yes (`zoodex_orders`, `zoodex_order_details`) | Taste |
| Favorites (`zoodex_favorites`); liked or disliked ingredients, allergies, budget (the local profile) | yes | Taste and penalties |
| Price, discount, stock, open status | yes | Value and penalties |

### 1. Quality (Bayesian rating)

```
R   = mean recomputed from the star distribution (the displayed rate can be rounded)
n   = number of ratings
Q*  = (n·R + m·C) / (n + m)        with prior C = 3.8★, m = 20
Q   = (Q* − 1) / 4                 (0–1)
```

Few votes stay close to average; many votes count fully. For example:
- A vendor shown as **5★** whose 3 ratings are 67% 5★ and 33% 1★ has a real mean of **3.68**. Its fair rating is **3.78★**.
- A vendor at **4.8★ from 92 ratings** has a fair rating of **4.64★**.

The second ranks higher, as it should.

### 2. Popularity (reviews + best-seller tag)

```
vendor = log(1 + reviews) / log(1 + 1000),  capped at 1
P      = 0.6·vendor + 0.4·best_seller        (best_seller = 1 if the menu tags the dish پرفروش)
```

- **Vendor part:** 10 reviews gives 0.33, 100 gives 0.67, and 1000 or more gives 1. Every vendor is
  measured with the same number, and the log scale means a huge chain can't push everything else down.
- **Dish part:** the vendor's own best-seller tag. A small vendor's best seller can outrank a big
  chain's average dish.
- **Unknown tag:** when the menu can't be checked, only the vendor part is used.

### 3. Taste (personal, from the user's own data)

```
T = 0.45·dish + 0.20·vendor + 0.15·vendor_type + 0.20·likes + 0.15·favorite      (clipped to 0–1)
```

- **dish**: the best name similarity between the candidate and dishes the user ordered. Names are
  Persian-normalized (ی/ک, diacritics, ZWNJ and emoji). Similarity combines token Jaccard,
  shared-word overlap, full-name containment and the first word, which is usually the dish type.
  It is weighted by how often and how recently the dish was ordered.
- **vendor / vendor_type**: this vendor's or type's share of the user's orders.
- **Recency**: each order's weight halves every **120 days**.
- **Excluded from learning**: cancelled orders, and grocery stores (butcher, supermarket, fruit, nuts,
  pet shop…), because those say little about meal taste and are sold by weight.
- **Cold start**: with no history and no stated preferences, Taste is neutral and **its weight is
  moved to the other components**. A new user isn't scored on a meaningless value.

### 4. Value (price fairness first, then discount)

```
D = min(discount%, 60) / 60
F = clamp(0.5 + 0.5·(median − price) / median)    median of comparable candidates
V = 0.35·D + 0.65·F
```

The real final price matters more than the advertised discount. An item at twice the typical price
with "70% off" scores lower than a fairly priced item with 20% off. This case is covered by a test.

### Penalties and filters

| Rule | Effect |
|---|---|
| Contains a disliked ingredient or an allergy | −40, and excluded by default |
| Vendor on the user's avoid list | −40, and excluded by default |
| Over the user's budget | −15 |
| Vendor not open now (pre-order only) | −5 (or excluded with `--only-open`) |
| User needs delivery (`--need-delivery`), the restaurant uses its own courier, and that courier's range doesn't reach the user | −15 |
| Vendor temporarily closed (`close_store_reason`) | excluded, since it can't take orders |
| Grocery store in a meal ranking | excluded |
| More than 2 results from one vendor | trimmed (`--max-per-vendor`), so you compare places |
| Sponsored or ad position | ignored, gives no bonus |

### Per-user taste storage

The taste profile is a file **on your machine**, one per Zoodex account, managed by
[`skills/zoodex-taste-profile/scripts/taste.mjs`](../skills/zoodex-taste-profile/scripts/taste.mjs):

```
~/.zoodex/taste/<mobile or user id>.json
```

How it gets built and kept:
- The assistant reads your account id from `zoodex_profile`.
- **First use:** it fetches your order history (`zoodex_orders`, `zoodex_order_details`) and favorites
  (`zoodex_favorites`), and the script learns from them.
- The learned part is **refreshed when it is older than 14 days**. Your stated likes, dislikes,
  allergies, budget and weights are kept across refreshes.
- Accounts never mix, and nothing is stored on the server. The folder is mode `0700`, files `0600`.

## فرمول امتیازدهی

<div dir="rtl">

```
امتیاز = ۱۰۰ × (۰٫۳۵·کیفیت + ۰٫۲۰·محبوبیت + ۰٫۳۰·سلیقه + ۰٫۱۵·ارزش) − جریمه‌ها
```

- **کیفیت**: میانگین بیزی امتیاز فروشگاه.
  - فروشگاهی که فقط چند رأی دارد به میانگین (۳٫۸ ستاره) نزدیک می‌ماند. پس ۵ ستاره با ۳ رأی از ۴٫۸ ستاره با ۹۲ رأی جلو نمی‌زند.
  - میانگین واقعی از توزیع ستاره‌ها دوباره حساب می‌شود.
- **محبوبیت**: لگاریتم تعداد نظرات مشتری‌ها.
  - API زودکس تعداد سفارش را نمی‌دهد، پس تعداد نظرات نزدیک‌ترین معیار عمومی به آن است.
  - برای همه‌ی فروشگاه‌ها یکسان حساب می‌شود و مقیاس لگاریتمی نمی‌گذارد فروشگاه‌های بزرگ بقیه را کنار بزنند.
- **سلیقه**: شباهت غذا با سفارش‌های قبلی خودت، فروشگاه‌ها و نوع فروشگاه‌هایی که از آن‌ها سفارش می‌دهی، علاقه‌ها و علاقه‌مندی‌ها.
  - هر سفارش بعد از ۱۲۰ روز نصف اثر را دارد.
  - سفارش‌های لغوشده و خرید از سوپرمارکت، قصابی و میوه‌فروشی حساب نمی‌شوند.
  - برای کاربر جدیدی که هنوز سابقه‌ای ندارد، وزن سلیقه بین بقیه‌ی بخش‌ها پخش می‌شود.
- **ارزش**: ۶۵٪ از قیمت واقعی در مقایسه با میانه‌ی غذاهای مشابه، و ۳۵٪ از درصد تخفیف (حداکثر تا ۶۰٪).
  - پس «۷۰٪ تخفیف» روی قیمتی که بالا برده شده برنده نمی‌شود.
- **جریمه‌ها**:
  - ماده‌ی غذایی که دوست نداری یا به آن حساسیت داری، یا فروشگاهی که نمی‌خواهی: حذف می‌شود.
  - بالاتر از بودجه: ۱۵− امتیاز
  - فروشگاه بسته (فقط پیش‌سفارش): ۵− امتیاز
  - از هر فروشگاه حداکثر ۲ نتیجه نشان داده می‌شود.
  - تبلیغ و جایگاه اسپانسری هیچ امتیازی نمی‌دهد.

**ذخیره‌ی سلیقه** روی کامپیوتر خودت و برای هر حساب جداگانه انجام می‌شود (`~/.zoodex/taste/`)، نه روی سرور:
- بار اول از سفارش‌های قبلی و علاقه‌مندی‌هایت ساخته می‌شود.
- اگر بیشتر از ۱۴ روز از ساختش گذشته باشد، دوباره ساخته می‌شود و علاقه‌ها، حساسیت‌ها و بودجه‌ای که گفته‌ای می‌ماند.
- محاسبه‌ی امتیاز با اسکریپت `skills/zoodex-food-scoring/scripts/score.mjs` روی کامپیوتر خودت انجام می‌شود.

</div>
