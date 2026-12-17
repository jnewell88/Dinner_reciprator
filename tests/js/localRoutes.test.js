import initSqlJs from "sql.js";
import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import { setDatabaseFactory, getDatabase } from "../../src/local/database.js";
import { handleLocalRequest, saveRecipeRecord } from "../../src/local/routes.js";
import {
  KROGER_ACCOUNT_SETTING,
  KROGER_APP_SETTING,
  saveKrogerAccountTokens,
  setSecretStoreFactory,
} from "../../src/local/secrets.js";

let SQL;
let secretValues;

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

function memorySecretStore() {
  return {
    get: async (key) => (secretValues.has(key) ? secretValues.get(key) : null),
    set: async (key, value) => { secretValues.set(key, value); },
    remove: async (key) => secretValues.delete(key),
  };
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
  secretValues = new Map();
  setDatabaseFactory(async () => sqlJsAdapter());
  setSecretStoreFactory(async () => memorySecretStore());
});

describe("routing", () => {
  it("leaves routes that are not ported to the network backend", async () => {
    // The PC's browser callback is a GET redirect; the phone finishes sign-in with POST.
    expect(await handleLocalRequest("/api/kroger/callback?state=x&code=y", { method: "GET" })).toBeNull();
    expect(await handleLocalRequest("/api/unknown", { method: "POST", body: "{}" })).toBeNull();
    expect(await handleLocalRequest("/api/settings/kroger", { method: "POST" })).toBeNull();
  });

  it("rejects a malformed JSON body", async () => {
    const response = await handleLocalRequest("/api/preferences/store", { method: "PUT", body: "{" });
    expect(response.status).toBe(422);
  });
});

describe("Kroger credential settings", () => {
  it("saves credentials without echoing them", async () => {
    expect(await request("GET", "/api/settings/kroger")).toEqual({ status: 200, data: { configured: false } });

    const saved = await request("PUT", "/api/settings/kroger", { client_id: " app-id ", client_secret: "s3cret" });
    expect(saved).toEqual({ status: 200, data: { configured: true } });
    expect(JSON.stringify(saved.data)).not.toContain("s3cret");
    expect(JSON.parse(secretValues.get(KROGER_APP_SETTING))).toEqual({ client_id: "app-id", client_secret: "s3cret" });

    expect((await request("GET", "/api/settings/kroger")).data).toEqual({ configured: true });
  });

  it("clears shopper tokens only when the client ID changes", async () => {
    await request("PUT", "/api/settings/kroger", { client_id: "app-id", client_secret: "one" });
    await saveKrogerAccountTokens({ access_token: "a", refresh_token: "r", expires_at: 1 });

    await request("PUT", "/api/settings/kroger", { client_id: "app-id", client_secret: "two" });
    expect(secretValues.has(KROGER_ACCOUNT_SETTING)).toBe(true);

    await request("PUT", "/api/settings/kroger", { client_id: "other-app", client_secret: "three" });
    expect(secretValues.has(KROGER_ACCOUNT_SETTING)).toBe(false);
  });

  it("deletes app credentials and shopper tokens", async () => {
    await request("PUT", "/api/settings/kroger", { client_id: "app-id", client_secret: "one" });
    await saveKrogerAccountTokens({ access_token: "a" });
    expect(await request("DELETE", "/api/settings/kroger")).toEqual({ status: 200, data: { configured: false } });
    expect(secretValues.size).toBe(0);
  });

  it("validates the request", async () => {
    expect((await request("PUT", "/api/settings/kroger", { client_id: "", client_secret: "x" })).status).toBe(422);
    expect((await request("PUT", "/api/settings/kroger", { client_id: "id" })).status).toBe(422);
    expect(secretValues.size).toBe(0);
  });

  it("reports an unavailable or corrupted store as 503", async () => {
    secretValues.set(KROGER_APP_SETTING, "not json");
    const corrupted = await request("GET", "/api/settings/kroger");
    expect(corrupted.status).toBe(503);

    setSecretStoreFactory(async () => { throw new Error("keystore locked"); });
    const unavailable = await request("GET", "/api/settings/kroger");
    expect(unavailable.status).toBe(503);
    expect(unavailable.data.detail).not.toContain("keystore locked");
  });
});

