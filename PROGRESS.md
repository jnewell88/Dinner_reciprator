# Progress

The running record of what is done and what is next. It is checked in so work can continue on either machine (Ubuntu or Windows). Update it at the end of each session, commit it, and push; pull before starting on the other machine.

Last updated: 2026-12-18 (Windows)

## Where things stand

- Active branch: `on-device-meal-plan` (pushed). `main` has PROGRESS.md but none of the on-device work; merge when the phone app is ready.
- Goal in progress: the Android app works without the PC (on-device backend in `src/local/`, see CLAUDE.md "On-Device Backend").
- Every api.py route now has a local JS handler. 131 JS tests pass (`npm run test:js`).
- Paused at: backup/restore is built and committed. The phone (Galaxy S24) still needs a fresh APK with Dillons sign-in, cart, and backup/restore; it was not connected (it keeps dropping off USB).

## Next up

1. **First real Dillons sign-in and cart add from the phone.** Tested only against a fake Kroger so far.
   - Build and install the APK with `VITE_LOCAL_BACKEND=1` (commands below).
   - Check the return link reaches the app: `adb shell pm query-activities -a android.intent.action.VIEW -d "com.supperrun.app://callback"`.
   - In the app: re-enter the Kroger app credentials in Settings (uninstalling the app wipes them), tap "Connect Dillons account", sign in on Kroger's page, and expect "Dillons account connected".
   - Add one or two matched products to the cart and check the cart on dillons.com.
   - Watch for a token-exchange error: Kroger's support for PKCE is not confirmed.
2. **Move the real recipes to the phone** (code done 2026-12-18; needs the Ubuntu install, where `data/app.sqlite3` lives):
   - On Ubuntu, run the web app, open Settings → "Download backup".
   - Copy the file to the phone (USB, email to yourself, Drive…).
   - In the phone app (a build that includes backup/restore), Settings → "Restore from backup" and pick the file.
   - Check the Saved recipes tab and the chosen store.
3. **Make the local backend the default:** drop the `VITE_API_BASE` requirement and the `IS_REMOTE_CLIENT` "connect on your PC" path, and make `scripts/build-android.sh` work on Windows (the `local.properties` path and `JAVA_HOME`).

## Later ideas

- Backup download from the phone (its WebView can't save downloads; would need the Capacitor Filesystem/Share plugins).

## Open checks (from CLAUDE.md "Next Checks and Known Gaps")

- The Settings tab UI has not been exercised in a browser (credentials form, and the new Backup and restore buttons on the PC and the phone).
- Block-cheese and alternatives behavior has been checked only against a fake catalog; spot-check with real Kroger results.
- PC-side Dillons linking and cart add have also been checked only with mocked Kroger responses.

## Done

- 2026-12-18: Backup and restore (Settings tab): download saved recipes + store as a JSON file on the PC, restore it on the phone (or the other way in a browser). Same routes on both sides, round-trip verified identical.
- 2026-12-18: PROGRESS.md added (on `main` too).
- 2026-12-17: Dillons sign-in (OAuth with state + PKCE, custom-scheme return link) and cart add ported to the phone (`e47814c`).
- 2026-12-17: First real-device run on the Galaxy S24: Settings, store search, recipe search and import across all sources (Allrecipes included), product matching and Meal Plan all worked.
- 2026-12-17: Meal Plan ported to the phone (`22fd987`), with Python-parity fixtures.
- 2026-12-16: Kroger store and product matching ported, verified identical to api.py against 1,194 real Kroger products.
- Earlier: storage and credentials, recipe search and import ported to the phone; Capacitor Android wrapper; Meal Plan, cart, custom recipes, scaling and the rest of the web app (see CLAUDE.md and the git log).

## Switching machines

- Pull first: `git pull` on the active branch.
- Each machine signs debug APKs with its own key, so installing a build from the other machine fails with `INSTALL_FAILED_UPDATE_INCOMPATIBLE`. Uninstall the app first (this wipes its saved recipes and credentials on the phone) or copy `~/.android/debug.keystore` between the machines so both use the same key.
- Ubuntu: venv interpreter `.venv/bin/python`; JDK 17 and the SDK at `~/Android/jdk` and `~/Android/Sdk`.
  - APK: `VITE_LOCAL_BACKEND=1 VITE_API_BASE=https://pc-backend.invalid npm run android:apk`
- Windows: venv interpreter `.venv/Scripts/python`; Node 20 at `~/Android/node` (system Node 16 is too old); JDK 17 and the SDK at `~/Android/jdk` and `~/Android/Sdk`. See CLAUDE.md "Windows Dev Machine".
  - APK, from Git Bash: `export PATH="/c/Users/Josh Newell/Android/node:$PATH"; JAVA_HOME="C:/Users/Josh Newell/Android/jdk" ANDROID_HOME="C:/Users/Josh Newell/Android/Sdk" VITE_LOCAL_BACKEND=1 VITE_API_BASE=https://pc-backend.invalid bash scripts/build-android.sh`
  - Then fix `android/local.properties` to `sdk.dir=C:/Users/Josh Newell/Android/Sdk` if the script rewrote it.
  - Install: `"/c/Users/Josh Newell/Android/Sdk/platform-tools/adb.exe" install -r android/app/build/outputs/apk/debug/app-debug.apk`
- Output on both: `android/app/build/outputs/apk/debug/app-debug.apk`.
