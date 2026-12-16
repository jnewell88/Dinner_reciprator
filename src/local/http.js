// Outbound HTTP for the on-device backend (the phone's counterpart of `requests` in api.py).
// Uses CapacitorHttp: native requests are not subject to the WebView's CORS rules, so the app can
// read recipe sites and Kroger directly. Tests and dev scripts swap the transport via setHttpTransport().

export class SourceUnavailableError extends Error {}

const RESPONSE_TYPES = { text: "text", json: "json", bytes: "arraybuffer" };

async function capacitorTransport({ url, params, headers, timeoutMs, responseType }) {
  const { CapacitorHttp } = await import("@capacitor/core");
  const response = await CapacitorHttp.request({
    url,
    method: "GET",
    params,
    headers,
    connectTimeout: timeoutMs,
    readTimeout: timeoutMs,
    responseType: RESPONSE_TYPES[responseType],
  });
  return { status: response.status, data: response.data };
}

let transport = capacitorTransport;

// transport({ url, params, headers, timeoutMs, responseType }) -> { status, data }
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

/**
 * GET a URL. responseType: "text" (string), "json" (parsed value) or "bytes" (Uint8Array).
 * Network failures and non-2xx statuses throw SourceUnavailableError, like requests' raise_for_status().
 */
export async function httpGet(url, { params, headers = {}, timeoutMs = 10000, responseType = "text" } = {}) {
  let response;
  try {
    response = await transport({ url, params, headers, timeoutMs, responseType });
  } catch (error) {
    throw new SourceUnavailableError(`Request failed: ${error?.message || "network error"}`);
  }
  if (!(response.status >= 200 && response.status < 300)) {
    throw new SourceUnavailableError(`HTTP ${response.status}`);
  }
  const { data } = response;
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
