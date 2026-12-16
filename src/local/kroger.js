// On-device port of KrogerAPI in src/kroger_client.py (app-level client-credentials calls).
// Credentials come only from the Keystore-backed store in secrets.js; the access token is kept in
// memory and is never logged or returned to the UI.

import { httpRequest, isSuccess, SourceUnavailableError } from "./http.js";
import { SecureCredentialError, loadKrogerCredentials } from "./secrets.js";

export const KROGER_BASE_URL = "https://api.kroger.com/v1";
const TOKEN_REFRESH_MARGIN_MS = 60 * 1000;
const REQUEST_TIMEOUT_MS = 20000;

export class KrogerAuthenticationError extends Error {}

export async function appCredentials() {
  const credentials = await loadKrogerCredentials();
  if (credentials === null) {
    throw new SecureCredentialError("Kroger credentials are not configured. Add them in Settings.");
  }
  return credentials;
}

function base64Utf8(text) {
  const bytes = new TextEncoder().encode(text);
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary);
}

export function basicAuthHeader(clientId, clientSecret) {
  return `Basic ${base64Utf8(`${clientId}:${clientSecret}`)}`;
}

// { credentialKey, scope, accessToken, expiresAt } for the last app token, in memory only.
let cachedToken = null;

export function resetKrogerTokenCache() {
  cachedToken = null;
}

async function requestAppToken({ clientId, clientSecret }, scope) {
  const response = await httpRequest(`${KROGER_BASE_URL}/connect/oauth2/token`, {
    method: "POST",
    headers: {
      "Content-Type": "application/x-www-form-urlencoded",
      Authorization: basicAuthHeader(clientId, clientSecret),
    },
    data: new URLSearchParams({ grant_type: "client_credentials", scope }).toString(),
    timeoutMs: REQUEST_TIMEOUT_MS,
    responseType: "json",
  });
  if ([400, 401, 403].includes(response.status)) {
    throw new KrogerAuthenticationError("Kroger rejected the saved client ID or secret. Check them in Settings.");
  }
  if (!isSuccess(response.status)) throw new SourceUnavailableError(`HTTP ${response.status}`);
  const accessToken = response.data?.access_token;
  if (!accessToken) throw new SourceUnavailableError("Kroger did not return an access token.");
  const expiresIn = Number(response.data.expires_in) || 1800;
  return { accessToken, expiresAt: Date.now() + expiresIn * 1000 };
}

export class KrogerClient {
  constructor({ scope = "product.compact" } = {}) {
    this.scope = scope;
  }

  // Mirrors KrogerAPI.authenticate_client(): loads credentials and gets an app token.
  async authenticate({ force = false } = {}) {
    const credentials = await appCredentials();
    const credentialKey = `${credentials.clientId}\u0000${credentials.clientSecret}`;
    const reusable =
      !force &&
      cachedToken &&
      cachedToken.credentialKey === credentialKey &&
      cachedToken.scope === this.scope &&
      cachedToken.expiresAt - TOKEN_REFRESH_MARGIN_MS > Date.now();
    if (!reusable) {
      const token = await requestAppToken(credentials, this.scope);
      cachedToken = { credentialKey, scope: this.scope, ...token };
    }
    return cachedToken.accessToken;
  }

  async get(path, params) {
    let token = await this.authenticate();
    for (let attempt = 0; ; attempt += 1) {
      const response = await httpRequest(`${KROGER_BASE_URL}${path}`, {
        params,
        headers: { Accept: "application/json", Authorization: `Bearer ${token}` },
        timeoutMs: REQUEST_TIMEOUT_MS,
        responseType: "json",
      });
      // A cached token can expire or be revoked mid-session: get a new one once.
      if (response.status === 401 && attempt === 0) {
        token = await this.authenticate({ force: true });
        continue;
      }
      if (!isSuccess(response.status)) throw new SourceUnavailableError(`HTTP ${response.status}`);
      const data = response.data?.data;
      return Array.isArray(data) ? data : [];
    }
  }

  searchProduct({ term, locationId, limit = 5, brand = null }) {
    const params = {
      "filter.term": term,
      "filter.locationId": locationId,
      "filter.fulfillment": "curbside",
      "filter.limit": String(limit),
    };
    if (brand) params["filter.brand"] = brand;
    return this.get("/products", params);
  }

  searchLocations({ zipCode, limit = 10 }) {
    return this.get("/locations", { "filter.zipCode.near": zipCode, "filter.limit": String(limit) });
  }
}
