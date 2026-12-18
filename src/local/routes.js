// On-device implementation of FastAPI routes, served through apiFetch() in the Android app.
// Each handler mirrors the route of the same path in api.py: same status codes and JSON shapes,
// errors as { detail: "..." }. Routes not listed here still go to the network backend.

import { getDatabase } from "./database.js";
import { SourceUnavailableError } from "./http.js";
import { KrogerAuthenticationError, KrogerClient } from "./kroger.js";
import {
  KROGER_APP_REDIRECT_URI,
  KrogerAccountAuthorizationError,
  accountAccessToken,
  accountAuthorizationUrl,
  addItemsToCart,
  exchangeAccountCode,
  pkceChallenge,
  randomUrlSafe,
} from "./krogerAccount.js";
import {
  alternativeSearchTerms,
  ingredientLabel,
  parseProductFilters,
  productSearchTerm,
  searchIngredientProducts,
  serializeProduct,
} from "./products.js";
import { HttpError } from "./errors.js";
import { planItems, pyRound, scaleAmount, scaleServings } from "./plan.js";
import {
  RECIPE_SOURCES,
  importRecipeIngredients,
  queryTokenSet,
  searchRecipeSource,
} from "./recipeSources.js";
import {
  collapseWhitespace,
  isGenericPantrySeasoning,
  normalizeRecipeYield,
  parseIngredientLine,
  searchTokens,
  splitRecipeShoppingIngredients,
} from "./recipeText.js";
import {
  SecureCredentialError,
  clearKrogerAccountTokens,
  clearKrogerCredentials,
  clearPendingKrogerSignIn,
  loadKrogerAccountTokens,
  loadKrogerCredentials,
  loadPendingKrogerSignIn,
  saveKrogerAccountTokens,
  saveKrogerCredentials,
  savePendingKrogerSignIn,
} from "./secrets.js";

export { HttpError };

const CUSTOM_RECIPE_SOURCE = "custom";

function requireString(body, field, { min = 0, max, label = field } = {}) {
  const value = body?.[field];
  if (typeof value !== "string" || value.length < min || (max !== undefined && value.length > max)) {
    throw new HttpError(422, `Invalid ${label}.`);
  }
  return value;
}

function requireRecipeId(text) {
  if (!/^\d+$/.test(text)) throw new HttpError(422, "Invalid recipe id.");
  return Number(text);
}

// Same format as Python's datetime.now(timezone.utc).isoformat(), so saved_at sorts alike.
function utcTimestamp() {
  return new Date().toISOString().replace("Z", "+00:00");
}

function randomHex(bytes = 16) {
  const values = new Uint8Array(bytes);
  globalThis.crypto.getRandomValues(values);
  return Array.from(values, (value) => value.toString(16).padStart(2, "0")).join("");
}

// --- Kroger app credentials (Settings tab) ---

async function getKrogerSettings() {
  return { configured: (await loadKrogerCredentials()) !== null };
}

async function putKrogerSettings(body) {
  const clientId = requireString(body, "client_id", { min: 1, max: 500, label: "client ID" }).trim();
  const clientSecret = requireString(body, "client_secret", { min: 1, max: 2000, label: "client secret" });
  const previous = await loadKrogerCredentials();
  if (previous === null || previous.clientId !== clientId) {
    // Account tokens belong to the old Kroger app; they cannot be refreshed with new credentials.
    await clearKrogerAccountTokens();
  }
  await saveKrogerCredentials(clientId, clientSecret);
  return { configured: true };
}

async function deleteKrogerSettings() {
  await clearKrogerAccountTokens();
  await clearKrogerCredentials();
  return { configured: false };
}

// --- Preferences ---

function validStore(value) {
  if (!value || typeof value !== "object") return null;
  const { id, name } = value;
  if (typeof id !== "string" || !/^[A-Za-z0-9]{1,20}$/.test(id)) return null;
  if (typeof name !== "string" || name.length < 1 || name.length > 200) return null;
  return { id, name };
}

async function getStorePreference() {
  const database = await getDatabase();
  const [row] = await database.query("SELECT value FROM preferences WHERE name = 'store'");
  if (!row) return { store: null };
  try {
    return { store: validStore(JSON.parse(row.value)) };
  } catch {
    return { store: null };
  }
}

async function putStorePreference(body) {
  const store = validStore(body);
  if (!store) throw new HttpError(422, "Invalid store.");
  const database = await getDatabase();
  await database.run(
    "INSERT INTO preferences(name, value) VALUES('store', ?) " +
      "ON CONFLICT(name) DO UPDATE SET value = excluded.value",
    [JSON.stringify(store)],
  );
  return { store };
}

