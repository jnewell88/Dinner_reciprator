import copy
import json
import unittest

from fastapi import HTTPException

import api
from src import database


def recipe(**overrides):
    fields = {
        "source": "budgetbytes",
        "source_recipe_id": "https://www.budgetbytes.com/chili/",
        "title": "Chili",
        "url": "https://www.budgetbytes.com/chili/",
        "servings": "6 servings",
        "saved_at": "2026-11-01T12:00:00.000000+00:00",
        "ingredients": [{"name": "ground beef", "amount": "1 lb"}, {"name": "salt", "amount": ""}],
        "instructions": ["Brown the beef.", "Simmer."],
    }
    fields.update(overrides)
    return fields


def backup(*recipes, store=None, **overrides):
    fields = {"format": "supper-run-backup", "version": 1, "exported_at": "x", "store": store, "recipes": list(recipes)}
    fields.update(overrides)
    return fields


class BackupTests(unittest.TestCase):
    def setUp(self):
        with database.connect() as connection:
            connection.execute("DELETE FROM saved_recipes")
            connection.execute("DELETE FROM preferences")

    def assertRejected(self, body, detail):
        with self.assertRaises(HTTPException) as caught:
            api.restore_backup(body)
        self.assertEqual(caught.exception.status_code, 422)
        self.assertEqual(caught.exception.detail, detail)

    def test_export_holds_recipes_and_store_but_no_secrets(self):
        custom = api.create_custom_recipe(
            api.CustomRecipeRequest(title="Toast", ingredients=["2 slices bread"], instructions=["Toast it."])
        )["saved_recipe"]
        api.put_store_preference(api.StorePreference(id="62000123", name="Dillons Downtown"))

        exported = api.export_backup()
        self.assertEqual(exported["format"], "supper-run-backup")
        self.assertEqual(exported["version"], 1)
        self.assertEqual(exported["store"], {"id": "62000123", "name": "Dillons Downtown"})
        [row] = exported["recipes"]
        self.assertEqual(set(row), {
            "source", "source_recipe_id", "title", "url", "servings", "saved_at", "ingredients", "instructions",
        })
        self.assertEqual(row["source"], "custom")
        self.assertEqual(row["saved_at"], custom["saved_at"])
        self.assertEqual(row["ingredients"], [{"name": "bread", "amount": "2 slices"}])
        self.assertNotIn("client", json.dumps(exported))

    def test_round_trip_into_an_empty_database(self):
        older = recipe(source="themealdb", source_recipe_id="52772", url="https://www.themealdb.com/meal/52772",
                       saved_at="2026-10-01T08:00:00+00:00")
        newer = recipe()
        result = api.restore_backup(backup(older, newer, store={"id": "70100", "name": "Dillons East"}))
        self.assertEqual(result, {"added": 2, "updated": 0, "store": {"id": "70100", "name": "Dillons East"}})
        self.assertEqual(api.get_store_preference(), {"store": {"id": "70100", "name": "Dillons East"}})
        self.assertEqual(api.export_backup()["recipes"], [older, newer])
        self.assertEqual([r["title"] for r in api.list_saved_recipes()["recipes"]], ["Chili", "Chili"])

    def test_restore_updates_matching_recipe_and_keeps_others(self):
        api.restore_backup(backup(recipe()))
        other = api.create_custom_recipe(api.CustomRecipeRequest(title="Toast", ingredients=["bread"]))["saved_recipe"]
        [before] = [r for r in api.list_saved_recipes()["recipes"] if r["source"] == "budgetbytes"]

        changed = recipe(title="Better Chili", saved_at="2026-12-01T00:00:00+00:00", instructions=["Simmer longer."])
        result = api.restore_backup(backup(changed))
        self.assertEqual(result, {"added": 0, "updated": 1, "store": None})
        recipes = {r["id"]: r for r in api.list_saved_recipes()["recipes"]}
        self.assertEqual(set(recipes), {before["id"], other["id"]})
        self.assertEqual(recipes[before["id"]]["title"], "Better Chili")
        self.assertEqual(recipes[before["id"]]["instructions"], ["Simmer longer."])
        # The recipe keeps the date it was first saved here.
        self.assertEqual(recipes[before["id"]]["saved_at"], before["saved_at"])

    def test_restoring_twice_changes_nothing(self):
        body = backup(recipe())
        api.restore_backup(body)
        first = api.export_backup()["recipes"]
        self.assertEqual(api.restore_backup(body), {"added": 0, "updated": 1, "store": None})
        self.assertEqual(api.export_backup()["recipes"], first)

    def test_missing_optional_fields_and_extra_keys(self):
        bare = recipe(ingredients=[{"name": "rice", "note": "ignored"}])
        del bare["servings"]
        api.restore_backup(backup(bare))
        [row] = api.export_backup()["recipes"]
        self.assertEqual(row["servings"], "")
        self.assertEqual(row["ingredients"], [{"name": "rice", "amount": ""}])

    def test_rejects_files_that_are_not_backups(self):
        for body in ([], "text", {"recipes": []}, backup(format="other"), backup(version="1"), backup(version=0),
                     backup(version=True), backup(recipes={})):
            self.assertRejected(body, "This file is not a Supper Run backup.")
        self.assertRejected(backup(version=2), "This backup was made by a newer version of Supper Run.")

    def test_rejects_bad_recipes_without_writing_anything(self):
        bad_values = [
            {"source": "elsewhere"},
            {"source_recipe_id": ""},
            {"title": ""},
            {"title": "x" * 201},
            {"url": "javascript:alert(1)"},
            {"servings": None},
            {"saved_at": "yesterday"},
            {"ingredients": "rice"},
            {"ingredients": [{"amount": "1 cup"}]},
            {"ingredients": [{"name": "rice", "amount": None}]},
            {"instructions": [1]},
            {"instructions": ["step"] * 301},
        ]
        for overrides in bad_values:
            with self.subTest(overrides=overrides):
                self.assertRejected(backup(recipe(source_recipe_id="ok", url=""), recipe(**overrides)),
                                    "Recipe 2 in the backup is not valid.")
        self.assertRejected(backup(recipe(), copy.deepcopy(recipe())), "Recipe 2 appears twice in the backup.")
        self.assertRejected(backup(recipe(), store={"id": "bad id!", "name": "x"}), "The store in the backup is not valid.")
        self.assertRejected(backup(recipe(), store="Dillons"), "The store in the backup is not valid.")
        self.assertEqual(api.list_saved_recipes()["recipes"], [])
        self.assertEqual(api.get_store_preference(), {"store": None})

    def test_rejects_too_many_recipes(self):
        self.assertRejected(backup(*[recipe(source_recipe_id=str(i)) for i in range(1001)]),
                            "A backup can hold at most 1000 recipes.")


if __name__ == "__main__":
    unittest.main()
