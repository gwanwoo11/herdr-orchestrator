// Running small scripts on any machine Herdr knows: this computer or one added
// with `hc machine add`. macOS and Linux get `sh -c script docview args...`;
// Windows gets PowerShell with the script and its arguments quoted into
// -EncodedCommand, because `powershell -Command script a b` joins a and b into
// the script text instead of passing them as $args.
import { exec, window } from "herdr";

const B64 = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";

export function toBase64(bytes) {
  let out = "";
  for (let i = 0; i < bytes.length; i += 3) {
    const a = bytes[i], b = bytes[i + 1], c = bytes[i + 2];
    out += B64[a >> 2] + B64[((a & 3) << 4) | ((b ?? 0) >> 4)]
      + (b === undefined ? "=" : B64[((b & 15) << 2) | ((c ?? 0) >> 6)])
      + (c === undefined ? "=" : B64[c & 63]);
  }
  return out;
}

export function fromBase64(text) {
  const clean = text.replace(/[^A-Za-z0-9+/]/g, "");
  const out = new Uint8Array(Math.floor(clean.length * 3 / 4));
  let n = 0, bits = 0, value = 0;
  for (let i = 0; i < clean.length; i++) {
    value = (value << 6) | B64.indexOf(clean[i]);
    bits += 6;
    if (bits >= 8) {
      bits -= 8;
      out[n++] = (value >> bits) & 255;
    }
  }
  return out.subarray(0, n);
}

function utf16Base64(text) {
  const bytes = [];
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    bytes.push(code & 255, code >> 8);
  }
  return toBase64(bytes);
}

export function psQuote(text) {
  return "'" + String(text).replace(/['\u2018\u2019\u201a\u201b]/g, "$&$&") + "'";
}

export function psArgs(script, args) {
  const body = "$ProgressPreference = 'SilentlyContinue'; $ErrorActionPreference = 'Stop'; "
    + "[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false); "
    + `& { ${script} } ${args.map(psQuote).join(" ")}`;
  return ["-NoProfile", "-NonInteractive", "-EncodedCommand", utf16Base64(body)];
}

export function localOS() {
  return window()?.platform ?? "macos";
}

// "macos" | "linux" | "windows" for a machine (null: this computer). A machine
// without `uname` is Windows; Git Bash's uname (MINGW, MSYS, CYGWIN) is too.
const machines = new Map();
export async function osOf(on) {
  if (!on) return localOS();
  if (!machines.has(on)) {
    machines.set(on, exec("uname", ["-s"], { on }).then(
      (r) => /mingw|msys|cygwin/i.test(r.stdout) ? "windows" : /darwin/i.test(r.stdout) ? "macos" : "linux",
      (error) => {
        if (/cannot start|not found|not recognized/i.test(String(error?.message ?? error))) return "windows";
        throw error;
      }));
  }
  try {
    return await machines.get(on);
  } catch (error) {
    machines.delete(on);
    throw error;
  }
}

// Run `unix` (sh) or `win` (PowerShell) on a machine with the same arguments.
// Inside `win`, read arguments with param(...) or $args.
export async function run(on, { unix, win }, args = [], options = {}) {
  const os = await osOf(on);
  const where = on ? { ...options, on } : options;
  if (os === "windows") return exec("powershell", psArgs(win, args.map(String)), where);
  return exec("sh", ["-c", unix, "docview", ...args.map(String)], where);
}

// The last line of a failed run, for a short message.
// PowerShell sends errors as CLIXML when its output is redirected; take the text.
export function why(result, fallback) {
  let err = result?.stderr ?? "";
  if (err.includes("<Objs")) {
    const parts = [...err.matchAll(/<S S="Error">([\s\S]*?)<\/S>/g)].map((m) => m[1].replace(/_x000D__x000A_/g, " ").trim());
    err = parts[0] ?? "";
  }
  const text = `${err}\n${result?.stdout ?? ""}`.trim();
  const line = text.split(/\r?\n/).map((l) => l.trim()).filter(Boolean)[0];
  return line || fallback;
}