// --- Saved recipes ---

export function serializeSavedRecipe(row) {
  return {
    id: row.id,
    source: row.source,
    title: row.title,
    url: row.url,
    ingredients: JSON.parse(row.ingredients_json),
    instructions: JSON.parse(row.instructions_json),
    servings: row.servings ?? "",
    saved_at: row.saved_at,
  };
}

export async function saveRecipeRecord(source, sourceRecipeId, recipe) {
  const database = await getDatabase();
  await database.run(
    `INSERT INTO saved_recipes
      (source, source_recipe_id, title, url, ingredients_json, instructions_json, servings, saved_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(source, source_recipe_id) DO UPDATE SET
        title = excluded.title,
        url = excluded.url,
        ingredients_json = excluded.ingredients_json,
        instructions_json = excluded.instructions_json,
        servings = excluded.servings`,
    [
      source,
      sourceRecipeId,
      recipe.title,
      recipe.url,
      JSON.stringify(recipe.ingredients),
      JSON.stringify(recipe.instructions),
      recipe.servings || "",
      utcTimestamp(),
    ],
  );
  const [row] = await database.query(
    "SELECT * FROM saved_recipes WHERE source = ? AND source_recipe_id = ?",
    [source, sourceRecipeId],
  );
  return serializeSavedRecipe(row);
}

async function listSavedRecipes() {
  const database = await getDatabase();
  const rows = await database.query("SELECT * FROM saved_recipes ORDER BY saved_at DESC, id DESC");
  return { recipes: rows.map(serializeSavedRecipe) };
}

function cleanLines(body, field, { required }) {
  const lines = body?.[field] ?? (required ? undefined : []);
  if (!Array.isArray(lines) || lines.length > 100 || lines.some((line) => typeof line !== "string")) {
    throw new HttpError(422, `Invalid ${field}.`);
  }
  const cleaned = lines.map(collapseWhitespace);
  if (cleaned.some((line) => line.length > 1000)) {
    throw new HttpError(422, "Each line must be 1000 characters or fewer.");
  }
  return cleaned.filter(Boolean);
}

// Mirrors CustomRecipeRequest validation plus custom_recipe_record() in api.py.
function customRecipeRecord(body) {
  const title = collapseWhitespace(requireString(body, "title", { min: 1, max: 200 }));
  const servings = body?.servings === undefined ? "" : requireString(body, "servings", { max: 60 });
  const ingredients = cleanLines(body, "ingredients", { required: true });
  const instructions = cleanLines(body, "instructions", { required: false });
  if (!title) throw new HttpError(422, "Give the recipe a name.");
  if (!ingredients.length) throw new HttpError(422, "Add at least one ingredient.");
  return {
    title,
    url: "",
    ingredients: ingredients.map(parseIngredientLine),
    instructions,
    servings: normalizeRecipeYield(servings.trim()),
  };
}

async function createCustomRecipe(body) {
  const recipe = customRecipeRecord(body);
  return { saved_recipe: await saveRecipeRecord(CUSTOM_RECIPE_SOURCE, randomHex(), recipe) };
}

async function savedRecipeKey(recipeId) {
  const database = await getDatabase();
  const [row] = await database.query("SELECT source, source_recipe_id FROM saved_recipes WHERE id = ?", [recipeId]);
  if (!row) throw new HttpError(404, "Saved recipe was not found.");
  return row;
}

async function updateCustomRecipe(body, idText) {
  const recipe = customRecipeRecord(body);
  const row = await savedRecipeKey(requireRecipeId(idText));
  if (row.source !== CUSTOM_RECIPE_SOURCE) throw new HttpError(400, "Only your own recipes can be edited.");
  return { saved_recipe: await saveRecipeRecord(CUSTOM_RECIPE_SOURCE, row.source_recipe_id, recipe) };
}

async function deleteSavedRecipe(_body, idText) {
  const recipeId = requireRecipeId(idText);
  const database = await getDatabase();
  const { changes } = await database.run("DELETE FROM saved_recipes WHERE id = ?", [recipeId]);
  if (!changes) throw new HttpError(404, "Saved recipe was not found.");
  return { deleted: true };
}

async function refreshSavedRecipe(_body, idText) {
  const row = await savedRecipeKey(requireRecipeId(idText));
  if (row.source === CUSTOM_RECIPE_SOURCE) throw new HttpError(400, "Your own recipes have no source to load from.");
  const recipe = await importRecipeIngredients(row.source, row.source_recipe_id);
  return { saved_recipe: await saveRecipeRecord(row.source, row.source_recipe_id, recipe) };
}

