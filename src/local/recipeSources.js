// On-device ports of recipe search and import in api.py:
//   searchRecipeSource      <- search_recipe_source()
//   importRecipeIngredients <- import_recipe_ingredients()
//   jsonLdBlocks / recipeSearchLinks <- RecipeJSONLDParser / RecipeSearchLinkParser
//   parsePioneerWomanSitemap, rankPioneerWomanRecipes, loadPioneerWomanIndex <- same names in snake_case
// Keep recipe content source-linked and respect robots.txt: Pioneer Woman disallows /search, so it is
// searched through its public sitemap, exactly as on the PC.

import { HttpError } from "./errors.js";
import { gunzipIfNeeded, httpGet, SourceUnavailableError } from "./http.js";
import {
  formatRecipeAmount,
  normalizeIngredientName,
  normalizeRecipeInstructions,
  normalizeRecipeYield,
  parseIngredientLine,
  searchTokens,
  unescapeHtml,
} from "./recipeText.js";

export const RECIPE_SOURCES = ["custom", "themealdb", "budgetbytes", "allrecipes", "pioneerwoman"];
export const RECIPE_SOURCE_NAMES = {
  themealdb: "TheMealDB",
  budgetbytes: "Budget Bytes",
  allrecipes: "Allrecipes",
  pioneerwoman: "The Pioneer Woman",
  custom: "Your recipes",
};
const RECIPE_PAGE_HOSTS = {
  budgetbytes: "www.budgetbytes.com",
  allrecipes: "www.allrecipes.com",
  pioneerwoman: "www.thepioneerwoman.com",
};
const USER_AGENT = "DinnerReciprator/0.1";
const SEARCH_USER_AGENT = "DinnerReciprator/0.1 (+local recipe search)";

// --- Minimal HTML tokenizer with Python HTMLParser semantics for what we need ---

const RAW_TEXT_TAGS = new Set(["script", "style"]);
const ATTRIBUTE_PATTERN = /([^\s"'>/=]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g;

function parseAttributes(text) {
  const attributes = {};
  for (const match of text.matchAll(ATTRIBUTE_PATTERN)) {
    const value = match[2] ?? match[3] ?? match[4];
    attributes[match[1].toLowerCase()] = value === undefined ? null : unescapeHtml(value);
  }
  return attributes;
}

// Yields { type: "start" | "end" | "text", tag?, attributes?, text? }.
function* htmlTokens(html) {
  const tagPattern = /<!--[\s\S]*?-->|<![^>]*>|<\?[^>]*>|<(\/?)([a-zA-Z][\w:-]*)((?:"[^"]*"|'[^']*'|[^'">])*)>/g;
  let position = 0;
  while (position < html.length) {
    tagPattern.lastIndex = position;
    const match = tagPattern.exec(html);
    if (!match) {
      yield { type: "text", text: unescapeHtml(html.slice(position)) };
      return;
    }
    if (match.index > position) yield { type: "text", text: unescapeHtml(html.slice(position, match.index)) };
    position = tagPattern.lastIndex;
    if (!match[2]) continue; // comment, doctype, processing instruction

    const tag = match[2].toLowerCase();
    if (match[1]) {
      yield { type: "end", tag };
      continue;
    }
    const attributeText = match[3];
    yield { type: "start", tag, attributes: parseAttributes(attributeText) };
    if (/\/\s*$/.test(attributeText)) {
      yield { type: "end", tag };
    } else if (RAW_TEXT_TAGS.has(tag)) {
      // Script and style content is raw text up to the closing tag (no entity decoding).
      const closing = new RegExp(`</${tag}\\s*>`, "ig");
      closing.lastIndex = position;
      const end = closing.exec(html);
      const stop = end ? end.index : html.length;
      if (stop > position) yield { type: "text", text: html.slice(position, stop) };
      if (end) yield { type: "end", tag };
      position = end ? closing.lastIndex : html.length;
    }
  }
}

// Text of every <script type="application/ld+json"> block.
export function jsonLdBlocks(html) {
  const blocks = [];
  let current = null;
  for (const token of htmlTokens(html)) {
    if (token.type === "start") {
      const type = (token.attributes.type || "").split(";")[0].trim().toLowerCase();
      current = token.tag === "script" && type === "application/ld+json" ? [] : null;
    } else if (token.type === "text") {
      if (current) current.push(token.text);
    } else if (token.tag === "script" && current) {
      blocks.push(current.join(""));
      current = null;
    }
  }
  return blocks;
}

