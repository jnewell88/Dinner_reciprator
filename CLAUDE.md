# Claude Code Handoff

`PROGRESS.md` is the running record of what is done and what is next; the user switches between an Ubuntu and a Windows machine. Read it at the start of a session. At the end of each session, update it ("Where things stand", "Next up", "Done", and "Last updated" with the machine), and commit it with the work.

## Project

Supper Run is a local React/Vite frontend with a FastAPI backend. The backend calls Kroger for nearby stores and product matches, and checks recipe sources (TheMealDB, Budget Bytes, and Allrecipes). The app runs as a single-user local tool; it does not yet have accounts or multi-user data isolation.

## Run and Validate

From the repository root:

```bash
npm run dev -- --host 127.0.0.1
.venv/bin/python -m uvicorn api:app --host 127.0.0.1 --port 8000 --reload
npm run build
```

Vite runs at `http://127.0.0.1:5173/`; it proxies `/api` to FastAPI on port `8000`. The project interpreter is `.venv/bin/python`. The app does not use a `.env` file; do not add one or reintroduce `python-dotenv` loading. Never print or commit credential values.

## Current Worktree State

There are uncommitted changes. Inspect `git status` before editing. The original CLI `main.py` was removed because it is not used by the web app. `.gitignore` excludes local environment files, caches, build output, editor settings, and SQLite runtime databases. Preserve these changes.

The React app currently includes shopping-list/product matching, quantity-aware cost estimates, recipe search/import, saved recipes and cooking view, enhancements roadmap, and Kroger credential settings. Product filters include Kroger packaged brands (fresh-produce exemption), organic meat, organic vegetables, and explicit non-GMO claim. Pantry seasonings can be skipped from the shopping list while remaining in the saved recipe. Recipe-imported shopping lists replace the current list. Seasonings skipped at import are kept (with amounts, `excluded_ingredients`) as "+ Add" chips under the list; skipped rows in results offer "I'm out — find it". Either marks the list item `restock: true`, which `/api/search` always searches even when skipping pantry seasonings. Each product-match row has a remove (×) button that marks it `removed` (collapsed with Undo); removed rows are excluded from the match count and estimated total, and are not sent to the cart.

## Credential Security Design

- Kroger client ID and secret are submitted through the Settings tab to `/api/settings/kroger`.
- `src/secure_credentials.py` encrypts the credential JSON using Fernet and stores ciphertext in the `encrypted_settings` table of the app database.
- The Fernet key is kept separately in the operating-system keyring using service `DinnerReciprator` and account `kroger-credentials-encryption-key`.
- All app data lives in one SQLite file, `data/app.sqlite3`, owned by `src/database.py` (`database.connect()` creates the schema, migrates, and sets 0700/0600 permissions). Tables: `saved_recipes`, `encrypted_settings`. On first use it moves rows from the legacy `recipes.sqlite3` / `kroger_credentials.sqlite3` files, verifies them, and deletes the old files. `.gitignore` excludes it.
- Tests redirect `src.database` paths to a temp directory in `tests/__init__.py`; never let tests touch `data/`.
- `config.py` holds only non-secret constants; `KrogerAPI.authenticate_client()` reads credentials from the secure store.
- Status API returns only whether credentials are configured. Save API never echoes credentials. Do not add a secret-retrieval endpoint or persist credentials in browser storage/logs.
- `cryptography` and `keyring` are in `requirements.txt`. The project venv required a direct pip install after the VS Code package installer reported success without changing that interpreter. Check imports in `.venv` if setup seems inconsistent.
- Credentials are entered only through Settings. These are Kroger developer app credentials, not personal Dillons login credentials.
- `.env` was scrubbed from git history on 2026-11-08 (main was rewritten and force-pushed). `.gitignore` still excludes `.env*` as a safeguard.

## Recipe Storage and Sources

