import initSqlJs from "sql.js";
import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import { setDatabaseFactory } from "../../src/local/database.js";
import { setHttpTransport } from "../../src/local/http.js";
import { KROGER_BASE_URL, resetKrogerTokenCache } from "../../src/local/kroger.js";
import { pkceChallenge } from "../../src/local/krogerAccount.js";
import { handleLocalRequest } from "../../src/local/routes.js";
import {
  KROGER_ACCOUNT_SETTING,
  KROGER_APP_SETTING,
  KROGER_SIGNIN_SETTING,
  setSecretStoreFactory,
} from "../../src/local/secrets.js";

let SQL;
let secretValues;
let kroger;

function sqlJsAdapter() {
  const database = new SQL.Database();
  return {
    async run(sql, params = []) {
      database.run(sql, params);
      return { changes: database.getRowsModified() };
    },
    async query(sql, params = []) {
      const statement = database.prepare(sql);
      statement.bind(params);
      const rows = [];
      while (statement.step()) rows.push(statement.getAsObject());
      statement.free();
      return rows;
    },
  };
}

function product(upc, description, size, price, brand = "Kroger") {
  return { upc, description, brand, items: [{ size, price: { regular: price } }] };
}

// A fake api.kroger.com: tokens (app and shopper grants), /products (catalog by exact
// filter.term), /locations and /cart/add.
function fakeKroger() {
  const state = {
    catalog: {},
    locations: [],
    tokenStatus: 200,
    tokensIssued: 0,
    revokedTokens: new Set(),
    requests: [],
    validCode: "good-code",
    refreshStatus: 200,
    refreshes: 0,
    cartStatus: 204,
    carts: [],
  };
  state.transport = async ({ method, url, params, headers, data }) => {
    state.requests.push({ method, url, params, authorization: headers.Authorization, data });
    if (url === `${KROGER_BASE_URL}/connect/oauth2/token`) {
      const form = new URLSearchParams(data);
      if (form.get("grant_type") === "authorization_code") {
        if (form.get("code") !== state.validCode) return { status: 400, data: { error: "invalid_grant" } };
        return { status: 200, data: { access_token: "acct-1", refresh_token: "refresh-1", expires_in: 1800 } };
      }
      if (form.get("grant_type") === "refresh_token") {
        if (state.refreshStatus !== 200) return { status: state.refreshStatus, data: { error: "invalid_grant" } };
        state.refreshes += 1;
        return { status: 200, data: { access_token: `acct-r${state.refreshes}`, expires_in: "1800" } };
      }
      if (state.tokenStatus !== 200) return { status: state.tokenStatus, data: { error: "invalid_client" } };
      state.tokensIssued += 1;
      return { status: 200, data: { access_token: `token-${state.tokensIssued}`, expires_in: 1800 } };
    }
    const token = (headers.Authorization || "").replace("Bearer ", "");
    if (state.revokedTokens.has(token)) return { status: 401, data: "" };
    if (url === `${KROGER_BASE_URL}/products`) {
      let found = state.catalog[params["filter.term"]] || [];
      if (params["filter.brand"]) found = found.filter((entry) => entry.brand === params["filter.brand"]);
      return { status: 200, data: { data: found } };
    }
    if (url === `${KROGER_BASE_URL}/cart/add`) {
      state.carts.push({ method, token, data });
      return { status: state.cartStatus, data: "" };
    }
    if (url === `${KROGER_BASE_URL}/locations`) return { status: 200, data: JSON.stringify({ data: state.locations }) };
    return { status: 404, data: "" };
  };
  return state;
}

async function request(method, path, body) {
  const options = { method };
  if (body !== undefined) options.body = JSON.stringify(body);
  const response = await handleLocalRequest(path, options);
  return { status: response.status, data: await response.json() };
}

beforeAll(async () => {
  SQL = await initSqlJs();
});

