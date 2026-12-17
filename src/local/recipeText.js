// On-device ports of recipe text helpers in api.py. Keep these in sync:
//   formatRecipeAmount             <- format_recipe_amount()
//   normalizeRecipeYield           <- normalize_recipe_yield()
//   parseIngredientLine            <- parse_budget_bytes_ingredient()
//   normalizeRecipeInstructions    <- normalize_recipe_instructions()
//   normalizeIngredientName        <- normalize_ingredient_name()
//   isGenericPantrySeasoning       <- is_generic_pantry_seasoning() (+ GENERIC_PANTRY_SEASONING_PATTERNS)
//   splitRecipeShoppingIngredients <- split_recipe_shopping_ingredients()
//   searchTokens                   <- search_tokens()
// tests/js/recipeText.test.js holds fixtures generated from the Python versions.

const NAMED_ENTITIES = {
  amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " ",
  rsquo: "’", lsquo: "‘", rdquo: "”", ldquo: "“", sbquo: "‚", bdquo: "„",
  ndash: "–", mdash: "—", hellip: "…", deg: "°", frac12: "½", frac14: "¼",
  frac34: "¾", frac13: "⅓", frac23: "⅔", frac18: "⅛", times: "×", copy: "©",
  reg: "®", trade: "™", middot: "·", bull: "•", eacute: "é", egrave: "è",
  ecirc: "ê", aacute: "á", agrave: "à", acirc: "â", iacute: "í", oacute: "ó",
  uacute: "ú", ntilde: "ñ", ccedil: "ç", uuml: "ü", ouml: "ö", auml: "ä",
  iuml: "ï", euml: "ë", szlig: "ß", Eacute: "É", Ntilde: "Ñ",
};

// Covers the entities recipe text actually uses; Python's html.unescape() knows the full list.
export function unescapeHtml(text) {
  return String(text).replace(/&(#\d+|#x[0-9a-f]+|[a-z]+);/gi, (entity, body) => {
    if (body[0] === "#") {
      const code = body[1] === "x" || body[1] === "X" ? parseInt(body.slice(2), 16) : parseInt(body.slice(1), 10);
      return Number.isFinite(code) && code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : entity;
    }
    return NAMED_ENTITIES[body] ?? NAMED_ENTITIES[body.toLowerCase()] ?? entity;
  });
}

export function collapseWhitespace(text) {
  return String(text).split(/\s+/).filter(Boolean).join(" ");
}

function gcd(a, b) {
  while (b) [a, b] = [b, a % b];
  return a < 0n ? -a : a;
}

// Python's Fraction(decimal_text) followed by limit_denominator(16) when within 0.001.
function decimalToFraction(text) {
  const [whole, fractional] = text.split(".");
  let numerator = BigInt(whole + fractional);
  let denominator = 10n ** BigInt(fractional.length);
  const divisor = gcd(numerator, denominator);
  numerator /= divisor;
  denominator /= divisor;

  // Exact rational arithmetic, like Fraction: float math misjudges the 0.001 limit
  // (7 - 6.999 is 0.0010000000000003 in floats but exactly 1/1000).
  let best = null;
  for (let q = 1n; q <= 16n; q += 1n) {
    const p = (2n * numerator * q + denominator) / (2n * denominator); // nearest integer to value * q
    let errorNumerator = p * denominator - numerator * q;
    if (errorNumerator < 0n) errorNumerator = -errorNumerator;
    const errorDenominator = q * denominator;
    if (best === null || errorNumerator * best.errorDenominator < best.errorNumerator * errorDenominator) {
      best = { p, q, errorNumerator, errorDenominator };
    }
  }
  // float(error) <= 0.001, as in Python; one division of exact integers is correctly rounded.
  if (Number(best.errorNumerator) / Number(best.errorDenominator) <= 0.001) {
    const divisor16 = gcd(best.p, best.q);
    return [best.p / divisor16, best.q / divisor16];
  }
  return [numerator, denominator];
}

export function formatRecipeAmount(value) {
  const match = /^\s*(\d+\.\d+)(?=\s|$)/.exec(value);
  if (!match) return value.trim();

  const [numerator, denominator] = decimalToFraction(match[1]);
  const whole = numerator / denominator;
  const remainder = numerator % denominator;
  let formatted;
  if (remainder === 0n) formatted = String(whole);
  else if (whole) formatted = `${whole} ${remainder}/${denominator}`;
  else formatted = `${remainder}/${denominator}`;
  return `${formatted}${value.slice(match[0].length)}`.trim();
}

// JSON-LD recipeYield ("4", ["4", "4 servings"], 6) -> "4 servings".
export function normalizeRecipeYield(value) {
  const candidates = Array.isArray(value) ? value : [value];
  const texts = candidates
    .filter((item) => item !== null && item !== undefined && item !== "")
    .map((item) => collapseWhitespace(unescapeHtml(String(item))));
  if (!texts.length) return "";
  let text = texts.find((item) => /[a-z]/i.test(item)) ?? texts[0];
  if (/^\d+(?:\s*-\s*\d+)?$/.test(text)) text = `${text} servings`;
  return Array.from(text).slice(0, 60).join("");
}

const UNIT_PATTERN =
  "(?:lbs?\\.?|pounds?|oz\\.?|ounces?|kg\\.?|kilograms?|g|grams?|ml|milliliters?|l|liters?|" +
  "cups?|c\\.|qts?\\.?|quarts?|pts?\\.?|pints?|" +
  "tbsp\\.?|tablespoons?|tsp\\.?|teaspoons?|cloves?|cans?|jars?|slices?|" +
  "pieces?|breasts?|stalks?|sprigs?|leaves?|bunches?|pinches?|packages?|pkgs?)";
