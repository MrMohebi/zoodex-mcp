import { z } from "zod";
import { config } from "../config.js";
import { annotateMoney, stripNoise, toToman } from "../format.js";
import { type Ctx, defineTool, pagination, path, READ_ONLY } from "./helpers.js";

const RIAL_PER_TOMAN = 10;

export function registerWalletTools(ctx: Ctx) {
  const { client } = ctx;

  defineTool(
    ctx,
    "zoodex_wallet",
    {
      title: "Wallet balances",
      description: "Zoodex wallet (credit) balance, other wallets (e.g. BNPL / partner wallets), third-party credits and per-vendor store credits. Amounts in toman.",
      input: {},
      annotations: READ_ONLY,
    },
    async () => {
      const [balance, wallets, thirdParty, storeCredits, vendorCredits]: any[] = await Promise.all([
        client.get("v3/users/credits/balance", { auth: "required" }),
        client.get("v3/users/wallets/list", { auth: "required" }).catch(() => null),
        client.get("v3/users/credits/third-party-wallet/balances", { auth: "required" }).catch(() => null),
        client.get("v3/users/credits/stores-credit/balances", { auth: "required" }).catch(() => null),
        client.get("v3/users/credits/vendors", { auth: "required" }).catch(() => null),
      ]);
      return {
        zoodex_credit: annotateMoney(balance),
        wallets: wallets ? (Array.isArray(wallets) ? wallets : (wallets.data ?? [])).map((w: any) => ({ key: w.key, name: w.name, balance_toman: toToman(w.balance), active: w.is_active, can_withdraw: w.can_withdraw, due_date: w.due_date })) : undefined,
        third_party_credits: thirdParty ? annotateMoney(stripNoise(thirdParty)) : undefined,
        store_credits: storeCredits ? annotateMoney(stripNoise(storeCredits?.data ?? storeCredits)) : undefined,
        vendor_credits: vendorCredits ? annotateMoney(stripNoise(vendorCredits)) : undefined,
      };
    },
  );

  defineTool(
    ctx,
    "zoodex_increase_credit",
    {
      title: "Top up wallet (increase credit)",
      description:
        "Add money to the Zoodex wallet. Amount is in TOMAN. Returns bank_url for the user to open and pay; then call zoodex_credit_payment_status. " +
        "Optionally pass a credit provider key (from zoodex_credit_providers) to top up via that provider. Confirm the amount with the user first.",
      input: {
        amount_toman: z.number().int().min(1000).describe("Amount in toman, e.g. 200000."),
        provider: z.string().optional().describe("Credit provider key from zoodex_credit_providers (default: bank gateway)."),
      },
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true },
    },
    async ({ amount_toman, provider }) => {
      const amount = amount_toman * RIAL_PER_TOMAN;
      const callback = `${config.webUrl}/user/wallet/callback`;
      const res: any = provider
        ? await client.post("v3/users/credits/provider/increase", { amount, provider, callback }, { auth: "required" })
        : await client.post("v3/users/credits/increase/payment-item", { amount, callback }, { auth: "required" });
      return {
        amount_toman,
        bank_url: res?.bank_url,
        payment_item_id: res?.payment_item_id,
        status: res?.status,
        next_step: res?.bank_url ? "Give the user bank_url to pay in the browser, then check with zoodex_credit_payment_status (payment_item_id if available) or zoodex_wallet." : undefined,
        raw: res?.bank_url ? undefined : res,
      };
    },
  );

  defineTool(
    ctx,
    "zoodex_credit_providers",
    {
      title: "Credit providers",
      description: "List credit providers that can be used to top up the wallet (in addition to the bank gateway).",
      input: {},
      annotations: READ_ONLY,
    },
    async () => client.get("v3/users/credits/providers", { auth: "required" }),
  );

  defineTool(
    ctx,
    "zoodex_credit_payment_status",
    {
      title: "Top-up payment status",
      description: "Check the result of a wallet top-up payment by payment_item_id (status 1 = success).",
      input: { payment_item_id: z.number().int() },
      annotations: READ_ONLY,
    },
    async ({ payment_item_id }) => annotateMoney(await client.get(path("v3/users/credits/callback/payment-item/{paymentItemId}", { paymentItemId: payment_item_id }), { auth: "required" })),
  );

  defineTool(
    ctx,
    "zoodex_wallet_history",
    {
      title: "Wallet history",
      description: "Wallet transaction history. kind: increases (credit added), decreases (credit spent), bank (bank transactions), conversions, refunds.",
      input: {
        kind: z.enum(["increases", "decreases", "bank", "conversions", "refunds"]).default("increases"),
        start: z.string().optional().describe("Optional start date filter (as the API expects, e.g. Jalali 1405/09/01)."),
        end: z.string().optional(),
        ...pagination,
      },
      annotations: READ_ONLY,
    },
    async ({ kind, start, end, offset, limit }) => {
      const range = start ? { start, end } : {};
      const base = { auth: "required" as const };
      let res: any;
      if (kind === "increases" || kind === "decreases") res = await client.get("v3/users/credits/history/list", { ...base, query: { limit, offset, with: "total_count", filter: kind, ...range } });
      else if (kind === "bank") res = await client.get("v3/users/bank-transactions/index", { ...base, query: { limit, offset, with: "total_count", ...range } });
      else if (kind === "conversions") res = await client.get("v3/users/credits/convertion/list", { ...base, query: { limit, offset, with: "total_count", ...range } });
      else res = await client.get("v3/users/credits/refund/history", { ...base, query: { limit, offset, with: "total_count" } });
      return { kind, total: res?.meta?.total_count, has_more: res?.meta ? !res.meta.last_page : undefined, items: annotateMoney(stripNoise(res?.data ?? res)) };
    },
  );
}