// [href, title] for each link; the title prefers text inside an <h3> within the link.
export function recipeSearchLinks(html) {
  const links = [];
  let href = null;
  let anchorText = [];
  let headingText = [];
  let insideHeading = false;
  for (const token of htmlTokens(html)) {
    if (token.type === "start") {
      if (token.tag === "a") {
        href = token.attributes.href ?? null;
        anchorText = [];
        headingText = [];
        insideHeading = false;
      } else if (token.tag === "h3" && href) {
        insideHeading = true;
      }
    } else if (token.type === "text") {
      const text = token.text.trim();
      if (href && text) {
        anchorText.push(text);
        if (insideHeading) headingText.push(text);
      }
    } else if (token.tag === "h3") {
      insideHeading = false;
    } else if (token.tag === "a" && href) {
      links.push([href, (headingText.length ? headingText : anchorText).join(" ")]);
      href = null;
    }
  }
  return links;
}

export function* recipeJsonLdNodes(value) {
  if (Array.isArray(value)) {
    for (const nested of value) yield* recipeJsonLdNodes(nested);
  } else if (value && typeof value === "object") {
    const recipeType = value["@type"] ?? [];
    if (recipeType === "Recipe" || (Array.isArray(recipeType) && recipeType.includes("Recipe"))) yield value;
    for (const nested of Object.values(value)) yield* recipeJsonLdNodes(nested);
  }
}

function parseUrl(text) {
  try {
    return new URL(text);
  } catch {
    return null;
  }
}

