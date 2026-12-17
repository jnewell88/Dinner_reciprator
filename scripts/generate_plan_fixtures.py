"""Build tests/js/fixtures/plan-rules.json by running the Meal Plan helpers in api.py.

The JS port in src/local/plan.js must reproduce every value. Regenerate after changing either:
    .venv/bin/python scripts/generate_plan_fixtures.py
Inputs: tests/js/fixtures/ingredient-corpus.json ([name, amount] pairs) plus the cases below.
"""
import json
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT))

import api  # noqa: E402

FIXTURES = ROOT / "tests" / "js" / "fixtures"
FACTORS = [1, 2, 3, 4]

EXTRA_AMOUNTS = [
    "", "1 1/2 cups", "1½ cups", "1 ½ cup", "⅓ cup", "⅔ cup", "1/32 teaspoon", "1/16 tsp", "1 1 / 3 cups",
    "3/ 4 cup", "1 /2 cup", "0.5 cup", "2.333 cups", "12.5 oz", "1/0 cup", "pinch", "to taste", "2 15-ounce cans",
    "1 (15 oz.) can", "1 cup + 2 tablespoons", "1/2 cup + 1/3 cup", "+", "1 + ", "3 large", "1 dozen", "7",
    "1.125 lb", "0.0625 cup", "10 1/2 ounces", "2-3 cloves", "1 to 2 tsp", "100 g", "1.75", "5/8 cup", "⅛ tsp",
]

SERVINGS = ["", "4 servings", "4-6 servings", "Serves 12", "makes 1 loaf", "8", "24 cookies", "1 9x13 pan"]

COMBINE_CASES = [
    ("onion", ["1", "2"]),
    ("onion", ["1/4", "2"]),
    ("onion", ["1/4", "1/4", "1/4", "1/4", "1/4"]),
    ("milk", ["1 c.", "2 tbsp."]),
    ("milk", ["1 cup", "1 tablespoon", "1 teaspoon"]),
    ("milk", ["1 cup", "8 ounces"]),
    ("ground beef", ["1 lb", "500 g"]),
    ("ground beef", ["1 lb", ""]),
    ("ground beef", ["", ""]),
    ("ground beef", ["1.5 lbs"]),
    ("pinto beans", ["2 15-ounce cans", "1 (15 oz.) can"]),
    ("pinto beans", ["3 cans", "1 can"]),
    ("salsa", ["1 jar", "2 cups"]),
    ("garlic", ["3 cloves", "2 cloves"]),
    ("eggs", ["2 large", "3"]),
    ("flour tortillas", ["8 (8-inch)", "12"]),
    ("butter", ["2 tbsp.", "1/2 cup", "4 oz"]),
    ("water", ["1 cup", "1 cup", "1 cup", "1 cup", "1 cup", "1 cup", "1 cup", "1 cup", "1 cup", "1 cup"]),
    ("flour", ["5 lb", "5 lb", "5 lb", "5 lb", "5 lb", "5 lb", "5 lb", "5 lb", "5 lb", "5 lb", "5 lb", "5 lb"]),
    ("rice", ["1 c.", "pinch"]),
]


def outcome(function, *args):
    try:
        return {"value": function(*args)}
    except Exception as error:  # Python crashes (e.g. ZeroDivisionError) are recorded, not ported.
        return {"error": type(error).__name__}


def corpus_recipes(corpus):
    """Slice the corpus into overlapping "meals" so ingredients repeat across recipes."""
    corpus = [row for row in corpus if "/0" not in row[1]]  # api.py crashes on "1/0 cup"
    recipes = []
    for index, start in enumerate(range(0, len(corpus), 9)):
        rows = corpus[start:start + 14]
        recipes.append({
            "title": f"Meal {index + 1}",
            "ingredients": [{"name": name, "amount": amount} for name, amount in rows],
        })
    return recipes


def plan_case(recipes, factors, skip):
    scaled = []
    for recipe, factor in zip(recipes, factors):
        ingredients = recipe["ingredients"]
        title = recipe["title"]
        if factor != 1:
            ingredients = [
                {**ingredient, "amount": api.scale_amount(str(ingredient.get("amount") or ""), factor)}
                for ingredient in ingredients
            ]
            title = f"{title} (×{factor})"
        scaled.append({"title": title, "ingredients": ingredients})
    items, skipped = api.plan_items(scaled, skip)
    return {"items": items, "skipped": skipped}


def main():
    corpus = json.loads((FIXTURES / "ingredient-corpus.json").read_text(encoding="utf-8"))
    amounts = list(dict.fromkeys([amount for _, amount in corpus] + EXTRA_AMOUNTS))
    scale = [[amount, factor, outcome(api.scale_amount, amount, factor)] for amount in amounts for factor in FACTORS]
    servings = [[text, factor, api.scale_servings(text, factor)] for text in SERVINGS for factor in FACTORS]
    combine = [[name, amounts_, outcome(api.combine_plan_amounts, amounts_, name)] for name, amounts_ in COMBINE_CASES]

    recipes = corpus_recipes(corpus)
    plans = []
    for skip in (True, False):
        for factors in ([1] * len(recipes), [(index % 4) + 1 for index in range(len(recipes))], [2] * len(recipes)):
            try:
                result = {"value": plan_case(recipes, factors, skip)}
            except Exception as error:
                result = {"error": type(error).__name__}
            plans.append({"skip": skip, "factors": factors, "result": result})

    fixture = {
        "generated_by": "scripts/generate_plan_fixtures.py",
        "scale": scale,
        "servings": servings,
        "combine": combine,
        "recipes": recipes,
        "plans": plans,
    }
    path = FIXTURES / "plan-rules.json"
    path.write_text(json.dumps(fixture, ensure_ascii=False, separators=(",", ":")) + "\n", encoding="utf-8")
    errors = sum("error" in row[2] for row in scale)
    print(f"{path.relative_to(ROOT)}: {len(scale)} scale rows ({errors} Python errors), {len(servings)} servings, "
          f"{len(combine)} combine, {len(plans)} plans, {path.stat().st_size // 1024} KiB")


if __name__ == "__main__":
    main()
