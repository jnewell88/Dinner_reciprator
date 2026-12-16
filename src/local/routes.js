// On-device implementation of FastAPI routes, served through apiFetch() in the Android app.
// Each handler mirrors the route of the same path in api.py: same status codes and JSON shapes,
// errors as { detail: "..." }. Routes not listed here still go to the network backend.

import { getDatabase } from "./database.js";
import { normalizeRecipeYield, parseIngredientLine, collapseWhitespace } from "./recipeText.js";
import {
  SecureCredentialError,
  clearKrogerAccountTokens,
  clearKrogerCredentials,
  loadKrogerCredentials,
  saveKrogerCredentials,
} from "./secrets.js";

export class HttpError extends Error {
  constructor(status, detail) {
    super(detail);
    this.status = status;
    this.detail = detail;
  }
}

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
