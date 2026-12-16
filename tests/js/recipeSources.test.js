import { gzipSync } from "node:zlib";
import initSqlJs from "sql.js";
import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import { setDatabaseFactory } from "../../src/local/database.js";
import { setHttpTransport } from "../../src/local/http.js";
import {
  jsonLdBlocks,
  loadPioneerWomanIndex,
  parsePioneerWomanSitemap,
  rankPioneerWomanRecipes,
  recipeSearchLinks,
  resetPioneerWomanIndex,
} from "../../src/local/recipeSources.js";
import { handleLocalRequest } from "../../src/local/routes.js";
import { setSecretStoreFactory } from "../../src/local/secrets.js";

let SQL;
let pages;
let requests;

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

// pages: url (plus "?key=value" params, sorted) -> response data, or a number for an HTTP status.
function fakeTransport({ url, params }) {
  const query = new URLSearchParams(Object.entries(params || {}).sort()).toString();
  const key = query ? `${url}?${query}` : url;
  requests.push(key);
  if (!(key in pages)) return Promise.reject(new Error(`offline: ${key}`));
  const page = pages[key];
  return Promise.resolve(typeof page === "number" ? { status: page, data: "" } : { status: 200, data: page });
}

async function request(method, path, body) {
  const options = { method };
  if (body !== undefined) options.body = JSON.stringify(body);
  const response = await handleLocalRequest(path, options);
  return { status: response.status, data: await response.json() };
}

const RECIPE_PAGE = `<!DOCTYPE html><html><head>
<script type="application/ld+json; charset=utf-8">{"@context":"https://schema.org","@graph":[
  {"@type":"WebPage","name":"Page"},
  {"@type":["Recipe","NewsArticle"],"name":"Weeknight Chili","recipeYield":["6","6 servings"],
   "recipeIngredient":["1.5 lbs ground beef","1 tsp kosher salt","2 15-ounce cans black beans",""],
   "recipeInstructions":[{"@type":"HowToStep","text":"Brown the beef."},{"@type":"HowToStep","text":"Simmer &amp; serve."}]}
]}</script>
<script type="application/ld+json">{not valid json</script>
</head><body><p>Chili</p></body></html>`;

beforeAll(async () => {
  SQL = await initSqlJs();
});

beforeEach(() => {
  pages = {};
  requests = [];
  setHttpTransport(fakeTransport);
  setDatabaseFactory(async () => sqlJsAdapter());
  setSecretStoreFactory(async () => ({ get: async () => null, set: async () => {}, remove: async () => true }));
  resetPioneerWomanIndex();
});

describe("HTML parsing", () => {
  it("collects JSON-LD script blocks only", () => {
    const blocks = jsonLdBlocks(RECIPE_PAGE + '<script>var x = "<b>";</script><SCRIPT TYPE="application/ld+json">[1]</SCRIPT>');
    expect(blocks).toHaveLength(3);
    expect(blocks[1]).toBe("{not valid json");
    expect(blocks[2]).toBe("[1]");
  });

  it("titles links from their h3, falling back to the link text", () => {
    const html = `
      <a href="/recipe/1/one/"><img src="x.jpg"/><h3>Mac &amp; Cheese</h3><span>Save Recipe</span></a>
      <a href="https://www.allrecipes.com/recipe/2/two/">Save Recipe <!-- c --> Two&rsquo;s Chili 1,234 Ratings</a>
      <a>no href</a>`;
    expect(recipeSearchLinks(html)).toEqual([
      ["/recipe/1/one/", "Mac & Cheese"],
      ["https://www.allrecipes.com/recipe/2/two/", "Save Recipe Two’s Chili 1,234 Ratings"],
    ]);
  });
});

