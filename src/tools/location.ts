import { z } from "zod";
import { address } from "../format.js";
import { type Ctx, defineTool, DESTRUCTIVE, path, READ_ONLY, WRITE } from "./helpers.js";

const latLng = {
  latitude: z.union([z.number(), z.string()]).describe("Latitude, e.g. 30.2876"),
  longitude: z.union([z.number(), z.string()]).describe("Longitude, e.g. 57.0526"),
};

export function registerLocationTools(ctx: Ctx) {
  const { client, session } = ctx;

  defineTool(
    ctx,
    "zoodex_list_cities",
    { title: "List cities", description: "List the cities Zoodex serves (slug, title, center coordinates).", input: {}, annotations: READ_ONLY },
    async () => {
      const cities: any[] = await client.get("v3/cities");
      return {
        selected_city: session.citySlug,
        cities: (cities ?? []).map((c) => ({ slug: c.slug, title: c.title, latitude: c.latitude, longitude: c.longitude })),
      };
    },
  );

  defineTool(
    ctx,
    "zoodex_set_city",
    {
      title: "Select city",
      description: "Select the city used for search, vendor lists and checkout. Clears a location that belongs to another city.",
      input: { city_slug: z.string().describe("City slug from zoodex_list_cities, e.g. 'kerman'.") },
      annotations: WRITE,
    },
    async ({ city_slug }) => {
      const cities: any[] = await client.get("v3/cities");
      const city = (cities ?? []).find((c) => c.slug === city_slug || c.title === city_slug);
      if (!city) throw new Error(`Unknown city "${city_slug}". Available: ${(cities ?? []).map((c) => c.slug).join(", ")}`);
      const changed = city.slug !== session.citySlug;
      session.update({
        city: { slug: city.slug, title: city.title, latitude: city.latitude, longitude: city.longitude },
        ...(changed ? { location: undefined, addressId: undefined } : {}),
      });
      if (session.isLoggedIn) await client.post("v3/storeCity", { city_slug: city.slug }, { auth: "optional" }).catch(() => undefined);
      return { city: session.state.city, note: changed ? "Location and delivery address were reset for the new city. Set them again with zoodex_set_location or zoodex_select_address." : undefined };
    },
  );

  defineTool(
    ctx,
    "zoodex_search_place",
    {
      title: "Search a place on the map",
      description: "Geocode a street/neighbourhood/landmark name (Persian works best) to coordinates near the current city. Use the result with zoodex_set_location or zoodex_add_address.",
      input: { text: z.string().min(2) },
      annotations: READ_ONLY,
    },
    async ({ text }) => {
      const { latitude, longitude } = session.coordinates;
      const res: any[] = await client.get("v3/map/search", { query: { search_text: text, latitude, longitude }, skipGlobalHeaders: true });
      return (res ?? []).slice(0, 10).map((r) => ({
        title: r.geo_location?.title ?? r.correct_search_text,
        description: r.description,
        category: r.geo_location?.category,
        latitude: r.geo_location?.center?.lat,
        longitude: r.geo_location?.center?.lng,
      }));
    },
  );

  defineTool(
    ctx,
    "zoodex_set_location",
    {
      title: "Set my location",
      description: "Set the current location (used for nearby vendors, delivery fees and in-area checks). Reverse-geocodes it and switches city if needed.",
      input: { ...latLng, label: z.string().optional() },
      annotations: WRITE,
    },
    async ({ latitude, longitude, label }) => {
      const lat = String(latitude);
      const lng = String(longitude);
      const rev: any = await client.get("v3/map/reverse", { query: { latitude: lat, longitude: lng }, skipGlobalHeaders: true }).catch(() => null);
      const citySlug = rev?.city_slug || session.citySlug;
      if (citySlug !== session.citySlug) {
        const cities: any[] = await client.get("v3/cities");
        const c = cities.find((x) => x.slug === citySlug);
        if (c) session.update({ city: { slug: c.slug, title: c.title, latitude: c.latitude, longitude: c.longitude }, addressId: undefined });
      }
      session.update({ location: { latitude: lat, longitude: lng, label: label ?? rev?.address } });
      const inArea: any = await client
        .get(path("v3/cities/{city}/check/location", { city: session.citySlug }), { query: { latitude: lat, longitude: lng }, skipGlobalHeaders: true })
        .catch((e) => ({ error: e.message }));
      return { location: session.state.location, city: session.state.city, address: rev?.address, in_service_area: inArea };
    },
  );

  defineTool(
    ctx,
    "zoodex_list_addresses",
    { title: "List my addresses", description: "List saved delivery addresses. The selected one is used at checkout.", input: {}, annotations: READ_ONLY },
    async () => {
      const list: any = await client.get("v3/addresses", { auth: "required" });
      const items = Array.isArray(list) ? list : (list?.data ?? []);
      return { selected_address_id: session.state.addressId ?? null, addresses: items.map(address) };
    },
  );

  defineTool(
    ctx,
    "zoodex_select_address",
    {
      title: "Select delivery address",
      description: "Use a saved address for delivery: sets the session location/city to it and optionally makes it the account default.",
      input: { address_id: z.number().int(), make_default: z.boolean().default(false) },
      annotations: WRITE,
    },
    async ({ address_id, make_default }) => {
      const a: any = await client.get(path("v3/addresses/{id}", { id: address_id }), { auth: "required" });
      const addr = a?.data ?? a;
      const patch: any = { addressId: address_id };
      if (addr?.latitude && addr?.longitude) patch.location = { latitude: String(addr.latitude), longitude: String(addr.longitude), label: addr.title };
      const city = addr?.city;
      if (city?.slug) patch.city = { slug: city.slug, title: city.title, latitude: city.latitude, longitude: city.longitude };
      session.update(patch);
      if (make_default) await client.post(path("v3/addresses/{id}/default", { id: address_id }), {}, { auth: "required" });
      return { selected: address(addr), made_default: make_default };
    },
  );

  const addressFields = {
    title: z.string().describe("Label, e.g. 'Home'."),
    address_text: z.string().describe("Full written address."),
    ...latLng,
    recipient_name: z.string().optional().describe("Defaults to the account name."),
    mobile: z.string().optional().describe("Recipient mobile. Defaults to the account mobile."),
    house_plate: z.string().optional(),
    house_unit: z.string().optional(),
    city_slug: z.string().optional().describe("Defaults to the selected city."),
  };

  defineTool(
    ctx,
    "zoodex_add_address",
    { title: "Add address", description: "Save a new delivery address and select it for checkout.", input: addressFields, annotations: WRITE },
    async (a) => {
      const body = {
        title: a.title,
        address_text: a.address_text,
        latitude: String(a.latitude),
        longitude: String(a.longitude),
        recipient_name: a.recipient_name ?? session.state.user?.full_name ?? "",
        mobile: a.mobile ?? session.state.user?.mobile ?? "",
        house_plate: a.house_plate ?? null,
        house_unit: a.house_unit ?? null,
        city_slug: a.city_slug ?? session.citySlug,
      };
      const res: any = await client.post("v3/addresses", body, { auth: "required" });
      const created = res?.data ?? res;
      if (created?.id) session.update({ addressId: created.id, location: { latitude: body.latitude, longitude: body.longitude, label: body.title } });
      return { message: res?.message, address: address(created) };
    },
  );

  defineTool(
    ctx,
    "zoodex_update_address",
    {
      title: "Update address",
      description: "Edit a saved address. Only pass the fields to change.",
      input: { address_id: z.number().int(), ...Object.fromEntries(Object.entries(addressFields).map(([k, v]) => [k, (v as z.ZodTypeAny).optional()])) } as any,
      annotations: WRITE,
    },
    async (args: any) => {
      const { address_id, ...rest } = args;
      const current: any = await client.get(path("v3/addresses/{id}", { id: address_id }), { auth: "required" });
      const cur = current?.data ?? current;
      const body = {
        title: rest.title ?? cur.title,
        address_text: rest.address_text ?? cur.address_text,
        latitude: String(rest.latitude ?? cur.latitude),
        longitude: String(rest.longitude ?? cur.longitude),
        recipient_name: rest.recipient_name ?? cur.recipient_name,
        mobile: rest.mobile ?? cur.mobile,
        house_plate: rest.house_plate ?? cur.house_plate ?? null,
        house_unit: rest.house_unit ?? cur.house_unit ?? null,
        city_slug: rest.city_slug ?? cur.city?.slug ?? session.citySlug,
      };
      const res: any = await client.patch(path("v3/addresses/{id}", { id: address_id }), body, { auth: "required" });
      return { message: res?.message ?? "updated", address: address({ id: address_id, ...body }) };
    },
  );

  defineTool(
    ctx,
    "zoodex_delete_address",
    { title: "Delete address", description: "Delete a saved address.", input: { address_id: z.number().int() }, annotations: DESTRUCTIVE },
    async ({ address_id }) => {
      const res: any = await client.delete(path("v3/addresses/{id}", { id: address_id }), {}, { auth: "required" });
      if (session.state.addressId === address_id) session.update({ addressId: undefined });
      return { deleted: true, message: res?.message };
    },
  );
}