// --- Backup: move saved recipes and the chosen store between the PC and the phone ---
// Mirrors export_backup() / restore_backup() in api.py. Never includes credentials or sign-in tokens.

const BACKUP_FORMAT = "supper-run-backup";
const BACKUP_VERSION = 1;
const BACKUP_MAX_RECIPES = 1000;
const BACKUP_MAX_LINES = 300;
const BACKUP_MAX_TEXT = 10000;
const BACKUP_RECIPE_SOURCES = new Set(["themealdb", "budgetbytes", "allrecipes", "pioneerwoman", "custom"]);
const BACKUP_TIMESTAMP_PATTERN = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,6})?(?:Z|[+-]\d{2}:\d{2})?$/;
const BACKUP_INVALID = "This file is not a Supper Run backup.";

function isPlainObject(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

// Python measures str length in code points; JS .length counts UTF-16 units.
function backupText(value, maxLength, minLength = 0) {
  if (typeof value !== "string") return null;
  const length = [...value].length;
  return length >= minLength && length <= maxLength ? value : null;
}

// A validated copy of one backup recipe, or null if any field is missing or malformed.
function backupRecipe(value) {
  if (!isPlainObject(value)) return null;
  const { source, ingredients, instructions } = value;
  const sourceRecipeId = backupText(value.source_recipe_id, 500, 1);
  const title = backupText(value.title, 200, 1);
  const url = backupText(value.url, 2000);
  const servings = backupText(value.servings === undefined ? "" : value.servings, 60);
  const savedAt = backupText(value.saved_at, 40, 1);
  if (
    !BACKUP_RECIPE_SOURCES.has(source) ||
    [sourceRecipeId, title, url, servings, savedAt].includes(null) ||
    !BACKUP_TIMESTAMP_PATTERN.test(savedAt) ||
    // The saved view links to url, so only web links (or none, for your own recipes).
    (url && !/^https?:\/\//i.test(url)) ||
    !Array.isArray(ingredients) ||
    !Array.isArray(instructions) ||
    ingredients.length > BACKUP_MAX_LINES ||
    instructions.length > BACKUP_MAX_LINES
  ) {
    return null;
  }
  const cleanedIngredients = [];
  for (const ingredient of ingredients) {
    if (!isPlainObject(ingredient)) return null;
    const name = backupText(ingredient.name, BACKUP_MAX_TEXT, 1);
    const amount = backupText(ingredient.amount === undefined ? "" : ingredient.amount, BACKUP_MAX_TEXT);
    if (name === null || amount === null) return null;
    cleanedIngredients.push({ name, amount });
  }
  if (instructions.some((step) => backupText(step, BACKUP_MAX_TEXT) === null)) return null;
  return {
    source,
    source_recipe_id: sourceRecipeId,
    title,
    url,
    servings,
    saved_at: savedAt,
    ingredients: cleanedIngredients,
    instructions: [...instructions],
  };
}

async function exportBackup() {
  const database = await getDatabase();
  const rows = await database.query("SELECT * FROM saved_recipes ORDER BY saved_at, id");
  return {
    format: BACKUP_FORMAT,
    version: BACKUP_VERSION,
    exported_at: utcTimestamp(),
    store: (await getStorePreference()).store,
    recipes: rows.map((row) => ({
      source: row.source,
      source_recipe_id: row.source_recipe_id,
      title: row.title,
      url: row.url,
      servings: row.servings ?? "",
      saved_at: row.saved_at,
      ingredients: JSON.parse(row.ingredients_json),
      instructions: JSON.parse(row.instructions_json),
    })),
  };
}

// Adds the backup's recipes (replacing ones already saved from the same source) and its store.
// Nothing is deleted. The whole file is checked before anything is written.
async function restoreBackup(backup) {
  if (!isPlainObject(backup) || backup.format !== BACKUP_FORMAT) throw new HttpError(422, BACKUP_INVALID);
  const { version, recipes } = backup;
  if (!Number.isInteger(version) || version < 1) throw new HttpError(422, BACKUP_INVALID);
  if (version > BACKUP_VERSION) throw new HttpError(422, "This backup was made by a newer version of Supper Run.");
  if (!Array.isArray(recipes)) throw new HttpError(422, BACKUP_INVALID);
  if (recipes.length > BACKUP_MAX_RECIPES) {
    throw new HttpError(422, `A backup can hold at most ${BACKUP_MAX_RECIPES} recipes.`);
  }
  const cleaned = [];
  const keys = new Set();
  recipes.forEach((value, index) => {
    const recipe = backupRecipe(value);
    if (!recipe) throw new HttpError(422, `Recipe ${index + 1} in the backup is not valid.`);
    const key = JSON.stringify([recipe.source, recipe.source_recipe_id]);
    if (keys.has(key)) throw new HttpError(422, `Recipe ${index + 1} appears twice in the backup.`);
    keys.add(key);
    cleaned.push(recipe);
  });
  let store = null;
  if (backup.store !== null && backup.store !== undefined) {
    store = validStore(backup.store);
    if (!store) throw new HttpError(422, "The store in the backup is not valid.");
  }

  // The phone's database adapter has no transactions; restoring the same file again is safe.
  const database = await getDatabase();
  let added = 0;
  for (const recipe of cleaned) {
    const [exists] = await database.query(
      "SELECT 1 AS found FROM saved_recipes WHERE source = ? AND source_recipe_id = ?",
      [recipe.source, recipe.source_recipe_id],
    );
    if (!exists) added += 1;
    // Same upsert as saveRecipeRecord(), but a new row keeps the backup's saved_at.
    await database.run(
      `INSERT INTO saved_recipes
        (source, source_recipe_id, title, url, ingredients_json, instructions_json, servings, saved_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(source, source_recipe_id) DO UPDATE SET
          title = excluded.title,
          url = excluded.url,
          ingredients_json = excluded.ingredients_json,
          instructions_json = excluded.instructions_json,
          servings = excluded.servings`,
      [
        recipe.source,
        recipe.source_recipe_id,
        recipe.title,
        recipe.url,
        JSON.stringify(recipe.ingredients),
        JSON.stringify(recipe.instructions),
        recipe.servings,
        recipe.saved_at,
      ],
    );
  }
  if (store) await putStorePreference(store);
  return { added, updated: cleaned.length - added, store };
}

// --- Recipe search and import ---

// Your own saved recipes whose title contains every word of the meal (e.g. "chili" -> "Grandma's Chili").
async function searchCustomRecipes(meal, limit = 5) {
  const queryTokens = queryTokenSet(meal);
  if (!queryTokens.size) return [];
  const database = await getDatabase();
  const rows = await database.query("SELECT id, title FROM saved_recipes WHERE source = ?", [CUSTOM_RECIPE_SOURCE]);
  const matches = [];
  for (const row of rows) {
    const titleTokens = new Set(searchTokens(row.title));
    if (![...queryTokens].every((token) => titleTokens.has(token))) continue;
    let extra = 0;
    for (const token of titleTokens) if (!queryTokens.has(token)) extra += 1;
    matches.push({ extra, sortTitle: row.title.toLowerCase(), row });
  }
  matches.sort((left, right) =>
    left.extra - right.extra || (left.sortTitle < right.sortTitle ? -1 : left.sortTitle > right.sortTitle ? 1 : 0));
  return matches.slice(0, limit).map(({ row }) => ({ id: String(row.id), title: row.title, url: "" }));
}

// Run tasks with at most `limit` in flight (the PC uses an 8-thread pool).
async function mapWithLimit(items, limit, task) {
  const results = new Array(items.length);
  let next = 0;
  async function worker() {
    while (next < items.length) {
      const index = next;
      next += 1;
      results[index] = await task(items[index]);
    }
  }
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return results;
}

async function searchRecipes(body) {
  const meals = body?.meals;
  if (!Array.isArray(meals) || meals.length < 1 || meals.length > 10 || meals.some((meal) => typeof meal !== "string")) {
    throw new HttpError(422, "Invalid meals.");
  }
  const requestedSources = body.sources ?? RECIPE_SOURCES;
  if (
    !Array.isArray(requestedSources) || !requestedSources.length ||
    requestedSources.some((source) => !RECIPE_SOURCES.includes(source))
  ) {
    throw new HttpError(422, "Invalid recipe sources.");
  }
  const uniqueMeals = [...new Set(meals.map((meal) => meal.trim()).filter(Boolean))];
  const sources = [...new Set(requestedSources)];
  if (!uniqueMeals.length) throw new HttpError(422, "Add at least one meal to search.");

  const pairs = uniqueMeals.flatMap((meal) => sources.map((source) => [meal, source]));
  const found = await mapWithLimit(pairs, 8, ([meal, source]) => searchRecipeSource(meal, source, searchCustomRecipes));
  return {
    results: uniqueMeals.map((meal, mealIndex) => ({
      meal,
      sources: found.slice(mealIndex * sources.length, (mealIndex + 1) * sources.length),
    })),
  };
}

async function loadSavedRecipe(recipeId) {
  const database = await getDatabase();
  const [row] = await database.query("SELECT * FROM saved_recipes WHERE id = ?", [recipeId]);
  return row ? serializeSavedRecipe(row) : null;
}

async function importRecipe(body) {
  const source = body?.source;
  if (!RECIPE_SOURCES.includes(source)) throw new HttpError(422, "Invalid recipe source.");
  const recipeId = requireString(body, "recipe_id", { min: 1, max: 500, label: "recipe id" });
  const skipPantrySeasonings = body.skip_pantry_seasonings ?? true;
  if (typeof skipPantrySeasonings !== "boolean") throw new HttpError(422, "Invalid skip_pantry_seasonings.");

  let recipe;
  let savedRecipe;
  if (source === CUSTOM_RECIPE_SOURCE) {
    // Already in the cookbook; just build the shopping list from it.
    savedRecipe = /^\d+$/.test(recipeId) ? await loadSavedRecipe(Number(recipeId)) : null;
    if (!savedRecipe || savedRecipe.source !== CUSTOM_RECIPE_SOURCE) {
      throw new HttpError(404, "That recipe is no longer in your saved recipes.");
    }
    const { title, url, ingredients, instructions, servings } = savedRecipe;
    recipe = { title, url, ingredients, instructions, servings };
  } else {
    recipe = await importRecipeIngredients(source, recipeId);
    savedRecipe = await saveRecipeRecord(source, recipeId, recipe);
  }
  const [shoppingIngredients, excludedSeasonings] = splitRecipeShoppingIngredients(
    recipe.ingredients,
    skipPantrySeasonings,
  );
  return {
    ...recipe,
    saved_recipe: savedRecipe,
    shopping_ingredients: shoppingIngredients,
    excluded_seasonings: excludedSeasonings.map((ingredient) => ingredient.name),
    excluded_ingredients: excludedSeasonings,
  };
}

// --- Kroger stores and products ---

// Mirrors raise_kroger_http_error() in api.py.
function krogerHttpError(error, action) {
  if (error instanceof SecureCredentialError) return new HttpError(503, error.message);
  if (error instanceof KrogerAuthenticationError) return new HttpError(502, error.message);
  if (error instanceof SourceUnavailableError) {
    return new HttpError(502, `Kroger could not complete the ${action}. Check the store and try again.`);
  }
  return error;
}

function requireStoreId(body) {
  return requireString(body, "store_id", { min: 1, max: 20, label: "store" }).trim();
}

async function searchStores(body) {
  const zipCode = requireString(body, "zip_code", { min: 5, max: 10, label: "ZIP code" }).trim();
  if (!/^(?:\d{5}|\d{9}|\d{5}-\d{4})$/.test(zipCode)) throw new HttpError(422, "Enter a valid US ZIP code.");
  let locations;
  try {
    locations = await new KrogerClient().searchLocations({ zipCode, limit: 10 });
  } catch (error) {
    if (error instanceof SourceUnavailableError) {
      throw new HttpError(502, "Kroger could not find stores right now. Check your ZIP code and try again.");
    }
    throw krogerHttpError(error, "store search");
  }
  return {
    stores: locations.map((location) => {
      const address = location.address || {};
      return {
        id: location.locationId ?? null,
        name: location.name || location.chain || null,
        chain: location.chain ?? null,
        address: address.addressLine1 ?? null,
        city: address.city ?? null,
        state: address.state ?? null,
        zip_code: address.zipCode ?? null,
      };
    }),
  };
}

function shoppingIngredients(body) {
  const ingredients = body?.ingredients;
  const validValue = (value) => value === null || ["string", "boolean"].includes(typeof value);
  if (
    !Array.isArray(ingredients) || ingredients.length < 1 || ingredients.length > 30 ||
    ingredients.some((item) => !item || typeof item !== "object" || Array.isArray(item) || !Object.values(item).every(validValue))
  ) {
    throw new HttpError(422, "Invalid ingredients.");
  }
  return ingredients;
}

const textField = (value) => (typeof value === "string" ? value.trim() : "");

async function searchProducts(body) {
  const ingredients = shoppingIngredients(body);
  const storeId = requireStoreId(body);
  const filters = parseProductFilters(body);
  const skipPantrySeasonings = body.skip_pantry_seasonings ?? false;
  if (typeof skipPantrySeasonings !== "boolean") throw new HttpError(422, "Invalid skip_pantry_seasonings.");

  const client = new KrogerClient();
  try {
    await client.authenticate();
    const rows = ingredients
      .map((ingredient) => ({ name: textField(ingredient.name), amount: textField(ingredient.amount), restock: ingredient.restock === true }))
      .filter((row) => row.name);
    const results = await mapWithLimit(rows, 4, async ({ name, amount, restock }) => {
      const base = { ingredient: ingredientLabel(name, amount), name, amount };
      if (skipPantrySeasonings && !restock && isGenericPantrySeasoning(name)) {
        return { ...base, pantry_skipped: true, organic_filter: null, non_gmo_only: filters.non_gmo_only, product: null };
      }
      const [products, organicFilter] = await searchIngredientProducts(client, name, amount, storeId, filters);
      return {
        ...base,
        organic_filter: organicFilter,
        non_gmo_only: filters.non_gmo_only,
        product: products.length ? serializeProduct(products[0], amount, name) : null,
      };
    });
    return { results };
  } catch (error) {
    throw krogerHttpError(error, "product search");
  }
}

async function searchProductAlternatives(body) {
  const name = requireString(body, "ingredient_name", { min: 1, max: 100, label: "ingredient" }).trim();
  const amount = (body.amount === undefined ? "" : requireString(body, "amount", { max: 100 })).trim();
  const storeId = requireStoreId(body);
  const filters = parseProductFilters(body);
  const terms = alternativeSearchTerms(name, amount);
  const canonical = productSearchTerm(name, amount);
  if (!terms.includes(canonical)) terms.push(canonical);

  const client = new KrogerClient();
  const alternatives = [];
  const seen = new Set();
  let organicFilter = null;
  try {
    await client.authenticate();
    for (const term of terms) {
      let products;
      [products, organicFilter] = await searchIngredientProducts(client, name, amount, storeId, filters, {
        baseTerm: term,
        limit: 25,
        relatedTerms: terms,
      });
      for (const product of products) {
        const key = String(product.upc || product.productId || "");
        if (seen.has(key)) continue;
        seen.add(key);
        alternatives.push({ ...serializeProduct(product, amount, name), search_term: term });
      }
    }
  } catch (error) {
    throw krogerHttpError(error, "alternative search");
  }
  // Priced alternatives first, keeping search order otherwise (stable sort).
  alternatives.sort((left, right) => (left.estimated_cost === null) - (right.estimated_cost === null));
  return {
    ingredient: ingredientLabel(name, amount),
    search_terms: terms,
    organic_filter: organicFilter,
    alternatives: alternatives.slice(0, 8),
  };
}

// --- Meal plan ---

const PLAN_SCALES = new Set([1, 2, 3, 4]);

// Mirrors MealPlanRequest validation in api.py.
function mealPlanRequest(body) {
  const recipeIds = body?.recipe_ids;
  if (
    !Array.isArray(recipeIds) || recipeIds.length < 1 || recipeIds.length > 14 ||
    !recipeIds.every(Number.isInteger)
  ) {
    throw new HttpError(422, "Invalid recipe_ids.");
  }
  const rawScales = body.recipe_scales ?? {};
  if (!rawScales || typeof rawScales !== "object" || Array.isArray(rawScales)) {
    throw new HttpError(422, "Invalid recipe_scales.");
  }
  const scales = new Map();
  for (const [key, value] of Object.entries(rawScales)) {
    if (!/^[+-]?\d+$/.test(key.trim()) || !PLAN_SCALES.has(value)) throw new HttpError(422, "Invalid recipe_scales.");
    scales.set(Number(key), value);
  }
  const storeId = requireStoreId(body);
  const filters = parseProductFilters(body);
  const skipPantrySeasonings = body.skip_pantry_seasonings ?? true;
  if (typeof skipPantrySeasonings !== "boolean") throw new HttpError(422, "Invalid skip_pantry_seasonings.");
  return { recipeIds, scales, storeId, filters, skipPantrySeasonings };
}

async function loadSavedRecipes(recipeIds) {
  const database = await getDatabase();
  const placeholders = recipeIds.map(() => "?").join(",");
  const rows = await database.query(`SELECT * FROM saved_recipes WHERE id IN (${placeholders})`, recipeIds);
  return rows.map(serializeSavedRecipe);
}

async function buildMealPlan(body) {
  const { recipeIds, scales, storeId, filters, skipPantrySeasonings } = mealPlanRequest(body);
  const recipes = await loadSavedRecipes(recipeIds);
  if (!recipes.length) throw new HttpError(404, "None of the selected recipes were found.");
  for (const recipe of recipes) {
    const factor = scales.get(recipe.id) ?? 1;
    recipe.scale = factor;
    if (factor !== 1) {
      recipe.ingredients = recipe.ingredients.map((ingredient) => ({
        ...ingredient,
        amount: scaleAmount(String(ingredient.amount || ""), factor),
      }));
      recipe.title = `${recipe.title} (×${factor})`;
    }
  }

  const [items, skipped] = planItems(recipes, skipPantrySeasonings);
  if (items.length > 120) throw new HttpError(422, "Too many ingredients; select fewer meals.");

  const client = new KrogerClient();
  let results;
  try {
    await client.authenticate();
    results = await mapWithLimit(items, 4, async (item) => {
      const [products, organicFilter] = await searchIngredientProducts(client, item.name, item.amount, storeId, filters);
      return {
        ...item,
        organic_filter: organicFilter,
        product: products.length ? serializeProduct(products[0], item.amount, item.name) : null,
      };
    });
  } catch (error) {
    throw krogerHttpError(error, "meal plan search");
  }

  const matched = results.filter((result) => result.product);
  const unmatched = results.filter((result) => !result.product);
  const total = matched.reduce(
    (sum, result) => sum + (result.product.estimated_cost || result.product.price || 0),
    0,
  );
  return {
    meals: recipes.map((recipe) => ({
      id: recipe.id,
      title: recipe.title,
      scale: recipe.scale,
      servings: scaleServings(recipe.servings || "", recipe.scale),
    })),
    matched,
    unmatched,
    skipped_seasonings: skipped,
    estimated_total: pyRound(total, 2),
  };
}

// --- Dillons shopper account and cart ---

const ACCOUNT_STATE_TTL_MS = 10 * 60 * 1000;

async function getKrogerAccount() {
  const tokens = await loadKrogerAccountTokens();
  return { connected: Boolean(tokens && Object.keys(tokens).length), redirect_uri: KROGER_APP_REDIRECT_URI };
}

// The PC version takes return_to (the browser page to come back to); the phone always returns
// to the app through the com.supperrun.app://callback intent filter, so it is ignored here.
async function connectKrogerAccount() {
  const state = randomUrlSafe(24);
  const codeVerifier = randomUrlSafe(48);
  const authorizeUrl = await accountAuthorizationUrl(state, await pkceChallenge(codeVerifier));
  // One sign-in at a time on the phone: starting again replaces the previous one.
  await savePendingKrogerSignIn({ state, code_verifier: codeVerifier, created_at: Date.now() });
  return { authorize_url: authorizeUrl };
}

// Phone counterpart of GET /api/kroger/callback: App.jsx posts the parameters of the
// com.supperrun.app://callback URL and gets the outcome the PC puts in ?kroger_account=.
async function finishKrogerSignIn(body) {
  const field = (name) => (typeof body?.[name] === "string" ? body[name] : "");
  const state = field("state");
  const code = field("code");
  const error = field("error");
  const pending = state ? await loadPendingKrogerSignIn() : null;
  const expired = new HttpError(400, "This sign-in link expired. Start again from Settings.");
  // A callback with someone else's state must not cancel the sign-in in progress.
  if (!pending || typeof pending.state !== "string" || pending.state !== state) throw expired;
  await clearPendingKrogerSignIn();
  if (!(Date.now() - Number(pending.created_at) <= ACCOUNT_STATE_TTL_MS)) throw expired;

  if (error || !code) return { kroger_account: error === "access_denied" ? "denied" : "error" };
  try {
    await saveKrogerAccountTokens(await exchangeAccountCode(code, pending.code_verifier));
  } catch (exchangeError) {
    if (
      exchangeError instanceof KrogerAccountAuthorizationError ||
      exchangeError instanceof SecureCredentialError ||
      exchangeError instanceof SourceUnavailableError
    ) {
      return { kroger_account: "error" };
    }
    throw exchangeError;
  }
  return { kroger_account: "connected" };
}

async function disconnectKrogerAccount() {
  await clearKrogerAccountTokens();
  return { connected: false };
}

// Mirrors CartAddRequest / CartItem validation in api.py.
function cartRequest(body) {
  const items = body?.items;
  if (!Array.isArray(items) || items.length < 1 || items.length > 100) throw new HttpError(422, "Invalid items.");
  const modality = body.modality ?? "PICKUP";
  if (!["PICKUP", "DELIVERY"].includes(modality)) throw new HttpError(422, "Invalid modality.");
  return items.map((item) => {
    const quantity = item?.quantity ?? 1;
    if (
      !item || typeof item.upc !== "string" || !/^\d{8,14}$/.test(item.upc) ||
      !Number.isInteger(quantity) || quantity < 1 || quantity > 99
    ) {
      throw new HttpError(422, "Invalid items.");
    }
    return { upc: item.upc, quantity, modality };
  });
}

async function addToCart(body) {
  const items = cartRequest(body);
  try {
    try {
      await addItemsToCart(await accountAccessToken(), items);
    } catch (error) {
      if (!(error instanceof KrogerAccountAuthorizationError)) throw error;
      // The token may have been revoked early; refresh once before giving up.
      await addItemsToCart(await accountAccessToken({ forceRefresh: true }), items);
    }
  } catch (error) {
    if (error instanceof KrogerAccountAuthorizationError) {
      await clearKrogerAccountTokens();
      throw new HttpError(401, "Dillons rejected your sign-in. Reconnect your account in Settings.");
    }
    if (error instanceof SourceUnavailableError) {
      throw new HttpError(502, "Dillons could not add the items to your cart.");
    }
    throw error;
  }
  return { added: items.length, packages: items.reduce((sum, item) => sum + item.quantity, 0) };
}

// --- Router ---

const ROUTES = [
  ["GET", /^\/api\/settings\/kroger$/, getKrogerSettings],
  ["PUT", /^\/api\/settings\/kroger$/, putKrogerSettings],
  ["DELETE", /^\/api\/settings\/kroger$/, deleteKrogerSettings],
  ["GET", /^\/api\/preferences\/store$/, getStorePreference],
  ["PUT", /^\/api\/preferences\/store$/, putStorePreference],
  ["GET", /^\/api\/recipes\/saved$/, listSavedRecipes],
  ["POST", /^\/api\/recipes\/custom$/, createCustomRecipe],
  ["PUT", /^\/api\/recipes\/custom\/([^/]+)$/, updateCustomRecipe],
  ["DELETE", /^\/api\/recipes\/saved\/([^/]+)$/, deleteSavedRecipe],
  ["POST", /^\/api\/recipes\/saved\/([^/]+)\/refresh$/, refreshSavedRecipe],
  ["GET", /^\/api\/backup$/, exportBackup],
  ["POST", /^\/api\/backup\/restore$/, restoreBackup],
  ["POST", /^\/api\/recipes\/search$/, searchRecipes],
  ["POST", /^\/api\/recipes\/import$/, importRecipe],
  ["POST", /^\/api\/stores$/, searchStores],
  ["POST", /^\/api\/search$/, searchProducts],
  ["POST", /^\/api\/search\/alternatives$/, searchProductAlternatives],
  ["POST", /^\/api\/plan$/, buildMealPlan],
  ["GET", /^\/api\/kroger\/account$/, getKrogerAccount],
  ["POST", /^\/api\/kroger\/account\/connect$/, connectKrogerAccount],
  ["POST", /^\/api\/kroger\/callback$/, finishKrogerSignIn],
  ["DELETE", /^\/api\/kroger\/account$/, disconnectKrogerAccount],
  ["POST", /^\/api\/cart\/add$/, addToCart],
];

function jsonResponse(status, body) {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
}

function findRoute(method, path) {
  for (const [routeMethod, pattern, handler] of ROUTES) {
    const match = routeMethod === method ? pattern.exec(path) : null;
    if (match) return { handler, params: match.slice(1) };
  }
  return null;
}

export function hasLocalRoute(method, path) {
  return findRoute(method.toUpperCase(), path.split("?", 1)[0]) !== null;
}

// Returns a fetch-style Response, or null when the route is not handled on the device.
export async function handleLocalRequest(path, options = {}) {
  const method = (options.method || "GET").toUpperCase();
  const route = findRoute(method, path.split("?", 1)[0]);
  if (!route) return null;

  let body;
  if (options.body !== undefined && options.body !== null) {
    try {
      body = JSON.parse(options.body);
    } catch {
      return jsonResponse(422, { detail: "The request body is not valid JSON." });
    }
  }
  try {
    return jsonResponse(200, await route.handler(body, ...route.params));
  } catch (error) {
    if (error instanceof HttpError) return jsonResponse(error.status, { detail: error.detail });
    if (error instanceof SecureCredentialError) return jsonResponse(503, { detail: error.message });
    // Never echo unexpected error text: it could include request data such as credentials.
    console.error("Local route failed:", method, path.split("?", 1)[0], error?.name);
    return jsonResponse(500, { detail: "Something went wrong on the device." });
  }
}