describe("The Pioneer Woman sitemap", () => {
  const SITEMAP = `<?xml version="1.0"?><urlset>
    <url><loc>https://www.thepioneerwoman.com/food-cooking/recipes/a1/beef-chili-recipe/</loc>
      <image:image><image:loc>https://hips.hearstapps.com/chili.jpg?a=1&amp;b=2</image:loc></image:image></url>
    <url><loc>https://www.thepioneerwoman.com/food-cooking/recipes/a2/best-white-chicken-chili/</loc></url>
    <url><loc>https://www.thepioneerwoman.com/food-cooking/meals-menus/a3/chili-ideas/</loc></url>
    <url><loc>http://www.thepioneerwoman.com/food-cooking/recipes/a4/chili/</loc></url>
  </urlset>`;

  it("parses recipe URLs into titled, tokenized entries", () => {
    const recipes = parsePioneerWomanSitemap(SITEMAP);
    expect(recipes.map((recipe) => recipe.title)).toEqual(["Beef Chili", "Best White Chicken Chili"]);
    expect(recipes[0].image).toBe("https://hips.hearstapps.com/chili.jpg?a=1&b=2");
    expect(rankPioneerWomanRecipes("easy chili", recipes).map((recipe) => recipe.title)).toEqual([
      "Beef Chili",
      "Best White Chicken Chili",
    ]);
    expect(rankPioneerWomanRecipes("recipes", recipes)).toEqual([]);
  });

  it("downloads gzipped sitemaps once and caches them for a day", async () => {
    pages["https://www.thepioneerwoman.com/sitemap_index.xml"] = `<sitemapindex>
      <sitemap><loc>https://www.thepioneerwoman.com/en/sitemaps/content.2020.xml.gz</loc></sitemap>
      <sitemap><loc>https://www.thepioneerwoman.com/en/sitemaps/sections.xml</loc></sitemap>
      <sitemap><loc>https://evil.example/sitemaps/content.1.xml</loc></sitemap></sitemapindex>`;
    // Native CapacitorHttp returns binary bodies as base64.
    pages["https://www.thepioneerwoman.com/en/sitemaps/content.2020.xml.gz"] =
      gzipSync(Buffer.from(SITEMAP)).toString("base64");

    const [first, second] = await Promise.all([loadPioneerWomanIndex(), loadPioneerWomanIndex()]);
    expect(first).toHaveLength(2);
    expect(second).toBe(first);
    await loadPioneerWomanIndex();
    expect(requests).toEqual([
      "https://www.thepioneerwoman.com/sitemap_index.xml",
      "https://www.thepioneerwoman.com/en/sitemaps/content.2020.xml.gz",
    ]);
    await loadPioneerWomanIndex(Date.now() + 25 * 60 * 60 * 1000);
    expect(requests).toHaveLength(4);
  });
});

describe("POST /api/recipes/search", () => {
  it("searches each meal and source, reporting failures per source", async () => {
    await request("POST", "/api/recipes/custom", { title: "Grandma's Chili", ingredients: ["1 lb beef"] });
    pages["https://www.themealdb.com/api/json/v1/1/search.php?s=chili"] = {
      meals: [{ idMeal: "52775", strMeal: "Vegan Chili", strSource: "", strMealThumb: "thumb.jpg" }],
    };
    pages["https://www.budgetbytes.com/wp-json/wp/v2/search?per_page=5&search=chili"] = JSON.stringify([
      { id: 7, title: "Crockpot Chili", url: "https://www.budgetbytes.com/crockpot-chili/", subtype: "post" },
      { id: 8, title: "Chili category", url: "https://www.budgetbytes.com/category/chili/", subtype: "category" },
    ]);
    pages["https://www.allrecipes.com/search?q=chili"] = 403;

    const { status, data } = await request("POST", "/api/recipes/search", {
      meals: [" chili ", "chili", ""],
      sources: ["custom", "themealdb", "budgetbytes", "allrecipes", "pioneerwoman"],
    });
    expect(status).toBe(200);
    expect(data.results).toHaveLength(1);
    const bySource = Object.fromEntries(data.results[0].sources.map((source) => [source.source, source]));
    expect(data.results[0].sources.map((source) => source.source)).toEqual([
      "custom", "themealdb", "budgetbytes", "allrecipes", "pioneerwoman",
    ]);
    expect(bySource.custom).toMatchObject({ name: "Your recipes", status: "found", recipes: [{ title: "Grandma's Chili", url: "" }] });
    expect(bySource.themealdb.recipes).toEqual([
      { id: "52775", title: "Vegan Chili", url: "https://www.themealdb.com/meal/52775", image: "thumb.jpg" },
    ]);
    expect(bySource.budgetbytes.recipes).toEqual([
      { id: 7, title: "Crockpot Chili", url: "https://www.budgetbytes.com/crockpot-chili/" },
    ]);
    expect(bySource.allrecipes).toMatchObject({ status: "error", recipes: [] });
    expect(bySource.pioneerwoman).toMatchObject({ status: "error", recipes: [] });
  });

  it("validates the request", async () => {
    expect((await request("POST", "/api/recipes/search", { meals: [" "] })).data.detail).toBe("Add at least one meal to search.");
    expect((await request("POST", "/api/recipes/search", { meals: ["x"], sources: ["nope"] })).status).toBe(422);
    expect((await request("POST", "/api/recipes/search", { meals: Array(11).fill("x") })).status).toBe(422);
  });
});