beforeEach(() => {
  secretValues = new Map([[KROGER_APP_SETTING, JSON.stringify({ client_id: "app-id", client_secret: "app-secret" })]]);
  setSecretStoreFactory(async () => ({
    get: async (key) => secretValues.get(key) ?? null,
    set: async (key, value) => { secretValues.set(key, value); },
    remove: async (key) => secretValues.delete(key),
  }));
  setDatabaseFactory(async () => sqlJsAdapter());
  resetKrogerTokenCache();
  kroger = fakeKroger();
  setHttpTransport(kroger.transport);
});

describe("Kroger app token", () => {
  it("authenticates with HTTP Basic and caches the token", async () => {
    kroger.catalog.onion = [product("o1", "Yellow Onion", "1 each", 0.89, "")];
    await request("POST", "/api/search", { store_id: "S1", ingredients: [{ name: "onion", amount: "1" }] });
    await request("POST", "/api/search", { store_id: "S1", ingredients: [{ name: "onion", amount: "2" }] });
    const tokenRequests = kroger.requests.filter((entry) => entry.url.endsWith("/token"));
    expect(tokenRequests).toHaveLength(1);
    expect(tokenRequests[0].method).toBe("POST");
    expect(tokenRequests[0].authorization).toBe(`Basic ${btoa("app-id:app-secret")}`);
    expect(tokenRequests[0].data).toBe("grant_type=client_credentials&scope=product.compact");
  });

  it("gets a new token once when Kroger rejects the cached one", async () => {
    kroger.catalog.onion = [product("o1", "Yellow Onion", "1 each", 0.89, "")];
    await request("POST", "/api/search", { store_id: "S1", ingredients: [{ name: "onion" }] });
    kroger.revokedTokens.add("token-1");
    const { status, data } = await request("POST", "/api/search", { store_id: "S1", ingredients: [{ name: "onion" }] });
    expect(status).toBe(200);
    expect(data.results[0].product.upc).toBe("o1");
    expect(kroger.tokensIssued).toBe(2);
  });

  it("uses new credentials as soon as they are saved", async () => {
    await request("POST", "/api/search", { store_id: "S1", ingredients: [{ name: "onion" }] });
    await request("PUT", "/api/settings/kroger", { client_id: "other-id", client_secret: "other-secret" });
    await request("POST", "/api/search", { store_id: "S1", ingredients: [{ name: "onion" }] });
    const tokenRequests = kroger.requests.filter((entry) => entry.url.endsWith("/token"));
    expect(tokenRequests.map((entry) => entry.authorization)).toEqual([
      `Basic ${btoa("app-id:app-secret")}`,
      `Basic ${btoa("other-id:other-secret")}`,
    ]);
  });

  it("maps credential problems like the PC backend", async () => {
    kroger.tokenStatus = 401;
    const rejected = await request("POST", "/api/search", { store_id: "S1", ingredients: [{ name: "onion" }] });
    expect(rejected).toEqual({
      status: 502,
      data: { detail: "Kroger rejected the saved client ID or secret. Check them in Settings." },
    });

    secretValues.clear();
    const missing = await request("POST", "/api/stores", { zip_code: "67202" });
    expect(missing).toEqual({ status: 503, data: { detail: "Kroger credentials are not configured. Add them in Settings." } });
  });

  it("reports an unreachable Kroger as 502 without leaking details", async () => {
    setHttpTransport(async () => { throw new Error("socket hang up app-secret"); });
    const { status, data } = await request("POST", "/api/search", { store_id: "S1", ingredients: [{ name: "onion" }] });
    expect(status).toBe(502);
    expect(data.detail).toBe("Kroger could not complete the product search. Check the store and try again.");
    expect(JSON.stringify(data)).not.toContain("secret");
  });
});

