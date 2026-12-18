// Build the Supper Run Android debug APK: `npm run android:apk`, on Linux or Windows.
// The app runs its whole backend on the phone (src/local/), so the build takes no settings.
//
// Toolchain, found in this order:
//   JDK 17+      JAVA_HOME if it is 17 or newer, else ~/Android/jdk
//   Android SDK  ANDROID_HOME, ANDROID_SDK_ROOT, else ~/Android/Sdk
//   Node 18+     the node running this script, else ~/Android/node (Vite 5 needs 18)
// Written for Node 16 too, so it can find the newer Node on a machine whose default is older.
import { spawnSync } from "node:child_process";
import { existsSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const isWindows = process.platform === "win32";
const toolsDirectory = path.join(homedir(), "Android");
const apk = path.join("android", "app", "build", "outputs", "apk", "debug", "app-debug.apk");

function fail(message) {
  console.error(message);
  process.exit(1);
}

function javaMajorVersion(home) {
  if (!home) return 0;
  const java = path.join(home, "bin", isWindows ? "java.exe" : "java");
  if (!existsSync(java)) return 0;
  // `java -version` prints to stderr: 'version "17.0.9"' or, for Java 8, 'version "1.8.0_321"'.
  const { stderr = "" } = spawnSync(java, ["-version"], { encoding: "utf8" });
  const match = /version "(\d+)(?:\.(\d+))?/.exec(stderr);
  if (!match) return 0;
  return match[1] === "1" ? Number(match[2]) : Number(match[1]);
}

const javaHome = [process.env.JAVA_HOME, path.join(toolsDirectory, "jdk")].find((home) => javaMajorVersion(home) >= 17);
if (!javaHome) fail("JDK 17 or newer is needed: point JAVA_HOME at it or install it in ~/Android/jdk.");

const androidHome = process.env.ANDROID_HOME || process.env.ANDROID_SDK_ROOT || path.join(toolsDirectory, "Sdk");
if (!existsSync(path.join(androidHome, "platforms"))) {
  fail(`No Android SDK platforms in ${androidHome}: set ANDROID_HOME or install the SDK in ~/Android/Sdk.`);
}

const env = { ...process.env, JAVA_HOME: javaHome, ANDROID_HOME: androidHome };
// Windows names it "Path"; adding a second "PATH" key would leave the child with two.
const pathKey = Object.keys(env).find((key) => key.toUpperCase() === "PATH") || "PATH";
if (Number(process.versions.node.split(".")[0]) < 18) {
  const portableNode = isWindows ? path.join(toolsDirectory, "node") : path.join(toolsDirectory, "node", "bin");
  if (!existsSync(path.join(portableNode, isWindows ? "node.exe" : "node"))) {
    fail(`Node ${process.versions.node} is too old for Vite; install Node 18+ or a portable one in ${portableNode}.`);
  }
  env[pathKey] = `${portableNode}${path.delimiter}${env[pathKey] || ""}`;
}

// Gradle reads the SDK location from here (Java properties: forward slashes need no escaping).
writeFileSync(path.join(root, "android", "local.properties"), `sdk.dir=${androidHome.replace(/\\/g, "/")}\n`);

function run(command, args, cwd = root) {
  // Windows runs npx.cmd and gradlew.bat only through a shell.
  const result = spawnSync(command, args, { cwd, env, stdio: "inherit", shell: isWindows });
  if (result.error) fail(`${command} could not start: ${result.error.message}`);
  if (result.status !== 0) process.exit(result.status ?? 1);
}

run("npx", ["vite", "build"]);
run("npx", ["cap", "sync", "android"]);
const androidDirectory = path.join(root, "android");
// Full path, quoted for the Windows shell (the checkout path may contain spaces).
run(isWindows ? `"${path.join(androidDirectory, "gradlew.bat")}"` : "./gradlew", ["assembleDebug", "-q"], androidDirectory);
console.log(`APK: ${apk}`);