// Python's urljoin("https://www.allrecipes.com", href) for the link shapes the site uses.
function allrecipesUrl(href) {
  if (/^https?:\/\//i.test(href)) return href;
  if (href.startsWith("//")) return `https:${href}`;
  if (href.startsWith("/")) return `https://www.allrecipes.com${href}`;
  return null;
}

// --- The Pioneer Woman (sitemap index, cached for a day) ---

const PIONEER_WOMAN_HOST = "www.thepioneerwoman.com";
const PIONEER_WOMAN_SITEMAP_INDEX = `https://${PIONEER_WOMAN_HOST}/sitemap_index.xml`;
const PIONEER_WOMAN_INDEX_TTL_MS = 24 * 60 * 60 * 1000;
export const SLUG_NOISE = new Set(["recipe", "recipes", "best", "easy", "how", "make", "to"]);
let pioneerWomanIndex = { loadedAt: 0, recipes: [] };
let pioneerWomanLoading = null;

export function resetPioneerWomanIndex() {
  pioneerWomanIndex = { loadedAt: 0, recipes: [] };
  pioneerWomanLoading = null;
}

export function parsePioneerWomanSitemap(xmlText) {
  const recipes = [];
  for (const [, block] of xmlText.matchAll(/<url>([\s\S]*?)<\/url>/g)) {
    const loc = /<loc>\s*([^<\s]+)\s*<\/loc>/.exec(block);
    if (!loc) continue;
    const url = unescapeHtml(loc[1]);
    const parsed = parseUrl(url);
    const match = parsed && /^\/food-cooking\/recipes\/a\d+\/([a-z0-9-]+)\/?$/.exec(parsed.pathname);
    if (!parsed || parsed.protocol !== "https:" || parsed.hostname !== PIONEER_WOMAN_HOST || !match) continue;
    let slugWords = match[1].split("-").filter(Boolean);
    if (slugWords.at(-1) === "recipe") slugWords = slugWords.slice(0, -1);
    if (!slugWords.length) continue;
    const image = /<image:loc>\s*([^<\s]+)\s*<\/image:loc>/.exec(block);
    recipes.push({
      id: url,
      title: slugWords.map((word) => word[0].toUpperCase() + word.slice(1).toLowerCase()).join(" "),
      url,
      image: image ? unescapeHtml(image[1]) : null,
      tokens: new Set(searchTokens(slugWords.join(" "))),
    });
  }
  return recipes;
}

async function fetchPioneerWomanIndex() {
  const headers = { "User-Agent": SEARCH_USER_AGENT };
  const indexXml = await httpGet(PIONEER_WOMAN_SITEMAP_INDEX, { headers, timeoutMs: 10000 });
  const sitemapUrls = [...indexXml.matchAll(/<loc>\s*([^<\s]+)\s*<\/loc>/g)]
    .map((match) => unescapeHtml(match[1]))
    .filter((url) => url.includes("/sitemaps/content.") && parseUrl(url)?.hostname === PIONEER_WOMAN_HOST);
  const recipes = [];
  for (const sitemapUrl of sitemapUrls) {
    const body = await gunzipIfNeeded(await httpGet(sitemapUrl, { headers, timeoutMs: 20000, responseType: "bytes" }));
    recipes.push(...parsePioneerWomanSitemap(new TextDecoder("utf-8").decode(body)));
  }
  if (!recipes.length) throw new SourceUnavailableError("No Pioneer Woman recipes were found in the sitemap.");
  return recipes;
}

export async function loadPioneerWomanIndex(now = Date.now()) {
  if (pioneerWomanIndex.recipes.length && now - pioneerWomanIndex.loadedAt < PIONEER_WOMAN_INDEX_TTL_MS) {
    return pioneerWomanIndex.recipes;
  }
  // One download at a time, even when several meals are searched at once.
  if (!pioneerWomanLoading) {
    pioneerWomanLoading = fetchPioneerWomanIndex()
      .then((recipes) => {
        pioneerWomanIndex = { loadedAt: Date.now(), recipes };
        return recipes;
      })
      .finally(() => { pioneerWomanLoading = null; });
  }
  return pioneerWomanLoading;
}

function compareText(left, right) {
  return left < right ? -1 : left > right ? 1 : 0;
}

function extraTokenCount(tokens, queryTokens) {
  let count = 0;
  for (const token of tokens) if (!queryTokens.has(token)) count += 1;
  return count;
}

export function queryTokenSet(meal) {
  return new Set(searchTokens(meal).filter((token) => !SLUG_NOISE.has(token)));
}

export function rankPioneerWomanRecipes(meal, recipes, limit = 5) {
  const queryTokens = queryTokenSet(meal);
  if (!queryTokens.size) return [];
  return recipes
    .filter((recipe) => [...queryTokens].every((token) => recipe.tokens.has(token)))
    .map((recipe) => ({ recipe, extra: extraTokenCount(recipe.tokens, queryTokens) }))
    .sort((left, right) => left.extra - right.extra || compareText(left.recipe.title, right.recipe.title))
    .slice(0, limit)
    .map(({ recipe }) => ({ id: recipe.id, title: recipe.title, url: recipe.url, image: recipe.image }));
}

// --- Search ---

async function searchTheMealDb(meal) {
  const data = await httpGet("https://www.themealdb.com/api/json/v1/1/search.php", {
    params: { s: meal },
    timeoutMs: 8000,
    responseType: "json",
  });
  const entries = data?.meals || [];
  return entries.slice(0, 5).map((entry) => ({
    id: entry.idMeal,
    title: entry.strMeal,
    url: entry.strSource || `https://www.themealdb.com/meal/${entry.idMeal}`,
    image: entry.strMealThumb,
  }));
}

async function searchBudgetBytes(meal) {
  const entries = await httpGet("https://www.budgetbytes.com/wp-json/wp/v2/search", {
    params: { search: meal, per_page: "5" },
    headers: { "User-Agent": USER_AGENT, Accept: "application/json" },
    timeoutMs: 8000,
    responseType: "json",
  });
  if (!Array.isArray(entries)) throw new SourceUnavailableError("Unexpected Budget Bytes response.");
  return entries
    .filter((entry) => entry.subtype === "post" && entry.title && entry.url)
    .map((entry) => ({ id: entry.id, title: entry.title, url: entry.url }))
    .slice(0, 5);
}

async function searchAllrecipes(meal) {
  const html = await httpGet("https://www.allrecipes.com/search", {
    params: { q: meal },
    headers: { "User-Agent": SEARCH_USER_AGENT, Accept: "text/html" },
    timeoutMs: 10000,
  });
  const recipes = [];
  const seenUrls = new Set();
  for (const [href, linkTitle] of recipeSearchLinks(html)) {
    const recipeUrl = href ? allrecipesUrl(href) : null;
    const parsed = recipeUrl && parseUrl(recipeUrl);
    if (!parsed) continue;
    const isRecipePath = parsed.pathname.includes("/recipe/") || /-recipe-\d+(?:\/|$)/.test(parsed.pathname);
    if (parsed.hostname !== "www.allrecipes.com" || !isRecipePath || seenUrls.has(recipeUrl)) continue;
    let title = linkTitle.replace(/\s+\d[\d,]*\s+Ratings?$/i, "").trim();
    title = title.replace(/^Save Recipe\s+/i, "").trim();
    if (!title) continue;
    recipes.push({ id: recipeUrl, title, url: recipeUrl });
    seenUrls.add(recipeUrl);
    if (recipes.length === 5) break;
  }
  return recipes;
}

const SOURCE_SEARCHES = {
  themealdb: searchTheMealDb,
  budgetbytes: searchBudgetBytes,
  allrecipes: searchAllrecipes,
  pioneerwoman: async (meal) => rankPioneerWomanRecipes(meal, await loadPioneerWomanIndex()),
};

// searchCustom(meal) is supplied by the caller, since it reads the device database.
export async function searchRecipeSource(meal, source, searchCustom) {
  const name = RECIPE_SOURCE_NAMES[source];
  let recipes;
  try {
    recipes = source === "custom" ? await searchCustom(meal) : await SOURCE_SEARCHES[source](meal);
  } catch (error) {
    // The PC returns "error" only for network/parse failures; keep anything else visible in logs.
    if (!(error instanceof SourceUnavailableError)) console.error("Recipe search failed:", source, error?.name);
    return { source, name, status: "error", recipes: [] };
  }
  return { source, name, status: recipes.length ? "found" : "not_found", recipes };
}

// --- Import ---

async function importTheMealDb(recipeId) {
  if (!/^\d+$/.test(recipeId)) throw new HttpError(422, "Invalid TheMealDB recipe ID.");
  const data = await httpGet("https://www.themealdb.com/api/json/v1/1/lookup.php", {
    params: { i: recipeId },
    timeoutMs: 10000,
    responseType: "json",
  });
  const meals = data?.meals || [];
  if (!meals.length) throw new HttpError(404, "Recipe was not found on TheMealDB.");
  const meal = meals[0];
  const field = (key) => (meal[key] ? String(meal[key]).trim() : "");
  const ingredients = [];
  for (let index = 1; index <= 20; index += 1) {
    const name = field(`strIngredient${index}`);
    if (!name) continue;
    const measure = field(`strMeasure${index}`);
    ingredients.push({ name: normalizeIngredientName(name, measure), amount: formatRecipeAmount(measure) });
  }
  return {
    title: meal.strMeal || "Recipe",
    url: meal.strSource || `https://www.themealdb.com/meal/${recipeId}`,
    ingredients,
    instructions: normalizeRecipeInstructions(meal.strInstructions),
    servings: "",
  };
}

async function importRecipePage(source, recipeUrl) {
  const allowedHost = RECIPE_PAGE_HOSTS[source];
  const parsed = parseUrl(recipeUrl);
  if (!parsed || parsed.protocol !== "https:" || parsed.hostname !== allowedHost) {
    throw new HttpError(422, `Only ${allowedHost} recipe links can be imported.`);
  }
  const html = await httpGet(recipeUrl, {
    headers: { "User-Agent": USER_AGENT, Accept: "text/html" },
    timeoutMs: 10000,
  });
  const recipeNodes = [];
  for (const block of jsonLdBlocks(html)) {
    try {
      recipeNodes.push(...recipeJsonLdNodes(JSON.parse(block)));
    } catch {
      // Skip malformed JSON-LD blocks, as the PC does.
    }
  }
  if (!recipeNodes.length) throw new HttpError(404, "A structured recipe card was not found on this page.");

  const recipe = recipeNodes[0];
  const ingredientLines = Array.isArray(recipe.recipeIngredient) ? recipe.recipeIngredient : [];
  const ingredients = ingredientLines
    .filter((value) => typeof value === "string" && value.trim())
    .map(parseIngredientLine);
  if (!ingredients.length) throw new HttpError(404, "No recipe ingredients were found on this page.");
  return {
    title: recipe.name || "Recipe",
    url: recipeUrl,
    ingredients,
    // Saved for the user's personal cooking view; the source URL is kept and shown alongside.
    instructions: normalizeRecipeInstructions(recipe.recipeInstructions),
    servings: normalizeRecipeYield(recipe.recipeYield),
  };
}

export async function importRecipeIngredients(source, recipeId) {
  try {
    return source === "themealdb" ? await importTheMealDb(recipeId) : await importRecipePage(source, recipeId);
  } catch (error) {
    if (error instanceof SourceUnavailableError) throw new HttpError(502, "The recipe source could not be reached.");
    throw error;
  }
}

