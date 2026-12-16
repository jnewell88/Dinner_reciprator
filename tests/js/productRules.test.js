// Replays tests/js/fixtures/product-rules.json, generated from api.py by
// scripts/generate_product_fixtures.py: the JS product pipeline must match the Python one exactly.
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  alternativeSearchTerms,
  ingredientLabel,
  isFreshProduceIngredient,
  organicFilterForIngredient,
  parseAmount,
  parseProductFilters,
  prefersBlockForIngredient,
  productCost,
  productSearchTerm,
  purchaseQuantity,
  searchIngredientProducts,
  serializeProduct,
} from "../../src/local/products.js";
import { searchTokens } from "../../src/local/recipeText.js";

const fixture = JSON.parse(readFileSync(new URL("./fixtures/product-rules.json", import.meta.url), "utf8"));
const catalogByUpc = new Map(fixture.catalog.map((entry) => [entry.upc ?? entry.productId, entry]));

// Same behaviour as FakeClient in the generator.
class FakeClient {
  constructor(mode) {
    this.mode = mode;
    this.calls = [];
  }

  async searchProduct({ term, limit = 5, brand = null }) {
    this.calls.push([term, limit, brand]);
    let found = [...fixture.catalog];
    if (this.mode === "token") {
      const ignored = new Set(["organic", "non", "gmo", "block"]);
      const words = new Set(searchTokens(term).filter((word) => !ignored.has(word)));
      found = found.filter((entry) =>
        searchTokens(`${entry.description || ""} ${entry.brand || ""}`).some((token) => words.has(token)));
    }
    if (brand) found = found.filter((entry) => entry.brand === brand);
    return found.map((entry) => structuredClone(entry));
  }
}

// Python errors (e.g. ZeroDivisionError on "1/0 cup") are crashes there; the port is not held to them.
function expectOutcome(actual, outcome) {
  if ("error" in outcome) return;
  expect(actual()).toEqual(outcome.value);
}

describe("ingredient rules match api.py", () => {
  const checks = [
    ["search_term", (row) => productSearchTerm(row.name, row.amount)],
    ["alternatives", (row) => alternativeSearchTerms(row.name, row.amount)],
    ["label", (row) => ingredientLabel(row.name, row.amount)],
    ["fresh_produce", (row) => isFreshProduceIngredient(row.name, row.amount)],
    ["organic_both", (row) => organicFilterForIngredient(row.name, true, true)],
    ["organic_vegetables", (row) => organicFilterForIngredient(row.name, false, true)],
    ["prefers_block", (row) => prefersBlockForIngredient(row.name, true)],
    ["amount_parsed", (row) => parseAmount(row.amount, row.name)],
  ];
  for (const [field, compute] of checks) {
    it(field, () => {
      for (const row of fixture.rules) {
        if ("error" in row[field]) continue;
        expect([row.name, row.amount, compute(row)]).toEqual([row.name, row.amount, row[field].value]);
      }
    });
  }
});

describe("product costs match api.py", () => {
  it(`${fixture.costs.length} product/amount pairs`, () => {
    for (const [upc, name, amount, outcome] of fixture.costs) {
      if ("error" in outcome) continue;
      expect([upc, name, amount, productCost(catalogByUpc.get(upc), amount, name)])
        .toEqual([upc, name, amount, outcome.value]);
    }
  });
});

describe("search, filtering and ranking match api.py", () => {
  for (const mode of ["all", "token"]) {
    const cases = fixture.searches.filter((entry) => entry.mode === mode);
    it(`${cases.length} ${mode}-catalog searches`, async () => {
      for (const entry of cases) {
        const { name, amount } = fixture.rules[entry.i];
        const expected = entry.result;
        if ("error" in expected) continue;
        const client = new FakeClient(mode);
        const filters = parseProductFilters(fixture.filter_sets[entry.filters]);
        const options = entry.base_term
          ? { baseTerm: entry.base_term, limit: 25, relatedTerms: entry.related }
          : {};
        const [products, organicFilter] = await searchIngredientProducts(client, name, amount, "S1", filters, options);
        const limit = mode === "all" ? 12 : 6;
        let top = null;
        if (products.length) {
          const serialized = serializeProduct(products[0], amount, name);
          top = mode === "all"
            ? serialized
            : [serialized.estimated_cost, serialized.purchase_note, serialized.quantity];
        }
        const context = [name, amount, entry.filters, entry.base_term ?? null];
        expect([...context, {
          calls: client.calls,
          organic_filter: organicFilter,
          ranked: products.map((product) => product.upc ?? product.productId).slice(0, limit),
          top,
        }]).toEqual([...context, expected]);
      }
    });
  }
});

describe("purchaseQuantity", () => {
  it("reads the pack count from the cost note", () => {
    expect(purchaseQuantity("3 packs (15 oz each)")).toBe(3);
    expect(purchaseQuantity("1 pack (1 lb each)")).toBe(1);
    expect(purchaseQuantity("1 lb by weight")).toBe(1);
    expect(purchaseQuantity(null)).toBe(1);
  });
});
