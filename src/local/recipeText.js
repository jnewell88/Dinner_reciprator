// On-device ports of recipe text helpers in api.py. Keep these in sync:
//   formatRecipeAmount   <- format_recipe_amount()
//   normalizeRecipeYield <- normalize_recipe_yield()
//   parseIngredientLine  <- parse_budget_bytes_ingredient()
// tests/js/recipeText.test.js holds fixtures generated from the Python versions.

const NAMED_ENTITIES = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " " };

// Covers the entities recipe text actually uses; Python's html.unescape() knows the full list.
export function unescapeHtml(text) {
  return String(text).replace(/&(#\d+|#x[0-9a-f]+|[a-z]+);/gi, (entity, body) => {
    if (body[0] === "#") {
      const code = body[1] === "x" || body[1] === "X" ? parseInt(body.slice(2), 16) : parseInt(body.slice(1), 10);
      return Number.isFinite(code) && code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : entity;
    }
    return NAMED_ENTITIES[body.toLowerCase()] ?? entity;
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

  const value = Number(text);
  let best = null;
  for (let q = 1; q <= 16; q += 1) {
    const p = Math.round(value * q);
    const error = Math.abs(p / q - value);
    if (best === null || error < best.error) best = { p, q, error };
  }
  if (best.error <= 0.001) {
    const divisor16 = Number(gcd(BigInt(best.p), BigInt(best.q)));
    return [BigInt(best.p / divisor16), BigInt(best.q / divisor16)];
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
