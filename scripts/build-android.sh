#!/usr/bin/env bash
# Build the Supper Run Android debug APK.
# Usage: VITE_API_BASE=https://<host>.<tailnet>.ts.net npm run android:apk
set -euo pipefail
cd "$(dirname "$0")/.."

if [[ -z "${VITE_API_BASE:-}" ]]; then
  echo "Set VITE_API_BASE to the backend's Tailscale HTTPS URL (see 'tailscale serve status')." >&2
  exit 1
fi
export JAVA_HOME="${JAVA_HOME:-$HOME/Android/jdk}"
export ANDROID_HOME="${ANDROID_HOME:-$HOME/Android/Sdk}"
[[ -f android/local.properties ]] || echo "sdk.dir=$ANDROID_HOME" > android/local.properties

npx vite build
npx cap sync android
(cd android && ./gradlew assembleDebug -q)
echo "APK: android/app/build/outputs/apk/debug/app-debug.apk"
