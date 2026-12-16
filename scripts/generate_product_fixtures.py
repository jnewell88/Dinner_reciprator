"""Build tests/js/fixtures/product-rules.json by running the Python product pipeline in api.py.

The JS port in src/local/products.js must reproduce every value. Regenerate after changing either:
    .venv/bin/python scripts/generate_product_fixtures.py
Inputs: tests/js/fixtures/ingredient-corpus.json ([name, amount] pairs) and the CATALOG below.
"""
import json
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT))

import api  # noqa: E402

FIXTURES = ROOT / "tests" / "js" / "fixtures"
NON_GMO = {"nonGmo": True, "nonGmoClaimName": "PRODUCT LABELED WITH NON-GMO CLAIM"}


def product(upc, description, size, price, brand="Kroger", promo=None, sold_by=None, **extra):
    prices = {"regular": price}
    if promo is not None:
        prices["promo"] = promo
    item = {"size": size, "price": prices}
    if sold_by:
        item["soldBy"] = sold_by
    return {"upc": upc, "description": description, "brand": brand, "items": [item], **extra}


CATALOG = [
    product("p01", "Kroger Boneless Skinless Chicken Breasts", "1 lb", 4.99, sold_by="WEIGHT"),
    product("p02", "Simple Truth Organic Boneless Skinless Chicken Thighs", "1.5 lb", 8.49, brand="Simple Truth Organic", **NON_GMO),
    product("p03", "Rotisserie Chicken", "1 each", 6.99, brand="Kroger Deli"),
    product("p04", "Kroger Chunk Chicken Breast in Water", "12.5 oz", 3.29),
    product("p05", "Swanson Chicken Broth", "32 oz", 2.49, brand="Swanson"),
    product("p06", "Kroger 80/20 Ground Beef", "1 lb", 5.49, promo=4.99),
    product("p07", "Simple Truth Organic 85% Lean Ground Beef", "1 lb", 7.99, brand="Simple Truth Organic", **NON_GMO),
    product("p08", "Organic Ground Beef", "1 lb", 8.29, brand="Laura's Lean"),
    product("p09", "Kroger Sharp Cheddar Cheese Block", "8 oz", 2.79),
    product("p10", "Kroger Shredded Sharp Cheddar Cheese", "8 oz", 2.49),
    product("p11", "Tillamook Sharp Cheddar Cheese Slices", "12 oz", 4.99, brand="Tillamook"),
    product("p12", "Philadelphia Original Cream Cheese Brick", "8 oz", 3.49, brand="Philadelphia"),
    product("p13", "Kroger Whole Milk Ricotta Cheese", "15 oz", 3.19),
    product("p14", "Private Selection Grated Parmesan Cheese", "5 oz", 4.49, brand="Private Selection"),
    product("p15", "Kroger Shredded Mozzarella Cheese Low Moisture", "16 oz", 4.29),
    product("p16", "Kroger Diced Tomatoes", "14.5 oz", 0.99),
    product("p17", "Kroger Crushed Tomatoes", "28 oz", 1.79),
    product("p18", "Kroger Diced Tomatoes with Green Chilies Original", "10 oz", 1.0),
    product("p19", "Old El Paso Diced Green Chiles", "4 oz", 1.29, brand="Old El Paso"),
    product("p20", "Roma Tomato", "1 lb", 1.49, brand="", sold_by="WEIGHT"),
    product("p21", "Simple Truth Organic Roma Tomatoes", "1 lb", 2.99, brand="Simple Truth Organic", **NON_GMO),
    product("p22", "Kroger Pinto Beans", "15.5 oz", 0.89),
    product("p23", "Simple Truth Organic Refried Pinto Beans", "16 oz", 1.19, brand="Simple Truth Organic"),
    product("p24", "Bush's Black Beans", "15 oz", 1.29, brand="Bush's"),
    product("p25", "Fresh Green Beans", "1 lb", 2.49, brand="", sold_by="WEIGHT"),
    product("p26", "Zucchini Squash", "1 each", 0.99, brand=""),
    product("p27", "Organic Zucchini", "1 each", 1.49, brand="Simple Truth Organic"),
    product("p28", "Yellow Onion", "1 each", 0.89, brand=""),
    product("p29", "Green Onions Scallions", "1 bunch", 0.79, brand=""),
    product("p30", "Scallion Noodles", "1 ct", 0.5, brand="Annie Chun's"),
    product("p31", "Kroger Grade A Large Eggs", "12 ct", 2.69),
    product("p32", "Kroger Grade A Large Eggs", "18 ct", 3.99),
    product("p33", "Simple Truth Organic Cage Free Large Brown Eggs", "6 ct", 3.29, brand="Simple Truth Organic", **NON_GMO),
    product("p34", "Mission Soft Taco Flour Tortillas", "17.5 oz", 3.29, brand="Mission", description_extra=None),
    product("p35", "Kroger Burrito Size Flour Tortillas 8 ct", "20 oz", 3.49),
    product("p36", "Mission Street Taco White Corn Tortillas", "20 ct", 2.99, brand="Mission"),
    product("p37", "Kroger Fajita Flour Tortillas 10 Count", "17.5 oz", 2.49),
    product("p38", "Kroger Iodized Salt", "26 oz", 0.89),
    product("p39", "Kroger Vegetable Oil", "48 fl oz", 4.29),
    product("p40", "Kroger Canola Oil Cooking Spray", "8 oz", 2.99),
    product("p41", "Kroger Long Grain White Rice", "2 lb", 2.19),
    product("p42", "Kroger Spaghetti", "16 oz", 1.0),
    product("p43", "Kroger Heavy Whipping Cream", "1 pt", 3.49),
    product("p44", "Kroger Unsalted Butter", "16 oz", 4.49, promo="3.99"),
    product("p45", "Kroger All Purpose Flour", "5 lb", 2.79),
    product("p46", "Kroger Granulated Sugar", "4 lb", 3.49),
    product("p47", "Kroger Mild Italian Sausage", "1 lb", 3.99),
    product("p48", "Mystery Item Without Price", "1 each", None, brand="Kroger"),
    product("p49", "Kroger Ranch Style Chili Beans in Sauce", "15 oz", 1.09),
    product("p50", "Kroger Hamburger Buns", "15 oz", 1.99, description_extra=None),
    # Products that the "altered product" ranking rules should push down unless the recipe names them.
    product("p53", "Kroger Light Sour Cream", "16 oz", 1.89),
    product("p54", "Daisy Sour Cream", "16 oz", 2.29, brand="Daisy"),
    product("p55", "Philadelphia Whipped Cream Cheese Spread", "8 oz", 3.99, brand="Philadelphia"),
    product("p56", "Kroger Neufchatel Cheese", "8 oz", 1.99),
    product("p57", "Kroger Reduced Fat Shredded Mozzarella Cheese", "8 oz", 2.49),
    product("p58", "Violife Dairy-Free Cheddar Shreds Vegan Plant Based", "8 oz", 4.99, brand="Violife"),
    product("p59", "Kroger Seasoned Black Beans", "15 oz", 1.09),
    product("p60", "Kroger Instant White Rice", "14 oz", 2.29),
    product("p61", "McCormick Taco Seasoning Mix", "1 oz", 1.29, brand="McCormick"),
    product("p62", "Tostitos Spinach Dip", "15 oz", 4.49, brand="Tostitos"),
    product("p63", "Campbell's Cream of Mushroom Soup", "10.5 oz", 1.49, brand="Campbell's"),
    product("p64", "Kroger Baby Spinach", "5 oz", 2.99),
    product("p65", "Fresh Spinach Bunch", "1 bunch", 1.99, brand=""),
    product("p66", "Kroger Tortilla Chips Restaurant Style", "13 oz", 2.49),
    product("p67", "Nissin Chicken Ramen Noodle Soup", "3 oz", 0.39, brand="Nissin"),
    product("p68", "Kroger Low Fat Milk 2%", "1 gal", 3.29),
    product("p69", "Kroger Whole Milk", "1 gal", 3.49),
    product("p70", "Kroger Sugar Free Flavored Syrup", "24 fl oz", 3.99),
    {"productId": "pid-51", "description": "Fresh Cilantro", "brand": "", "items": [{"size": "1 bunch", "price": {"regular": "0.69"}}]},
    {"upc": "p52", "description": "Kroger Brown Sugar", "brand": "Kroger", "items": []},
]
for entry in CATALOG:
    entry.pop("description_extra", None)


