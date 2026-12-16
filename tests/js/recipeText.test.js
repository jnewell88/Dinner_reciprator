import { describe, expect, it } from "vitest";
import {
  formatRecipeAmount,
  isGenericPantrySeasoning,
  normalizeIngredientName,
  normalizeRecipeInstructions,
  normalizeRecipeYield,
  parseIngredientLine,
  searchTokens,
  splitRecipeShoppingIngredients,
} from "../../src/local/recipeText.js";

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

const PANTRY_SEASONINGS = {
  "kosher salt": true,
  "salt and freshly ground black pepper to taste": true,
  "Olive Oil, plus more for drizzling": true,
  "ground cumin": true,
  "dried oregano": true,
  "taco seasoning": false,
  "garam masala": false,
  "2 tsp garlic powder": false,
  "smoked paprika (optional)": true,
  "chicken breasts": false,
  "crushed red pepper flakes": true,
  "fresh grated ginger": true,
  "low sodium soy sauce": true,
  "bay leaf": false, // Python quirk: the pattern is "bay leaves?"
  "cumin seeds": false,
};

describe("isGenericPantrySeasoning (is_generic_pantry_seasoning)", () => {
  for (const [name, expected] of Object.entries(PANTRY_SEASONINGS)) {
    it(name, () => expect(isGenericPantrySeasoning(name)).toBe(expected));
  }
  it("splits shopping ingredients only when skipping seasonings", () => {
    const ingredients = [{ name: "kosher salt", amount: "1 tsp" }, { name: "chicken breasts", amount: "2" }];
    expect(splitRecipeShoppingIngredients(ingredients, true)).toEqual([[ingredients[1]], [ingredients[0]]]);
    expect(splitRecipeShoppingIngredients(ingredients, false)).toEqual([ingredients, []]);
  });
});

describe("normalizeRecipeInstructions (normalize_recipe_instructions)", () => {
  const cases = [
    ["Step one.\nStep two.\r\n\r\nStep  three &amp; four.", ["Step one.", "Step two.", "Step three & four."]],
    ["<p>Mix</p>\n<p>Bake</p>", ["Mix", "Bake"]],
    [
      [
        { "@type": "HowToStep", text: "Boil water." },
        { "@type": "HowToSection", itemListElement: [{ text: "Add pasta." }, { text: "Drain." }] },
      ],
      ["Boil water.", "Add pasta.", "Drain."],
    ],
    [{ text: "Serve." }, ["Serve."]],
    [null, []],
    [5, []],
  ];
  cases.forEach(([value, expected], index) => {
    it(`case ${index + 1}`, () => expect(normalizeRecipeInstructions(value)).toEqual(expected));
  });
});

describe("searchTokens (search_tokens)", () => {
  const cases = {
    "Bread Crumbs": ["breadcrumb"],
    "Cherries and tomatoes": ["cherry", "and", "tomato"],
    "Chilli beans": ["chile", "bean"],
    "glass dishes": ["glass", "dishe"],
    "Beef Chili!": ["beef", "chile"],
  };
  for (const [value, expected] of Object.entries(cases)) {
    it(value, () => expect(searchTokens(value)).toEqual(expected));
  }
});

describe("normalizeIngredientName (normalize_ingredient_name)", () => {
  it("drops egg size words that are already in the amount", () => {
    expect(normalizeIngredientName("large eggs", "2 large")).toBe("eggs");
    expect(normalizeIngredientName("Large Eggs", "3 large")).toBe("Eggs");
    expect(normalizeIngredientName("large onion", "1 large")).toBe("large onion");
    expect(normalizeIngredientName(" eggs ", "2")).toBe("eggs");
  });
});
