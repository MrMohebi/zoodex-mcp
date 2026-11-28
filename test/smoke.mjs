// End-to-end smoke test against the live Zoodex API (public endpoints + a guest cart).
// Run: node test/smoke.mjs   (uses a temporary session file, never your real one)
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import os from "node:os";
import path from "node:path";
import fs from "node:fs";

const sessionFile = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "zoodex-mcp-")), "session.json");
const transport = new StdioClientTransport({
  command: process.execPath,
  args: [new URL("../dist/index.js", import.meta.url).pathname],
  env: { ...process.env, ZOODEX_SESSION_FILE: sessionFile },
  stderr: "inherit",
});
const client = new Client({ name: "smoke", version: "0" });
await client.connect(transport);

const call = async (name, args = {}) => {
  const res = await client.callTool({ name, arguments: args });
  const text = res.content?.find((c) => c.type === "text")?.text ?? "";
  if (res.isError) throw new Error(`${name} failed: ${text}`);
  try { return JSON.parse(text); } catch { return text; }
};

const { tools } = await client.listTools();
console.log(`tools: ${tools.length}`);

const cities = await call("zoodex_list_cities");
console.log("cities:", cities.cities.length, cities.cities.slice(0, 3).map((c) => c.slug).join(","));
await call("zoodex_set_city", { city_slug: "kerman" });
const loc = await call("zoodex_set_location", { latitude: 30.2876, longitude: 57.0526 });
console.log("location:", loc.city.slug, "| in area:", JSON.stringify(loc.in_service_area).slice(0, 80));

const s = await call("zoodex_search", { query: "پیتزا", scope: "all", limit: 5 });
console.log("search all:", s.total_vendors, "vendors /", s.total_products, "products; first:", s.products[0]?.title);
const sp = await call("zoodex_search", { query: "پیتزا", scope: "products", only_discounted: true, limit: 5 });
console.log("discounted pizza:", sp.total, sp.results.map((r) => `${r.title}:${r.varieties[0].discount_percent}%`).join(" | "));
const sv = await call("zoodex_search", { query: "پیتزا", scope: "vendors", sorts: [{ type: "rate", order: "desc" }], limit: 3 });
console.log("vendors by rate:", sv.results.map((v) => `${v.title}(${v.rate})`).join(", "));

const deals = await call("zoodex_find_best_deals", { limit: 5 });
console.log("best deals:", deals.total_product_deals_found, "found; top:", deals.product_deals.slice(0, 3).map((d) => `${d.title} -${d.discount_percent}% => ${d.final_price_toman}T [${d.source}]`).join(" | "));
console.log("discounted vendors:", deals.discounted_vendors.slice(0, 3).map((v) => `${v.title} ${v.discount_percent ?? ""}%`).join(", "), deals.errors ?? "");

const golden = await call("zoodex_golden_off_vendors", { limit: 3 });
console.log("golden off:", golden.vendors.map((v) => `${v.title}:${v.golden_off}`).join(", "));

const types = await call("zoodex_vendor_types");
console.log("vendor types:", types.map((t) => t.slug).join(","));
const vl = await call("zoodex_list_vendors", { type: "fastfood", limit: 3, include_filters: true });
console.log("fastfood vendors:", vl.total, vl.vendors.map((v) => v.slug).join(","));

const target = deals.product_deals.find((d) => d.can_buy && d.vendor) ?? sp.results[0];
const vendorSlug = target.vendor.slug;
const menu = await call("zoodex_vendor_menu", { vendor_slug: vendorSlug, max_items: 5 });
console.log(`menu ${vendorSlug}:`, menu.item_count, "items in", menu.categories.length, "categories");
const vd = await call("zoodex_vendor_details", { vendor_slug: vendorSlug });
console.log("vendor details keys:", Object.keys(vd.vendor).slice(0, 8).join(","), "| delivery fee:", vd.delivery_fee_toman);

const varietyId = target.variety_id ?? target.varieties[0].variety_id;
const added = await call("zoodex_cart_set_item", { variety_id: varietyId, quantity: 1 });
console.log("cart after add:", added.message, "| vendors:", added.cart.vendors?.length, "| to pay:", added.cart.totals?.to_pay_toman);
const coupons = await call("zoodex_vendor_coupons", { vendor_slug: vendorSlug });
console.log("coupons:", Array.isArray(coupons.coupons) ? coupons.coupons.length : JSON.stringify(coupons.coupons).slice(0, 120));
const cleared = await call("zoodex_cart_clear");
console.log("cleared:", cleared.cleared, "| empty now:", cleared.cart.empty);

const sess = await call("zoodex_session");
console.log("session: logged_in", sess.logged_in, "cart_token", !!sess.cart_token);

// Auth-required tool must fail cleanly when logged out.
const r = await client.callTool({ name: "zoodex_wallet", arguments: {} });
console.log("wallet logged-out isError:", r.isError, "-", r.content[0].text.slice(0, 60));

await client.close();
console.log("SMOKE OK");
