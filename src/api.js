import { Capacitor } from "@capacitor/core";

// True in the Android app. Every API route then runs on the phone (src/local/), so the app
// needs no PC. The browser app talks to FastAPI through the Vite /api proxy.
// The local backend is never used in a browser, whose secure-storage fallback is localStorage.
export const IS_NATIVE_APP = Capacitor.isNativePlatform();

function notOnDevice() {
  return new Response(JSON.stringify({ detail: "This feature is not available in the phone app." }), {
    status: 404,
    headers: { "Content-Type": "application/json" },
  });
}

export async function apiFetch(path, options) {
  if (IS_NATIVE_APP) {
    const { handleLocalRequest } = await import("./local/routes.js");
    return (await handleLocalRequest(path, options)) ?? notOnDevice();
  }
  return fetch(path, options);
}
