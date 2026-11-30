import { z } from "zod";
import { config } from "../config.js";
import { address, annotateMoney, cart as cartView, stripNoise, TOMAN_PER_RIAL_NOTE, toToman } from "../format.js";
import { shippingView } from "../delivery.js";
import { browserCheckout, paymentView, planPayment } from "../payment.js";
import { preorderIssues } from "./cart.js";
import { type Ctx, defineTool, ensureCartToken, path, READ_ONLY } from "./helpers.js";

export function registerCheckoutTools(ctx: Ctx) {
  const { client, session } = ctx;

  /** After an order the backend may issue a new cart token; re-read it like the web app does. */
  const syncCartToken = async () => {
    if (!session.isLoggedIn) return;
    const identity: any = await client.get("v3/users/identity", { auth: "required" }).catch(() => null);
    if (identity?.cart_token) session.update({ cartToken: identity.cart_token });
  };

  const loadCheckout = async () => {
    const cartToken = await ensureCartToken(ctx);
    const [details, checkout, wallets, balance, addresses, thirdParty]: any[] = await Promise.all([
      client.get("v3/order-cart/details", { auth: "required", query: { cart_token: cartToken } }),
      client.get("v3/order-checkout/details", { auth: "required", query: { cart_token: cartToken, city_slug: session.citySlug } }),
      client.get("v3/users/wallets/list", { auth: "required", query: { cart_token: cartToken } }).catch(() => []),
      client.get("v3/users/credits/balance", { auth: "required" }).catch(() => null),
      client.get("v3/addresses", { auth: "required" }).catch(() => []),
      client.get("v3/users/credits/third-party-wallet/balances", { auth: "required", query: { cart_token: cartToken } }).catch(() => null),
    ]);
    return { cartToken, details, checkout, wallets, balance, addresses, thirdParty };
  };

  defineTool(
    ctx,
    "zoodex_checkout_options",
    {
      title: "Checkout options",
      description:
        "Everything needed before placing an order: cart summary, allowed payment methods (online / cash / wallet keys), delivery vs pickup, " +
        "pickup discount, minimum payment, Zoodex wallet balance, other wallets/credit providers and saved addresses. " +
        TOMAN_PER_RIAL_NOTE,
      input: {},
      annotations: READ_ONLY,
    },
    async () => {
      const { details, checkout, wallets, balance, addresses, thirdParty } = await loadCheckout();
      const addrList = Array.isArray(addresses) ? addresses : (addresses?.data ?? []);
      const pt = checkout?.payment_types ?? {};
      return {
        cart: cartView(details),
        can_order: checkout?.ordering?.status ?? true,
        ordering_alert: checkout?.ordering?.alert_message,
        payment_methods: [
          ...(pt.online ? [{ payment_type: "online", description: "Zoodex wallet first; anything left is paid by bank on the Zoodex checkout page (checkout_url)" }] : []),
          ...(pt.cash ? [{ payment_type: "cash", description: "Pay the courier on delivery (courier delivery only)", extra_fee_toman: toToman(checkout?.cash_extra_shipping_amount) }] : []),
          ...(Array.isArray(wallets) ? wallets : (wallets?.data ?? [])).map((w: any) => ({
            payment_type: w.key,
            description: `Pay fully from wallet "${w.name}"`,
            balance_toman: toToman(w.balance),
            active: w.is_active,
          })),
        ],
        zoodex_wallet: { balance: annotateMoney(balance), can_be_combined: !!pt.credit, note: "Used first by default (use_wallet=true); works with online or cash. Don't suggest the other wallets unless the user asks for them." },
        third_party_credits: thirdParty ? annotateMoney(stripNoise(thirdParty)) : undefined,
        delivery: {
          courier: true,
          pickup: !!checkout?.pickup_order,
          pickup_discount: checkout?.pick_up_offer ? { text: checkout.pick_up_offer.text, discount_toman: toToman(checkout.pick_up_offer.discount) } : undefined,
          special_pickup_offer: checkout?.special_pick_up_offer?.text ? { text: checkout.special_pick_up_offer.text, discount_toman: toToman(checkout.special_pick_up_offer.discount) } : undefined,
          service_fee_toman: toToman(checkout?.service_shipping),
        },
        minimum_payment_toman: toToman(checkout?.minimum_payment),
        selected_address_id: session.state.addressId ?? null,
        addresses: addrList.map(address),
      };
    },
  );

  defineTool(
    ctx,
    "zoodex_place_order",
    {
      title: "Place order",
      description:
        "Place the order for the current cart. ALWAYS show the user the final summary and get explicit confirmation first: call with confirm=false to get a preview, " +
        "then call again with confirm=true. The Zoodex wallet is used first. If it covers the whole order, confirm=true places it here. " +
        "Otherwise bank payment is needed, which only works from the Zoodex site: nothing is placed, and the result has checkout_url for the user to finish there with the same cart. " +
        "Requires a name on the account and, for courier delivery, a selected address.",
      input: {
        payment_type: z.string().default("online").describe("'online' (Zoodex wallet first, then bank) or 'cash'. A BNPL/partner wallet key from zoodex_checkout_options only if the user asks for it."),
        delivery: z.enum(["courier", "pickup"]).default("courier"),
        address_id: z.number().int().optional().describe("Delivery address; defaults to the selected one. Ignored for pickup."),
        use_wallet: z.boolean().default(true).describe("Use the Zoodex wallet balance first (online/cash only). Set false only if the user asks not to."),
        offer_code: z.string().optional().describe("Discount code."),
        vendor_credits: z.array(z.string()).optional().describe("Vendor slugs whose store credit should be used."),
        confirm: z.boolean().default(false).describe("false = preview only. true = actually place the order."),
      },
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: true },
    },
    async ({ payment_type, delivery, address_id, use_wallet, offer_code, vendor_credits, confirm }) => {
      const cartToken = await ensureCartToken(ctx);
      const addressId = delivery === "courier" ? (address_id ?? session.state.addressId) : 0;
      if (delivery === "courier" && !addressId) throw new Error("No delivery address. Select one with zoodex_select_address or add one with zoodex_add_address, or use delivery='pickup'.");
      if (payment_type === "cash" && delivery === "pickup") throw new Error("Cash payment is only available for courier delivery.");

      const { details, checkout, balance, addresses } = await loadCheckout();
      if (!(details?.cart ?? []).some((cv: any) => (cv.products ?? []).length)) throw new Error("The cart is empty. Add items with zoodex_cart_set_item first.");
      let offer: any = undefined;
      let offerDiscount = 0;
      if (offer_code) {
        offer = await client
          .get("v3/order-checkout/offer-code/calculate", { auth: "required", query: { cart_token: cartToken, code: offer_code, total_price: details?.totals?.total_price_pay ?? 0 } })
          .then((r: any) => {
            offerDiscount = Number(r?.discount ?? 0) || 0;
            return { code: offer_code, discount_toman: toToman(offerDiscount) };
          })
          .catch((e) => ({ code: offer_code, error: e.message }));
      }
      let shipping: any = undefined;
      let shippingRials: number | undefined;
      if (delivery === "courier") {
        shipping = await client
          .get("v3/order-cart/shipping/calculate", { auth: "required", query: { cart_token: cartToken, address_id: addressId } })
          .then((r: any) => {
            const total = Number(r?.total_shipping_price ?? NaN);
            shippingRials = Number.isFinite(total) ? total : undefined;
            return shippingView(r);
          })
          .catch((e) => ({ error: e.message }));
      }
      const rawBalance = Number(balance?.balance ?? NaN);
      const plan = planPayment({
        paymentType: payment_type,
        delivery,
        useWallet: use_wallet,
        details,
        checkout,
        walletBalance: Number.isFinite(rawBalance) ? rawBalance : undefined,
        shipping: shippingRials,
        offerDiscount,
      });
      const addrList: any[] = Array.isArray(addresses) ? addresses : (addresses?.data ?? []);
      const browser = () =>
        browserCheckout({
          useWallet: plan.useWallet,
          delivery,
          addressTitle: addrList.find((x) => x.id === addressId)?.title,
          offerCode: offer_code,
          vendorCredits: vendor_credits,
        });

      if (!confirm) {
        const needsSlot = await preorderIssues(ctx, details);
        const blocking = needsSlot.map((v) => `${v.vendor} only takes pre-orders: set a time with zoodex_cart_set_preorder (next slots: ${v.next_slots.join(", ")}).`);
        // Same rule as the web checkout: courier delivery is off only when ordering.status is false (pickup only),
        // or when the address gets no courier quote at all (total_shipping_price < 0).
        if (delivery === "courier" && checkout?.ordering && !checkout.ordering.status) {
          blocking.push(`Courier delivery isn't available right now${checkout.ordering.alert_message ? ` (${checkout.ordering.alert_message})` : ""}: use delivery='pickup'.`);
        } else if (delivery === "courier" && shipping && "deliverable" in shipping && !shipping.deliverable) {
          blocking.push("No courier delivers to this address: pick another address (zoodex_select_address) or use delivery='pickup'.");
        }
        const scheduled = (details?.cart ?? []).filter((cv: any) => cv.specified_date).map((cv: any) => ({ vendor: cv.vendor?.title, scheduled_for: cv.specified_date }));
        return {
          preview: true,
          ...(blocking.length ? { blocking_issues: blocking } : {}),
          ...(scheduled.length ? { pre_orders: scheduled } : {}),
          will_submit: { payment_type, delivery, address_id: addressId || null, use_wallet: plan.useWallet, offer_code: offer_code ?? null, vendor_credits: vendor_credits ?? null },
          payment: paymentView(plan),
          ...(plan.via === "browser" ? browser() : {}),
          cart: cartView(details),
          shipping,
          offer_code_check: offer,
          ...(payment_type === "cash" ? { cash_extra_fee_toman: toToman(checkout?.cash_extra_shipping_amount) } : {}),
          can_order: checkout?.ordering?.status ?? true,
          ordering_alert: checkout?.ordering?.alert_message,
          next_step: blocking.length
            ? "Resolve blocking_issues first."
            : plan.via === "place"
              ? "Show this summary, including what comes out of the Zoodex wallet. If the user confirms, call zoodex_place_order again with the same arguments and confirm=true."
              : "Show this summary and give the user checkout_url with the on_the_page steps. Don't call confirm=true: they place and pay the order there. Then check zoodex_orders.",
        };
      }

      const pending = await preorderIssues(ctx, details);
      if (pending.length) throw new Error(`Can't place the order yet: ${pending.map((v) => `${v.vendor} needs a pre-order time (zoodex_cart_set_preorder; next: ${v.next_slots.join(", ")})`).join("; ")}.`);
      // Needs the bank: nothing is placed here, the user finishes on the Zoodex checkout page.
      if (plan.via === "browser") {
        // That page shows the account's own cart, so make sure it's the one built here.
        const identity: any = await client.get("v3/users/identity", { auth: "required" }).catch(() => null);
        const otherCart = identity?.cart_token && identity.cart_token !== cartToken;
        return {
          placed: false,
          needs_browser: true,
          payment: paymentView(plan),
          ...browser(),
          ...(otherCart ? { warning: "The account's cart on zoodex.ir is a different cart from this one. Check it on the page before paying." } : {}),
          next_step: "Nothing was ordered yet. Give the user checkout_url and the on_the_page steps; after they pay, check zoodex_orders.",
        };
      }
      const res: any = await client.post(
        "v3/order-checkout/purchase",
        {
          cart_token: cartToken,
          payment_type,
          callback: `${config.webUrl}/user/orders/verify`,
          address_id: addressId,
          offer_code: offer_code ?? null,
          use_wallet: plan.useWallet ? 1 : 0,
          vendor_credits: vendor_credits ?? null,
        },
        { auth: "required" },
      );
      if (!res?.status) return { placed: false, message: res?.message, response: res };
      // The total changed in between and the bank is needed after all. The bank link is useless outside zoodex.ir.
      if (res.bank_url) {
        return {
          placed: false,
          needs_browser: true,
          order_id: res.order_id,
          message: res.message,
          ...browser(),
          next_step: "The order was registered but is NOT paid: it needs a bank payment. Give the user checkout_url to finish on the Zoodex site, and check zoodex_payment_status. Don't place it again.",
        };
      }
      await syncCartToken();
      return {
        placed: true,
        order_id: res.order_id,
        message: res.message,
        payment: paymentView(plan),
        next_step: "Order registered. Track it with zoodex_order_details.",
      };
    },
  );

  defineTool(
    ctx,
    "zoodex_payment_status",
    {
      title: "Order payment status",
      description: "Check whether an order's payment succeeded (after the user paid on the Zoodex site). Status is SUCCESSFUL, UNSUCCESSFUL or CANCELED.",
      input: { order_id: z.number().int() },
      annotations: READ_ONLY,
    },
    async ({ order_id }) => {
      const res: any = await client.get(path("v3/order-checkout/callback/{id}", { id: order_id }), { auth: "required" });
      if (res?.remove_cart_token) {
        if (session.isLoggedIn) await syncCartToken();
        else session.update({ cartToken: undefined, guestCartToken: undefined });
      }
      return { order_id, status: res?.status, type: res?.type, price_toman: toToman(res?.price), has_active_lottery: res?.has_active_lottery, raw: res };
    },
  );
}