def catalog_tokens(entry):
    return set(api.search_tokens(f"{entry.get('description') or ''} {entry.get('brand') or ''}"))


class FakeClient:
    """mode "all": every product for every term. mode "token": products sharing a word with the term."""

    def __init__(self, mode):
        self.mode = mode
        self.calls = []

    def authenticate_client(self):
        return "token"

    def search_product(self, term, location_id, limit=5, brand=None):
        self.calls.append([term, limit, brand])
        found = list(CATALOG)
        if self.mode == "token":
            words = set(api.search_tokens(term)) - {"organic", "non", "gmo", "block"}
            found = [entry for entry in found if words & catalog_tokens(entry)]
        if brand:
            found = [entry for entry in found if entry.get("brand") == brand]
        return found


# How much of each ranking to keep: the full catalog ranking is long, the token-mode lists are short.
RANKED_LIMIT = {"all": 12, "token": 6}

FILTER_SETS = {
    "default": {},
    "all": {"kroger_brands_only": True, "organic_meat_only": True, "organic_vegetables_only": True,
            "non_gmo_only": True, "prefer_block_cheese": True},
    "brands": {"kroger_brands_only": True},
    "organic": {"organic_meat_only": True, "organic_vegetables_only": True},
    "block": {"prefer_block_cheese": True},
    "exclude": {"exclude_terms": ["Mission", "spray", " Kroger Deli "], "max_package_price": 3.5},
}


