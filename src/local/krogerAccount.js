// On-device Dillons/Kroger shopper account: OAuth authorization code (+ PKCE) and cart add.
// Ports account_authorization_url(), exchange_account_code(), refresh_account_token(),
// KrogerAPI.add_items_to_cart() (src/kroger_client.py) and account_access_token() (api.py).
// The phone receives Kroger's redirect through the com.supperrun.app://callback intent filter
// in AndroidManifest.xml; App.jsx hands that URL to POST /api/kroger/callback.
// Tokens live only in the Keystore-backed store (secrets.js) and are never returned to the UI.

import { HttpError } from "./errors.js";
import { httpRequest, isSuccess, SourceUnavailableError } from "./http.js";
import { KROGER_BASE_URL, appCredentials, basicAuthHeader } from "./kroger.js";
import {
  clearKrogerAccountTokens,
  loadKrogerAccountTokens,
  saveKrogerAccountTokens,
} from "./secrets.js";

// Registered on the Kroger developer app (accepted 2026-12-15).
export const KROGER_APP_REDIRECT_URI = "com.supperrun.app://callback";
export const KROGER_ACCOUNT_SCOPE = "cart.basic:write";
const ACCOUNT_TOKEN_REFRESH_MARGIN_SECONDS = 60;
const REQUEST_TIMEOUT_MS = 20000;

export class KrogerAccountAuthorizationError extends Error {}

function base64Url(bytes) {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

// Like Python's secrets.token_urlsafe(): random bytes as unpadded base64url.
export function randomUrlSafe(bytes = 32) {
  const values = new Uint8Array(bytes);
  globalThis.crypto.getRandomValues(values);
  return base64Url(values);
}

// RFC 7636 S256 code challenge for a PKCE code verifier.
export async function pkceChallenge(verifier) {
  const digest = await globalThis.crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier));
  return base64Url(new Uint8Array(digest));
}

export async function accountAuthorizationUrl(state, codeChallenge) {
  const { clientId } = await appCredentials();
  const query = new URLSearchParams({
    scope: KROGER_ACCOUNT_SCOPE,
    response_type: "code",
    client_id: clientId,
    redirect_uri: KROGER_APP_REDIRECT_URI,
    state,
    code_challenge: codeChallenge,
    code_challenge_method: "S256",
  });
  return `${KROGER_BASE_URL}/connect/oauth2/authorize?${query}`;
}

async function accountTokenRequest(form) {
  const { clientId, clientSecret } = await appCredentials();
  const response = await httpRequest(`${KROGER_BASE_URL}/connect/oauth2/token`, {
    method: "POST",
    headers: {
      "Content-Type": "application/x-www-form-urlencoded",
      Authorization: basicAuthHeader(clientId, clientSecret),
    },
    data: new URLSearchParams(form).toString(),
    timeoutMs: REQUEST_TIMEOUT_MS,
    responseType: "json",
  });
  if ([400, 401, 403].includes(response.status)) {
    throw new KrogerAccountAuthorizationError("Kroger rejected the account authorization. Reconnect your account.");
  }
  if (!isSuccess(response.status)) throw new SourceUnavailableError(`HTTP ${response.status}`);
  const payload = response.data || {};
  if (!payload.access_token) {
    throw new KrogerAccountAuthorizationError("Kroger did not return an account access token.");
  }
  // Same shape as the PC's encrypted kroger_account row (expires_at in epoch seconds).
  return {
    access_token: payload.access_token,
    refresh_token: payload.refresh_token || form.refresh_token || null,
    expires_at: Date.now() / 1000 + (Number.parseInt(payload.expires_in, 10) || 1800),
  };
}

export function exchangeAccountCode(code, codeVerifier) {
  return accountTokenRequest({
    grant_type: "authorization_code",
    code,
    redirect_uri: KROGER_APP_REDIRECT_URI,
    code_verifier: codeVerifier,
  });
}

export function refreshAccountToken(refreshToken) {
  return accountTokenRequest({ grant_type: "refresh_token", refresh_token: refreshToken });
}

// Serialises token refreshes (the PC holds _account_lock), so parallel cart adds refresh once.
let accountLock = Promise.resolve();

function withAccountLock(task) {
  const run = accountLock.then(task, task);
  accountLock = run.catch(() => {});
  return run;
}

/** A valid shopper access token, refreshed when needed. Throws HttpError 401 when not linked. */
export function accountAccessToken({ forceRefresh = false } = {}) {
  return withAccountLock(async () => {
    let tokens = await loadKrogerAccountTokens();
    if (!tokens || !tokens.access_token) {
      throw new HttpError(401, "Connect your Dillons account in Settings first.");
    }
    const fresh = Number(tokens.expires_at || 0) - ACCOUNT_TOKEN_REFRESH_MARGIN_SECONDS > Date.now() / 1000;
    if (fresh && !forceRefresh) return tokens.access_token;
    if (!tokens.refresh_token) {
      await clearKrogerAccountTokens();
      throw new HttpError(401, "Your Dillons sign-in expired. Reconnect it in Settings.");
    }
    try {
      tokens = await refreshAccountToken(tokens.refresh_token);
    } catch (error) {
      if (!(error instanceof KrogerAccountAuthorizationError)) throw error;
      await clearKrogerAccountTokens();
      throw new HttpError(401, "Your Dillons sign-in expired. Reconnect it in Settings.");
    }
    await saveKrogerAccountTokens(tokens);
    return tokens.access_token;
  });
}

/** Add items ({upc, quantity, modality}) to the linked shopper's cart. */
export async function addItemsToCart(userAccessToken, items) {
  const response = await httpRequest(`${KROGER_BASE_URL}/cart/add`, {
    method: "PUT",
    headers: {
      Accept: "application/json",
      "Content-Type": "application/json",
      Authorization: `Bearer ${userAccessToken}`,
    },
    data: { items },
    timeoutMs: REQUEST_TIMEOUT_MS,
    responseType: "text",
  });
  if (response.status === 401 || response.status === 403) {
    throw new KrogerAccountAuthorizationError("Kroger rejected the account token. Reconnect your account.");
  }
  if (!isSuccess(response.status)) throw new SourceUnavailableError(`HTTP ${response.status}`);
}
