// On-device port of the Kroger product pipeline in api.py. Function names map one-to-one
// (productSearchTerm <- product_search_term, ...). Keep the two in sync: tests/js/productRules.test.js
// replays tests/js/fixtures/product-rules.json, which scripts/generate_product_fixtures.py builds by
// running the Python versions. Regenerate it after changing either side.

import { HttpError } from "./errors.js";
import { formatRecipeAmount, normalizeIngredientName, searchTokens } from "./recipeText.js";

// --- Small helpers mirroring Python built-ins ---

function escapeRegExp(text) {
  return text.replace(/[.*+?^${}()|[\]\\/-]/g, "\\$&");
}

// Python str.strip(chars).
function stripChars(text, chars) {
  const pattern = new RegExp(`^[${escapeRegExp(chars)}]+|[${escapeRegExp(chars)}]+$`, "g");
  return text.replace(pattern, "");
}

function textOf(value) {
  return value === null || value === undefined || value === false || value === "" ? "" : String(value);
}

function firstItem(product) {
  const items = product.items;
  return Array.isArray(items) && items.length ? items[0] ?? {} : {};
}

const tokenSet = (text) => new Set(searchTokens(text));
const intersects = (left, right) => [...left].some((token) => right.has(token));
const union = (...sets) => new Set(sets.flatMap((set) => [...set]));

