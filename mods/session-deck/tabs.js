// SPDX-License-Identifier: Apache-2.0
// Adapted from Herdr's shipped tabs mod (via session-hub): adds a Sessions panel toggle for session-deck.
import { div, svg, image } from "gpui-kit";
import { h_flex } from "gpui-base";
import * as nativeBase from "gpui-base";
import { spaces, panes, terminals, focused, checking, run, openOverlay, theme, window, shared, layout, settings } from "herdr";

function find(node, id) {
  if (node?.id === id) return node;
  for (const child of node?.children ?? []) {
    const found = find(child, id);
    if (found) return found;
  }
  return null;
}

export function initTabs() {
    this.pressed = null;
    this.scroll = nativeBase.ScrollHandle?.new() || null;
    this.dockSeen = new Set();
    this.dockQueue = [];
    this.dockRunning = false;
    this.overflowTabs = {};
    try {
      const saved=JSON.parse(localStorage.getItem("panels") ?? "{}");
      this.panels=saved&&typeof saved==="object"&&!Array.isArray(saved)?saved:{};
    } catch (_) { this.panels={}; }
}

// Auto-dock newly spawned worker sub-agents (local OR remote) in a clean layout:
// 1st worker: split right of lead; 2nd-3rd: stack down in the right column (max 4 panes/tab);
// 4th+ workers: overflow into new tabs (2x2, max 4 panes per overflow tab).
function scanAutoDock(cx) {
  const allPanes = panes();
  const inPane = new Set(allPanes.map(p => p.terminal).filter(Boolean));
  const live = terminals();
  for (const t of live) {
    if (inPane.has(t.address)) { this.dockSeen.add(t.address); continue; }
    if (t.state !== "live" || !t.parent || this.dockSeen.has(t.address)) continue;
    const dock = t.labels?.["herdr.dock"];
    if (dock === "off" || dock === "none") { this.dockSeen.add(t.address); continue; }
    const want = dock === "auto" || Boolean(t.program?.agent) || Boolean(t.template);
    if (!want) continue;
    // Wait until the parent actually has a pane in Herdr.
    if (!allPanes.some(p => p.terminal === t.parent)) continue;
    this.dockSeen.add(t.address);
    this.dockQueue.push({ address: t.address, parent: t.parent });
  }
  if (this.dockQueue.length && !this.dockRunning) drainAutoDock.call(this, cx);
}

async function waitForPane(cx, address, maxMs = 3000) {
  const deadline = Date.now() + maxMs;
  while (Date.now() < deadline) {
    const found = panes().find(p => p.terminal === address);
    if (found) return found;
    await cx.sleep(100);
  }
  return panes().find(p => p.terminal === address) ?? null;
}

function drainAutoDock(cx) {
  this.dockRunning = true;
  cx.spawn(async cx => {
    const orig = focused();
    try {
      while (this.dockQueue.length) {
        const item = this.dockQueue.shift();
        const curTerm = terminals().find(t => t.address === item.address);
        if (!curTerm || curTerm.state !== "live") continue;
        if (panes().some(p => p.terminal === item.address)) continue;

        const parentPane = panes().find(p => p.terminal === item.parent);
        if (!parentPane) continue;
        const space = spaces().find(s => s.tabs.some(tb => tb.id === parentPane.tab));
        if (!space) continue;

        if (focused()?.space !== space.id) {
          run("space.select", { id: space.id });
          await cx.sleep(150);
        }

        const tabPanes = panes().filter(p => p.tab === parentPane.tab);
        if (tabPanes.length <= 1) {
          run("tab.select", { id: parentPane.tab });
          run("pane.focus", { pane: parentPane.pane });
          await cx.sleep(80);
          run("terminal.keep", { terminal: item.address, place: "right" });
          await waitForPane(cx, item.address);
        } else if (tabPanes.length < 4) {
          const rightPane = tabPanes.filter(p => p.pane !== parentPane.pane).at(-1) ?? parentPane;
          run("tab.select", { id: parentPane.tab });
          run("pane.focus", { pane: rightPane.pane });
          await cx.sleep(80);
          run("terminal.keep", { terminal: item.address, place: "down" });
          await waitForPane(cx, item.address);
        } else {
          // Overflow into worker tabs: exact 2x2 grid (NW, NE, SW under NW, SE under NE), max 4 panes per tab.
          const list = this.overflowTabs[parentPane.tab] ??= [];
          let ov = list.at(-1);
          let ovPanes = ov ? panes().filter(p => p.tab === ov.tab) : [];
          if (!ov || ovPanes.length === 0 || ovPanes.length >= 4) {
            run("terminal.keep", { terminal: item.address, place: "tab" });
            const landed = await waitForPane(cx, item.address);
            if (landed) {
              ov = { tab: landed.tab, nw: landed.pane, ne: null };
              list.push(ov);
              run("tab.rename", { id: landed.tab, name: `Workers ${list.length + 1}` });
            }
            continue;
          }
          run("tab.select", { id: ov.tab });
          if (ovPanes.length === 1) {
            run("pane.focus", { pane: ov.nw });
            await cx.sleep(80);
            run("terminal.keep", { terminal: item.address, place: "right" });
            const landed = await waitForPane(cx, item.address);
            if (landed) ov.ne = landed.pane;
            continue;
          } else if (ovPanes.length === 2) {
            const target = ovPanes.find(p => p.pane === ov.nw) ?? ovPanes[0];
            run("pane.focus", { pane: target.pane });
            await cx.sleep(80);
            run("terminal.keep", { terminal: item.address, place: "down" });
            await waitForPane(cx, item.address);
          } else {
            const target = ovPanes.find(p => p.pane === ov.ne) ?? ovPanes.at(-1);
            run("pane.focus", { pane: target.pane });
            await cx.sleep(80);
            run("terminal.keep", { terminal: item.address, place: "down" });
            await waitForPane(cx, item.address);
          }
        }
      }
      if (orig?.space) {
        if (focused()?.space !== orig.space) { run("space.select", { id: orig.space }); await cx.sleep(100); }
        if (orig.tab) run("tab.select", { id: orig.tab });
        if (orig.pane) run("pane.focus", { pane: orig.pane });
      }
    } finally {
      this.dockRunning = false;
      cx.notify();
    }
  });
}

