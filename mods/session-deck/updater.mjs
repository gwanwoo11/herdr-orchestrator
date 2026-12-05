#!/usr/bin/env node
// Background auto-updater for herdr-orchestrator, run by the session-deck tab host (tabs.js) every 15 min.
// Fast-forwards a clean clone (path in data/session-deck/repo.txt) to origin/main, then syncs only files
// whose bytes changed, so Herdr hot-reloads just those. Never touches a repo with local edits.
// Prints one JSON line: { ok, status, ... }. Opt out with HERDR_ORCHESTRATOR_AUTO_UPDATE=0.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { pathToFileURL } from "node:url";

const HOME = os.homedir();
const APP = process.env.HERDR_APP_HOME || path.join(HOME, ".config", "herdr-app");
const DATA = path.join(APP, "data", "session-deck");
const SKILLS = ["herdr-core", "herdr-orchestrator", "docview-render"];
const skipModFile = n => ["gpui-kit.d.ts", "jsconfig.json", "CONTRACT.md"].includes(n) || /^v[0-9]/.test(n);
const POSIX = process.platform !== "win32";

function git(repo, args) {
  const r = spawnSync("git", args, {
    cwd: repo, encoding: "utf8", timeout: 15000, windowsHide: true,
    env: { ...process.env, GIT_TERMINAL_PROMPT: "0", GCM_INTERACTIVE: "never" },
  });
  return { ok: r.status === 0, out: (r.stdout ?? "").trim() };
}

/** Writes only when the bytes differ; returns whether it wrote. */
function write(file, data, changed) {
  const buf = Buffer.from(data);
  try { if (fs.readFileSync(file).equals(buf)) return false; } catch {}
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, buf);
  changed.push(file);
  return true;
}

function listFiles(dir, skip, base = dir) {
  const out = [];
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) out.push(...listFiles(p, skip, base));
    else if (e.isFile() && !skip(e.name)) out.push(path.relative(base, p));
  }
  return out;
}

/** Mirrors src into dst file by file, like install.sh's sync_mod. */
function syncDir(src, dst, changed, skip = () => false) {
  if (!fs.existsSync(src)) return;
  const want = new Set(listFiles(src, skip));
  for (const f of want) write(path.join(dst, f), fs.readFileSync(path.join(src, f)), changed);
  for (const f of listFiles(dst, skip)) {
    if (!want.has(f)) { fs.rmSync(path.join(dst, f)); changed.push(path.join(dst, f)); }
  }
}

async function syncLayout(repo, changed) {
  const { layoutText } = await import(pathToFileURL(path.join(repo, "scripts", "session-deck-layout.mjs")).href);
  return write(path.join(APP, "layouts", "session-deck.json"), layoutText(APP, path.join(repo, "layouts", "session-deck.json")).text, changed);
}

function linkSkill(target, link, changed) {
  let st;
  try { st = fs.lstatSync(link); } catch {}
  if (st && !st.isSymbolicLink()) return; // a real directory someone put there: the installer owns that case
  if (st) {
    try { if (fs.realpathSync(link) === fs.realpathSync(target)) return; } catch {}
    fs.unlinkSync(link);
  }
  fs.mkdirSync(path.dirname(link), { recursive: true });
  fs.symlinkSync(target, link, "junction"); // type is ignored off Windows
  changed.push(link);
}

