// Replays tests/js/fixtures/plan-rules.json, generated from api.py by
// scripts/generate_plan_fixtures.py: the JS Meal Plan helpers must match the Python ones exactly.
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  combinePlanAmounts,
  planItems,
  pyFixed,
  pyFormatG,
  pyRound,
  scaleAmount,
  scaleServings,
} from "../../src/local/plan.js";

const fixture = JSON.parse(readFileSync(new URL("./fixtures/plan-rules.json", import.meta.url), "utf8"));

describe("Python number formatting", () => {
  it("rounds exact ties to even like Python", () => {
    expect(pyFixed(0.03125, 4)).toBe("0.0312");
    expect(pyFixed(0.09375, 4)).toBe("0.0938");
    expect(pyFixed(2.5, 0)).toBe("2");
    expect(pyFixed(1.0, 4)).toBe("1.0000");
    expect(pyRound(2.25, 1)).toBe(2.2);
    expect(pyRound(2.35, 1)).toBe(2.4); // 2.35 is stored slightly above the tie
    expect(pyRound(0.125, 2)).toBe(0.12);
  });

  it("formats like Python's :g", () => {
    expect([0, 3, 2.2, 1250.0, 123456, 1234567, 0.0001, 0.00001, 946.4].map(pyFormatG))
      .toEqual(["0", "3", "2.2", "1250", "123456", "1.23457e+06", "0.0001", "1e-05", "946.4"]);
  });
});

describe("Meal Plan helpers match api.py", () => {
  it("scale_amount", () => {
    for (const [amount, factor, outcome] of fixture.scale) {
      if ("error" in outcome) continue; // Python crashes (1/0) are not ported
      expect([amount, factor, scaleAmount(amount, factor)]).toEqual([amount, factor, outcome.value]);
    }
  });

  it("scale_servings", () => {
    for (const [text, factor, expected] of fixture.servings) {
      expect([text, factor, scaleServings(text, factor)]).toEqual([text, factor, expected]);
    }
  });

  it("combine_plan_amounts", () => {
    for (const [name, amounts, outcome] of fixture.combine) {
      expect([name, amounts, combinePlanAmounts(amounts, name)]).toEqual([name, amounts, outcome.value]);
    }
  });

  it("plan_items with scaling", () => {
    for (const { skip, factors, result } of fixture.plans) {
      const recipes = fixture.recipes.map((recipe, index) => {
        const factor = factors[index];
        if (factor === 1) return recipe;
        return {
          title: `${recipe.title} (×${factor})`,
          ingredients: recipe.ingredients.map((ingredient) => ({
            ...ingredient,
            amount: scaleAmount(String(ingredient.amount || ""), factor),
          })),
        };
      });
      const [items, skipped] = planItems(recipes, skip);
      expect({ items, skipped }).toEqual(result.value);
    }
  });
});