describe("POST /api/stores", () => {
  it("validates the ZIP and maps locations", async () => {
    kroger.locations = [{
      locationId: "02400752", name: "Dillons Marketplace", chain: "DILLONS",
      address: { addressLine1: "123 Main St", city: "Wichita", state: "KS", zipCode: "67202" },
    }, { locationId: "02400999", chain: "DILLONS" }];
    expect((await request("POST", "/api/stores", { zip_code: "6720A" })).data).toEqual({ detail: "Enter a valid US ZIP code." });
    const { data } = await request("POST", "/api/stores", { zip_code: "67202-1234" });
    expect(data.stores).toEqual([
      { id: "02400752", name: "Dillons Marketplace", chain: "DILLONS", address: "123 Main St", city: "Wichita", state: "KS", zip_code: "67202" },
      { id: "02400999", name: "DILLONS", chain: "DILLONS", address: null, city: null, state: null, zip_code: null },
    ]);
    const locationRequest = kroger.requests.find((entry) => entry.url.endsWith("/locations"));
    expect(locationRequest.params).toEqual({ "filter.zipCode.near": "67202-1234", "filter.limit": "10" });
  });
});

describe("POST /api/search", () => {
  it("skips pantry seasonings unless restocking, and keeps ingredient order", async () => {
    kroger.catalog.onion = [product("o1", "Yellow Onion", "1 each", 1.0, "")];
    kroger.catalog.salt = [product("s1", "Kroger Iodized Salt", "26 oz", 0.89)];
    kroger.catalog["pinto beans"] = [product("pb", "Kroger Pinto Beans", "15.5oz", 1.0)];
    const { data } = await request("POST", "/api/search", {
      store_id: "S1",
      skip_pantry_seasonings: true,
      ingredients: [
        { name: "salt", amount: "1 tsp" },
        { name: "onion", amount: "1" },
        { name: " ", amount: "2" },
        { name: "pinto beans", amount: "2 15-ounce cans" },
        { name: "salt", amount: "1 tsp", restock: true },
        { name: "unobtainium", amount: "1" },
      ],
    });
    expect(data.results.map((row) => [row.ingredient, row.pantry_skipped ?? false, row.product?.upc ?? null])).toEqual([
      ["1 tsp salt", true, null],
      ["1 onion", false, "o1"],
      ["2 15-ounce cans pinto beans", false, "pb"],
      ["1 tsp salt", false, "s1"],
      ["1 unobtainium", false, null],
    ]);
    expect(data.results[2].product).toMatchObject({ estimated_cost: 2, quantity: 2, purchase_note: "2 packs (15.5oz each)" });
    const searchedTerms = kroger.requests.filter((entry) => entry.url.endsWith("/products")).map((entry) => entry.params["filter.term"]);
    expect(searchedTerms.sort()).toEqual(["onion", "pinto beans", "salt", "unobtainium"]);
  });

  it("validates the request", async () => {
    expect((await request("POST", "/api/search", { store_id: "S1", ingredients: [] })).status).toBe(422);
    expect((await request("POST", "/api/search", { store_id: "", ingredients: [{ name: "x" }] })).status).toBe(422);
    expect((await request("POST", "/api/search", { store_id: "S1", ingredients: [{ name: ["x"] }] })).status).toBe(422);
    expect((await request("POST", "/api/search", {
      store_id: "S1", ingredients: [{ name: "x" }], max_package_price: 0,
    })).status).toBe(422);
  });
});

describe("POST /api/search/alternatives", () => {
  it("tries alternative terms, dedupes by UPC, and lists priced products first", async () => {
    const breasts = product("c1", "Boneless Skinless Chicken Breasts", "1 lb", 5.0);
    kroger.catalog["chicken breasts"] = [breasts, { upc: "c2", description: "Chicken Breasts Unpriced", brand: "Kroger", items: [] }];
    kroger.catalog["boneless skinless chicken breasts"] = [breasts];
    const { status, data } = await request("POST", "/api/search/alternatives", {
      store_id: "S1", ingredient_name: "shredded chicken", amount: "1 lb",
    });
    expect(status).toBe(200);
    expect(data.ingredient).toBe("1 lb shredded chicken");
    // alternative_search_terms("shredded chicken", "1 lb") plus the canonical term, as on the PC.
    expect(data.search_terms).toEqual(["chicken breasts", "boneless skinless chicken breasts"]);
    expect(data.alternatives.map((alt) => [alt.upc, alt.search_term, alt.estimated_cost])).toEqual([
      ["c1", "chicken breasts", 5],
      ["c2", "chicken breasts", null],
    ]);
  });
});