async function syncAll(repo, changed) {
  for (const mod of ["session-deck", "docview", "docview-slots"]) {
    syncDir(path.join(repo, "mods", mod), path.join(APP, "mods", mod), changed, skipModFile);
  }
  await syncLayout(repo, changed);

  const tpl = POSIX
    ? path.join(process.env.XDG_CONFIG_HOME || path.join(HOME, ".config"), "herdr-core", "templates")
    : path.join(process.env.APPDATA || path.join(HOME, "AppData", "Roaming"), "herdr-core", "templates");
  for (const f of fs.readdirSync(path.join(repo, "templates")).filter(f => f.endsWith(".md"))) {
    write(path.join(tpl, f), fs.readFileSync(path.join(repo, "templates", f)), changed);
  }

  const agents = process.env.AGENTS_SKILLS_DIR || path.join(HOME, ".agents", "skills");
  for (const s of ["herdr-orchestrator", "docview-render"]) syncDir(path.join(repo, "skills", s), path.join(agents, s), changed);
  if (!fs.existsSync(path.join(agents, "herdr-core", "SKILL.md"))) syncDir(path.join(repo, "skills", "herdr-core"), path.join(agents, "herdr-core"), changed);
  const render = path.join(agents, "docview-render", "scripts", "render.sh");
  if (POSIX && fs.existsSync(render)) fs.chmodSync(render, 0o755);
  for (const dir of [[".claude", "skills"], [".codex", "skills"], [".gemini", "config", "skills"]]) {
    for (const s of SKILLS) {
      if (fs.existsSync(path.join(agents, s))) linkSkill(path.join(agents, s), path.join(HOME, ...dir, s), changed);
    }
  }

  const rule = path.join(repo, "config", "herdr-global-rule.md");
  if (fs.existsSync(rule)) {
    const block = fs.readFileSync(rule, "utf8").trim();
    const re = /<!-- HERDR_ORCHESTRATOR_BEGIN -->[\s\S]*?<!-- HERDR_ORCHESTRATOR_END -->/;
    for (const file of [[".claude", "CLAUDE.md"], [".codex", "AGENTS.md"], [".gemini", "GEMINI.md"]].map(p => path.join(HOME, ...p))) {
      let cur = "";
      try { cur = fs.readFileSync(file, "utf8"); } catch {}
      write(file, re.test(cur) ? cur.replace(re, () => block) : cur.trim() ? cur.trimEnd() + "\n\n" + block + "\n" : block + "\n", changed);
    }
  }

  const guard = path.join(repo, "hooks", "claude-herdr-guard.mjs");
  const hook = path.join(HOME, ".claude", "hooks", "herdr-guard.mjs");
  if (fs.existsSync(guard) && write(hook, fs.readFileSync(guard), changed) && POSIX) fs.chmodSync(hook, 0o755);
}

async function update() {
  if (process.env.HERDR_ORCHESTRATOR_AUTO_UPDATE === "0") return { status: "disabled" };
  let repo = "";
  try { repo = fs.readFileSync(path.join(DATA, "repo.txt"), "utf8").trim(); } catch {}
  if (!repo || !fs.existsSync(repo) || !git(repo, ["rev-parse", "--is-inside-work-tree"]).ok) return { status: "no-repo" };
  const st = git(repo, ["status", "--porcelain"]);
  if (!st.ok || st.out) return { status: "dirty", repo };
  if (git(repo, ["rev-parse", "--abbrev-ref", "HEAD"]).out !== "main") return { status: "not-main", repo };
  if (!git(repo, ["fetch", "origin", "main", "--quiet"]).ok) return { status: "offline" };

  const changed = [];
  const head = git(repo, ["rev-parse", "HEAD"]).out, remote = git(repo, ["rev-parse", "origin/main"]).out;
  if (head !== remote && git(repo, ["merge-base", "--is-ancestor", "HEAD", "origin/main"]).ok) {
    if (!git(repo, ["pull", "--ff-only", "--quiet", "origin", "main"]).ok) return { ok: false, status: "pull-failed" };
    await syncAll(repo, changed);
    return { status: "updated", from: head.slice(0, 7), to: remote.slice(0, 7), changed };
  }
  // A Herdr update can ship a new main.json while the repo is unchanged.
  if (await syncLayout(repo, changed)) return { status: "layout-synced", changed };
  return { status: head === remote ? "up-to-date" : "ahead" };
}

let result;
try { result = { ok: true, ...(await update()) }; } catch (e) { result = { ok: false, status: "error", error: e.message }; }
if (result.status === "updated" || result.status === "layout-synced") {
  const log = path.join(DATA, "update.log");
  let lines = [];
  try { lines = fs.readFileSync(log, "utf8").split("\n").filter(Boolean); } catch {}
  lines.push(`${new Date().toISOString()} ${result.status}${result.from ? ` ${result.from}..${result.to}` : ""} ${result.changed.length} file(s)`);
  fs.mkdirSync(DATA, { recursive: true });
  fs.writeFileSync(log, lines.slice(-50).join("\n") + "\n");
}
console.log(JSON.stringify(result));
