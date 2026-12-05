#!/usr/bin/env node
// Builds layouts/session-deck.json from the installed Herdr's shipped layouts/main.json, so the
// session-deck layout always carries the current Herdr look; only session-deck's own changes are applied.
// Usage: node session-deck-layout.mjs <herdr-app home> <fallback layout> <output layout>
// Falls back to copying <fallback layout> when main.json is missing or not the sheet design
// mods/session-deck/tabs.js is ported from (its tab row is the shipped "sheet-tabs" mod).
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

function find(node, id) {
  if (node?.id === id) return node;
  for (const child of node?.children ?? []) {
    const found = find(child, id);
    if (found) return found;
  }
  return null;
}

export function deriveSessionDeck(main, version) {
  const layout = structuredClone(main);
  const tabs = find(layout, "tabs"), files = find(layout, "files"), body = find(layout, "panel-body"), panel = find(layout, "panel");
  if (tabs?.content?.mod !== "sheet-tabs") throw new Error(`tab row is ${tabs?.content?.mod ?? "missing"}, not sheet-tabs`);
  if (!files?.content || body?.type !== "stack" || !panel) throw new Error("no files / panel-body / panel nodes");
  tabs.content = { mod: "session-deck", props: { role: "tabs" } };
  files.content.mod = "docview";
  const bare = files.content.props?.bare === true ? { bare: true } : {};
  body.children = body.children.filter(c => c.id !== "session-deck-panel");
  body.children.push({ id: "session-deck-panel", type: "block", content: { mod: "session-deck", props: { panel: "panel", ...bare } } });
  body.active = "session-deck-panel";
  panel.size = { px: 840 };
  panel.hidden = false;
  const { id, cloned_from: _old, ...rest } = layout;
  return { id, cloned_from: { name: "main", ...(version ? { version } : {}) }, ...rest };
}

function herdrVersion(home) {
  try { return JSON.parse(fs.readFileSync(path.join(home, "update-notes.json"), "utf8")).last_run ?? null; } catch { return null; }
}

/** The session-deck layout text: derived from <home>/layouts/main.json, else the bundled <fallback>. */
export function layoutText(home, fallback) {
  try {
    const main = JSON.parse(fs.readFileSync(path.join(home, "layouts", "main.json"), "utf8"));
    return { text: JSON.stringify(deriveSessionDeck(main, herdrVersion(home)), null, 2) + "\n", note: "derived from shipped main.json" };
  } catch (e) {
    return { text: fs.readFileSync(fallback, "utf8"), note: `bundled copy; ${e.message}` };
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [home, fallback, out] = process.argv.slice(2);
  if (!home || !fallback || !out) { console.error("usage: session-deck-layout.mjs <home> <fallback> <out>"); process.exit(2); }
  const { text, note } = layoutText(home, fallback);
  fs.writeFileSync(out, text);
  console.log(`installed layout: ${out} (${note})`);
}