describe("POST /api/plan", () => {
  async function saveRecipe(title, ingredients, servings) {
    const { data } = await request("POST", "/api/recipes/custom", { title, ingredients, servings });
    return data.saved_recipe.id;
  }

  // Same scenario as the parity check against api.build_meal_plan (identical JSON on 2026-12-17).
  async function planScenario() {
    kroger.catalog["ground beef"] = [product("b", "Ground Beef 80/20", "1 lb", 5.0)];
    kroger.catalog["pinto beans"] = [product("pb", "Kroger Pinto Beans", "15.5 oz", 1.0)];
    kroger.catalog["shredded cheddar cheese"] = [product("ch", "Kroger Shredded Sharp Cheddar Cheese", "8 oz", 2.49)];
    const chili = await saveRecipe("Chili", [
      "1 lb ground beef", "1 onion, diced", "1 tsp kosher salt", "2 15-ounce cans pinto beans", "1/3 cup water",
    ], "4-6");
    const tacos = await saveRecipe("Tacos", ["8 oz ground beef", "1 diced onion", "1 1/2 cups shredded cheddar cheese"], "");
    return { chili, tacos };
  }

  it("scales, merges meals, and splits matched, unmatched and skipped seasonings", async () => {
    const { chili, tacos } = await planScenario();
    const { status, data } = await request("POST", "/api/plan", {
      store_id: "S1", recipe_ids: [tacos, chili], recipe_scales: { [chili]: 2, [tacos]: 1 },
    });
    expect(status).toBe(200);
    expect(data.meals).toEqual([
      { id: chili, title: "Chili (×2)", scale: 2, servings: "8-12 servings" },
      { id: tacos, title: "Tacos", scale: 1, servings: "" },
    ]);
    const beef = data.matched.find((row) => row.name === "ground beef");
    expect(beef).toMatchObject({
      meals: ["Chili (×2)", "Tacos"], amount: "1134 g", amount_text: "2 lb + 8 oz", organic_filter: null,
    });
    expect(beef.product).toMatchObject({ upc: "b", quantity: 3, estimated_cost: 15 });
    expect(data.matched.find((row) => row.name === "pinto beans")).toMatchObject({ amount: "4 15-ounce cans" });
    expect(data.unmatched.map((row) => [row.ingredient, row.meals])).toEqual([
      ["2 + 1 onion, diced", ["Chili (×2)", "Tacos"]],
      ["2/3 cup water", ["Chili (×2)"]],
    ]);
    expect(data.skipped_seasonings.map((row) => row.ingredient)).toEqual(["2 tsp kosher salt"]);
    // Cheddar in cups can't be compared with an 8 oz bag, so one package is costed.
    expect(data.estimated_total).toBe(21.49);
  });

  it("validates the request and reports missing recipes and credentials", async () => {
    const { chili } = await planScenario();
    const bad = [
      { store_id: "S1", recipe_ids: [] },
      { store_id: "S1", recipe_ids: Array.from({ length: 15 }, (_, index) => index + 1) },
      { store_id: "S1", recipe_ids: ["one"] },
      { store_id: "S1", recipe_ids: [chili], recipe_scales: { [chili]: 5 } },
      { store_id: "S1", recipe_ids: [chili], recipe_scales: { x: 2 } },
      { store_id: "", recipe_ids: [chili] },
      { store_id: "S1", recipe_ids: [chili], skip_pantry_seasonings: "yes" },
    ];
    for (const body of bad) expect((await request("POST", "/api/plan", body)).status).toBe(422);
    expect(await request("POST", "/api/plan", { store_id: "S1", recipe_ids: [999] }))
      .toEqual({ status: 404, data: { detail: "None of the selected recipes were found." } });
    secretValues.clear();
    expect((await request("POST", "/api/plan", { store_id: "S1", recipe_ids: [chili] })).status).toBe(503);
  });
});