- Saved recipes are persisted in the `saved_recipes` table of `data/app.sqlite3`.
- `/api/recipes/import` fetches source recipe details, persists the full recipe, and returns filtered shopping ingredients separately.
- TheMealDB and Budget Bytes provide structured ingredients and instructions.
- Allrecipes search works at `/search?q=...`; recipe pages expose Recipe JSON-LD. Imports keep ingredients, instructions, and the canonical source URL (the saved view always links back to the original). `POST /api/recipes/saved/{id}/refresh` re-fetches a saved recipe; the UI offers it as "Load instructions from source" for recipes saved before instructions were kept.
- The Pioneer Woman: `robots.txt` disallows `/search`, so search runs against a 24-hour in-memory cache of the public content sitemap (`/food-cooking/recipes/a<id>/<slug>/` URLs, titles from slugs). Imports use the page's Recipe JSON-LD (ingredients and instructions, with the source link).
- Custom recipes: `POST /api/recipes/custom` and `PUT /api/recipes/custom/{id}` (`CustomRecipeRequest`: title, optional servings, ingredient lines, instruction lines). Stored as source `custom` with a random `source_recipe_id` and empty `url`. Ingredient lines are parsed with `parse_budget_bytes_ingredient()`. Only custom recipes can be edited, and they can't be refreshed. The Saved recipes tab has "Add your own" and a pencil Edit button. They work in Meal Plan like any saved recipe. Recipe search has a `custom` source ("Your recipes" checkbox, on by default): `search_custom_recipes()` matches titles containing every word of the meal, and importing one (`recipe_id` = saved id) builds the shopping list from the saved row without re-saving it.
- Servings come from JSON-LD `recipeYield` (`normalize_recipe_yield()`, stored in the `servings` column, added by migration in `src/database.py`); TheMealDB has none. Recipes saved earlier get servings via "Load from source" (refresh endpoint).
- Scaling (1×/2×/4×): `scale_amount()`/`scale_servings()` in `api.py` and their mirror in `src/scaling.js` (keep in sync). Saved-recipe view scales display only; `/api/plan` takes `recipe_scales` and scales ingredient amounts before merging.
- `format_recipe_amount()` renders decimal measurements as fractions: approximate common fractions when close, otherwise exact rational fractions.

## Backup and Restore

- `GET /api/backup` returns `{format: "supper-run-backup", version: 1, exported_at, store, recipes}`; each recipe has `source`, `source_recipe_id`, `title`, `url`, `servings`, `saved_at`, `ingredients` (`{name, amount}`), `instructions`, oldest first. Never credentials or Dillons tokens.
- `POST /api/backup/restore` checks the whole file first (422 with a plain-text `detail` naming the bad recipe), then upserts by `(source, source_recipe_id)`: new rows keep the backup's `saved_at`, existing rows keep their id and `saved_at`. Nothing is deleted; restoring twice is harmless. A non-null `store` replaces the store preference. Returns `{added, updated, store}`.
- `url` must be empty or http(s) (the saved view links to it). Bumping `version` needs both sides; the restore refuses newer versions.
- `api.py` (`export_backup`, `restore_backup`) and `src/local/routes.js` (`exportBackup`, `restoreBackup`) must stay identical; a PC backup round-tripped through the phone code and back gave identical JSON (2026-12-18). Tests: `tests/test_backup.py` and the "backup and restore" block in `tests/js/localRoutes.test.js` cover the same cases.
- Settings tab "Backup and restore": the browser shows Download backup + Restore; the Android app (`IS_NATIVE_APP` in `src/api.js`) shows only Restore, because its WebView cannot save downloads. Its file picker accepts any file type (Android often mislabels `.json`).

## Meal Plan Tab

- `src/MealPlan.jsx` + `POST /api/plan`: pick saved recipes (max 14), set tab-specific strict filters (stored in localStorage `plan-filters`), and get a report: matched (cheapest of the closest matches), needs-your-choice (unmatched or removed, with alternatives), and skipped pantry seasonings ("I'm out" searches with `restock`).
- `plan_items()` merges ingredients across meals by `product_search_term()` and sums amounts with a shared dimension (`combine_plan_amounts()`); searches run 4-way parallel.
- `ProductFilters.exclude_terms` (whole-word match on description/brand) and `max_package_price` apply everywhere `search_ingredient_products()` is used.
- The Meal Plan report has the same cart controls as the Shopping tab: per-item QTY, remove (×) with Undo, and Add to cart. The report is kept in sessionStorage `plan-report` so it survives tab switches and the Dillons sign-in redirect. Shared cart helpers live in `src/cart.js`.