// Python float() for price fields: numbers and numeric strings only.
function pythonFloat(value) {
  if (typeof value === "number") return value;
  if (typeof value === "string" && /^\s*[+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?\s*$/i.test(value)) return Number(value);
  return null;
}

// --- Prices and amounts ---

export function productPrice(product) {
  const prices = firstItem(product).price || {};
  for (const value of [prices.promo, prices.regular]) {
    const amount = pythonFloat(value);
    if (amount !== null && Number.isFinite(amount) && amount >= 0) return amount;
  }
  return null;
}

const FRACTION_VALUES = { "¼": 0.25, "½": 0.5, "¾": 0.75, "⅓": 1 / 3, "⅔": 2 / 3, "⅛": 0.125, "⅜": 0.375, "⅝": 0.625, "⅞": 0.875 };
const AMOUNT_PATTERN = /^\s*(\d+(?:\s+\d+\s*\/\s*\d+|\s*[¼½¾⅓⅔⅛⅜⅝⅞]|\s*\/\s*\d+|\.\d+)?|[¼½¾⅓⅔⅛⅜⅝⅞])\s*([a-zA-Z.]+)?/;
const MASS = "mass";
const VOLUME = "volume";
const COUNT = "count";
const UNIT_FACTORS = {
  g: [MASS, 1.0], gram: [MASS, 1.0], grams: [MASS, 1.0],
  kg: [MASS, 1000.0], kilogram: [MASS, 1000.0], kilograms: [MASS, 1000.0],
  oz: [MASS, 28.3495], ounce: [MASS, 28.3495], ounces: [MASS, 28.3495],
  lb: [MASS, 453.592], lbs: [MASS, 453.592], pound: [MASS, 453.592], pounds: [MASS, 453.592],
  ml: [VOLUME, 1.0], milliliter: [VOLUME, 1.0], milliliters: [VOLUME, 1.0],
  l: [VOLUME, 1000.0], liter: [VOLUME, 1000.0], liters: [VOLUME, 1000.0],
  tsp: [VOLUME, 4.92892], teaspoon: [VOLUME, 4.92892], teaspoons: [VOLUME, 4.92892],
  tbsp: [VOLUME, 14.7868], tblsp: [VOLUME, 14.7868], tblspn: [VOLUME, 14.7868],
  tablespoon: [VOLUME, 14.7868], tablespoons: [VOLUME, 14.7868],
  c: [VOLUME, 236.588], cup: [VOLUME, 236.588], cups: [VOLUME, 236.588],
  pt: [VOLUME, 473.176], pint: [VOLUME, 473.176], pints: [VOLUME, 473.176],
  qt: [VOLUME, 946.353], qts: [VOLUME, 946.353], quart: [VOLUME, 946.353], quarts: [VOLUME, 946.353],
  ct: [COUNT, 1.0], count: [COUNT, 1.0], each: [COUNT, 1.0], ea: [COUNT, 1.0], dozen: [COUNT, 12.0],
  piece: [COUNT, 1.0], pieces: [COUNT, 1.0],
};
const unitFactor = (unit) => (Object.hasOwn(UNIT_FACTORS, unit) ? UNIT_FACTORS[unit] : null);

export const PACKAGE_UNITS = "(?:cans?|jars?|packages?|pkgs?\\.?|boxes|box|bags?|cartons?|bottles?|containers?|tubs?)";
const SIZED_PACKAGE_PATTERN = new RegExp(
  `^\\s*(\\d+(?:\\.\\d+)?)\\s*\\(?\\s*(\\d+(?:\\.\\d+)?)\\s*-?\\s*(ounces?|oz\\.?|pounds?|lbs?\\.?|grams?|g)\\s*\\)?\\s*${PACKAGE_UNITS}\\b`,
  "i",
);
export const PACKAGE_ONLY_PATTERN = new RegExp(`^\\s*(\\d+)\\s+${PACKAGE_UNITS}\\b`, "i");

// -> [dimension, quantity in base units] or null.
export function parseAmount(value, ingredientName = "") {
  // "2 15-ounce cans" / "2 (15 oz.) cans" -> total net weight.
  const sized = SIZED_PACKAGE_PATTERN.exec(value);
  if (sized) {
    const factor = unitFactor(sized[3].toLowerCase().replace(/\.+$/, ""));
    if (factor) return [factor[0], Number(sized[1]) * Number(sized[2]) * factor[1]];
  }
  const match = AMOUNT_PATTERN.exec(value);
  if (!match) return null;

  const numberText = match[1].trim();
  const unitText = match[2];
  let quantity;
  const mixedFraction = /^(\d+)\s*([¼½¾⅓⅔⅛⅜⅝⅞])$/.exec(numberText);
  if (mixedFraction) {
    quantity = Number(mixedFraction[1]) + FRACTION_VALUES[mixedFraction[2]];
  } else if (numberText.includes(" ") && numberText.includes("/")) {
    const [whole, ...rest] = numberText.split(/\s+/);
    const [numerator, denominator] = rest.join(" ").split("/");
    quantity = Number(whole) + Number(numerator.trim()) / Number(denominator.trim());
  } else if (numberText.includes("/")) {
    const [numerator, denominator] = numberText.split("/");
    quantity = Number(numerator.trim()) / Number(denominator.trim());
  } else if (Object.hasOwn(FRACTION_VALUES, numberText)) {
    quantity = FRACTION_VALUES[numberText];
  } else {
    quantity = Number(numberText);
  }
  if (!Number.isFinite(quantity)) return null; // Python raises ZeroDivisionError here; treat as unparseable.

  let unit = (unitText || "").toLowerCase().replace(/\.+$/, "");
  const lowerName = ingredientName.toLowerCase();
  if (["large", "medium", "small"].includes(unit) && lowerName.includes("egg")) unit = "each";
  else if (!unit && /\b(?:eggs?|tortillas?)\b/.test(lowerName)) unit = "each";
  const factor = unitFactor(unit);
  if (!factor) return null;
  return [factor[0], quantity * factor[1]];
}

function packsNote(count, item) {
  return `${count} pack${count !== 1 ? "s" : ""} (${textOf(item.size) || "package"} each)`;
}

// -> [estimatedCost, purchaseNote]
export function productCost(product, amount, ingredientName) {
  const price = productPrice(product);
  if (price === null) return [null, null];

  const item = firstItem(product);
  const required = parseAmount(amount, ingredientName);
  let packageSize = parseAmount(textOf(item.size));
  if (required && required[0] === COUNT && (!packageSize || packageSize[0] !== COUNT)) {
    // Count-sold goods (tortillas, buns) often list weight as size and the count in the description.
    const packCount = /\b(\d+)\s*(?:ct|count|pk|pack)\b/i.exec(`${textOf(item.size)} ${textOf(product.description)}`);
    if (packCount && Number.parseInt(packCount[1], 10) > 0) packageSize = [COUNT, Number(packCount[1])];
  }
  const packageOnly = PACKAGE_ONLY_PATTERN.exec(amount);
  if (!required && packageOnly) {
    // "1 can" with no size: buy that many packages.
    const packageCount = Math.max(1, Number.parseInt(packageOnly[1], 10));
    return [price * packageCount, packsNote(packageCount, item)];
  }
  if (!required || !packageSize || required[0] !== packageSize[0] || packageSize[1] <= 0) {
    return [price, "package price; quantity not directly comparable"];
  }
  if (textOf(item.soldBy).toUpperCase() === "WEIGHT" && required[0] === MASS) {
    return [price * required[1] / packageSize[1], `${amount} by weight`];
  }
  const packageCount = Math.max(1, Math.ceil(required[1] / packageSize[1]));
  return [price * packageCount, packsNote(packageCount, item)];
}

// --- Ingredient names and labels ---

export function normalizeShoppingItemName(name) {
  const withoutHomemade = name.replace(/\bhomemade\b/gi, "");
  return stripChars(withoutHomemade.replace(/\s+/g, " "), " ,-/");
}

export function ingredientLabel(name, amount) {
  let displayName = normalizeShoppingItemName(normalizeIngredientName(name, amount));
  const formattedAmount = formatRecipeAmount(amount);
  const required = parseAmount(formattedAmount, displayName);
  if (displayName.toLowerCase().includes("egg") && required && required[0] === COUNT && required[1] === 1) {
    displayName = displayName.replace(/eggs\b/gi, "egg");
  }
  return [formattedAmount, displayName].filter(Boolean).join(" ");
}

// --- Search terms ---

const PREPARED_CHICKEN_WORDS = "(?:cooked|shredded|diced|chopped|cubed|pulled|leftover|roasted|grilled|boiled|poached)";

// Recipes calling for cooked chicken are bought as raw meat; rotisserie and canned chicken as-is.
export function chickenProductTerm(name) {
  const lowered = name.toLowerCase().split(",", 1)[0];
  if (!/\bchicken\b/.test(lowered) || /\b(?:broth|stock|soup|bouillon|base)\b/.test(lowered)) return null;
  if (/\brotisserie\b/.test(lowered)) return "rotisserie chicken";
  if (/\b(?:canned|can|tinned)\b/.test(lowered)) return "canned chicken breast";
  if (!new RegExp(`\\b${PREPARED_CHICKEN_WORDS}\\b`).test(lowered)) return null;
  const cut = /\bthighs?\b/.test(lowered) ? "thighs" : "breasts";
  return `boneless skinless chicken ${cut}`;
}

// Kroger sells flour tortillas by named size rather than diameter.
export const TORTILLA_SIZES = ["street taco", "fajita", "soft taco", "burrito", "extra large burrito"];
const TORTILLA_SIZE_WORDS = [
  [/\bstreet\s+taco|\bmini\b/i, "street taco"],
  [/\bfajita/i, "fajita"],
  [/\b(?:extra[\s-]+large|xl|grande|super\s+size)\b/i, "extra large burrito"],
  [/\bburrito|\blarge\b/i, "burrito"],
  [/\b(?:soft\s+)?taco|\bmedium\b|\bsmall\b/i, "soft taco"],
];

export function tortillaSize(text) {
  const inches = /(\d+(?:\.\d+)?)\s*(?:-|\s)?\s*(?:inch|in\b|")/i.exec(text);
  if (inches) {
    const diameter = Number(inches[1]);
    if (diameter <= 5) return "street taco";
    if (diameter <= 7) return "fajita";
    if (diameter <= 8.5) return "soft taco";
    if (diameter <= 10.5) return "burrito";
    return "extra large burrito";
  }
  for (const [pattern, size] of TORTILLA_SIZE_WORDS) if (pattern.test(text)) return size;
  return "soft taco";
}

export function tortillaProductTerm(name, amount = "") {
  const lowered = name.toLowerCase();
  if (!/\btortillas?\b/.test(lowered) || /\b(?:chips?|strips?|soup)\b/.test(lowered)) return null;
  if (/\bcorn\b/.test(lowered)) return lowered.includes("white") ? "white corn tortillas" : "corn tortillas";
  let kind = /\bwhole\s+wheat\b/.test(lowered) ? "whole wheat" : "flour";
  if (/\blow\s+carb\b/.test(lowered)) kind = `low carb ${kind}`;
  return `${tortillaSize(`${name} ${amount}`)} ${kind} tortillas`;
}

// Preparation steps never change what is bought.
const PREPARATION_WORDS =
  "cooked|uncooked|drained|undrained|rinsed|peeled|seeded|deseeded|cored|pitted|trimmed|stemmed|" +
  "softened|melted|beaten|whisked|warmed|thawed|defrosted|divided|sifted|packed|lightly|loosely|" +
  "chopped|finely|roughly|coarsely|thinly|freshly|torn|halved|quartered|" +
  "cut|into|pieces|bite-sized|bite\\s+size|optional";
// Cut words describe a product form for packaged goods (diced tomatoes, shredded cheese)
// but only preparation for fresh produce and meat.
const CUT_WORDS = "diced|sliced|minced|cubed|julienned|shredded|grated|crushed|mashed";
const CUT_WORD_PRODUCTS = [/\b(?:crushed|stewed)\s+tomato/i, /\bcrushed\s+red\s+pepper/i, /\bmashed\s+potato/i];
const CANNED_CONTEXT_PATTERN = /\b(?:cans?|canned|tinned|jars?|jarred|ounces?|oz)\b|\d+-ounce/i;

export const MEAT_INGREDIENT_TOKENS = new Set([
  "bacon", "beef", "bison", "breast", "chicken", "drumstick", "ham", "lamb",
  "meat", "mince", "pork", "rib", "roast", "sausage", "steak", "tenderloin",
  "thigh", "turkey", "veal", "wing",
]);
export const VEGETABLE_INGREDIENT_TOKENS = new Set([
  "asparagus", "bean", "beet", "bell", "broccoli", "brussels", "cabbage",
  "carrot", "cauliflower", "celery", "chile", "corn", "cucumber", "eggplant", "garlic",
  "green", "kale", "lettuce", "mushroom", "onion", "pea", "pepper", "potato",
  "pumpkin", "radish", "spinach", "squash", "tomato", "vegetable", "zucchini",
]);
export const FRUIT_INGREDIENT_TOKENS = new Set([
  "apple", "apricot", "avocado", "banana", "berry", "blueberry", "cherry",
  "citrus", "grape", "lemon", "lime", "mango", "melon", "orange", "peach",
  "pear", "pineapple", "plum", "raspberry", "strawberry", "watermelon",
]);
const PRODUCE_AND_MEAT_TOKENS = union(VEGETABLE_INGREDIENT_TOKENS, FRUIT_INGREDIENT_TOKENS, MEAT_INGREDIENT_TOKENS);
const PRODUCE_TOKENS = union(VEGETABLE_INGREDIENT_TOKENS, FRUIT_INGREDIENT_TOKENS);

// Diced tomatoes are the canned product only when the recipe signals a can; otherwise they are fresh.
export function isCannedDicedTomato(name, amount = "") {
  return /\bdiced\s+tomato/i.test(name) && CANNED_CONTEXT_PATTERN.test(`${name} ${amount}`);
}

export function stripPreparationWords(name, amount = "") {
  let stripped = name.replace(
    /\bat\s+room\s+temperature\b|\bto\s+taste\b|\bfor\s+(?:serving|garnish|topping)\b/gi,
    " ",
  );
  stripped = stripped.replace(new RegExp(`\\b(?:${PREPARATION_WORDS})\\b`, "gi"), " ");
  const isFresh = intersects(tokenSet(stripped), PRODUCE_AND_MEAT_TOKENS);
  // In a can or jar, the cut is the product form (diced green chiles, sliced jalapenos).
  const keepsForm =
    CANNED_CONTEXT_PATTERN.test(`${name} ${amount}`) || CUT_WORD_PRODUCTS.some((pattern) => pattern.test(stripped));
  if (isFresh && !keepsForm) stripped = stripped.replace(new RegExp(`\\b(?:${CUT_WORDS})\\b`, "gi"), " ");
  stripped = stripped.replace(/\b(?:cans?|jars?)(?:\s+of)?\b/gi, " ");
  stripped = stripChars(stripped.replace(/\s+/g, " "), " ,-/");
  stripped = stripped.replace(/^(?:and|or)\s+|\s+(?:and|or)$/gi, "").trim();
  return stripped || name;
}

const LEADING_ADJECTIVES = new Set([
  "boneless", "skinless", "large", "medium", "small", "fresh", "lean", "ripe", "firm", "plain",
  "unsalted", "salted", "low-sodium", "extra-virgin", "hot", "mild", "sweet", "dry", "whole",
]);

// Drop ", finely diced"-style notes, but keep adjective lists like "boneless, skinless chicken".
export function dropTrailingNotes(name) {
  const parts = name.split(",").map((part) => part.trim());
  let head = parts[0];
  let index = 1;
  while (index < parts.length && head && LEADING_ADJECTIVES.has(head.split(/\s+/).at(-1).toLowerCase())) {
    head = `${head} ${parts[index]}`;
    index += 1;
  }
  // "whole" is a count word ("2 whole chicken breasts") except in product names.
  return head
    .replace(/\bwhole\s+(?!milk|wheat|grain|chicken\b(?!\s+breasts?)|bean|kernel|foods|fryer)/gi, "")
    .trim();
}

export function productSearchTerm(ingredientName, amount = "") {
  // Preparation notes after a comma ("celery, finely diced") only confuse product search.
  let normalizedName = normalizeShoppingItemName(dropTrailingNotes(ingredientName));
  const chickenTerm = chickenProductTerm(normalizedName);
  if (chickenTerm) return chickenTerm;
  const tortillaTerm = tortillaProductTerm(normalizedName, amount);
  if (tortillaTerm) return tortillaTerm;
  normalizedName = stripPreparationWords(normalizedName, amount);
  // Generic oils are sold as vegetable oil; "cooking oil" otherwise matches cooking sprays.
  normalizedName = normalizedName.replace(/^(?:cooking|neutral|frying)\s+oil$/i, "vegetable oil");
  if (!/\beggs?\b/i.test(normalizedName)) normalizedName = normalizedName.replace(/^(?:large|medium|small)\s+/i, "");

  if (!/\bmince\b/i.test(normalizedName)) return normalizedName;
  const meat = normalizedName.replace(/\bmince\b/gi, "").trim();
  return meat ? `ground ${meat}` : "ground meat";
}

export const ALTERNATIVE_SYNONYMS = {
  courgette: "zucchini",
  aubergine: "eggplant",
  scallions: "green onions",
  scallion: "green onion",
  "spring onions": "green onions",
  "spring onion": "green onion",
  coriander: "cilantro",
  "confectioners sugar": "powdered sugar",
  "icing sugar": "powdered sugar",
  breadcrumbs: "bread crumbs",
};
const DESCRIPTIVE_PRODUCT_WORDS = new Set([
  "boneless", "skinless", "fresh", "frozen", "shredded", "cooked", "diced",
  "chopped", "sliced", "minced", "grated", "large", "medium", "small", "whole",
  "homemade", "organic", "ground",
]);

export function alternativeSearchTerms(ingredientName, amount = "") {
  const canonical = productSearchTerm(ingredientName, amount);
  const terms = [];
  const tortilla = new RegExp(`^(${TORTILLA_SIZES.join("|")}) (.+ tortillas)$`).exec(canonical);
  if (tortilla) {
    // Neighbouring sizes first, then any size.
    const position = TORTILLA_SIZES.indexOf(tortilla[1]);
    const neighbours = TORTILLA_SIZES.filter((size) => size !== tortilla[1]).sort(
      (left, right) => Math.abs(TORTILLA_SIZES.indexOf(left) - position) - Math.abs(TORTILLA_SIZES.indexOf(right) - position),
    );
    terms.push(...neighbours.slice(0, 2).map((size) => `${size} ${tortilla[2]}`));
    terms.push(tortilla[2]);
  }
  for (const [source, alternative] of Object.entries(ALTERNATIVE_SYNONYMS)) {
    if (canonical.toLowerCase().includes(source)) {
      terms.push(canonical.replace(new RegExp(escapeRegExp(source), "gi"), alternative));
    }
  }
  const simplified = canonical
    .split(/\s+/)
    .filter((token) => token && !DESCRIPTIVE_PRODUCT_WORDS.has(token.toLowerCase()))
    .join(" ");
  if (simplified && simplified.toLowerCase() !== canonical.toLowerCase()) terms.push(simplified);
  const rawChicken = /^boneless skinless (chicken (?:breasts|thighs))$/.exec(canonical);
  if (rawChicken) terms.push(rawChicken[1]);
  return [...new Set(terms.map((term) => term.trim()).filter(Boolean))].slice(0, 4);
}

// --- Ranking ---

// Words that make a product a different thing from what a recipe asked for, unless the recipe says so.
const ALTERED_PRODUCT_PATTERNS = [
  "refried", "whipped", "spread", "neufchatel", "reduced\\s+fat", "low\\s+fat", "fat\\s+free",
  "\\blight\\b", "dairy[\\s-]+free", "non[\\s-]+dairy", "plant[\\s-]+based", "vegan", "alternative",
  "flavou?red", "seasoned", "ranch\\s+style", "chili\\s+beans", "sugar[\\s-]+free", "instant", "\\bmix\\b", "\\bdip\\b", "\\bsoup\\b",
  "\\bbroth\\b", "\\bbaby\\b", "\\bsauce\\b", "\\bspray\\b", "\\bchips\\b", "\\bsnacks?\\b",
  "\\bnoodles?\\b", "\\bramen\\b", "\\bshaker\\b",
].map((pattern) => new RegExp(pattern, "i"));

export function alteredProductPenalty(product, query) {
  const description = textOf(product.description);
  return ALTERED_PRODUCT_PATTERNS.filter((pattern) => pattern.test(description) && !pattern.test(query)).length;
}

const GENERIC_PRODUCE_WORDS = new Set(["green", "red", "yellow", "white", "sweet", "bell", "pepper", "vegetable"]);
const MAIN_INGREDIENT_TOKENS = new Set(
  [...union(PRODUCE_AND_MEAT_TOKENS, new Set(["salmon", "tuna", "shrimp", "rice", "pasta", "cheese", "queso", "egg"]))]
    .filter((token) => !GENERIC_PRODUCE_WORDS.has(token)),
);
const PACKAGE_FORM_TOKENS = new Set(["canned", "can", "tinned", "jarred"]);

// -> [missingTerms, altered, costUnknown, eggCartonPreference, cost]
export function productSortKey(product, amount, ingredientName) {
  const [estimatedCost] = productCost(product, amount, ingredientName);
  const query = productSearchTerm(ingredientName, amount);
  // Package-form words help the Kroger query but are rarely in product names.
  const queryTokens = new Set([...tokenSet(query)].filter((token) => !PACKAGE_FORM_TOKENS.has(token)));
  const productTokens = tokenSet(textOf(product.description));
  const missingTerms = [...queryTokens].filter((token) => !productTokens.has(token)).length;
  let eggCartonPreference = 0;
  const required = parseAmount(amount, ingredientName);
  if (ingredientName.toLowerCase().includes("egg") && required && required[0] === COUNT && required[1] <= 12) {
    const packageSize = parseAmount(textOf(firstItem(product).size));
    if (!packageSize || packageSize[0] !== COUNT || packageSize[1] < 12) eggCartonPreference = 1;
  }
  let altered = alteredProductPenalty(product, `${ingredientName} ${query}`);
  // A product built around another main ingredient (tomatoes in "Tomatoes and Green Chiles") is a different item.
  const namedTokens = union(queryTokens, tokenSet(ingredientName));
  // Synonyms (scallions -> green onions) name the same ingredient, not an extra one.
  for (const [source, alternative] of Object.entries(ALTERNATIVE_SYNONYMS)) {
    if (new RegExp(`\\b${escapeRegExp(source)}\\b`, "i").test(query)) {
      for (const token of searchTokens(alternative)) namedTokens.add(token);
    }
  }
  altered += [...productTokens].filter((token) => MAIN_INGREDIENT_TOKENS.has(token) && !namedTokens.has(token)).length;
  return [missingTerms, altered, estimatedCost === null ? 1 : 0, eggCartonPreference, estimatedCost || 0];
}

export function organicFilterForIngredient(ingredientName, organicMeatOnly, organicVegetablesOnly) {
  const tokens = tokenSet(ingredientName);
  if (organicMeatOnly && intersects(tokens, MEAT_INGREDIENT_TOKENS)) return "meat";
  if (organicVegetablesOnly && intersects(tokens, VEGETABLE_INGREDIENT_TOKENS)) return "vegetables";
  return null;
}

export function isOrganicProduct(product) {
  return /\borganic\b/i.test([product.description, product.brand].map(textOf).join(" "));
}

export function isNonGmoProduct(product) {
  return product.nonGmo === true && textOf(product.nonGmoClaimName).toUpperCase().includes("PRODUCT LABELED WITH NON-GMO CLAIM");
}

const PACKAGED_PRODUCE_PATTERN = new RegExp(
  "\\b(?:cans?|canned|jars?|jarred|frozen|dried|dry|sauce|paste|puree|soup|juice|salsa|chips|powder|" +
    "refried|(?:crushed|stewed)\\s+tomato(?:es)?|" +
    "(?:pinto|black|kidney|navy|cannellini|garbanzo|great\\s+northern|lima|white|baked|butter)\\s+beans?)\\b",
  "i",
);

// Fresh fruit and vegetables; canned, frozen, dried and dry-legume products are packaged goods.
export function isFreshProduceIngredient(ingredientName, amount = "") {
  if (PACKAGED_PRODUCE_PATTERN.test(`${ingredientName} ${amount}`)) return false;
  if (isCannedDicedTomato(ingredientName, amount)) return false;
  return intersects(tokenSet(ingredientName), PRODUCE_TOKENS);
}

// Kroger's own labels; the API's brand filter matches only one exact name, so filter locally.
const KROGER_OWN_BRANDS = new Set([
  "kroger", "simple truth", "simple truth organic", "simple truth plant based", "private selection",
  "heritage farm", "smart way", "psst", "bakery fresh goodness", "kroger deli",
]);

export function isKrogerBrand(product) {
  return KROGER_OWN_BRANDS.has(textOf(product.brand).trim().toLowerCase());
}

const CHEESE_INGREDIENT_TOKENS = new Set([
  "asiago", "brie", "cheddar", "cheese", "colby", "feta", "fontina", "gouda",
  "gruyere", "havarti", "jack", "manchego", "mozzarella", "parmesan", "pecorino",
  "provolone", "ricotta", "romano", "swiss",
]);

export function isCheeseIngredient(ingredientName) {
  const tokens = tokenSet(ingredientName);
  return intersects(tokens, CHEESE_INGREDIENT_TOKENS) && !intersects(tokens, new Set(["sauce", "dip", "powder"]));
}

export function isBlockCheeseProduct(product) {
  const description = textOf(product.description).toLowerCase();
  return /\b(?:block|brick|chunk)\b/.test(description) && !/\b(?:shredded|grated|sliced)\b/.test(description);
}

const SOFT_CHEESE_TOKENS = new Set(["brie", "cottage", "cream", "feta", "goat", "mascarpone", "ricotta"]);
const PRE_CUT_CHEESE_PATTERN = "\\b(?:shredded|grated|sliced|crumbled)\\b";

export function prefersBlockForIngredient(ingredientName, preferBlockCheese) {
  return Boolean(preferBlockCheese) && isCheeseIngredient(ingredientName) &&
    !intersects(tokenSet(ingredientName), SOFT_CHEESE_TOKENS);
}

export function stripPreCutWords(term) {
  return term.replace(new RegExp(PRE_CUT_CHEESE_PATTERN, "gi"), "").replace(/\s+/g, " ").trim();
}

function blockCheeseRank(product) {
  if (isBlockCheeseProduct(product)) return 0;
  return new RegExp(PRE_CUT_CHEESE_PATTERN, "i").test(textOf(product.description)) ? 2 : 1;
}

// --- Filters (ProductFilters in api.py) ---

const FILTER_FLAGS = ["kroger_brands_only", "organic_meat_only", "organic_vegetables_only", "non_gmo_only", "prefer_block_cheese"];

function optionalBoolean(body, field, fallback = false) {
  const value = body?.[field];
  if (value === undefined || value === null) return fallback;
  if (typeof value !== "boolean") throw new HttpError(422, `Invalid ${field}.`);
  return value;
}

export function parseProductFilters(body) {
  const filters = {};
  for (const flag of FILTER_FLAGS) filters[flag] = optionalBoolean(body, flag);
  const excludeTerms = body?.exclude_terms ?? [];
  if (!Array.isArray(excludeTerms) || excludeTerms.length > 20 || excludeTerms.some((term) => typeof term !== "string")) {
    throw new HttpError(422, "Invalid exclude_terms.");
  }
  filters.exclude_terms = excludeTerms;
  const maxPrice = body?.max_package_price ?? null;
  if (maxPrice !== null && (typeof maxPrice !== "number" || !(maxPrice > 0 && maxPrice <= 1000))) {
    throw new HttpError(422, "Invalid max_package_price.");
  }
  filters.max_package_price = maxPrice;
  return filters;
}

export function isExcludedProduct(product, filters) {
  const text = `${textOf(product.description)} ${textOf(product.brand)}`;
  for (const rawTerm of filters.exclude_terms) {
    const term = Array.from(rawTerm.trim()).slice(0, 40).join("");
    if (term && new RegExp(`(?<!\\w)${escapeRegExp(term)}(?!\\w)`, "i").test(text)) return true;
  }
  if (filters.max_package_price !== null) {
    const price = productPrice(product);
    if (price === null || price > filters.max_package_price) return true;
  }
  return false;
}

function compareKeys(left, right) {
  for (let index = 0; index < left.length; index += 1) {
    if (left[index] !== right[index]) return left[index] < right[index] ? -1 : 1;
  }
  return 0;
}

export function rankProducts(products, name, amount, filters) {
  const blockPreferred = prefersBlockForIngredient(name, filters.prefer_block_cheese);
  const sortName = blockPreferred ? stripPreCutWords(name) : name;
  const keyed = products.map((candidate) => {
    const [missing, altered, ...rest] = productSortKey(candidate, amount, sortName);
    return { candidate, key: [missing, altered, blockPreferred ? blockCheeseRank(candidate) : 0, ...rest] };
  });
  // Array.prototype.sort is stable, like Python's sorted().
  return keyed.sort((left, right) => compareKeys(left.key, right.key)).map(({ candidate }) => candidate);
}

// Search Kroger for one ingredient, applying every user filter. -> [rankedProducts, organicFilter]
export async function searchIngredientProducts(
  client,
  name,
  amount,
  storeId,
  filters,
  { baseTerm = null, limit = 10, relatedTerms = [] } = {},
) {
  let term = baseTerm || productSearchTerm(name, amount);
  // Classify on both the ingredient and the search term so synonyms (courgette -> zucchini)
  // keep the user's organic and fresh-produce rules.
  const classifyText = [name, term, ...relatedTerms].join(" ");
  const organicFilter = organicFilterForIngredient(classifyText, filters.organic_meat_only, filters.organic_vegetables_only);
  const blockPreferred = prefersBlockForIngredient(name, filters.prefer_block_cheese);
  if (blockPreferred) term = stripPreCutWords(term);
  if (organicFilter && !/\borganic\b/i.test(term)) term = `organic ${term}`;
  if (filters.non_gmo_only) term = `non gmo ${term}`;
  const krogerBrandsOnly = filters.kroger_brands_only && !isFreshProduceIngredient(classifyText, amount);

  const terms = blockPreferred ? [`${term} block`, term] : [term];
  const products = [];
  for (const searchTerm of terms) {
    let found;
    if (krogerBrandsOnly) {
      found = (await client.searchProduct({ term: searchTerm, locationId: storeId, limit: 50 })).filter(isKrogerBrand);
      if (!found.length) {
        found = await client.searchProduct({ term: searchTerm, locationId: storeId, limit, brand: "Kroger" });
      }
    } else {
      found = await client.searchProduct({ term: searchTerm, locationId: storeId, limit });
    }
    if (organicFilter) found = found.filter(isOrganicProduct);
    if (filters.non_gmo_only) found = found.filter(isNonGmoProduct);
    if (filters.exclude_terms.length || filters.max_package_price !== null) {
      found = found.filter((candidate) => !isExcludedProduct(candidate, filters));
    }
    products.push(...found);
    if (blockPreferred && found.some(isBlockCheeseProduct)) break;
  }

  const unique = new Map();
  products.forEach((candidate, index) => {
    const key = textOf(candidate.upc) || textOf(candidate.productId) || `#${index}`;
    if (!unique.has(key)) unique.set(key, candidate);
  });
  return [rankProducts([...unique.values()], name, amount, filters), organicFilter];
}

// Packages to put in the cart: the "N packs" from the cost estimate, else one.
export function purchaseQuantity(purchaseNote) {
  const match = /^(\d+) packs?\b/.exec(purchaseNote || "");
  return match ? Math.max(1, Number.parseInt(match[1], 10)) : 1;
}

export function serializeProduct(product, amount, name) {
  const item = firstItem(product);
  const [estimatedCost, purchaseNote] = productCost(product, amount, name);
  return {
    description: product.description ?? null,
    brand: product.brand ?? null,
    size: item.size ?? null,
    upc: product.upc ?? null,
    price: productPrice(product),
    estimated_cost: estimatedCost,
    purchase_note: purchaseNote,
    quantity: purchaseQuantity(purchaseNote),
  };
}
