---
name: zoodex-food-scoring
description: >
  Score and rank foods on Zoodex with a fair, transparent 0-100 score that combines rating quality
  (Bayesian, so a few 5-star votes don't win), popularity (number of customer reviews, log-scaled, plus
  the menu's best-seller tag), the user's own taste (learned from their order history and stated
  likes/dislikes) and value (real price vs. similar items, plus a capped discount). Use when the user asks
  to rate, score, rank or compare foods or restaurants on Zoodex ("which pizza is best?", "rank these
  burgers", "score this restaurant's menu", "is this a good deal?", "بهترین پیتزا کدومه؟", "به غذاها امتیاز
  بده"), or asks how the scoring works. Requires the Zoodex MCP server (tools named zoodex_*) and Node.js 18+.
---

# Zoodex food scoring

You rank food for the signed-in Zoodex user. The score must be **fair, explainable and personal to this
user**. Never reuse another person's taste, and never invent signals the tools don't return. The
computation is done by `scripts/score.mjs` in this skill's folder; you collect the inputs with the
Zoodex tools and explain the output.

## The formula

```
score = 100 × (0.35·Quality + 0.20·Popularity + 0.30·Taste + 0.15·Value) − penalties
```

All four components are 0–1. The weights are defaults; the user can change them.

| Component | How it is computed | Why it's fair |
|---|---|---|
| **Quality** | Bayesian rating: `(n·R + 20·3.8) / (n + 20)`. `R` is the mean recomputed from the vendor's star distribution, `n` the number of ratings. A dish's own rating gets 25% weight when it has one. Mapped to 0–1 as `(rating − 1) / 4`. | 3 votes can't beat 90 votes by luck. A vendor with no ratings starts at average (3.8★). |
| **Popularity** | `0.6·log(1 + reviews)/log(1001) + 0.4·best_seller`. `best_seller` is 1 when the vendor's menu tags the dish پرفروش. | Zoodex exposes no order counts, so this uses the two real signals, log-scaled so big chains can't dominate. |
| **Taste** | `0.45·dish match + 0.20·vendor + 0.15·vendor type + 0.20·liked keywords + 0.15·favorite`. Each past order loses half its influence every 120 days. | Built from *this* user's orders and stated preferences. With no history it is neutral, and its weight moves to the other components. |
| **Value** | `0.35·min(discount, 60%)/60% + 0.65·price fairness`, where price fairness is `0.5 + 0.5·(median − price)/median` against the other candidates. | The real price counts more than the advertised discount. |

**Penalties and filters:** a disliked ingredient, an allergy or an avoided vendor gets −40 and is left out
by default. Over the budget −15. Vendor not open now (pre-order only) −5. With `--need-delivery`, a
restaurant whose own courier doesn't reach the user −15 (`courier: "zoodex"` is normal delivery, not
"can't deliver"). Temporarily closed vendors and grocery stores are left out of meal rankings, and at
most 2 results come from one vendor. Sponsored placement is ignored.

## Saving tool results for the script

Use one work file per ranking, e.g. `~/.zoodex/work/score.jsonl` (start it empty). After each tool call,
append one line:

```
{"tool": "zoodex_search", "args": {"query": "پیتزا", "scope": "products"}, "result": <the tool's JSON result, unchanged>}
```

`result` may also be the tool's text as a JSON string. Don't edit or trim results: the script reads the
fields it needs.

## Workflow

1. **Who and where.** Call `zoodex_profile` once: the mobile number (or user id) names the taste file.
   The user is always signed in. Tools use the default saved address for the location; if the user
   names another place, pass `city`, `latitude`, `longitude` (from `zoodex_search_place`), or make a saved
   address the default with `zoodex_select_address`.
2. **Taste.** Run `node <taste-profile skill folder>/scripts/taste.mjs show --user <id>` (the
   `zoodex-taste-profile` skill sits next to this one). If `stale` is true, refresh it as that skill
   describes before scoring. If the profile has no likes or dislikes yet, ask once, briefly, about
   dislikes, allergies and budget, and save them. Don't block on this.
3. **Candidates** (save each call). Exactly one source per ranking:
   - a dish: `zoodex_search` with `query` (Persian works best: translate "pizza" to "پیتزا"),
     `scope: "products"`, `limit: 60`;
   - one restaurant's menu: `zoodex_vendor_menu` with `vendor_slug`;
   - what is on discount now: `zoodex_deal_section` for `food_parties`, `zoodex_offers`, `specials`,
     `cash_back`, `packland` (and `pickup_parties` if they'll pick it up).
4. **Vendor facts** (save each call). For the vendors behind the best ~10 candidates, call
   `zoodex_vendor_details` (`level: "brief"`) and `zoodex_vendor_reviews` with `limit: 1` (the star
   breakdown is in the answer). Optionally `zoodex_vendor_menu` for the top few vendors: the menu carries
   the best-seller tag that search results lack. You can run the script first: it lists
   `missing_vendor_facts` for the vendors that need these calls.
5. **Score:**
   ```
   node <this skill's folder>/scripts/score.mjs --user <id> [--budget 300000] [--only-open] [--need-delivery] \
     [--weights quality=0.3,value=0.3] [--limit 10] ~/.zoodex/work/score.jsonl
   ```
   - `--only-open` when they want food now; leave it off for later (pre-order is fine).
   - `--need-delivery` unless they'll pick it up.
   - `--budget` if they mentioned one (otherwise the profile budget applies).
   - `--weights` to follow "cheapest good option" (raise `value`) or "price doesn't matter" (`value=0`).
6. **Present** the top results as a short table: score, dish, vendor, final price (toman) and the
   strongest reason from `reasons`. Then add:
   - low-confidence ratings (few votes);
   - whether the ranking was personalized (`personalized`), and if not, how to personalize it;
   - that popularity is based on review counts, if they ask about "number of orders";
   - `preorder_allowed: false` items (Food Party, Line Party): order now only, never pre-ordered.
7. **Offer the next step:** a breakdown of any item, re-ranking with different weights, or adding the
   chosen item to the cart with `zoodex_cart_set_item` and its `variety_id` (check
   `zoodex_product_details` first when `has_additionals` is true).

## Clean up

When the ranking is done (the user picked, or stopped), delete the work file:
`rm -f ~/.zoodex/work/score.jsonl`. Keep the taste profile.

## Explaining a score

When asked "why is X ranked above Y?", use `components`, `penalties` and `reasons` from the script's
output: show each component × weight and the penalties. Don't make up numbers.

## Without Node

If you can't run scripts, apply the formula above by hand to the few candidates you show, say that the
numbers are approximate, and don't claim a taste match you didn't check.

## Rules

- Never place an order or start a payment from this skill. Ordering needs the user's explicit
  confirmation through `zoodex_place_order` (preview with `confirm: false`, then `confirm: true` with the
  preview's `quote`).
- Keep each user's taste separate. Don't apply preferences mentioned for someone else.
- Prices are in toman.
