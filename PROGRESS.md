# Progress

The running record of what is done and what is next. It is checked in so work can continue on either machine (Ubuntu or Windows). Update it at the end of each session, commit it, and push; pull before starting on the other machine.

Last updated: 2026-12-18 (Windows)

## Where things stand

- Active branch: `on-device-meal-plan` (pushed). `main` has PROGRESS.md but none of the on-device work; merge when the phone app is ready.
- The Android app now runs entirely on the phone (on-device backend in `src/local/`, see CLAUDE.md "On-Device Backend"); no PC, Tailscale or build settings needed. What's left is checking it on the real phone with real data.
- Every api.py route now has a local JS handler. 131 JS tests pass (`npm run test:js`).
- Paused at: all code for the roadmap is committed. A fresh APK (built 2026-12-18 on Windows with `npm run android:apk`) has not been installed: the phone (Galaxy S24) was not connected (it keeps dropping off USB).

## Next up

0. **On Ubuntu after switching (2026-12-18):** `git checkout on-device-meal-plan && git pull`, `npm install`, then step 3 (build) and step 2 (download the backup from the web app). The phone's installed app is signed with the Windows debug key, so installing an Ubuntu-built APK needs an uninstall first (wipes the phone's data) or the Windows `~/.android/debug.keystore` copied over. Simplest: do the backup download on Ubuntu, but keep installing from Windows until the keystores match.

1. **First real Dillons sign-in and cart add from the phone.** Tested only against a fake Kroger so far.
   - Build with `npm run android:apk` and install it (commands below).
   - Check the return link reaches the app: `adb shell pm query-activities -a android.intent.action.VIEW -d "com.supperrun.app://callback"`.
   - In the app: re-enter the Kroger app credentials in Settings (uninstalling the app wipes them), tap "Connect Dillons account", sign in on Kroger's page, and expect "Dillons account connected".
   - Add one or two matched products to the cart and check the cart on dillons.com.
   - Watch for a token-exchange error: Kroger's support for PKCE is not confirmed.
2. **Move the real recipes to the phone** (code done 2026-12-18; needs the Ubuntu install, where `data/app.sqlite3` lives):
   - On Ubuntu, run the web app, open Settings → "Download backup".
   - Copy the file to the phone (USB, email to yourself, Drive…).
   - In the phone app (a build that includes backup/restore), Settings → "Restore from backup" and pick the file.
   - Check the Saved recipes tab and the chosen store.
3. **Check `npm run android:apk` on Ubuntu** (rewritten in Node 2026-12-18; only run on Windows so far).
4. **Turn off `tailscale serve` on Ubuntu** if it is still running (`tailscale serve status`, then `tailscale serve reset`): the phone no longer uses it, and it exposes the API to the tailnet.
5. **Merge `on-device-meal-plan` into `main`** once 1 and 2 work on the phone.

## Later ideas

- Backup download from the phone (its WebView can't save downloads; would need the Capacitor Filesystem/Share plugins).

## Open checks (from CLAUDE.md "Next Checks and Known Gaps")

- The Settings tab UI has not been exercised in a browser (credentials form, and the new Backup and restore buttons on the PC and the phone).
- Block-cheese and alternatives behavior has been checked only against a fake catalog; spot-check with real Kroger results.
- PC-side Dillons linking and cart add have also been checked only with mocked Kroger responses.

## Done

- 2026-12-18: The phone app always runs its own backend: removed `VITE_API_BASE`, `VITE_LOCAL_BACKEND`, the "connect on your PC" path, and the server's CORS opening for the phone. `npm run android:apk` is now a Node script that needs no settings and finds JDK 17, the SDK and Node 20 itself on Windows and Linux.
- 2026-12-18: Backup and restore (Settings tab): download saved recipes + store as a JSON file on the PC, restore it on the phone (or the other way in a browser). Same routes on both sides, round-trip verified identical.
- 2026-12-18: PROGRESS.md added (on `main` too).
- 2026-12-17: Dillons sign-in (OAuth with state + PKCE, custom-scheme return link) and cart add ported to the phone (`e47814c`).
- 2026-12-17: First real-device run on the Galaxy S24: Settings, store search, recipe search and import across all sources (Allrecipes included), product matching and Meal Plan all worked.
- 2026-12-17: Meal Plan ported to the phone (`22fd987`), with Python-parity fixtures.
- 2026-12-16: Kroger store and product matching ported, verified identical to api.py against 1,194 real Kroger products.
- Earlier: storage and credentials, recipe search and import ported to the phone; Capacitor Android wrapper; Meal Plan, cart, custom recipes, scaling and the rest of the web app (see CLAUDE.md and the git log).

## Switching machines

- Pull first: `git pull` on the active branch. Then `npm install` if `package.json` changed (it did since the last Ubuntu session: `@capacitor/app` was added 2026-12-17).
- Each machine signs debug APKs with its own key, so installing a build from the other machine fails with `INSTALL_FAILED_UPDATE_INCOMPATIBLE`. Uninstall the app first (this wipes its saved recipes and credentials on the phone) or copy `~/.android/debug.keystore` between the machines so both use the same key.
- Build the APK on either machine: `npm run android:apk` (no settings). It finds JDK 17 (`~/Android/jdk` if `JAVA_HOME` isn't 17+), the SDK (`~/Android/Sdk`), and on Windows the portable Node 20 (`~/Android/node`).
- Ubuntu: venv interpreter `.venv/bin/python`; adb at `~/Android/Sdk/platform-tools/adb`.
- Windows: venv interpreter `.venv/Scripts/python`; system Node 16 is too old for tests and dev, so put `~/Android/node` first on PATH (`export PATH="/c/Users/Josh Newell/Android/node:$PATH"` in Git Bash). See CLAUDE.md "Windows Dev Machine".
  - Install: `"/c/Users/Josh Newell/Android/Sdk/platform-tools/adb.exe" install -r android/app/build/outputs/apk/debug/app-debug.apk`
- Output on both: `android/app/build/outputs/apk/debug/app-debug.apk`.