describe("POST /api/recipes/import", () => {
  const url = "https://www.budgetbytes.com/weeknight-chili/";

  it("imports a recipe card, saves it, and splits pantry seasonings", async () => {
    pages[url] = RECIPE_PAGE;
    const { status, data } = await request("POST", "/api/recipes/import", { source: "budgetbytes", recipe_id: url });
    expect(status).toBe(200);
    expect(data).toMatchObject({
      title: "Weeknight Chili",
      url,
      servings: "6 servings",
      instructions: ["Brown the beef.", "Simmer & serve."],
      shopping_ingredients: [
        { name: "ground beef", amount: "1 1/2 lbs" },
        { name: "black beans", amount: "2 15-ounce cans" },
      ],
      excluded_seasonings: ["kosher salt"],
      excluded_ingredients: [{ name: "kosher salt", amount: "1 tsp" }],
      saved_recipe: { source: "budgetbytes", title: "Weeknight Chili", url },
    });
    const saved = (await request("GET", "/api/recipes/saved")).data.recipes;
    expect(saved).toHaveLength(1);
    expect(saved[0].ingredients).toHaveLength(3);
  });

  it("keeps seasonings on the list when asked", async () => {
    pages[url] = RECIPE_PAGE;
    const { data } = await request("POST", "/api/recipes/import", {
      source: "budgetbytes", recipe_id: url, skip_pantry_seasonings: false,
    });
    expect(data.shopping_ingredients).toHaveLength(3);
    expect(data.excluded_ingredients).toEqual([]);
  });

  it("imports TheMealDB by id", async () => {
    pages["https://www.themealdb.com/api/json/v1/1/lookup.php?i=52775"] = {
      meals: [{
        strMeal: "Vegan Chili", strSource: null, strInstructions: "Cook.\r\nEat.",
        strIngredient1: "Large Eggs", strMeasure1: "2 large", strIngredient2: " ", strIngredient3: "Rice", strMeasure3: "0.5 cup",
      }],
    };
    const { data } = await request("POST", "/api/recipes/import", { source: "themealdb", recipe_id: "52775" });
    expect(data).toMatchObject({
      title: "Vegan Chili",
      url: "https://www.themealdb.com/meal/52775",
      ingredients: [{ name: "Eggs", amount: "2 large" }, { name: "Rice", amount: "1/2 cup" }],
      instructions: ["Cook.", "Eat."],
      servings: "",
    });
  });

  it("builds a shopping list from a custom recipe without re-saving it", async () => {
    const created = await request("POST", "/api/recipes/custom", { title: "Toast", ingredients: ["2 slices bread", "salt"] });
    const id = String(created.data.saved_recipe.id);
    const { data } = await request("POST", "/api/recipes/import", { source: "custom", recipe_id: id });
    expect(data.shopping_ingredients).toEqual([{ name: "bread", amount: "2 slices" }]);
    expect(data.excluded_seasonings).toEqual(["salt"]);
    expect(data.saved_recipe.id).toBe(created.data.saved_recipe.id);
    expect((await request("GET", "/api/recipes/saved")).data.recipes).toHaveLength(1);
    expect((await request("POST", "/api/recipes/import", { source: "custom", recipe_id: "999" })).status).toBe(404);
  });

  it("reports errors like the PC backend", async () => {
    const importing = (body) => request("POST", "/api/recipes/import", body);
    expect((await importing({ source: "allrecipes", recipe_id: "https://evil.example/recipe/1/" })).data).toEqual({
      detail: "Only www.allrecipes.com recipe links can be imported.",
    });
    expect((await importing({ source: "allrecipes", recipe_id: "http://www.allrecipes.com/recipe/1/" })).status).toBe(422);
    expect((await importing({ source: "themealdb", recipe_id: "abc" })).status).toBe(422);
    expect((await importing({ source: "budgetbytes", recipe_id: url })).data).toEqual({
      detail: "The recipe source could not be reached.",
    });
    pages[url] = "<html><body>No card</body></html>";
    expect((await importing({ source: "budgetbytes", recipe_id: url })).status).toBe(404);
    pages["https://www.themealdb.com/api/json/v1/1/lookup.php?i=1"] = { meals: null };
    expect((await importing({ source: "themealdb", recipe_id: "1" })).data.detail).toBe("Recipe was not found on TheMealDB.");
  });
});

describe("POST /api/recipes/saved/{id}/refresh", () => {
  it("re-fetches an imported recipe and refuses custom ones", async () => {
    const url = "https://www.budgetbytes.com/weeknight-chili/";
    pages[url] = RECIPE_PAGE;
    const imported = await request("POST", "/api/recipes/import", { source: "budgetbytes", recipe_id: url });
    pages[url] = RECIPE_PAGE.replace("Weeknight Chili", "Better Chili");
    const refreshed = await request("POST", `/api/recipes/saved/${imported.data.saved_recipe.id}/refresh`);
    expect(refreshed.data.saved_recipe).toMatchObject({ id: imported.data.saved_recipe.id, title: "Better Chili" });

    const custom = await request("POST", "/api/recipes/custom", { title: "Toast", ingredients: ["bread"] });
    expect((await request("POST", `/api/recipes/saved/${custom.data.saved_recipe.id}/refresh`)).status).toBe(400);
    expect((await request("POST", "/api/recipes/saved/999/refresh")).status).toBe(404);
  });
});
