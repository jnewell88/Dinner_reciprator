// Outbound HTTP for the on-device backend (the phone's counterpart of `requests` in api.py).
// Uses CapacitorHttp: native requests are not subject to the WebView's CORS rules, so the app can
// read recipe sites and Kroger directly. Tests and dev scripts swap the transport via setHttpTransport().

export class SourceUnavailableError extends Error {}

const RESPONSE_TYPES = { text: "text", json: "json", bytes: "arraybuffer" };

async function capacitorTransport({ method, url, params, headers, data, timeoutMs, responseType }) {
  const { CapacitorHttp } = await import("@capacitor/core");
  const response = await CapacitorHttp.request({
    url,
    method,
    params,
    headers,
    data,
    connectTimeout: timeoutMs,
    readTimeout: timeoutMs,
    responseType: RESPONSE_TYPES[responseType],
  });
  return { status: response.status, data: response.data };
}

let transport = capacitorTransport;

// transport({ method, url, params, headers, data, timeoutMs, responseType }) -> { status, data }
export function setHttpTransport(nextTransport) {
  transport = nextTransport;
}

function base64ToBytes(text) {
  const binary = atob(text);
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index);
  return bytes;
}

function toBytes(data) {
  if (data instanceof Uint8Array) return data;
  if (data instanceof ArrayBuffer) return new Uint8Array(data);
  // Native CapacitorHttp returns binary bodies base64-encoded.
  if (typeof data === "string") return base64ToBytes(data);
  throw new SourceUnavailableError("Unexpected binary response.");
}

export function isSuccess(status) {
  return status >= 200 && status < 300;
}

/**
 * Send a request and return { status, data } for any HTTP status; only network failures throw
 * (SourceUnavailableError). data is a string body (form-encoded) or a JSON value.
 * responseType: "text" (string), "json" (parsed value) or "bytes" (Uint8Array); applied to 2xx bodies.
 */
export async function httpRequest(
  url,
  { method = "GET", params, headers = {}, data, timeoutMs = 10000, responseType = "text" } = {},
) {
  let response;
  try {
    response = await transport({ method, url, params, headers, data, timeoutMs, responseType });
  } catch (error) {
    throw new SourceUnavailableError(`Request failed: ${error?.message || "network error"}`);
  }
  if (!isSuccess(response.status)) return { status: response.status, data: response.data };
  return { status: response.status, data: decodeBody(response.data, responseType) };
}

/**
 * GET a URL. Network failures and non-2xx statuses throw SourceUnavailableError, like requests'
 * raise_for_status().
 */
export async function httpGet(url, options = {}) {
  const response = await httpRequest(url, { ...options, method: "GET" });
  if (!isSuccess(response.status)) throw new SourceUnavailableError(`HTTP ${response.status}`);
  return response.data;
}

function decodeBody(data, responseType) {
  if (responseType === "bytes") return toBytes(data);
  if (responseType === "json") {
    // CapacitorHttp already parses JSON content types; other content types arrive as text.
    if (typeof data !== "string") return data;
    try {
      return JSON.parse(data);
    } catch {
      throw new SourceUnavailableError("The response was not valid JSON.");
    }
  }
  return typeof data === "string" ? data : JSON.stringify(data);
}

export async function gunzipIfNeeded(bytes) {
  if (bytes[0] !== 0x1f || bytes[1] !== 0x8b) return bytes;
  const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream("gzip"));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}