## Dillons Cart (Kroger shopper account)

- OAuth authorization-code flow: `POST /api/kroger/account/connect` (body `return_to`, must be http localhost/127.0.0.1) returns Kroger's authorize URL with a single-use `state` (in-memory, 10-minute TTL). Kroger redirects to `GET /api/kroger/callback`, which exchanges the code and 303-redirects to the app with `?kroger_account=connected|denied|error`.
- Redirect URI is `KROGER_REDIRECT_URI` in `config.py` (`http://localhost:8000/api/kroger/callback`); it must be registered exactly on the Kroger developer app. Scope `cart.basic:write`.
- Shopper tokens (access, refresh, expires_at) are Fernet-encrypted in `encrypted_settings` row `kroger_account` (`save/load/clear_kroger_account_tokens`). `GET /api/kroger/account` returns only `connected` and the redirect URI; never return tokens. Changing the client ID or clearing app credentials clears the shopper tokens.
- `POST /api/cart/add` (`items: [{upc, quantity}]`, modality PICKUP) calls `PUT /v1/cart/add`. `account_access_token()` refreshes ~60s before expiry; a 401/403 from the cart retries once after a forced refresh, then clears tokens and returns 401 ("reconnect").
- Products carry `quantity` (packages from the cost estimate's "N packs", else 1); the UI has a per-row QTY field and sends only non-removed matches with a UPC. The full-page Kroger sign-in would lose React state, so the UI stashes `results` + tab in sessionStorage `kroger-connect-stash` and restores them on return.
- The Kroger public cart API can only add items; it cannot read or clear the cart.

## Product Search Pipeline

- `search_ingredient_products()` in `api.py` is the single place that builds a Kroger query for one ingredient and applies organic, non-GMO, Kroger-brand (fresh-produce exempt), and block-cheese rules. Both `/api/search` and `/api/search/alternatives` use it; add new filters there.
- Organic and produce classification considers the ingredient name plus the search terms, so synonyms such as courgette -> zucchini keep the user's rules.
- Block cheese (`prefer_block_cheese`): applies to hard cheeses only (soft cheeses such as ricotta, feta, and cream cheese are skipped). It strips shredded/grated/sliced/crumbled from the term, searches `"<term> block"` first with a plain-term fallback, and ranks block > other > pre-cut.
- `/api/search/alternatives` tries `alternative_search_terms()` plus the canonical term, keeps the original amount for cost estimates, dedupes by UPC, and returns up to 8 candidates tagged with `search_term`. The UI shows "Find alternatives" on unmatched rows, and "Use" swaps the product into the result so it counts toward the total and cart.
- `product_search_term(name, amount)` builds the Kroger lookup term:
  - Text after a comma and preparation words are dropped (cooked, drained, chopped, softened…). Cut words (diced, sliced, shredded…) are dropped only for fresh produce/meat, so "diced tomatoes", "shredded cheese", "sliced almonds" stay.
  - Cooked/shredded/diced chicken is bought raw (boneless skinless breasts, or thighs). Rotisserie and canned chicken are searched as such.
  - Flour tortillas map diameter or size words to Kroger's named sizes (street taco ≤5", fajita ≤7", soft taco ≤8.5", burrito ≤10.5", else extra large burrito; default soft taco). Alternatives try neighbouring sizes. Tortillas are costed by count, using "N ct" from the description when the size field is a weight.
- Kroger-brands filter: Kroger's API brand filter matches one exact label, so the app searches up to 50 results and keeps Kroger-owned labels (`KROGER_OWN_BRANDS`: Kroger, Simple Truth, Simple Truth Organic, Private Selection, Heritage Farm…), falling back to `brand=Kroger`. The fresh-produce exemption excludes canned/frozen/dried goods, sauces, and dry legumes (pinto, black beans…).
- Diced tomatoes are fresh produce unless the recipe signals a can (can/jar/ounce/"canned"); crushed and stewed tomatoes are always canned.
- Amounts like "2 15-ounce cans" are costed by total weight; "3 cans" buys 3 packages. Ranking penalises altered products (refried, whipped, spread, reduced fat, dairy-free, seasoned…) unless the ingredient names them.
- In a can/jar context, cut words stay in the term (diced green chilies). chili/chile/chilies/chiles normalise to one token. Ranking penalises products containing another main ingredient the recipe didn't name (tomatoes in Rotel-style blends).
- Kroger token rejections (400/401/403) raise `KrogerAuthenticationError` and produce a 502 telling the user to check their Settings credentials.
- Tests: `.venv/bin/python -m unittest discover -s tests -t .` (stdlib unittest with a fake Kroger client; no network). `starlette.testclient` is unavailable because `httpx2` is not installed.

## Android App (Capacitor)

- `capacitor.config.json` (appId `com.supperrun.app`, webDir `dist`) wraps the React build; the native project is `android/`. Capacitor 6 because the machine has Node 18 (Capacitor 7 needs Node 20).
- JDK 17 and the Android SDK are user-installed at `~/Android/jdk` and `~/Android/Sdk` (no system packages). `scripts/build-android.sh` defaults `JAVA_HOME`/`ANDROID_HOME` to those.
- Build: `VITE_API_BASE=https://<host>.<tailnet>.ts.net npm run android:apk` -> `android/app/build/outputs/apk/debug/app-debug.apk`. Plain `npm run build` leaves `VITE_API_BASE` empty, so the browser app keeps using the Vite `/api` proxy.
- All frontend API calls go through `apiFetch()` in `src/api.js`; never call `fetch("/api...")` directly.
- Backend reachability: uvicorn stays on 127.0.0.1:8000 and `tailscale serve --bg 8000` exposes it over HTTPS to the tailnet only. CORS allows only `MOBILE_APP_ORIGINS` (`https://localhost`, the Capacitor WebView origin) in `config.py`. There is no app-level auth; anyone on the tailnet can use the API.
- Dillons account linking cannot run from the phone (the Kroger redirect is localhost). Shopper tokens are server-side, so connecting on the PC covers the phone; the app shows that message instead (`IS_REMOTE_CLIENT`).
- Phone layout: at <=760px the tab strip scrolls horizontally and Meal Plan rows put servings under the title.

## On-Device Backend (Android, in progress)

Goal: the Android app works without the PC. The FastAPI routes are being ported to JS in `src/local/`, one layer at a time: storage + credentials (done), recipe search/import (done), Kroger product pipeline (done), Meal Plan (done), Dillons OAuth + cart (done 2026-12-17; tested with a fake Kroger, not yet against the real one).

- `apiFetch()` sends a request to `handleLocalRequest()` (`src/local/routes.js`) when `USES_LOCAL_BACKEND` is true: build flag `VITE_LOCAL_BACKEND=1` **and** `Capacitor.isNativePlatform()`. Routes not in its `ROUTES` table fall through to `API_BASE`. The flag stays off for real builds until every route is ported, because saved recipes on the phone would be invisible to server routes (plan, import, refresh) and vice versa. Without the flag Vite drops the local code from the bundle.
- Local handlers mirror the api.py route of the same path: same status codes, JSON shapes, and `{detail}` errors; credential-store failures are 503; unexpected errors return a generic 500 and are not echoed.
- Ported so far: `/api/settings/kroger` (GET/PUT/DELETE), `/api/preferences/store` (GET/PUT), `GET /api/recipes/saved`, `POST/PUT /api/recipes/custom`, `DELETE /api/recipes/saved/{id}`, `POST /api/recipes/saved/{id}/refresh`, `POST /api/recipes/search`, `POST /api/recipes/import`, `POST /api/stores`, `POST /api/search`, `POST /api/search/alternatives`, `POST /api/plan`, `GET/DELETE /api/kroger/account`, `POST /api/kroger/account/connect`, `POST /api/kroger/callback` (phone-only; the PC's is a GET redirect), `POST /api/cart/add`, `GET /api/backup`, `POST /api/backup/restore`. Every api.py route now has a local handler.
- `src/local/http.js`: outbound requests via `CapacitorHttp` (native, no WebView CORS); binary bodies arrive base64, `gunzipIfNeeded()` uses `DecompressionStream`. Non-2xx/network failures raise `SourceUnavailableError` (search -> source `status: "error"`, import -> 502). Tests inject a fake with `setHttpTransport()`.
- `src/local/recipeSources.js` ports source search/import, the JSON-LD and Allrecipes link parsers (a small tokenizer with Python `HTMLParser` semantics, no DOM), and the Pioneer Woman sitemap index (in-memory, 24 h, one download in flight). `HttpError` lives in `src/local/errors.js`.
- Parity checked 2026-12-16: live search + import of three meals across TheMealDB, Budget Bytes, Allrecipes (replayed from Python-fetched pages) and Pioneer Woman gave identical JSON to api.py.
- `src/local/kroger.js`: `KrogerClient` (port of `KrogerAPI`): client-credentials token cached in memory per credential pair until 60 s before expiry, one forced refresh on a 401, 400/401/403 on the token -> `KrogerAuthenticationError`. `httpRequest()` returns non-2xx statuses; `httpGet()` throws on them.
- `src/local/products.js` ports the whole product pipeline (search terms, amounts/costs, filters, ranking, `searchIngredientProducts`, `serializeProduct`) with snake_case -> camelCase names. Filters stay snake_case objects (`parseProductFilters`). `/api/search` runs 4 ingredients at a time (the PC runs them sequentially); results keep input order.
- Product parity: `scripts/generate_product_fixtures.py` runs api.py over `tests/js/fixtures/ingredient-corpus.json` and a fake catalog, writing `tests/js/fixtures/product-rules.json`; `tests/js/productRules.test.js` replays it. Regenerate after changing either side's product rules. Verified 2026-12-16 also against 1,194 real Kroger products (38 ingredients x 4 filter sets, recorded through Python and replayed into JS): identical.
- Allrecipes returns 403 to curl and Node fetch (bot protection, apparently TLS fingerprinting) while Python `requests` gets 200. On a real phone (Galaxy S24, 2026-12-17) Android's native HTTP gets through: Allrecipes search results appeared. Do not spoof browser headers or fingerprints to get around it: if blocked on the phone, Allrecipes simply reports `error`.
- `src/local/database.js`: `@capacitor-community/sqlite` (6.x, DB name `supperrun`) behind a `run/query` adapter; `SCHEMA` mirrors `saved_recipes` and `preferences` in `src/database.py` (keep in sync). No `encrypted_settings` table on the phone.
- `src/local/secrets.js`: Kroger app credentials and shopper tokens in `@aparajita/capacitor-secure-storage` (Android Keystore), keys `kroger` / `kroger_account` with prefix `supperrun_`. Its web fallback is localStorage, so the store refuses to run outside the native app.
- `src/local/krogerAccount.js`: shopper OAuth on the phone. Redirect URI `com.supperrun.app://callback` (intent filter on `MainActivity` in `android/app/src/main/AndroidManifest.xml`), scope `cart.basic:write`, plus S256 PKCE (unofficial Kroger clients use it; Kroger docs not confirmed) on top of `state`. Connect stores one pending sign-in `{state, code_verifier, created_at}` in secure storage key `kroger_signin` (10-min TTL, survives the app being killed) and returns the authorize URL; `App.jsx` opens it with `window.location.assign` (Capacitor hands non-app URLs to the system browser), listens for `appUrlOpen` / `getLaunchUrl()` from `@capacitor/app`, and posts `state`/`code`/`error` to `POST /api/kroger/callback`, which answers `{kroger_account: connected|denied|error}` like the PC's redirect. A callback with a wrong state is rejected without cancelling the pending sign-in. Tokens are stored as on the PC (`access_token`, `refresh_token`, `expires_at` epoch seconds) under `kroger_account`; `accountAccessToken()` serialises refreshes with a promise lock. Cart add mirrors api.py (refresh 60 s early, one forced-refresh retry, then clear + 401).
- `src/local/plan.js` ports `scale_amount()`, `scale_servings()`, `combine_plan_amounts()`, `plan_items()`, plus `pyFixed`/`pyRound`/`pyFormatG` (Python `:.4f`, `round()`, `:g`, ties-to-even). Do not reuse `src/scaling.js` there (display-only, decimal formatting). `scripts/generate_plan_fixtures.py` writes `tests/js/fixtures/plan-rules.json` (replayed by `tests/js/planRules.test.js`); regenerate after changing either side. The `/api/plan` route test scenario gave JSON identical to `api.build_meal_plan` (2026-12-17).
- `src/local/recipeText.js` ports `format_recipe_amount()`, `normalize_recipe_yield()`, `parse_budget_bytes_ingredient()` (as `parseIngredientLine`). `formatRecipeAmount()` measures the 0.001 limit with exact BigInt rationals like `Fraction` (float math turned 6.999 into `6 999/1000` instead of `7`). Keep in sync with api.py; `tests/js/recipeText.test.js` fixtures were generated from the Python versions.
- JS tests: `npm run test:js` (vitest 2, Node 18; `tests/js/`, sql.js stands in for the SQLite plugin, an in-memory map for secure storage). Config is the `test` block in `vite.config.js`.
- Test build: `VITE_LOCAL_BACKEND=1 VITE_API_BASE=https://<host>.<tailnet>.ts.net npm run android:apk`.
- Remaining before the PC is not needed (status 2026-12-17): (1) first real Dillons sign-in + cart add from the phone; (2) one-time transfer of the PC's saved recipes and store preference to the phone (backup/restore built 2026-12-18; not yet run with the real data on Ubuntu + the phone); (3) make the local backend the default, drop the `VITE_API_BASE` requirement and the `IS_REMOTE_CLIENT` "connect on your PC" path, and make `scripts/build-android.sh` Windows-friendly. First real-device run 2026-12-17 (Galaxy S24, `VITE_LOCAL_BACKEND=1`, placeholder `VITE_API_BASE`): Settings, store search, recipe search/import across all sources, product matching and Meal Plan worked on the phone.

## Windows Dev Machine (2026-12-17)

The earlier work used a Linux machine. On the Windows checkout: the venv interpreter is `.venv/Scripts/python` (created 2026-12-17 from `requirements.txt`); system Node is 16, too old for vite 5/vitest 2; a portable Node 20 is at `~/Android/node` (put it first on PATH for JS tests and builds); Java is 8 and there is no Android SDK yet, so JDK 17 (`~/Android/jdk`) and the SDK (`~/Android/Sdk`: platform-tools, platforms/android-34, build-tools/34.0.0) were installed 2026-12-17. The system `JAVA_HOME` is Java 8, so pass `JAVA_HOME="C:/Users/Josh Newell/Android/jdk"` to builds; `android/local.properties` must use a Windows path (`sdk.dir=C:/Users/Josh Newell/Android/Sdk`), not the `/c/...` one the script writes. The SDK manager is now the "Android CLI" (`android.exe sdk install platforms/android-34`, slash names); pass `--no-metrics`. In Git Bash set `MSYS_NO_PATHCONV=1` for `adb` device paths. This PC's debug key differs from the Linux machine's, so switching machines requires uninstalling the app (or copying `~/.android/debug.keystore`). `tests.test_database` fails one POSIX-permission assertion (0600) on Windows; that is expected.

## Next Checks and Known Gaps

Verified 2026-11-08: secure credential save/load/clear against the real Secret Service keyring with dummy values (ciphertext only, 0600/0700 perms, test key removed). Settings GET/PUT/DELETE never echo secrets. Product and store search return 503 without credentials, and recipe search works without them.

1. Settings tab UI in a browser has not been exercised (secret input clears after save, status updates). The API behind it is verified.
2. Block-cheese and alternatives behavior is verified only against a fake catalog. Spot-check with real Kroger credentials whether `"<cheese> block"` queries return good results.
3. Dillons account linking and cart add are verified only with mocked Kroger responses. First real run: register the redirect URI, connect, and add one item.

## Style and Safety

- Keep product-filter decisions server-side in `api.py` and Kroger request construction in `src/kroger_client.py`.
- Avoid logging credential payloads or access tokens.
- Keep recipe content source-linked and for the user's personal use; respect robots.txt and do not bypass site access controls.
- Prefer focused tests/builds after each change. Do not revert unrelated user changes or commit unless requested.