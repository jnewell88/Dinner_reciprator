// Node 18 has Web Crypto only as a module; the app expects the browser global.
import { webcrypto } from "node:crypto";

if (!globalThis.crypto) globalThis.crypto = webcrypto;
