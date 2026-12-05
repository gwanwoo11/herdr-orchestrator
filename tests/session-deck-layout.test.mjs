import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { deriveSessionDeck } from "../scripts/session-deck-layout.mjs";

const main = () => ({
  id: "root", type: "row", background: "chrome",
  children: [{ id: "work", type: "column", children: [
    { id: "tabs", type: "block", content: { mod: "sheet-tabs" } },
    { id: "panel", type: "column", hidden: true, size: { px: 368 }, children: [
      { id: "panel-body", type: "stack", active: "files", children: [
        { id: "files", type: "block", content: { mod: "files", props: { bare: true } } },
        { id: "changes", type: "block", content: { mod: "changes", props: { bare: true } } },
      ] },
    ] },
  ] }],
});

test("derives session-deck from the shipped sheet layout and keeps its look", () => {
  const src = main();
  const out = deriveSessionDeck(src, "0.1.20");
  assert.deepEqual(Object.keys(out).slice(0, 2), ["id", "cloned_from"]);
  assert.deepEqual(out.cloned_from, { name: "main", version: "0.1.20" });
  assert.equal(out.background, "chrome");
  const work = out.children[0].children;
  assert.deepEqual(work[0].content, { mod: "session-deck", props: { role: "tabs" } });
  assert.deepEqual(work[1].size, { px: 840 });
  assert.equal(work[1].hidden, false);
  const body = work[1].children[0];
  assert.equal(body.active, "session-deck-panel");
  assert.deepEqual(body.children.map(c => c.content.mod), ["docview", "changes", "session-deck"]);
  assert.deepEqual(body.children[0].content.props, { bare: true });
  assert.deepEqual(body.children[2].content.props, { panel: "panel", bare: true });
  assert.equal(src.children[0].children[0].content.mod, "sheet-tabs", "input untouched");
});

test("refuses layouts that are not the sheet design tabs.js is ported from", () => {
  const old = main();
  old.children[0].children[0].content.mod = "tabs";
  assert.throws(() => deriveSessionDeck(old), /not sheet-tabs/);
});

test("bundled layout is the derived sheet design", () => {
  const bundled = JSON.parse(fs.readFileSync(new URL("../layouts/session-deck.json", import.meta.url), "utf8"));
  const ids = [];
  (function walk(n) { ids.push(n.id); (n.children ?? []).forEach(walk); })(bundled);
  for (const id of ["sheet", "tabs", "panel-body", "session-deck-panel"]) assert.ok(ids.includes(id), id);
});