describe("Dillons account sign-in", () => {
  async function startSignIn() {
    const { status, data } = await request("POST", "/api/kroger/account/connect", { return_to: "https://localhost" });
    expect(status).toBe(200);
    return new URL(data.authorize_url);
  }

  it("signs in with state and PKCE and keeps tokens out of responses", async () => {
    expect((await request("GET", "/api/kroger/account")).data)
      .toEqual({ connected: false, redirect_uri: "com.supperrun.app://callback" });

    const authorize = await startSignIn();
    expect(`${authorize.origin}${authorize.pathname}`).toBe(`${KROGER_BASE_URL}/connect/oauth2/authorize`);
    const pending = JSON.parse(secretValues.get(KROGER_SIGNIN_SETTING));
    expect(Object.fromEntries(authorize.searchParams)).toEqual({
      scope: "cart.basic:write",
      response_type: "code",
      client_id: "app-id",
      redirect_uri: "com.supperrun.app://callback",
      state: pending.state,
      code_challenge: await pkceChallenge(pending.code_verifier),
      code_challenge_method: "S256",
    });
    expect(pending.state).toMatch(/^[A-Za-z0-9_-]{32}$/);
    expect(pending.code_verifier).toMatch(/^[A-Za-z0-9_-]{64}$/);

    const finished = await request("POST", "/api/kroger/callback", { state: pending.state, code: "good-code" });
    expect(finished).toEqual({ status: 200, data: { kroger_account: "connected" } });
    const exchange = kroger.requests.find((entry) => String(entry.data).includes("authorization_code"));
    expect(exchange.authorization).toBe(`Basic ${btoa("app-id:app-secret")}`);
    expect(Object.fromEntries(new URLSearchParams(exchange.data))).toEqual({
      grant_type: "authorization_code",
      code: "good-code",
      redirect_uri: "com.supperrun.app://callback",
      code_verifier: pending.code_verifier,
    });
    const tokens = JSON.parse(secretValues.get(KROGER_ACCOUNT_SETTING));
    expect(tokens).toMatchObject({ access_token: "acct-1", refresh_token: "refresh-1" });
    expect(tokens.expires_at).toBeGreaterThan(Date.now() / 1000 + 1700);
    expect(secretValues.has(KROGER_SIGNIN_SETTING)).toBe(false);

    const status = await request("GET", "/api/kroger/account");
    expect(status.data.connected).toBe(true);
    expect(JSON.stringify([finished, status])).not.toMatch(/acct-1|refresh-1/);

    expect((await request("DELETE", "/api/kroger/account")).data).toEqual({ connected: false });
    expect(secretValues.has(KROGER_ACCOUNT_SETTING)).toBe(false);
  });

  it("rejects stray, replayed and expired callbacks", async () => {
    const expired = { status: 400, data: { detail: "This sign-in link expired. Start again from Settings." } };
    expect(await request("POST", "/api/kroger/callback", { state: "x", code: "good-code" })).toEqual(expired);

    await startSignIn();
    const pending = JSON.parse(secretValues.get(KROGER_SIGNIN_SETTING));
    // Someone else's state does not cancel the sign-in in progress.
    expect(await request("POST", "/api/kroger/callback", { state: "forged", code: "good-code" })).toEqual(expired);
    expect(await request("POST", "/api/kroger/callback", { state: pending.state, error: "access_denied" }))
      .toEqual({ status: 200, data: { kroger_account: "denied" } });
    expect(await request("POST", "/api/kroger/callback", { state: pending.state, code: "good-code" })).toEqual(expired);

    await startSignIn();
    const old = JSON.parse(secretValues.get(KROGER_SIGNIN_SETTING));
    secretValues.set(KROGER_SIGNIN_SETTING, JSON.stringify({ ...old, created_at: Date.now() - 11 * 60 * 1000 }));
    expect(await request("POST", "/api/kroger/callback", { state: old.state, code: "good-code" })).toEqual(expired);

    await startSignIn();
    const badCode = JSON.parse(secretValues.get(KROGER_SIGNIN_SETTING));
    expect((await request("POST", "/api/kroger/callback", { state: badCode.state, code: "wrong" })).data)
      .toEqual({ kroger_account: "error" });
    expect(secretValues.has(KROGER_ACCOUNT_SETTING)).toBe(false);
  });

  it("needs app credentials to start", async () => {
    secretValues.clear();
    expect((await request("POST", "/api/kroger/account/connect", {})).status).toBe(503);
  });
});

