import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const UPDATER = path.join(ROOT, "mods", "session-deck", "updater.mjs");
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "herdr-updater-"));
const home = path.join(tmp, "home"), app = path.join(tmp, "app");
const pub = path.join(tmp, "pub"), origin = path.join(tmp, "origin.git"), machine = path.join(tmp, "machine");

const env = {
  ...process.env, HOME: home, USERPROFILE: home, APPDATA: path.join(home, "AppData", "Roaming"), HERDR_APP_HOME: app,
  GIT_CONFIG_NOSYSTEM: "1", GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@t", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@t",
};
for (const k of ["XDG_CONFIG_HOME", "AGENTS_SKILLS_DIR", "HERDR_ORCHESTRATOR_AUTO_UPDATE"]) delete env[k];
const templates = process.platform === "win32"
  ? path.join(env.APPDATA, "herdr-core", "templates")
  : path.join(home, ".config", "herdr-core", "templates");

function git(cwd, ...args) {
  const r = spawnSync("git", args, { cwd, env, encoding: "utf8" });
  assert.equal(r.status, 0, `git ${args.join(" ")}: ${r.stderr}`);
  return r.stdout.trim();
}
function put(dir, files) {
  for (const [f, text] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(dir, f)), { recursive: true });
    fs.writeFileSync(path.join(dir, f), text);
  }
}
function publish(files) {
  put(pub, files);
  git(pub, "add", "-A");
  git(pub, "commit", "-qm", "change");
  git(pub, "push", "-q", "origin", "main");
}
function run(extra = {}) {
  const r = spawnSync(process.execPath, [UPDATER], { env: { ...env, ...extra }, encoding: "utf8" });
  return JSON.parse(r.stdout.trim().split("\n").pop());
}
const read = (...p) => fs.readFileSync(path.join(...p), "utf8");
function snapshot(dir, out = {}) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) snapshot(p, out); else if (e.isFile()) out[p] = fs.statSync(p).mtimeMs;
  }
  return out;
}
const rule = v => `<!-- HERDR_ORCHESTRATOR_BEGIN -->\nrule ${v}\n<!-- HERDR_ORCHESTRATOR_END -->\n`;
const sheetMain = {
  id: "main", type: "column", children: [
    { id: "tabs", type: "block", content: { mod: "sheet-tabs" } },
    { id: "panel", type: "column", hidden: true, children: [
      { id: "panel-body", type: "stack", active: "files", children: [{ id: "files", type: "block", content: { mod: "files", props: { bare: true } } }] },
    ] },
  ],
};

test.before(() => {
  fs.mkdirSync(home, { recursive: true });
  git(tmp, "init", "-q", "-b", "main", pub);
  put(pub, {
    "mods/session-deck/main.js": "v1\n", "mods/session-deck/CONTRACT.md": "contract\n",
    "mods/docview/main.js": "dv1\n", "mods/docview-slots/main.js": "slots1\n",
    "templates/opus-worker.md": "tpl1\n",
    "skills/herdr-orchestrator/SKILL.md": "orch1\n", "skills/docview-render/SKILL.md": "render1\n",
    "skills/docview-render/scripts/render.sh": "#!/bin/sh\n", "skills/herdr-core/SKILL.md": "core1\n",
    "config/herdr-global-rule.md": rule(1), "hooks/claude-herdr-guard.mjs": "guard1\n",
    "layouts/session-deck.json": "{\"v\":1}\n",
    "scripts/session-deck-layout.mjs": read(ROOT, "scripts", "session-deck-layout.mjs"),
  });
  git(pub, "add", "-A");
  git(pub, "commit", "-qm", "init");
  git(tmp, "clone", "-q", "--bare", pub, origin);
  git(pub, "remote", "add", "origin", origin);
  git(tmp, "clone", "-q", origin, machine);
  put(app, { "data/session-deck/repo.txt": machine + "\n" });
  put(home, { ".claude/CLAUDE.md": "# mine\n" });
  publish({
    "mods/session-deck/main.js": "v2\n", "templates/opus-worker.md": "tpl2\n", "skills/herdr-orchestrator/SKILL.md": "orch2\n",
    "config/herdr-global-rule.md": rule(2), "hooks/claude-herdr-guard.mjs": "guard2\n", "layouts/session-deck.json": "{\"v\":2}\n",
  });
});
test.after(() => fs.rmSync(tmp, { recursive: true, force: true }));

test("clean clone behind origin pulls and syncs everything", () => {
  const r = run();
  assert.equal(r.status, "updated", JSON.stringify(r));
  assert.equal(git(machine, "rev-parse", "HEAD"), git(pub, "rev-parse", "HEAD"));
  assert.equal(read(app, "mods/session-deck/main.js"), "v2\n");
  assert.equal(read(app, "mods/docview/main.js"), "dv1\n");
  assert.equal(read(app, "mods/docview-slots/main.js"), "slots1\n");
  assert.ok(!fs.existsSync(path.join(app, "mods/session-deck/CONTRACT.md")));
  assert.equal(read(app, "layouts/session-deck.json"), "{\"v\":2}\n");
  assert.equal(read(templates, "opus-worker.md"), "tpl2\n");
  assert.equal(read(home, ".agents/skills/herdr-orchestrator/SKILL.md"), "orch2\n");
  assert.equal(read(home, ".agents/skills/herdr-core/SKILL.md"), "core1\n");
  for (const d of [".claude/skills", ".codex/skills", ".gemini/config/skills"]) {
    assert.equal(read(home, d, "herdr-orchestrator/SKILL.md"), "orch2\n", d);
  }
  assert.equal(read(home, ".claude/CLAUDE.md"), "# mine\n\n" + rule(2));
  assert.equal(read(home, ".codex/AGENTS.md"), rule(2));
  assert.equal(read(home, ".claude/hooks/herdr-guard.mjs"), "guard2\n");
  assert.match(read(app, "data/session-deck/update.log"), /updated [0-9a-f]{7}\.\.[0-9a-f]{7} /);
});

test("second run is up-to-date and writes nothing", () => {
  const before = { ...snapshot(home), ...snapshot(app) };
  assert.equal(run().status, "up-to-date");
  assert.deepEqual({ ...snapshot(home), ...snapshot(app) }, before);
});

test("a new shipped main.json re-derives the layout while git is up-to-date", () => {
  put(app, { "layouts/main.json": JSON.stringify(sheetMain) });
  const r = run();
  assert.equal(r.status, "layout-synced", JSON.stringify(r));
  const layout = JSON.parse(read(app, "layouts/session-deck.json"));
  assert.deepEqual(layout.children[0].content, { mod: "session-deck", props: { role: "tabs" } });
  assert.equal(run().status, "up-to-date");
  assert.equal(read(app, "data/session-deck/update.log").trim().split("\n").length, 2);
});

test("a dirty working tree is never pulled", () => {
  publish({ "mods/session-deck/main.js": "v3\n" });
  const head = git(machine, "rev-parse", "HEAD");
  fs.writeFileSync(path.join(machine, "mods/session-deck/main.js"), "local edit\n");
  assert.equal(run().status, "dirty");
  assert.equal(git(machine, "rev-parse", "HEAD"), head);
  assert.equal(read(machine, "mods/session-deck/main.js"), "local edit\n");
  assert.equal(read(app, "mods/session-deck/main.js"), "v2\n");
});

test("HERDR_ORCHESTRATOR_AUTO_UPDATE=0 disables it", () => {
  assert.deepEqual(run({ HERDR_ORCHESTRATOR_AUTO_UPDATE: "0" }), { ok: true, status: "disabled" });
});
