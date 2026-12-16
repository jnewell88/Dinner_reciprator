// Base URL of the FastAPI backend. Empty in the browser (Vite proxies /api);
// the Android build sets VITE_API_BASE to the backend's Tailscale HTTPS URL.
export const API_BASE = (import.meta.env.VITE_API_BASE || "").replace(/\/+$/, "");

// True inside the packaged app, where the page origin is not the backend.
export const IS_REMOTE_CLIENT = API_BASE !== "";

export function apiFetch(path, options) {
  return fetch(`${API_BASE}${path}`, options);
}
