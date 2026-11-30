/**
 * How an order gets paid.
 *
 * Bank gateways check the Referer: a bank_url opened from a chat is rejected, it only works when the
 * browser comes from zoodex.ir. So bank links are never handed out. Online payments that need the bank
 * are finished on the Zoodex checkout page, which shows the same cart (the account's cart token).
 *
 * The Zoodex wallet comes first: when it covers the whole order there's no bank step and the order can
 * be placed from here. Only the Zoodex wallet is used automatically, never BNPL or partner wallets.
 */
import { config } from "./config.js";
import { toToman } from "./format.js";

export const checkoutUrl = () => `${config.webUrl}/checkout`;
export const walletUrl = () => `${config.webUrl}/user/wallet`;

export interface PaymentInput {
  paymentType: string;
  delivery: "courier" | "pickup";
  useWallet: boolean;
  details: any;
  checkout: any;
  /** Zoodex wallet balance in rials; undefined when it couldn't be read. Negative = debt. */
  walletBalance: number | undefined;
  /** total_shipping_price in rials; undefined when it couldn't be read. */
  shipping: number | undefined;
  /** Offer code discount in rials. */
  offerDiscount?: number;
}

export interface PaymentPlan {
  /** place = can be placed from here; browser = must be finished on the Zoodex checkout page. */
  via: "place" | "browser";
  method: string;
  useWallet: boolean;
  /** Rials. undefined = couldn't be worked out. */
  payable: number | undefined;
  fromWallet: number;
  remaining: number | undefined;
  reason: string;
}

/** Amount to pay before the wallet, in rials. Same sum as the web's totalToPay. */
export function payableRials(i: PaymentInput): number | undefined {
  const base = Number(i.details?.totals?.total_price_pay);
  // A zero total on a cart usually means unavailable items: never treat that as "free".
  if (!Number.isFinite(base) || base <= 0) return undefined;
  let total = base - (i.offerDiscount ?? 0);
  if (i.walletBalance !== undefined && i.walletBalance < 0) total += -i.walletBalance;
  if (i.delivery === "courier") {
    if (i.shipping === undefined || i.shipping < 0) return undefined;
    total += i.shipping + Number(i.checkout?.service_shipping ?? 0);
    if (i.paymentType === "cash") total += Number(i.checkout?.cash_extra_shipping_amount ?? 0);
  }
  return Math.max(0, total);
}

export function planPayment(i: PaymentInput): PaymentPlan {
  const payable = payableRials(i);
  const balance = Math.max(0, i.walletBalance ?? 0);
  // Like the web: the wallet only combines with online or cash, and only when the cart allows it.
  const combinable = i.paymentType === "online" || i.paymentType === "cash";
  const useWallet = i.useWallet && combinable && !!i.checkout?.payment_types?.credit && balance > 0;
  const fromWallet = useWallet && payable !== undefined ? Math.min(balance, payable) : 0;
  const remaining = payable === undefined ? undefined : payable - fromWallet;
  const base = { method: i.paymentType, useWallet, payable, fromWallet, remaining };

  if (i.paymentType !== "online") {
    return { ...base, via: "place", reason: i.paymentType === "cash" ? "The rest is paid to the courier." : `Paid with "${i.paymentType}", as the user chose.` };
  }
  if (useWallet && remaining === 0) return { ...base, via: "place", reason: "The Zoodex wallet covers the whole order: no bank payment needed." };
  if (payable === undefined) return { ...base, via: "browser", reason: "The exact total couldn't be worked out here." };
  if (!i.useWallet) return { ...base, via: "browser", reason: "Bank payment only works from the Zoodex site." };
  if (useWallet) return { ...base, via: "browser", reason: "The wallet covers part of it; the rest is a bank payment, which only works from the Zoodex site." };
  return { ...base, via: "browser", reason: "The Zoodex wallet can't be used for this order (empty or not allowed); bank payment only works from the Zoodex site." };
}

export function paymentView(p: PaymentPlan) {
  return {
    order_total_toman: p.payable === undefined ? null : toToman(p.payable),
    paid_from_zoodex_wallet_toman: p.payable === undefined ? null : toToman(p.fromWallet),
    remaining_toman: p.remaining === undefined ? null : toToman(p.remaining),
    how: p.via === "place" ? "placed_here" : "zoodex_checkout_page",
    reason: p.reason,
  };
}

/** What to tell the user when the order has to be finished on the Zoodex checkout page. */
export function browserCheckout(o: { useWallet: boolean; delivery: "courier" | "pickup"; addressTitle?: string; offerCode?: string; vendorCredits?: string[] }) {
  return {
    checkout_url: checkoutUrl(),
    on_the_page: [
      "Be logged in to zoodex.ir with the same account: the cart is already there.",
      o.delivery === "pickup" ? "Choose pickup (تحویل حضوری)." : `Check the delivery address${o.addressTitle ? `: ${o.addressTitle}` : ""}.`,
      ...(o.useWallet ? ["Tick «پرداخت از کیف پول» so the Zoodex wallet is used first (it's off by default)."] : []),
      ...(o.offerCode ? [`Enter the discount code ${o.offerCode} again.`] : []),
      ...(o.vendorCredits?.length ? [`Turn on store credit for: ${o.vendorCredits.join(", ")}.`] : []),
      "Press «ثبت سفارش» and pay.",
    ],
  };
}