// The side panel is remembered per space: switching shows that space's choice
  // (closed if it never had one), and opening or closing it records it.
function syncPanel(space, panel, body, enabled) {
    if (!space || !panel) return;
    const now = panel.hidden ? null : body?.active ?? null;
    if (space.id !== this.space) {
      const first = this.space === undefined;
      this.space = space.id; this.pending = null;
      if (!(first && !(space.id in this.panels))) {
        const stored = this.panels[space.id] ?? null, want = enabled.includes(stored) ? stored : null;
        if (want !== now) {
          this.pending = { want, until: Date.now() + 1000 };
          if (want) { run("layout.select", { stack: "panel-body", child: want }); run("layout.show", { id: "panel" }); }
          else run("layout.hide", { id: "panel" });
          return;
        }
      }
    }
    // Until the restore lands (or something else won), the old state isn't a choice.
    if (this.pending) {
      if (this.pending.want !== now && Date.now() < this.pending.until) return;
      this.pending = null;
    }
    if (this.panels[space.id] === now) return;
    this.panels[space.id] = now;
    localStorage.setItem("panels", JSON.stringify(this.panels));
  }

export function renderTabs(cx) {
    if (!checking() && cx) scanAutoDock.call(this, cx);
    const t = theme();
    const space = spaces().find(p => p.active);
    const shown = space?.tabs ?? [];
    const active = shown.findIndex(tab => tab.active);
    const selected = shown[active]?.id;
    if (selected !== this.selected || active !== this.selectedIndex) {
      this.selected = selected;
      this.selectedIndex = active;
      if (active >= 0) this.scroll.scroll_to_item(active);
    }
    const stop = (_e, cx) => cx.stop_propagation();
    const button = (id, label, action) => div().id(id).size(26).flex_none().flex().items_center().justify_center().rounded(6).text_color(t.dim).hover(s => s.bg(t.hover).text_color(t.foreground))
      .on_mouse_down("left", stop).on_click(action).child(label);
    const item = (c, i) => {
      const program = panes().find(p => p.tab === c.id && p.program?.agent)?.program ?? panes().find(p => p.tab === c.id)?.program;
      const name = /^tb\d+$/.test(c.name) ? program?.name ?? "Terminal" : c.name;
      return h_flex().id(`tab-${c.id}`).h(29).px(10).gap(7).rounded(7).items_center().flex_none().text_size(12.8)
        // A rename or status dot on this or an earlier tab can push the active one out.
        .when(i <= active, el => el.on_size_change((_size, cx) => { this.scroll.scroll_to_item(active); cx.notify(); }))
        .border(1).border_color(c.active ? t.border : t.chrome).bg(c.active ? t.raised : t.chrome).text_color(c.active ? t.foreground : t.muted)
        .hover(s => s.bg(t.hover))
        .on_mouse_down("left", (e, cx) => { cx.stop_propagation(); this.pressed = i; if (e.click_count === 2) run("tab.rename", { id: c.id }); })
        .on_mouse_up("left", () => {
          const from = this.pressed; this.pressed = null;
          if (from !== null && from !== i) run("tab.move", { id: shown[from].id, index: space.tabs.findIndex(x => x.id === c.id) + 1 });
          else run("tab.select", { id: c.id });
        })
        .on_mouse_down("right", (_e, cx) => { cx.stop_propagation(); openOverlay({ mod: "menu", kind: "popup", width: 200, props: { tab: "tab", target: { id: c.id, space: space.id } } }); })
        .when(Boolean(program?.icon), el => el.child(program.tint ? svg(program.icon).size(14).text_color(t.muted) : image(program.icon).size(14)))
        .child(div().max_w(170).truncate().child(c.zoomed ? `${name} Z` : name))
        .when(c.status === "working", el => el.child(svg("mods/workspace-chrome/spinner.svg").size(12).flex_none().text_color(t.working).spin(900)))
        .when(c.status === "blocked" || c.status === "done", el => el.child(div().size(6).rounded(3).bg(t[c.status])))
        .when(c.active, el => el.child(div().id(`close-${c.id}`).text_color(t.dim).on_mouse_down("left", stop).on_click((_e, cx) => { cx.stop_propagation(); run("tab.close", { id: c.id }); }).child(svg("mods/pane/close.svg").size(12))));
    };
    const root = layout(), sidebar = find(root, "sidebar"), w = window();
    // Old saved rails and a dragged-narrow sidebar can be smaller than the window buttons.
    const lightsPadding = w?.platform === "macos" && w.titlebar === "none" && !w.fullscreen && root?.traffic_lights
      ? Math.max(10, (root.traffic_lights[0] + 64) / settings().zoom - (sidebar?.hidden ? 0 : sidebar?.size?.px ?? 0))
      : 10;
    const panel = find(root, "panel"), body = find(root, "panel-body");
    const deck = body?.children?.find(node => node.content?.mod === "session-deck" && node.content?.props?.role !== "tabs");
    const enabled = [...(shared("workspace.panels") ?? ["files", "changes"]), ...(deck ? [deck.id] : [])];
    syncPanel.call(this, space, panel, body, enabled);
    const panelButton = (id, label, icon) => {
      const on = panel && !panel.hidden && body?.active === id;
      return h_flex().id(`panel-${id}`).h(26).px(8).gap(5).flex_none().items_center().rounded(6)
        .text_size(12).bg(on ? t.selected : t.chrome).text_color(on ? t.foreground : t.muted)
        .hover(s => s.bg(t.hover)).on_mouse_down("left", stop)
        .on_click(() => {
          if (on) run("layout.hide", { id: "panel" });
          else { run("layout.select", { stack: "panel-body", child: id }); run("layout.show", { id: "panel" }); }
        }).child(svg(icon).size(14)).child(label);
    };
    return h_flex().size_full().min_w(0).px(10).pl(lightsPadding).gap(3).items_center().bg(t.chrome).border_b(1).border_color(t.border)
      .on_mouse_up("left", () => { this.pressed = null; })
      .on_scroll_wheel(e => { if (Math.abs(e.delta.y) >= 1) run(e.delta.y > 0 ? "tab.prev" : "tab.next"); })
      .child(h_flex().id("tab-scroll").flex_1().min_w(0).h_full().items_center().gap(3).overflow_x_scrollbar().when(!!this.scroll,e=>e.track_scroll(this.scroll))
        .on_size_change((_size, cx) => { if (active >= 0) { this.scroll.scroll_to_item(active); cx.notify(); } })
        .children(shown.map(item)))
      .child(button("tab-new", "+", () => openOverlay({ mod: "new-menu", kind: "popup", width: 250, height: 512 })))
      .when(enabled.includes("files"), el => el.child(panelButton("files", "Files", "mods/files/file.svg")))
      .when(enabled.includes("changes"), el => el.child(panelButton("changes", "Changes", "mods/changes/changes.svg")))
      .when(!!deck, el => el.child(panelButton(deck.id, "Sessions", "mods/workspace-chrome/clock.svg")))
      .when(w?.buttons, el => el.child(button("minimize", w.platform === "windows" ? svg("mods/tabs/win-min.svg").size(16) : "−", () => run("window.minimize")))
        .child(button("maximize", w.platform === "windows" ? svg(`mods/tabs/${w.maximized ? "win-restore" : "win-max"}.svg`).size(16) : "□", () => run("window.maximize")))
        .child(button("close-window", w.platform === "windows" ? svg("mods/tabs/win-close.svg").size(16) : svg("mods/pane/close.svg").size(13), () => run("window.close"))));
  }
