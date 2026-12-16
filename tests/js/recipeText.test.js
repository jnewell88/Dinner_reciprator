import { describe, expect, it } from "vitest";
import { formatRecipeAmount, normalizeRecipeYield, parseIngredientLine } from "../../src/local/recipeText.js";

// Expected values were generated from the Python helpers in api.py, which these functions mirror.
const PARSED_LINES = {
  "2 cups flour": { name: "flour", amount: "2 cups" },
  "1 1/2 cups milk": { name: "milk", amount: "1 1/2 cups" },
  "½ tsp salt": { name: "salt", amount: "½ tsp" },
  "1½ cups sugar": { name: "sugar", amount: "1½ cups" },
  "2 15-ounce cans black beans": { name: "black beans", amount: "2 15-ounce cans" },
  "1 (9-inch) pie crust": { name: "pie crust", amount: "1 (9-inch)" },
  "3 cloves garlic, minced": { name: "garlic, minced", amount: "3 cloves" },
  "0.333 cup water": { name: "water", amount: "1/3 cup" },
  "1.5 lbs ground beef": { name: "ground beef", amount: "1 1/2 lbs" },
  "salt and pepper to taste": { name: "salt and pepper to taste", amount: "" },
  "2 tbsp. butter (softened)": { name: "butter", amount: "2 tbsp." },
  "1 onion $0.32*": { name: "onion", amount: "1" },
  "4 boneless skinless chicken breasts": { name: "boneless skinless chicken breasts", amount: "4" },
  "0.37 cup oil": { name: "oil", amount: "37/100 cup" },
  "1.2345 kg potatoes": { name: "potatoes", amount: "1 469/2000 kg" },
  "2 8-ounce cans tomato sauce": { name: "tomato sauce", amount: "2 8-ounce cans" },
  "10 large eggs": { name: "large eggs", amount: "10" },
  "3/4 cup chopped pecans": { name: "chopped pecans", amount: "3/4 cup" },
};

const FORMATTED_AMOUNTS = {
  "0.5 cup": "1/2 cup",
  "1.25": "1 1/4",
  "2.0 tbsp": "2 tbsp",
  "0.333": "1/3",
  "0.3333333333333333 cup": "1/3 cup",
  "1.2345 kg": "1 469/2000 kg",
  "3": "3",
  "abc": "abc",
};

const YIELDS = {
  "4": "4 servings",
  "4-6": "4-6 servings",
  "Makes 12 cookies": "Makes 12 cookies",
  "  6  servings ": "6 servings",
  "&amp; 8": "& 8",
  "": "",
};

describe("parseIngredientLine (parse_budget_bytes_ingredient)", () => {
  for (const [line, expected] of Object.entries(PARSED_LINES)) {
    it(line, () => expect(parseIngredientLine(line)).toEqual(expected));
  }
});

describe("formatRecipeAmount (format_recipe_amount)", () => {
  for (const [value, expected] of Object.entries(FORMATTED_AMOUNTS)) {
    it(value, () => expect(formatRecipeAmount(value)).toBe(expected));
  }
});

describe("normalizeRecipeYield (normalize_recipe_yield)", () => {
  for (const [value, expected] of Object.entries(YIELDS)) {
    it(JSON.stringify(value), () => expect(normalizeRecipeYield(value)).toBe(expected));
  }
  it("prefers the worded yield in a list", () => {
    expect(normalizeRecipeYield(["4", "4 servings"])).toBe("4 servings");
    expect(normalizeRecipeYield([6])).toBe("6 servings");
    expect(normalizeRecipeYield(null)).toBe("");
  });
});
