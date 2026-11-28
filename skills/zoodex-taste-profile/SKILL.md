---
name: zoodex-taste-profile
description: >
  Learn, show and edit a Zoodex user's food taste profile, which personalizes food scores. It learns
  dishes, vendors, vendor types and typical spend from the user's own order history, and stores
  likes, dislikes, allergies, vendors to avoid and a budget. It is saved per account next to the Zoodex
  session. Use when a new user starts using Zoodex scoring or recommendations, or when the user says what
  they like or dislike ("I hate eggplant", "من قارچ دوست دارم", "no spicy food", "my budget is 300k"),
  asks what Zoodex knows about their taste, wants to reset it, or wants scoring weights changed.
  Requires the zoodex MCP server (tools named zoodex_*).
---

# Zoodex taste profile

Every account has its own profile:
- `~/.zoodex-mcp/taste/<account-id>.json` for a logged-in account (the id is a hash of the mobile number).
- `~/.zoodex-mcp/taste/guest.json` for preferences given while logged out. These carry over to the
  account the first time it is built.

The profile is stored next to the session, so it survives restarts, never mixes accounts, and is kept
after logout.

## New user (first use)

1. Call `zoodex_session`.
2. **Logged in:** call `zoodex_taste_profile` with `action: "rebuild"`. This learns from the user's past
   orders:
   - Cancelled orders are skipped, and so are grocery stores (butcher, supermarket, fruit…), which say
     little about meal taste.
   - Recent orders count more: half weight after 120 days.

   Show a short summary: top dishes, favorite vendors, usual vendor types and typical item price. Ask
   the user to confirm it looks right.
3. **Not logged in:** explain that taste can be learned from their order history after login
   (`zoodex_login_start` → `zoodex_login_verify`). Meanwhile, collect preferences as a guest.
4. Ask **one short question** covering:
   - Foods or ingredients they love.
   - Foods or ingredients they never want (dislikes and allergies).
   - A per-item budget, if they have one.

   Save the answers with `action: "set_preferences"` (`likes`, `dislikes`, `budget_toman`, `notes` for
   diet or allergies). Store words in Persian where possible ("قارچ", "بادمجان", "تند"), because dish
   names on Zoodex are Persian. Skip anything the user doesn't want to answer.

After this, `zoodex_score_foods` refreshes the learned part automatically every 14 days. You don't
need to rebuild it before every scoring.

## Editing

- **"I don't like X" / "I'm allergic to X":** add X to `dislikes`. Items with X are excluded from
  rankings. `set_preferences` replaces the whole list, so `view` first and send the merged list.
- **"I love X":** add X to `likes`.
- **"Never show me vendor V":** add its slug to `avoid_vendors`.
- **"Price matters more to me" / "rating is all I care about":** set `weights`, e.g.
  `{ "value": 0.3, "quality": 0.3, "taste": 0.25, "popularity": 0.15 }`. Weights are normalized to sum to 1.
- **"Forget my taste":** `action: "reset"`. This clears this account's profile only.
- **"What do you know about my taste?":** `action: "view"`.

## Privacy

The profile is stored only on this machine, readable only by the user (file mode 0600). It contains
dish and vendor names, never addresses or payment data. Don't copy it anywhere else.
