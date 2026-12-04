// Runs engine.mjs locally or on a remote machine (synced to ~/.cache/herdr-session-deck once per content hash).
// Supports POSIX remotes (via sh + PATH/nvm) and Windows remotes (auto-fallback to direct `node -e` when `sh` is absent).
import { exec, appHome, readTextFile } from "herdr";

const enginePath = () => appHome() + "/mods/session-deck/engine.mjs";

function hash(text) {
  let h = 5381;
  for (let i = 0; i < text.length; i++) h = (h * 33 + text.charCodeAt(i)) >>> 0;
  return h.toString(16) + "-" + text.length;
}

const B64 = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
function base64(text) {
  const bytes = unescape(encodeURIComponent(text));
  let out = "";
  for (let i = 0; i < bytes.length; i += 3) {
    const a = bytes.charCodeAt(i), b = bytes.charCodeAt(i + 1), c = bytes.charCodeAt(i + 2);
    const n = (a << 16) | ((b || 0) << 8) | (c || 0);
    out += B64[n >> 18 & 63] + B64[n >> 12 & 63] + (i + 1 < bytes.length ? B64[n >> 6 & 63] : "=") + (i + 2 < bytes.length ? B64[n & 63] : "=");
  }
  return out;
}

const DIR = 'D="$HOME/.cache/herdr-session-deck"; ';
const RUN_SH = DIR + `[ "$(cat "$D/engine.hash" 2>/dev/null)" = "$1" ] || exit 87; shift
N=$(command -v node 2>/dev/null)
if [ -z "$N" ]; then N=$(ls -1d "$HOME"/.nvm/versions/node/v*/bin/node 2>/dev/null | sort -V | tail -n 1); fi
if [ -z "$N" ]; then for c in /usr/local/bin/node /opt/homebrew/bin/node "$HOME/.local/bin/node" "$HOME"/.volta/bin/node; do [ -x "$c" ] && N="$c"; done; fi
[ -n "$N" ] || { echo '{"ok":false,"error":"node not found on this machine (PATH or ~/.nvm)"}'; exit 0; }
exec "$N" --no-warnings "$D/engine.mjs" "$@"`;

const RUN_NODE = `const fs=require("fs"),os=require("os"),path=require("path"),cp=require("child_process");
const d=path.join(os.homedir(),".cache","herdr-session-deck"),h=process.argv[1],args=process.argv.slice(2);
let cur=""; try{cur=fs.readFileSync(path.join(d,"engine.hash"),"utf8").trim();}catch{}
if(cur!==h) process.exit(87);
const r=cp.spawnSync(process.execPath,["--no-warnings",path.join(d,"engine.mjs"),...args],{stdio:["ignore","inherit","inherit"]});
if(r.error){process.stderr.write(String(r.error.message||r.error));process.exit(1);}
process.exit(r.status??1);`;

const UPLOAD_NODE = `const fs=require("fs"),os=require("os"),path=require("path");
const d=path.join(os.homedir(),".cache","herdr-session-deck"),tmp=path.join(d,"engine.tmp");
const [mode,val]=process.argv.slice(1);
fs.mkdirSync(d,{recursive:true});
if(mode==="0") fs.writeFileSync(tmp,Buffer.from(val,"base64"));
else if(mode==="1") fs.appendFileSync(tmp,Buffer.from(val,"base64"));
else if(mode==="2"){ fs.renameSync(tmp,path.join(d,"engine.mjs")); fs.writeFileSync(path.join(d,"engine.hash"),val,"utf8"); }`;

const noShMachines = new Set();
const isShMissing = e => /cannot start sh|sh:.*not found|program not found/i.test(String(e?.message ?? e));