describe("POST /api/cart/add", () => {
  const lines = { items: [{ upc: "0001111041700", quantity: 2 }, { upc: "00011110417" }] };

  function linkAccount(tokens = {}) {
    secretValues.set(KROGER_ACCOUNT_SETTING, JSON.stringify({
      access_token: "acct-1", refresh_token: "refresh-1", expires_at: Date.now() / 1000 + 1800, ...tokens,
    }));
  }

  it("adds items with the shopper token", async () => {
    linkAccount();
    expect(await request("POST", "/api/cart/add", lines)).toEqual({ status: 200, data: { added: 2, packages: 3 } });
    expect(kroger.carts).toEqual([{
      method: "PUT",
      token: "acct-1",
      data: { items: [
        { upc: "0001111041700", quantity: 2, modality: "PICKUP" },
        { upc: "00011110417", quantity: 1, modality: "PICKUP" },
      ] },
    }]);
  });

  it("refreshes an expiring token first and keeps the refresh token", async () => {
    linkAccount({ expires_at: Date.now() / 1000 + 30 });
    expect((await request("POST", "/api/cart/add", lines)).status).toBe(200);
    expect(kroger.carts.map((cart) => cart.token)).toEqual(["acct-r1"]);
    expect(JSON.parse(secretValues.get(KROGER_ACCOUNT_SETTING))).toMatchObject({ access_token: "acct-r1", refresh_token: "refresh-1" });
  });

  it("retries once with a refreshed token when Kroger rejects the token", async () => {
    linkAccount();
    kroger.revokedTokens.add("acct-1");
    expect((await request("POST", "/api/cart/add", lines)).status).toBe(200);
    expect(kroger.refreshes).toBe(1);

    kroger.revokedTokens.add("acct-r1");
    kroger.revokedTokens.add("acct-r2");
    expect(await request("POST", "/api/cart/add", lines)).toEqual({
      status: 401, data: { detail: "Dillons rejected your sign-in. Reconnect your account in Settings." },
    });
    expect(secretValues.has(KROGER_ACCOUNT_SETTING)).toBe(false);
  });

  it("asks to reconnect when the refresh token is rejected or missing", async () => {
    const expiredSignIn = { status: 401, data: { detail: "Your Dillons sign-in expired. Reconnect it in Settings." } };
    linkAccount({ expires_at: 0 });
    kroger.refreshStatus = 400;
    expect(await request("POST", "/api/cart/add", lines)).toEqual(expiredSignIn);
    expect(secretValues.has(KROGER_ACCOUNT_SETTING)).toBe(false);

    linkAccount({ expires_at: 0, refresh_token: null });
    expect(await request("POST", "/api/cart/add", lines)).toEqual(expiredSignIn);
    expect(await request("POST", "/api/cart/add", lines)).toEqual({
      status: 401, data: { detail: "Connect your Dillons account in Settings first." },
    });
  });

  it("refreshes once for parallel requests", async () => {
    linkAccount({ expires_at: 0 });
    const results = await Promise.all([1, 2, 3].map(() => request("POST", "/api/cart/add", lines)));
    expect(results.map((result) => result.status)).toEqual([200, 200, 200]);
    expect(kroger.refreshes).toBe(1);
  });

  it("validates items and reports Kroger failures", async () => {
    linkAccount();
    for (const body of [
      { items: [] },
      { items: [{ upc: "123" }] },
      { items: [{ upc: "0001111041700", quantity: 0 }] },
      { items: [{ upc: "0001111041700", quantity: 1.5 }] },
      { items: [{ upc: "0001111041700" }], modality: "SHIP" },
      { items: Array.from({ length: 101 }, () => ({ upc: "0001111041700" })) },
    ]) {
      expect((await request("POST", "/api/cart/add", body)).status).toBe(422);
    }
    kroger.cartStatus = 500;
    expect(await request("POST", "/api/cart/add", lines))
      .toEqual({ status: 502, data: { detail: "Dillons could not add the items to your cart." } });
  });
});
