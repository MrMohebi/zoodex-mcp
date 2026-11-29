---
name: zoodex-food-scoring
description: >
  Score and rank foods on Zoodex with a fair, transparent 0-100 score that combines rating quality
  (Bayesian, so a few 5-star votes don't win), popularity (number of customer reviews, log-scaled),
  the user's own taste (learned from their order history and stated likes/dislikes) and value
  (real price vs. similar items, plus a capped discount). Use when the user asks to rate, score, rank or
  compare foods or restaurants on Zoodex ("which pizza is best?", "rank these burgers", "score this
  restaurant's menu", "is this a good deal?", "بهترین پیتزا کدومه؟", "به غذاها امتیاز بده"), or asks how the
  scoring works. Requires the zoodex MCP server (tools named zoodex_*).
---

# Zoodex food scoring

You rank food for whoever is using Zoodex right now. The score must be **fair, explainable and personal
to this user**. Never reuse another person's taste, and never invent signals the API doesn't provide.

## The formula

```
score = 100 × (0.35·Quality + 0.20·Popularity + 0.30·Taste + 0.15·Value) − penalties
```

All four components are 0–1. The weights are defaults; the user can change them.

| Component | How it is computed | Why it's fair |
|---|---|---|
| **Quality** | Bayesian rating: `(n·R + 20·3.8) / (n + 20)`. `R` is the mean recomputed from the vendor's star distribution, `n` is the number of ratings. If the dish has its own rating it gets 25% weight. Mapped to 0–1 as `(rating − 1) / 4`. | A vendor with 3 votes can't beat one with 90 votes just by luck. New vendors start at average (3.8★), not 0 or 5. |
| **Popularity** | `0.6·log(1 + reviews)/log(1001) + 0.4·best_seller`. `best_seller` is 1 when the vendor's menu tags the dish پرفروش. | The API exposes no order counts, so this uses the two real signals: the vendor's review count (the same measure for every vendor, log-scaled so big chains can't dominate) and the per-dish best-seller tag. |
| **Taste** | `0.45·dish match + 0.20·vendor affinity + 0.15·vendor-type affinity + 0.20·liked keywords + 0.15·favorite`. Dish match compares dish names (Persian-normalized) with dishes this user ordered. Each past order loses half its influence every 120 days. | It comes from *this* user's history and stated preferences. With no history it is neutral, and its weight moves to the other components. |
| **Value** | `0.35·min(discount, 60%)/60% + 0.65·price fairness`. Price fairness is `0.5 + 0.5·(median − price)/median` against comparable candidates. | The real price counts more than the advertised discount, so "70% off" an inflated price can't win. |

**Penalties:** a disliked ingredient or an avoided vendor gets −40 (excluded by default). Over the
user's budget gets −15. A vendor that is not open now (pre-order only) gets −5. Grocery stores
(butcher, supermarket, fruit…) and temporarily closed vendors are left out of meal rankings, and at
most 2 results come from one vendor, so the list compares different places. With `need_delivery: true`,
restaurants whose own courier doesn't reach the user get −15. Most vendors are delivered by Zoodex's
courier (`courier: "zoodex"`): that is normal delivery, not "can't deliver".

Sponsored placement and ad position are **ignored**.

## Workflow

1. **Check the session.** Call `zoodex_session`. If no city or location is set, ask the user or use
   `zoodex_set_city` / `zoodex_set_location`.
2. **Make sure the taste is this user's.**
   - Logged in: `zoodex_score_foods` builds or refreshes the profile from the user's own order history
     automatically, on first use and then every 14 days. It is stored per account next to the session.
   - Not logged in: scoring still works without the taste part. Offer to log in (`zoodex_login_start`)
     so taste can be learned, or capture likes and dislikes as a guest. See the `zoodex-taste-profile` skill.
   - If the profile has no explicit likes or dislikes yet, ask once, briefly, for dislikes, allergies and
     budget, and save them with `zoodex_taste_profile` action `set_preferences`. Don't block on this.
3. **Score.** Call `zoodex_score_foods` with exactly one of:
   - `query`: a dish ("پیتزا", "برگر", "کباب"). Persian queries work best, so translate English food words.
   - `vendor_slug`: rank one restaurant's menu.
   - `use_deals: true`: rank what is on discount right now. Food Party and Line Party
     (`campaign_group_*`) items come back with `preorder_allowed: false`: they can only be ordered
     now, never pre-ordered, so leave them out when the user wants food for later.

   Pass `budget_toman` if the user mentioned a budget, `only_open: true` if they want food now,
   `need_delivery: true` if they want it delivered (not pickup), and
   `weights` if they want to emphasize something (e.g. "cheapest good option" → raise `value`;
   "I don't care about price" → set `value` to 0).
4. **Present** the top results as a short table: score, dish, vendor, final price (toman), and one line
   of the strongest reasons from `reasons`. Then add:
   - Low-confidence ratings ("low confidence", few votes).
   - Whether the ranking was personalized (`personalized`), and if not, how to personalize it.
   - That popularity is based on review counts, if the user asks about "number of orders".
5. **Offer the next step:** a breakdown of any item, re-ranking with different weights, or adding the
   chosen item to the cart with `zoodex_cart_set_item` and its `variety_id`.

## Explaining a score

When asked "why is X ranked above Y?", use `components`, `penalties` and `reasons` from the tool
result. Show each component × weight and the penalties. Don't make up numbers.

## Rules

- Never place an order or start a payment from this skill. Ordering needs the user's explicit
  confirmation through `zoodex_place_order` (preview first).
- Keep each user's taste separate. Don't apply preferences mentioned for someone else.
- Prices from the tools are in toman.