async function uploadSh(machine, text, h) {
  const data = base64(text), CHUNK = 16000;
  for (let i = 0; i < data.length || i === 0; i += CHUNK) {
    const step = (i === 0 ? 'mkdir -p "$D" && : > "$D/engine.tmp" && ' : "") + 'printf %s "$1" | base64 -d >> "$D/engine.tmp"';
    const r = await exec("sh", ["-c", DIR + step, "sh", data.slice(i, i + CHUNK)], { on: machine, timeout: 30000 });
    if (r.code !== 0) throw new Error("Engine upload failed on " + machine + ": " + (r.stderr || "").trim().slice(0, 200));
  }
  const r = await exec("sh", ["-c", DIR + 'mv "$D/engine.tmp" "$D/engine.mjs" && printf %s "$1" > "$D/engine.hash"', "sh", h], { on: machine, timeout: 30000 });
  if (r.code !== 0) throw new Error("Engine install failed on " + machine);
}

async function uploadNode(machine, text, h) {
  const data = base64(text), CHUNK = 16000;
  for (let i = 0; i < data.length || i === 0; i += CHUNK) {
    const r = await exec("node", ["-e", UPLOAD_NODE, "--", i === 0 ? "0" : "1", data.slice(i, i + CHUNK)], { on: machine, timeout: 30000 });
    if (r.code !== 0) throw new Error("Engine upload failed on " + machine + ": " + (r.stderr || "").trim().slice(0, 200));
  }
  const r = await exec("node", ["-e", UPLOAD_NODE, "--", "2", h], { on: machine, timeout: 30000 });
  if (r.code !== 0) throw new Error("Engine install failed on " + machine + ": " + (r.stderr || "").trim().slice(0, 200));
}

function parse(r, where) {
  let out;
  try { out = JSON.parse(r.stdout); }
  catch (_) { throw new Error(`Engine on ${where} returned no JSON` + (r.stderr ? ": " + r.stderr.trim().slice(0, 240) : ` (exit ${r.code})`)); }
  if (!out || out.ok === false) throw new Error(out?.error || `Engine on ${where} failed`);
  return out;
}

const uploads = new Map();
function ensureUpload(machine, text, h, viaNode) {
  const key = (viaNode ? "node:" : "sh:") + machine + "\0" + h;
  let p = uploads.get(key);
  if (!p) {
    p = (viaNode ? uploadNode(machine, text, h) : uploadSh(machine, text, h))
      .finally(() => { if (uploads.get(key) === p) uploads.delete(key); });
    uploads.set(key, p);
  }
  return p;
}

async function runViaNode(machine, text, h, args, timeout) {
  for (let attempt = 0; attempt < 2; attempt++) {
    const r = await exec("node", ["--no-warnings", "-e", RUN_NODE, "--", h, ...args], { on: machine, timeout });
    if (r.code !== 87) return parse(r, machine);
    if (attempt === 0) await ensureUpload(machine, text, h, true);
  }
  throw new Error("Engine sync to " + machine + " did not take");
}

/** Runs `node engine.mjs ...args` on `machine` (null: this computer) and returns its JSON. */
export async function engine(machine, args, timeout = 60000) {
  if (!machine) return parse(await exec("node", ["--no-warnings", enginePath(), ...args], { timeout }), "this computer");
  const text = await readTextFile(enginePath());
  if (!text) throw new Error("engine.mjs is missing from the session-deck mod");
  const h = hash(text);
  if (noShMachines.has(machine)) return runViaNode(machine, text, h, args, timeout);
  for (let attempt = 0; attempt < 2; attempt++) {
    let r;
    try {
      r = await exec("sh", ["-c", RUN_SH, "sh", h, ...args], { on: machine, timeout });
    } catch (e) {
      if (isShMissing(e)) {
        noShMachines.add(machine);
        return runViaNode(machine, text, h, args, timeout);
      }
      throw e;
    }
    if (r.code === 127 && isShMissing(r.stderr)) {
      noShMachines.add(machine);
      return runViaNode(machine, text, h, args, timeout);
    }
    if (r.code !== 87) return parse(r, machine);
    if (attempt === 0) await ensureUpload(machine, text, h, false);
  }
  throw new Error("Engine sync to " + machine + " did not take");
}