// Package sizes such as "(9-inch)" or "8-ounce" in "2 8-ounce cans tomato sauce".
const PACKAGE_SIZE_PATTERN =
  "(?:\\(\\s*[\\d./]+\\s*-?\\s*(?:inch|in\\.?|ounces?|oz\\.?|pounds?|lbs?\\.?)\\s*\\)" +
  "|[\\d./]+-(?:inch|ounces?|oz|pounds?|lbs?)\\b)";
const INGREDIENT_LINE_PATTERN = new RegExp(
  "^\\s*((?:\\d+\\s+)?(?:\\d+\\s*/\\s*\\d+|\\d+(?:\\s*[¼½¾⅓⅔⅛⅜⅝⅞]|\\.\\d+)?|[¼½¾⅓⅔⅛⅜⅝⅞])" +
    `(?:\\s+${PACKAGE_SIZE_PATTERN})?(?:\\s+${UNIT_PATTERN})?)\\s+(.+?)\\s*$`,
  "i",
);

// "2 cups flour" -> { name: "flour", amount: "2 cups" }.
export function parseIngredientLine(value) {
  const match = INGREDIENT_LINE_PATTERN.exec(value);
  if (!match) return { name: value.trim(), amount: "" };

  const [, amount, rawName] = match;
  const name = rawName
    .replace(/\s+\$[\d.]+\*?\s*$/, "")
    .split("(", 1)[0]
    .replace(/^[ ,.;]+|[ ,.;]+$/g, "");
  return { name: name || value.trim(), amount: formatRecipeAmount(amount) };
}

export function normalizeRecipeInstructions(value) {
  if (typeof value === "string") {
    const text = unescapeHtml(value).replace(/<[^>]+>/g, " ");
    return text.split(/(?:\r?\n)+/).filter((step) => step.trim()).map(collapseWhitespace);
  }
  if (Array.isArray(value)) return value.flatMap(normalizeRecipeInstructions);
  if (value && typeof value === "object") {
    if (typeof value.text === "string") return normalizeRecipeInstructions(value.text);
    return normalizeRecipeInstructions(value.itemListElement ?? []);
  }
  return [];
}

// "large eggs" with amount "2 large" -> "eggs".
export function normalizeIngredientName(name, amount) {
  const amountWords = new Set(amount.toLowerCase().match(/[a-z]+/g) ?? []);
  for (const size of ["large", "medium", "small"]) {
    const prefix = `${size} `;
    if (amountWords.has(size) && name.toLowerCase().startsWith(prefix) && name.toLowerCase().includes("egg")) {
      return name.slice(prefix.length).trim();
    }
  }
  return name.trim();
}

const GENERIC_PANTRY_SEASONING_PATTERNS = [
  "(?:kosher |sea |table )?salt(?: and (?:freshly (?:cracked |ground )?)?(?:black |white )?pepper)?(?: to taste)?",
  "(?:freshly cracked |ground )?(?:black|white) pepper",
  "olive oil",
  "cooking spray",
  "extra virgin olive oil",
  "(?:crushed )?red pepper(?: flakes)?",
  "(?:vegetable|canola|neutral|cooking) oil",
  "baking (?:soda|powder)",
  "(?:apple cider|white|distilled white|rice|red wine|white wine|balsamic) vinegar",
  "(?:low sodium |reduced sodium |light |dark )?soy sauce",
  "(?:grated |minced |fresh |grated fresh |minced fresh |fresh grated )?ginger(?: root)?",
  "(?:dried )?(?:oregano|thyme|rosemary|marjoram|sage)",
  "italian seasoning",
  "garlic powder",
  "onion powder",
  "(?:smoked )?paprika",
  "ground cumin",
  "cumin",
  "chili powder",
  "cayenne pepper",
  "bay leaves?",
].map((pattern) => new RegExp(`^(?:${pattern})$`));

export function isGenericPantrySeasoning(name) {
  // Drop trailing notes such as ", plus more to taste" or ", for serving".
  let normalized = name.split(",", 1)[0].split("(", 1)[0].toLowerCase().replace(/[^a-z ]/g, " ");
  normalized = collapseWhitespace(normalized).replace(/^(?:freshly cracked|ground|dried)\s+/, "");
  if (/\b(?:taco seasoning|saffron|garam masala|zaatar|za atar|cajun seasoning|five spice)\b/.test(normalized)) {
    return false;
  }
  return GENERIC_PANTRY_SEASONING_PATTERNS.some((pattern) => pattern.test(normalized));
}

// -> [shoppingIngredients, excludedSeasonings]
export function splitRecipeShoppingIngredients(ingredients, skipPantrySeasonings) {
  if (!skipPantrySeasonings) return [ingredients, []];
  const shopping = [];
  const excluded = [];
  for (const ingredient of ingredients) {
    (isGenericPantrySeasoning(ingredient.name) ? excluded : shopping).push(ingredient);
  }
  return [shopping, excluded];
}

export function searchTokens(value) {
  const normalized = value.toLowerCase().replace(/\bbread\s+crumbs\b/g, "breadcrumbs");
  return (normalized.match(/[a-z0-9]+/g) ?? []).map((token) => {
    if (token.endsWith("ies") && token.length > 4) token = `${token.slice(0, -3)}y`;
    else if (token.endsWith("oes") && token.length > 4) token = token.slice(0, -2);
    else if (token.endsWith("s") && !token.endsWith("ss") && token.length > 3) token = token.slice(0, -1);
    if (["chili", "chily", "chilli", "chile"].includes(token)) token = "chile";
    return token;
  });
}
