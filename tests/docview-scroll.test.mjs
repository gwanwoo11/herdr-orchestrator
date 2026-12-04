import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import test from "node:test";
import { setImmediate as nextTick } from "node:timers/promises";

// Herdr supplies these modules in the desktop app. The tests drive the input
// and navigation methods directly, so they need no window or drawing engine.
const hostModules = new Map([
  ["gpui-kit", "View div image svg"],
  ["gpui-base", "Editor EditorState ScrollHandle Scrollbar TextView VirtualListScrollHandle h_flex v_flex v_virtual_list"],
  ["herdr", "appHome checking exec focused hc home nextCommand notify panes props readTextFile run settings spaces theme watchFolder window"],
]);
registerHooks({
  resolve(name, context, next) {
    if (!hostModules.has(name)) return next(name, context);
    const code = hostModules.get(name).split(" ").map(key => `export class ${key} {}`).join("\n");
    return { url: "data:text/javascript," + encodeURIComponent(code), shortCircuit: true };
  },
});
const { Viewer } = await import("../mods/docview/viewer.js");
const { default: DocView } = await import("../mods/docview/main.js");

function wheelFixture(t) {
  const viewer = new Viewer(0);
  viewer.box = { width: 200, height: 300 };
  viewer.layers.a = { width: 200, height: 300 };
  const turns = [];
  viewer.onFlip = direction => turns.push(direction);
  let time = 10000;
  t.mock.method(Date, "now", () => time);
  function wheel(y, { x = 0, lines, phase = "moved", after = 16, turning = false } = {}) {
    time += after;
    const event = { delta: { x, y }, touch_phase: phase, modifiers: {} };
    if (lines !== undefined) event.delta_lines = { x: 0, y: lines };
    viewer.wheel(event, { notify() {} }, turning);
  }
  return { viewer, turns, wheel };
}

test("rapid line-wheel ticks can advance and reverse without a gesture pause", t => {
  const { wheel, turns } = wheelFixture(t);
  for (let i = 0; i < 3; i++) wheel(-48, { lines: -3, after: 80 });
  wheel(48, { lines: 3, after: 80 });
  assert.deepEqual(turns, [1, 1, 1, -1]);
});

test("high-resolution wheel fractions add up without skipping pages", t => {
  const { wheel, turns } = wheelFixture(t);
  for (let i = 0; i < 11; i++) wheel(-4, { lines: -0.25 });
  assert.deepEqual(turns, []);
  wheel(-4, { lines: -0.25 });
  assert.deepEqual(turns, [1]);
});

test("fractional trackpad deltas pan both axes of a zoomed page", t => {
  const { wheel, viewer, turns } = wheelFixture(t);
  viewer.view = { s: 2, x: -30, y: -30 };
  for (let i = 0; i < 40; i++) wheel(-0.25, { x: 0.125 });
  assert.deepEqual(viewer.view, { s: 2, x: -25, y: -40 });
  assert.deepEqual(turns, []);
});

test("reversing a pending page turn leaves the old zoomed page in place", t => {
  const { wheel, viewer, turns } = wheelFixture(t);
  viewer.view = { s: 2, x: 0, y: -300 };
  wheel(-48, { lines: -3 });
  wheel(48, { lines: 3, turning: true });
  assert.deepEqual(turns, [1, -1]);
  assert.equal(viewer.view.y, -300);
});

test("a pixel swipe and its momentum turn one page; a fresh swipe can immediately reverse", t => {
  const { wheel, turns } = wheelFixture(t);
  wheel(-90, { phase: "started" });
  for (let i = 0; i < 6; i++) wheel(-35);
  wheel(0, { phase: "ended" });
  wheel(90, { phase: "started" });
  assert.deepEqual(turns, [1, -1]);
});

test("pixel input separated by a pause does not add up across gestures", t => {
  const { wheel, turns } = wheelFixture(t);
  wheel(-10, { phase: "started" });
  wheel(-10, { after: 1000 });
  wheel(-9);
  assert.deepEqual(turns, []);
  wheel(-1);
  assert.deepEqual(turns, [1]);
});

test("a deliberate pixel-scroll reversal works during the same gesture", t => {
  const { wheel, turns } = wheelFixture(t);
  wheel(-90, { phase: "started" });
  wheel(-15);
  wheel(1);
  assert.deepEqual(turns, [1]);
  wheel(25);
  assert.deepEqual(turns, [1, -1]);
});

function navigationFixture(page = 1) {
  const pane = new DocView();
  pane.preview = { state: "ready", kind: "pages", key: "first", page, pages: 8 };
  pane.token = 1;
  pane.strip = { scroll: { scroll_to_item() {} } };
  const waiting = new Set();
  const tasks = [];
  let peak = 0;
  const cx = {
    notify() {},
    spawn(job) {
      const task = job(cx);
      tasks.push(task);
      return task;
    },
  };
  // Hold page rendering at the same async boundary as fetching the page image.
  pane.showPage = async (target, _cx, alive) => {
    await new Promise(resolve => {
      waiting.add(resolve);
      peak = Math.max(peak, waiting.size);
    });
    if (alive()) pane.preview = { ...pane.preview, page: target };
  };
  async function finish() {
    await nextTick();
    for (let i = 0; waiting.size && i < 12; i++) {
      const batch = [...waiting];
      waiting.clear();
      for (const release of batch) release();
      await nextTick();
    }
    assert.equal(waiting.size, 0, "page rendering did not settle");
    await Promise.all(tasks);
  }
  return { pane, cx, finish, peak: () => peak };
}

test("rapid turns accumulate the destination and coalesce outstanding page renders", async () => {
  const { pane, cx, finish, peak } = navigationFixture();
  pane.turn(1, cx);
  await nextTick();
  pane.turn(1, cx);
  pane.turn(1, cx);
  await finish();
  assert.equal(pane.preview.page, 4);
  assert.equal(peak(), 1);
});

test("going back to the visible page cancels an unfinished turn", async () => {
  const { pane, cx, finish } = navigationFixture();
  pane.turn(1, cx);
  await nextTick();
  pane.go(1, cx);
  await finish();
  assert.equal(pane.preview.page, 1);
});

test("a page render completing after a file switch leaves the new file in place", async () => {
  const { pane, cx, finish } = navigationFixture();
  pane.turn(1, cx);
  await nextTick();
  pane.token++;
  pane.preview = { state: "ready", kind: "pages", key: "second", page: 1, pages: 3 };
  await finish();
  assert.equal(pane.preview.key, "second");
  assert.equal(pane.preview.page, 1);
});

test("rapid turns at the end of a document stop at the last page", async () => {
  const { pane, cx, finish } = navigationFixture(7);
  for (let i = 0; i < 3; i++) pane.turn(1, cx);
  await finish();
  assert.equal(pane.preview.page, 8);
});
