---
name: zoodex-taste-profile
description: >
  Learn, show and edit a Zoodex user's food taste profile, which personalizes food scores and
  recommendations. It learns dishes, vendors, vendor types and typical spend from the user's own order
  history, and stores likes, dislikes, allergies, vendors to avoid and a budget in a file on this machine
  (~/.zoodex/taste/). Use when someone starts using Zoodex scoring or recommendations, or says what they
  like or dislike ("I hate eggplant", "من قارچ دوست دارم", "I'm allergic to nuts", "no spicy food", "my
  budget is 300k"), asks what Zoodex knows about their taste, wants to reset it, or wants scoring weights
  changed. Requires the Zoodex MCP server (tools named zoodex_*) and Node.js 18+.
---

# Zoodex taste profile

The Zoodex server doesn't remember taste: the profile is a JSON file on the user's machine, one per
account, managed by `scripts/taste.mjs` in this skill's folder:

```
~/.zoodex/taste/<mobile or user id>.json      (mode 0600, folder 0700)
```

Get the id once per conversation from `zoodex_profile` (the account's mobile number; the user id if
there is no mobile). Every command takes `--user <id>`.

## Commands

```
node <this skill's folder>/scripts/taste.mjs show  --user <id>
node <this skill's folder>/scripts/taste.mjs learn --user <id> ~/.zoodex/work/taste.jsonl
node <this skill's folder>/scripts/taste.mjs prefs --user <id> --add-dislikes "بادمجان" --budget 300000
node <this skill's folder>/scripts/taste.mjs reset --user <id>
```

`show` prints the summary and `stale: true` when the learned part is missing or older than 14 days.

## Learning from orders (first use, and whenever `stale` is true)

1. Start an empty work file, e.g. `~/.zoodex/work/taste.jsonl`. After each call below, append one line
   `{"tool": "<name>", "args": {…}, "result": <the tool's JSON result, unchanged>}`.
2. `zoodex_orders` with `status: "history"`, paging with `offset` 0, 10, 20… (10 per page) up to about
   50 orders or until `has_more` is false.
3. `zoodex_order_details` for each of those orders (skip cancelled ones). This is optional but gives
   the real dates and items; with only the list, learning still works from what the list shows.
4. `zoodex_favorites` with `kind: "vendors"` and with `kind: "products"`.
5. Run `learn`. It skips cancelled orders and grocery stores (supermarket, butcher, fruit…), which say
   little about meal taste, weighs recent orders more (half weight after 120 days), and keeps the
   explicit preferences. It keeps only dish and vendor names, counts, dates and item prices, and then
   **deletes the work file** it read, because that holds raw order details (addresses, phone numbers).
   If you ever pass `--keep-input`, delete the file yourself when done.
6. Show a short summary: top dishes, favorite vendors, usual vendor types and typical item price. Ask
   the user to confirm it looks right.

Then ask **one short question** (skip anything they don't want to answer): foods or ingredients they
love, foods they never want, allergies, and a per-item budget. Save the answers with `prefs`.

## Editing

`prefs` adds to and removes from lists, so there is no need to resend the whole list. Lists are comma
separated. Store words in Persian where possible ("قارچ", "بادمجان", "تند"), because dish names on
Zoodex are Persian.

| The user says | Command flags |
|---|---|
| "I don't like X" | `--add-dislikes X` (items with X are left out of rankings) |
| "I'm allergic to X" | `--add-allergies X` (left out, like dislikes) and mention it in `--notes` |
| "I love X" / "actually I like X now" | `--add-likes X` / `--remove-dislikes X` |
| "Never show me vendor V" | `--add-avoid-vendors <slug>` (the slug from search or vendor results) |
| "My budget is 300k per item" / "no budget" | `--budget 300000` / `--budget 0` |
| "Price matters more to me" | `--weights value=0.3,quality=0.3,taste=0.25,popularity=0.15` (normalized to sum to 1) |
| "Forget my taste" | `reset` (this account only) |
| "What do you know about my taste?" | `show` |

## Privacy

The profile stays on this machine and is readable only by the user. It holds dish and vendor names,
counts, dates and prices, never addresses, phone numbers or payment data. Order calls are only kept in
the work file until `learn` has read them. Don't copy it anywhere else, and don't use one person's profile for
someone else.
