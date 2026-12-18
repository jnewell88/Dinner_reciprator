import { Capacitor } from "@capacitor/core";

// Base URL of the FastAPI backend. Empty in the browser (Vite proxies /api);
// the Android build sets VITE_API_BASE to the backend's Tailscale HTTPS URL.
export const API_BASE = (import.meta.env.VITE_API_BASE || "").replace(/\/+$/, "");

// True inside the packaged app, where the page origin is not the backend.
export const IS_REMOTE_CLIENT = API_BASE !== "";

// True in the Android app. Its WebView cannot save browser downloads.
export const IS_NATIVE_APP = Capacitor.isNativePlatform();

// On-device backend (src/local/): routes it implements run on the phone instead of the network.
// Only in the native app, never in a browser, whose secure-storage fallback is localStorage.
// Opt-in with VITE_LOCAL_BACKEND=1 until every route is ported; the others still use API_BASE.
export const USES_LOCAL_BACKEND = import.meta.env.VITE_LOCAL_BACKEND === "1" && Capacitor.isNativePlatform();

export async function apiFetch(path, options) {
  if (USES_LOCAL_BACKEND) {
    const { handleLocalRequest } = await import("./local/routes.js");
    const response = await handleLocalRequest(path, options);
    if (response) return response;
  }
  return fetch(`${API_BASE}${path}`, options);
}
