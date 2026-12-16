import unittest

from fastapi import HTTPException
from pydantic import ValidationError

import api
from src import database


def request(**overrides):
    fields = {
        "title": "  Grandma's   Chili ",
        "servings": "6",
        "ingredients": ["2 lbs ground beef", "", "1 15-ounce can kidney beans, drained", "salt"],
        "instructions": ["Brown the beef.", "  ", "Simmer   1 hour."],
    }
    fields.update(overrides)
    return api.CustomRecipeRequest(**fields)


class CustomRecipeTests(unittest.TestCase):
    def setUp(self):
        with database.connect() as connection:
            connection.execute("DELETE FROM saved_recipes")

    def test_create_parses_lines_and_saves(self):
        saved = api.create_custom_recipe(request())["saved_recipe"]
        self.assertEqual(saved["source"], "custom")
        self.assertEqual(saved["title"], "Grandma's Chili")
        self.assertEqual(saved["url"], "")
        self.assertEqual(saved["servings"], "6 servings")
        self.assertEqual(saved["ingredients"], [
            {"name": "ground beef", "amount": "2 lbs"},
            {"name": "kidney beans, drained", "amount": "1 15-ounce can"},
            {"name": "salt", "amount": ""},
        ])
        self.assertEqual(saved["instructions"], ["Brown the beef.", "Simmer 1 hour."])
        self.assertEqual([r["id"] for r in api.list_saved_recipes()["recipes"]], [saved["id"]])

    def test_two_recipes_with_same_title_are_separate(self):
        first = api.create_custom_recipe(request())["saved_recipe"]
        second = api.create_custom_recipe(request())["saved_recipe"]
        self.assertNotEqual(first["id"], second["id"])

    def test_update_replaces_content_in_place(self):
        saved = api.create_custom_recipe(request())["saved_recipe"]
        updated = api.update_custom_recipe(
            saved["id"], request(title="Chili", servings="", ingredients=["1 onion"], instructions=[])
        )["saved_recipe"]
        self.assertEqual(updated["id"], saved["id"])
        self.assertEqual(updated["title"], "Chili")
        self.assertEqual(updated["servings"], "")
        self.assertEqual(updated["ingredients"], [{"name": "onion", "amount": "1"}])
        self.assertEqual(len(api.list_saved_recipes()["recipes"]), 1)

    def test_rejects_empty_recipe(self):
        with self.assertRaises(HTTPException) as caught:
            api.create_custom_recipe(request(ingredients=["  ", ""]))
        self.assertEqual(caught.exception.status_code, 422)
        with self.assertRaises(HTTPException):
            api.create_custom_recipe(request(title="   "))
        with self.assertRaises(ValidationError):
            request(ingredients=["x" * 1001])

    def test_imported_recipes_cannot_be_edited_and_custom_cannot_be_refreshed(self):
        imported = api.save_recipe_record(
            "allrecipes", "https://www.allrecipes.com/recipe/1/x/",
            {"title": "X", "url": "https://www.allrecipes.com/recipe/1/x/", "ingredients": [], "instructions": []},
        )
        with self.assertRaises(HTTPException) as caught:
            api.update_custom_recipe(imported["id"], request())
        self.assertEqual(caught.exception.status_code, 400)
        with self.assertRaises(HTTPException) as caught:
            api.update_custom_recipe(999999, request())
        self.assertEqual(caught.exception.status_code, 404)
        custom = api.create_custom_recipe(request())["saved_recipe"]
        with self.assertRaises(HTTPException) as caught:
            api.refresh_saved_recipe(custom["id"])
        self.assertEqual(caught.exception.status_code, 400)

    def test_search_finds_custom_recipes_by_title_words(self):
        chili = api.create_custom_recipe(request(title="Grandma's Chili"))["saved_recipe"]
        white = api.create_custom_recipe(request(title="White Chicken Chili"))["saved_recipe"]
        api.create_custom_recipe(request(title="Beef Stew"))
        api.save_recipe_record(
            "allrecipes", "https://www.allrecipes.com/recipe/2/chili/",
            {"title": "Chili", "url": "https://www.allrecipes.com/recipe/2/chili/", "ingredients": [], "instructions": []},
        )
        found = api.search_recipe_source("chili", "custom")
        self.assertEqual(found["status"], "found")
        self.assertEqual(found["name"], "Your recipes")
        self.assertEqual([r["id"] for r in found["recipes"]], [str(chili["id"]), str(white["id"])])
        self.assertEqual([r["title"] for r in api.search_custom_recipes("chicken chilies")], ["White Chicken Chili"])
        self.assertEqual(api.search_recipe_source("lasagna", "custom")["status"], "not_found")

    def test_import_custom_recipe_builds_list_without_resaving(self):
        saved = api.create_custom_recipe(request())["saved_recipe"]
        result = api.import_recipe(api.RecipeImportRequest(source="custom", recipe_id=str(saved["id"])))
        self.assertEqual(result["saved_recipe"], saved)
        self.assertEqual([i["name"] for i in result["shopping_ingredients"]], ["ground beef", "kidney beans, drained"])
        self.assertEqual(result["excluded_seasonings"], ["salt"])
        self.assertEqual(len(api.list_saved_recipes()["recipes"]), 1)
        for bad_id in ("999999", "abc"):
            with self.assertRaises(HTTPException) as caught:
                api.import_recipe(api.RecipeImportRequest(source="custom", recipe_id=bad_id))
            self.assertEqual(caught.exception.status_code, 404)


if __name__ == "__main__":
    unittest.main()
