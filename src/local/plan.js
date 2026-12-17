// On-device port of the Meal Plan helpers in api.py. Keep these in sync:
//   scaleAmount        <- scale_amount() (+ quantity_value(), SCALE_QUANTITY_PATTERN)
//   scaleServings      <- scale_servings()
//   combinePlanAmounts <- combine_plan_amounts()
//   planItems          <- plan_items()
// src/scaling.js is the display-only version for the saved-recipe view and formats quantities
// differently (decimals vs. format_recipe_amount() fractions); do not reuse it here.
// tests/js/fixtures/plan-rules.json holds fixtures generated from the Python versions.

import { PACKAGE_ONLY_PATTERN, ingredientLabel, parseAmount, productSearchTerm } from "./products.js";
import { formatRecipeAmount, isGenericPantrySeasoning } from "./recipeText.js";

const FRACTION_VALUES = { "¼": 0.25, "½": 0.5, "¾": 0.75, "⅓": 1 / 3, "⅔": 2 / 3, "⅛": 0.125, "⅜": 0.375, "⅝": 0.625, "⅞": 0.875 };
const SCALE_QUANTITY_PATTERN = /^\s*(\d+\s+\d+\s*\/\s*\d+|\d+\s*[¼½¾⅓⅔⅛⅜⅝⅞]|\d+\s*\/\s*\d+|\d+(?:\.\d+)?|[¼½¾⅓⅔⅛⅜⅝⅞])/;

// Python's f"{value:.{digits}f}": correctly rounded, ties to even on the exact binary value.
// (JS toFixed() rounds exact ties up, e.g. 0.03125 -> "0.0313" where Python gives "0.0312".)
export function pyFixed(value, digits) {
  const text = value.toFixed(digits);
  const exact = Math.abs(value).toFixed(100); // exact decimal expansion for realistic magnitudes
  const point = exact.indexOf(".");
  const tail = exact.slice(point + 1 + digits);
  if (!/^50*$/.test(tail)) return text;
  // Exact tie: toFixed rounded away from zero; step back if that made the last digit odd.
  const lastDigit = Number(text[text.length - 1]);
  if (lastDigit % 2 === 0) return text;
  const unit = 10 ** -digits;
  const adjusted = Math.abs(Number(text)) - unit;
  return `${value < 0 && adjusted !== 0 ? "-" : ""}${adjusted.toFixed(digits)}`;
}

// Python's round(value, digits) for floats.
export function pyRound(value, digits) {
  return Number(pyFixed(value, digits));
}

// Python's f"{value:g}" (6 significant digits, trailing zeros dropped).
export function pyFormatG(value) {
  if (value === 0) return Object.is(value, -0) ? "-0" : "0";
  if (!Number.isFinite(value)) return Number.isNaN(value) ? "nan" : value > 0 ? "inf" : "-inf";
  const [mantissa, exponentText] = value.toExponential(5).split("e");
  const exponent = Number(exponentText);
  const strip = (text) => (text.includes(".") ? text.replace(/0+$/, "").replace(/\.$/, "") : text);
  if (exponent < -4 || exponent >= 6) {
    const sign = exponent < 0 ? "-" : "+";
    return `${strip(mantissa)}e${sign}${String(Math.abs(exponent)).padStart(2, "0")}`;
  }
  return strip(value.toFixed(Math.max(0, 5 - exponent)));
}

function quantityValue(rawText) {
  let text = rawText.split(/\s+/).filter(Boolean).join(" ");
  const mixedUnicode = /^(\d+)\s*([¼½¾⅓⅔⅛⅜⅝⅞])$/.exec(text);
  if (mixedUnicode) return Number(mixedUnicode[1]) + FRACTION_VALUES[mixedUnicode[2]];
  if (Object.hasOwn(FRACTION_VALUES, text)) return FRACTION_VALUES[text];
  if (text.includes("/")) {
    let whole = 0;
    if (text.split("/")[0].trim().includes(" ")) {
      const space = text.indexOf(" ");
      whole = Number(text.slice(0, space));
      text = text.slice(space + 1);
    }
    const [numerator, denominator] = text.split("/").map((part) => part.trim());
    return whole + Number(numerator) / Number(denominator);
  }
  return Number(text);
}

// Scale the leading quantity of each "+"-joined amount ("1 1/2 cups" x2 -> "3 cups").
export function scaleAmount(amount, factor) {
  if (factor === 1 || !amount) return amount;
  return amount.split("+").map((rawPart) => {
    const part = rawPart.trim();
    const match = SCALE_QUANTITY_PATTERN.exec(part);
    if (!match) return part;
    const value = quantityValue(match[1]) * factor;
    const rest = part.slice(match[0].length);
    const number = pyFixed(value, 4).replace(/0+$/, "").replace(/\.$/, "");
    return formatRecipeAmount(`${number}${rest}`);
  }).join(" + ");
}

export function scaleServings(servings, factor) {
  if (factor === 1 || !servings) return servings;
  return servings.replace(/\d+/g, (number) => pyFormatG(Number(number) * factor));
}

const DIMENSION_UNITS = { mass: "g", volume: "ml", count: "each" };

// Sum amounts that share a dimension ("1 c." + "2 tbsp." -> ml); otherwise list them.
export function combinePlanAmounts(amounts, name) {
  const present = amounts.filter(Boolean);
  if (!present.length) return "";
  if (present.length === 1) return present[0];
  const parsed = present.map((amount) => parseAmount(amount, name));
  if (parsed.every(Boolean) && new Set(parsed.map(([dimension]) => dimension)).size === 1) {
    const total = parsed.reduce((sum, [, value]) => sum + value, 0);
    return `${pyFormatG(pyRound(total, 1))} ${DIMENSION_UNITS[parsed[0][0]]}`;
  }
  const packages = present.map((amount) => PACKAGE_ONLY_PATTERN.exec(amount));
  if (packages.every(Boolean)) {
    return `${packages.reduce((sum, match) => sum + Number(match[1]), 0)} packages`;
  }
  return present.join(" + ");
}

// Merge ingredients across recipes by product search term; split out pantry seasonings.
export function planItems(recipes, skipPantrySeasonings) {
  const grouped = new Map();
  const skipped = new Map();
  for (const recipe of recipes) {
    for (const ingredient of recipe.ingredients) {
      const name = String(ingredient.name || "").trim();
      const amount = String(ingredient.amount || "").trim();
      if (!name) continue;
      const target = skipPantrySeasonings && isGenericPantrySeasoning(name) ? skipped : grouped;
      const key = productSearchTerm(name, amount).toLowerCase();
      if (!target.has(key)) target.set(key, { name, amounts: [], meals: [] });
      const entry = target.get(key);
      entry.amounts.push(amount);
      if (!entry.meals.includes(recipe.title)) entry.meals.push(recipe.title);
    }
  }
  const finish = ({ name, amounts, meals }) => {
    const amountText = amounts.filter(Boolean).join(" + ");
    return {
      name,
      meals,
      amount: combinePlanAmounts(amounts, name),
      amount_text: amountText,
      ingredient: ingredientLabel(name, amountText),
    };
  };
  return [[...grouped.values()].map(finish), [...skipped.values()].map(finish)];
}
