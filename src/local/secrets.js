// On-device counterpart of src/secure_credentials.py.
// Values are kept in @aparajita/capacitor-secure-storage, which on Android encrypts them with a key
// held in the Android Keystore. Never fall back to localStorage: its web implementation does exactly
// that, so this store refuses to run outside the native app (see isNativeApp()).
// Secrets never leave this module except to build Kroger requests; routes only report "configured".

import { Capacitor } from "@capacitor/core";

export const KROGER_APP_SETTING = "kroger";
export const KROGER_ACCOUNT_SETTING = "kroger_account";

export class SecureCredentialError extends Error {}

export function isNativeApp() {
  return Capacitor.isNativePlatform();
}

async function openKeystoreStore() {
  if (!isNativeApp()) {
    throw new SecureCredentialError("Secure on-device storage is only available in the Android app.");
  }
  const { SecureStorage } = await import("@aparajita/capacitor-secure-storage");
  await SecureStorage.setKeyPrefix("supperrun_");
  return {
    get: (key) => SecureStorage.get(key, false),
    set: (key, value) => SecureStorage.set(key, value, false),
    remove: (key) => SecureStorage.remove(key),
  };
}

let storeFactory = openKeystoreStore;
let storePromise = null;

// Tests inject an in-memory store with the same get/set/remove shape.
export function setSecretStoreFactory(factory) {
  storeFactory = factory;
  storePromise = null;
}

async function store() {
  if (!storePromise) {
    const opening = storeFactory();
    opening.catch(() => {
      if (storePromise === opening) storePromise = null;
    });
    storePromise = opening;
  }
  try {
    return await storePromise;
  } catch (error) {
    if (error instanceof SecureCredentialError) throw error;
    throw new SecureCredentialError("The device's secure storage is unavailable.");
  }
}

async function saveSecret(setting, value) {
  const secrets = await store();
  try {
    await secrets.set(setting, JSON.stringify(value));
  } catch {
    throw new SecureCredentialError("Could not save to the device's secure storage.");
  }
}

async function loadSecret(setting) {
  const secrets = await store();
  let stored;
  try {
    stored = await secrets.get(setting);
  } catch {
    throw new SecureCredentialError("Saved Kroger credentials could not be decrypted.");
  }
  if (stored === null || stored === undefined) return null;
  try {
    const value = JSON.parse(stored);
    if (value && typeof value === "object" && !Array.isArray(value)) return value;
  } catch {
    // Fall through to the error below.
  }
  throw new SecureCredentialError("Saved Kroger credentials could not be decrypted.");
}

async function clearSecret(setting) {
  const secrets = await store();
  try {
    await secrets.remove(setting);
  } catch {
    throw new SecureCredentialError("Could not update the device's secure storage.");
  }
}

export function saveKrogerCredentials(clientId, clientSecret) {
  return saveSecret(KROGER_APP_SETTING, { client_id: clientId, client_secret: clientSecret });
}

// Returns { clientId, clientSecret } or null.
export async function loadKrogerCredentials() {
  const credentials = await loadSecret(KROGER_APP_SETTING);
  if (credentials === null) return null;
  if (typeof credentials.client_id !== "string" || typeof credentials.client_secret !== "string") {
    throw new SecureCredentialError("Saved Kroger credentials could not be decrypted.");
  }
  return { clientId: credentials.client_id, clientSecret: credentials.client_secret };
}

export function clearKrogerCredentials() {
  return clearSecret(KROGER_APP_SETTING);
}

// Linked Dillons/Kroger shopper account (OAuth tokens). Never returned to the UI.
export function saveKrogerAccountTokens(tokens) {
  return saveSecret(KROGER_ACCOUNT_SETTING, tokens);
}

export function loadKrogerAccountTokens() {
  return loadSecret(KROGER_ACCOUNT_SETTING);
}

export function clearKrogerAccountTokens() {
  return clearSecret(KROGER_ACCOUNT_SETTING);
}

// The one sign-in in progress: { state, code_verifier, created_at (epoch ms) }. Kept in the Keystore
// rather than memory so it survives Android stopping the app while the browser shows Kroger's page.
export const KROGER_SIGNIN_SETTING = "kroger_signin";

export function savePendingKrogerSignIn(pending) {
  return saveSecret(KROGER_SIGNIN_SETTING, pending);
}

export function loadPendingKrogerSignIn() {
  return loadSecret(KROGER_SIGNIN_SETTING);
}

export function clearPendingKrogerSignIn() {
  return clearSecret(KROGER_SIGNIN_SETTING);
}