describe("store preference", () => {
  it("round-trips a valid store and rejects an invalid one", async () => {
    expect((await request("GET", "/api/preferences/store")).data).toEqual({ store: null });
    const store = { id: "02400752", name: "Dillons Marketplace" };
    expect((await request("PUT", "/api/preferences/store", store)).data).toEqual({ store });
    expect((await request("GET", "/api/preferences/store")).data).toEqual({ store });
    expect((await request("PUT", "/api/preferences/store", { id: "no spaces", name: "x" })).status).toBe(422);
  });
});

describe("saved and custom recipes", () => {
  const custom = {
    title: "  Weeknight   Chili ",
    servings: "6",
    ingredients: ["1.5 lbs ground beef", "  ", "2 15-ounce cans  black beans"],
    instructions: ["Brown the beef.", "", "Simmer."],
  };

  it("creates, lists, edits, and deletes a custom recipe", async () => {
    const created = await request("POST", "/api/recipes/custom", custom);
    expect(created.status).toBe(200);
    const recipe = created.data.saved_recipe;
    expect(recipe).toMatchObject({
      source: "custom",
      title: "Weeknight Chili",
      url: "",
      servings: "6 servings",
      ingredients: [
        { name: "ground beef", amount: "1 1/2 lbs" },
        { name: "black beans", amount: "2 15-ounce cans" },
      ],
      instructions: ["Brown the beef.", "Simmer."],
    });
    expect(recipe.saved_at).toMatch(/\+00:00$/);

    const edited = await request("PUT", `/api/recipes/custom/${recipe.id}`, { ...custom, title: "Chili", servings: "" });
    expect(edited.data.saved_recipe).toMatchObject({ id: recipe.id, title: "Chili", servings: "" });

    const listed = await request("GET", "/api/recipes/saved");
    expect(listed.data.recipes.map((item) => item.title)).toEqual(["Chili"]);

    expect(await request("DELETE", `/api/recipes/saved/${recipe.id}`)).toEqual({ status: 200, data: { deleted: true } });
    expect((await request("DELETE", `/api/recipes/saved/${recipe.id}`)).status).toBe(404);
    expect((await request("GET", "/api/recipes/saved")).data).toEqual({ recipes: [] });
  });

  it("lists recipes newest first", async () => {
    await request("POST", "/api/recipes/custom", { ...custom, title: "First" });
    await request("POST", "/api/recipes/custom", { ...custom, title: "Second" });
    const titles = (await request("GET", "/api/recipes/saved")).data.recipes.map((item) => item.title);
    expect(titles).toEqual(["Second", "First"]);
  });

  it("only edits custom recipes", async () => {
    const imported = await saveRecipeRecord("allrecipes", "123", {
      title: "Imported", url: "https://www.allrecipes.com/recipe/123/", ingredients: [], instructions: [],
    });
    expect((await request("PUT", `/api/recipes/custom/${imported.id}`, custom)).status).toBe(400);
    expect((await request("PUT", "/api/recipes/custom/9999", custom)).status).toBe(404);
    expect((await request("PUT", "/api/recipes/custom/abc", custom)).status).toBe(422);
  });

  it("updates an imported recipe in place on re-save", async () => {
    const first = await saveRecipeRecord("allrecipes", "123", { title: "Old", url: "u", ingredients: [], instructions: [] });
    const second = await saveRecipeRecord("allrecipes", "123", { title: "New", url: "u", ingredients: [], instructions: ["Step"] });
    expect(second).toMatchObject({ id: first.id, title: "New", instructions: ["Step"] });
    const database = await getDatabase();
    expect(await database.query("SELECT COUNT(*) AS count FROM saved_recipes")).toEqual([{ count: 1 }]);
  });

  it("validates custom recipe input like the Python API", async () => {
    const cases = [
      [{ ...custom, title: "   " }, "Give the recipe a name."],
      [{ ...custom, ingredients: [" "] }, "Add at least one ingredient."],
      [{ ...custom, ingredients: ["x".repeat(1001)] }, "Each line must be 1000 characters or fewer."],
    ];
    for (const [body, detail] of cases) {
      expect(await request("POST", "/api/recipes/custom", body)).toEqual({ status: 422, data: { detail } });
    }
    expect((await request("POST", "/api/recipes/custom", { title: "x" })).status).toBe(422);
    expect((await request("POST", "/api/recipes/custom", { ...custom, title: "x".repeat(201) })).status).toBe(422);
  });
});