def outcome(function, *args):
    try:
        return {"value": function(*args)}
    except Exception as error:  # Python crashes (e.g. ZeroDivisionError) are recorded, not ported.
        return {"error": type(error).__name__}


# (ingredient, amount) pairs whose cost is computed against every catalog product.
COST_CASES = [
    ("ground beef", "1 lb"), ("ground beef", "1.5 lbs"), ("ground beef", "500 g"), ("cheddar cheese", "8 oz"),
    ("cheddar cheese", "2 cups"), ("pinto beans", "2 15-ounce cans"), ("pinto beans", "2 (15 oz.) cans"),
    ("pinto beans", "3 cans"), ("salsa", "1 jar"), ("spaghetti", "1 package"), ("flour tortillas", "12"),
    ("flour tortillas", "8 (8-inch)"), ("eggs", "12"), ("eggs", "2 large"), ("eggs", "1 dozen"), ("milk", "1 1/2 cups"),
    ("heavy cream", "1 pt"), ("butter", "2 tbsp."), ("sugar", "1½ cups"), ("sugar", "¾ cup"), ("rice", "1 c."),
    ("garlic", "3 cloves"), ("onion", "1"), ("tomatoes", "4 medium"), ("cilantro", "1 bunch"), ("salt", "1 tsp"),
    ("oil", "1/4 cup"), ("flour", "5 lb"), ("chicken", "2 kg"), ("water", ""), ("hamburger buns", "8 count"),
]


def search_case(name, amount, filters, mode, base_term=None, related=None):
    client = FakeClient(mode)
    request = api.ProductFilters(**FILTER_SETS[filters])
    try:
        products, organic = api.search_ingredient_products(
            client, name, amount, "S1", request,
            base_term=base_term, limit=10 if base_term is None else 25, related_terms=related,
        )
    except Exception as error:
        return {"error": type(error).__name__}
    return {
        "calls": client.calls,
        "organic_filter": organic,
        "ranked": [entry.get("upc") or entry.get("productId") for entry in products][:RANKED_LIMIT[mode]],
        # Full serialized product for the long rankings; cost, note and cart quantity elsewhere.
        "top": (
            None if not products
            else api.serialize_product(products[0], amount, name) if mode == "all"
            else [api.serialize_product(products[0], amount, name)[key]
                  for key in ("estimated_cost", "purchase_note", "quantity")]
        ),
    }


def main():
    corpus = json.loads((FIXTURES / "ingredient-corpus.json").read_text())
    rules = []
    for name, amount in corpus:
        rules.append({
            "name": name,
            "amount": amount,
            "search_term": outcome(api.product_search_term, name, amount),
            "alternatives": outcome(api.alternative_search_terms, name, amount),
            "label": outcome(api.ingredient_label, name, amount),
            "fresh_produce": outcome(api.is_fresh_produce_ingredient, name, amount),
            "organic_both": outcome(api.organic_filter_for_ingredient, name, True, True),
            "organic_vegetables": outcome(api.organic_filter_for_ingredient, name, False, True),
            "prefers_block": outcome(api.prefers_block_for_ingredient, name, True),
            "amount_parsed": outcome(api.parse_amount, amount, name),
        })

    costs = []
    for entry in CATALOG:
        for name, amount in COST_CASES:
            # [upc, ingredient, amount, {"value": [cost, note]} | {"error": ...}]
            costs.append([entry.get("upc") or entry.get("productId"), name, amount,
                          outcome(api.product_cost, entry, amount, name)])

    searches = []
    # "i" indexes the corpus (rules[i] has the same name and amount).
    for index, (name, amount) in enumerate(corpus):
        searches.append({"i": index, "filters": "default", "mode": "all",
                         "result": search_case(name, amount, "default", "all")})
        for filters in FILTER_SETS:
            searches.append({"i": index, "filters": filters, "mode": "token",
                             "result": search_case(name, amount, filters, "token")})
        terms = outcome(api.alternative_search_terms, name, amount).get("value") or []
        for term in terms[:1]:
            searches.append({"i": index, "filters": "organic", "mode": "token",
                             "base_term": term, "related": terms,
                             "result": search_case(name, amount, "organic", "token", term, terms)})

    fixture = {
        "generated_by": "scripts/generate_product_fixtures.py",
        "catalog": CATALOG,
        "filter_sets": FILTER_SETS,
        "rules": rules,
        "costs": costs,
        "searches": searches,
    }
    path = FIXTURES / "product-rules.json"
    path.write_text(json.dumps(fixture, ensure_ascii=False, separators=(",", ":")) + "\n")
    print(f"{path.relative_to(ROOT)}: {len(rules)} rule rows, {len(costs)} costs, {len(searches)} searches, "
          f"{path.stat().st_size // 1024} KiB")


if __name__ == "__main__":
    main()
