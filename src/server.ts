import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import type { ZoodexClient } from "./client.js";
import type { Session } from "./session.js";
import { enableAutoRelogin, registerAuthTools } from "./tools/auth.js";
import { registerCartTools } from "./tools/cart.js";
import { registerCheckoutTools } from "./tools/checkout.js";
import { registerDealTools } from "./tools/deals.js";
import { registerDiscoveryTools } from "./tools/discovery.js";
import { registerGroceryTools } from "./tools/grocery.js";
import { registerGuideTools } from "./tools/guide.js";
import type { Ctx } from "./tools/helpers.js";
import { registerLocationTools } from "./tools/location.js";
import { registerMarketTools } from "./tools/market.js";
import { registerOrderTools } from "./tools/orders.js";
import { registerScoringTools } from "./tools/scoring.js";
import { registerWalletTools } from "./tools/wallet.js";

export const VERSION = "0.8.3";

export const INSTRUCTIONS = `Zoodex is an Iranian food & grocery delivery app. These tools talk to the real Zoodex API on the user's behalf.

Before a multi-step task, call zoodex_guide with the matching topic for the full workflow (what_to_eat, shopping_list_photo, grocery_shopping, food_scoring, taste_profile).

Typical flow:
1. Location: zoodex_list_cities / zoodex_set_city, then zoodex_set_location or (logged in) zoodex_select_address.
2. Discover: zoodex_search, zoodex_list_vendors, zoodex_vendor_menu, zoodex_find_best_deals (best discounts), zoodex_deal_section.
   Groceries: zoodex_market_list_stores, zoodex_market_categories, zoodex_market_browse, zoodex_market_compare (cheapest across supermarkets, price per kg/litre).
   Shopping list (e.g. from a photo): zoodex_grocery_item_options per item (brands & sizes) -> user picks -> zoodex_grocery_plan (nearest store with everything; add_to_cart=true after the user agrees).
   Pre-order: zoodex_preorder_times then zoodex_cart_set_preorder (day + time, or asap). Vendors with pre_order_required need a slot before checkout.
   Food Party and Line Party (campaign_group_* product lines) items can't be pre-ordered (preorder_allowed: false): order them now only.
3. Cart: zoodex_cart_set_item (variety_id + absolute quantity), zoodex_cart_view, zoodex_vendor_coupons / zoodex_select_coupon.
4. Login when needed: zoodex_login_password (mobile + password; saves the password in the OS keychain and logs back in automatically, keeping the user logged in), or zoodex_login_start (SMS code) -> zoodex_login_verify. zoodex_set_password sets/resets a password via SMS code. Tokens are refreshed automatically.
5. Checkout: zoodex_checkout_options -> zoodex_place_order confirm=false (preview) -> user confirms. The Zoodex wallet is always used first (only that wallet; BNPL/partner wallets only if the user asks). Wallet covers everything -> confirm=true places it. Otherwise give the user checkout_url (the Zoodex checkout page, same cart) with its on_the_page steps. Never give out bank gateway links: they only work from zoodex.ir.
6. Fair food scoring: zoodex_taste_profile (action='rebuild' learns from order history) then zoodex_score_foods (query / vendor / deals) for a 0-100 score with a breakdown.
7. Wallet: zoodex_wallet, zoodex_increase_credit (returns wallet_url, the Zoodex wallet page). Orders: zoodex_orders, zoodex_order_details, zoodex_reorder, zoodex_rate_order.

Delivery: vendor.courier 'zoodex' (Zoodex's fleet) and 'vendor' (the restaurant's own courier) both deliver. The fee and whether the address is served come from zoodex_cart_shipping (deliverable, delivery_fee_toman) and the checkout preview, never from courier alone.

Rules: prices shown by these tools are in toman. Never place an order or start a payment without explicit user confirmation of items, total and payment method. Search queries work best in Persian.`;

/** Build a fully registered MCP server bound to one Zoodex session (used by both stdio and HTTP modes). */
export function buildServer(session: Session, client: ZoodexClient): McpServer {
  const server = new McpServer({ name: "zoodex-mcp", version: VERSION }, { instructions: INSTRUCTIONS });
  const ctx: Ctx = { server, client, session };

  registerAuthTools(ctx);
  enableAutoRelogin(ctx);
  registerLocationTools(ctx);
  registerDiscoveryTools(ctx);
  registerDealTools(ctx);
  registerCartTools(ctx);
  registerCheckoutTools(ctx);
  registerOrderTools(ctx);
  registerWalletTools(ctx);
  registerScoringTools(ctx);
  registerMarketTools(ctx);
  registerGroceryTools(ctx);
  registerGuideTools(ctx);

  server.registerPrompt(
    "order_food",
    {
      title: "Order food on Zoodex",
      description: "Guided flow: find what you want (cheapest/best discount), build the cart and check out.",
      argsSchema: { craving: z.string().describe("What you feel like eating, e.g. 'pizza under 300k toman'") },
    },
    ({ craving }) => ({
      messages: [
        {
          role: "user",
          content: {
            type: "text",
            text:
              `I want to order on Zoodex: ${craving}.\n` +
              "Check my session (zoodex_session) and location first. Then find good options with zoodex_find_best_deals and zoodex_search, " +
              "compare price, discount, rating and delivery fee, and suggest the top 3. After I pick, add it to the cart, look for coupons " +
              "(zoodex_vendor_coupons, zoodex_my_discount_codes), then show me a checkout preview. Don't place the order until I confirm.",
          },
        },
      ],
    }),
  );

  return server;
}
