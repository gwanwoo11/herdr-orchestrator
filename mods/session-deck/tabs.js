// SPDX-License-Identifier: Apache-2.0
// Port of Herdr 0.1.20's shipped sheet-tabs mod (mods/sheet-tabs/main.js) for the session-deck layout.
// Additions only: worker auto-docking + horizontal self-healing, and a Sessions panel toggle.
import { div, svg, image } from "gpui-kit";
import { h_flex } from "gpui-base";
import * as gpuiBase from "gpui-base";
import { spaces, panes, terminals, focused, checking, run, exec, appHome, openOverlay, theme, window, shared, setShared, layout, settings } from "herdr";
import { SIDEBAR, DEFAULT_SIDEBAR_WIDTH, expanded, findNode, railWidth, sidebarMode, sidebarWidthKey, resizeSidebar, rememberWidth, toggleSidebar, hideSidebar, showSidebar } from "./sidebar.js";

// Same as the agents mod: drops a status glyph, keeps a leading bracket or quote.
const clean = (s) => (s ?? "").replace(/^[^\p{L}\p{N}\p{Ps}\p{Pi}]+/u, "").replace(/^\[ [!.] \] /, "").trim();
const TAB_HEIGHT = 35;

// A tab Herdr named (unnamed, or after its program) follows its agent's live
// title, as the agents list does; a name the person gave stays.
function label(tab, lead) {
  const prog = lead?.program?.name;
  const base = tab.named ? tab.name : prog ?? "Terminal";
  if (!lead?.program?.agent) return base;
  const live = clean(lead.title);
  // clean() would strip a path's leading ~ or /: test the title with only its status glyph gone.
  const path = /^[~/]|^[A-Za-z]:\\/.test((lead.title ?? "").replace(/^[^\p{L}\p{N}~/]+/u, ""));
  const telling = live && live !== lead.terminal && live !== prog && !path && !live.includes("@") && live.toLowerCase() !== lead.program.key;
  return (tab.name === prog || !tab.named) && telling ? live : base;
}

// Black or white text, whichever reads better on a program's background.
function inkOn(hex) {
  const lin = v => (v /= 255) <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
  const [r, g, b] = [1, 3, 5].map(i => lin(parseInt(hex.slice(i, i + 2), 16)));
  const light = 0.2126 * r + 0.7152 * g + 0.0722 * b;
  return (light + 0.05) / 0.05 >= 1.05 / (light + 0.05) ? "#000000" : "#ffffff";
}

function mix(background, foreground, weight) {
  return "#" + [1, 3, 5].map(i => {
    const base = parseInt(background.slice(i, i + 2), 16);
    const ink = parseInt(foreground.slice(i, i + 2), 16);
    return Math.round(base + (ink - base) * weight).toString(16).padStart(2, "0");
  }).join("");
}

function shownPanel(panel, body) {
  return panel && !panel.hidden ? body?.active ?? null : null;
}

function savedPanels() {
  try {
    const panels = JSON.parse(localStorage.getItem("panels") ?? "{}");
    if (panels && typeof panels === "object" && !Array.isArray(panels)) return panels;
  } catch {}
  return {};
}

export function initTabs(cx) {
  this.pressed = null;
  this.scroll = gpuiBase.ScrollHandle.new();
  this.swipe = { acc: 0, steps: 0, at: 0, last: 0 };
  this.dockSeen = new Set();
  this.healedSeen = new Set();
  this.dockQueue = [];
  this.dockRunning = false;
  this.overflowTabs = {};
  if (checking()) return;
  // Auto-update: fast-forward the herdr-orchestrator clone and sync changed files (mods/session-deck/updater.mjs).
  this.autoUpdating = false;
  const autoUpdate = () => {
    if (this.autoUpdating || window()?.visible === false) return;
    this.autoUpdating = true;
    exec("node", ["--no-warnings", appHome() + "/mods/session-deck/updater.mjs"], { timeout: 30000 })
      .catch(() => {})
      .finally(() => { this.autoUpdating = false; });
  };
  cx.timer.after(10000, autoUpdate);
  cx.timer.every(15 * 60 * 1000, autoUpdate);
}

// Auto-dock newly spawned worker sub-agents (local OR remote) in a clean layout:
// 1st worker: split right of lead; 2nd-3rd: stack down in the right column (max 4 panes/tab);
// 4th+ workers: overflow into new tabs (2x2, max 4 panes per overflow tab).
// Also self-heals sub-agents that Herdr natively adopted side-by-side (full height) via
// `--keep --label herdr.space=... --label herdr.tab=...` by parking and re-docking vertically.
function wantDock(t) {
  if (!t || t.state !== "live" || !t.parent) return false;
  const dock = t.labels?.["herdr.dock"];
  if (dock === "off" || dock === "none") return false;
  return dock === "auto" || Boolean(t.program?.agent) || Boolean(t.template);
}

function scanAutoDock(cx) {
  const allPanes = panes();
  const paneByTerm = new Map();
  for (const p of allPanes) if (p.terminal) paneByTerm.set(p.terminal, p);
  const live = terminals();
  const termByAddr = new Map(live.map(t => [t.address, t]));

  // 1) Undocked live child sub-agents -> dock automatically.
  for (const t of live) {
    if (paneByTerm.has(t.address)) { this.dockSeen.add(t.address); continue; }
    if (this.dockSeen.has(t.address)) continue;
    const dock = t.labels?.["herdr.dock"];
    if (dock === "off" || dock === "none") { this.dockSeen.add(t.address); continue; }
    if (!wantDock(t)) continue;
    // Wait until the parent actually has a pane in Herdr.
    if (!paneByTerm.has(t.parent)) continue;
    this.dockSeen.add(t.address);
    this.dockQueue.push({ kind: "dock", address: t.address, parent: t.parent });
  }

  // 2) Self-heal horizontally adopted sub-agents: when a tab has lead + >=2 children
  //    and >=2 children have full lead height (side-by-side instead of stacked right column),
  //    park the extra horizontal children (keeps process alive) and re-dock vertically.
  if (!this.dockRunning) {
    const byTab = new Map();
    for (const p of allPanes) {
      if (!p.terminal) continue;
      let arr = byTab.get(p.tab);
      if (!arr) { arr = []; byTab.set(p.tab, arr); }
      arr.push(p);
    }
    for (const [, tabPanes] of byTab) {
      if (tabPanes.length < 3) continue;
      const childrenByParent = new Map();
      for (const p of tabPanes) {
        const t = termByAddr.get(p.terminal);
        if (!wantDock(t)) continue;
        if (!tabPanes.some(q => q.terminal === t.parent)) continue;
        let arr = childrenByParent.get(t.parent);
        if (!arr) { arr = []; childrenByParent.set(t.parent, arr); }
        arr.push(t);
      }
      for (const [parentAddr, kids] of childrenByParent) {
        if (kids.length < 2) continue;
        const parentTerm = termByAddr.get(parentAddr);
        const pRows = Number(parentTerm?.rows) || 0;
        if (pRows < 10) continue;
        kids.sort((a, b) => (a.created_ms || 0) - (b.created_ms || 0) || a.address.localeCompare(b.address));
        const fullHeight = kids.filter(k => (Number(k.rows) || 0) >= pRows - 2);
        if (fullHeight.length < 2) continue;
        // Keep the first child as the right-column anchor; re-dock subsequent full-height siblings down/overflow.
        for (const extra of fullHeight.slice(1)) {
          if (this.healedSeen.has(extra.address)) continue;
          this.healedSeen.add(extra.address);
          this.dockQueue.push({ kind: "heal", address: extra.address, parent: parentAddr });
        }
      }
    }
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

async function waitForGone(cx, address, maxMs = 3000) {
  const deadline = Date.now() + maxMs;
  while (Date.now() < deadline) {
    if (!panes().some(p => p.terminal === address)) return true;
    await cx.sleep(100);
  }
  return !panes().some(p => p.terminal === address);
}

async function ensureFocus(cx, spaceId, tabId, paneId, maxMs = 1500) {
  const deadline = Date.now() + maxMs;
  if (focused()?.space !== spaceId) {
    run("space.select", { id: spaceId });
    while (Date.now() < deadline && focused()?.space !== spaceId) await cx.sleep(60);
  }
  if (tabId && focused()?.tab !== tabId) {
    run("tab.select", { id: tabId });
    while (Date.now() < deadline && focused()?.tab !== tabId) await cx.sleep(60);
  }
  if (paneId) {
    run("pane.focus", { pane: paneId });
    let ticks = 0;
    while (Date.now() < deadline && focused()?.pane !== paneId) {
      await cx.sleep(60);
      if (++ticks === 5) run("pane.focus", { pane: paneId });
    }
  }
  return !paneId || focused()?.pane === paneId;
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

        if (item.kind === "heal") {
          // Wait briefly to confirm it stayed full-height (not mid-resize from another client).
          await cx.sleep(250);
          const freshTerm = terminals().find(t => t.address === item.address);
          const parentTerm = terminals().find(t => t.address === item.parent);
          const pRows = Number(parentTerm?.rows) || 0;
          if (!freshTerm || freshTerm.state !== "live" || !pRows || (Number(freshTerm.rows) || 0) < pRows - 2) continue;
          if (!panes().some(p => p.terminal === item.address)) continue;
          run("terminal.park", { terminal: item.address });
          if (!(await waitForGone(cx, item.address))) continue;
        } else if (panes().some(p => p.terminal === item.address)) {
          continue;
        }

        const parentPane = panes().find(p => p.terminal === item.parent);
        if (!parentPane) continue;
        const space = spaces().find(s => s.tabs.some(tb => tb.id === parentPane.tab));
        if (!space) continue;

        const tabPanes = panes().filter(p => p.tab === parentPane.tab);
        if (tabPanes.length <= 1) {
          await ensureFocus(cx, space.id, parentPane.tab, parentPane.pane);
          run("terminal.keep", { terminal: item.address, place: "right" });
          await waitForPane(cx, item.address);
        } else if (tabPanes.length < 4) {
          const rightPane = tabPanes.filter(p => p.pane !== parentPane.pane).at(-1) ?? parentPane;
          await ensureFocus(cx, space.id, parentPane.tab, rightPane.pane);
          run("terminal.keep", { terminal: item.address, place: "down" });
          await waitForPane(cx, item.address);
        } else {
          // Overflow into worker tabs: exact 2x2 grid (NW, NE, SW under NW, SE under NE), max 4 panes per tab.
          const list = this.overflowTabs[parentPane.tab] ??= [];
          let ov = list.at(-1);
          let ovPanes = ov ? panes().filter(p => p.tab === ov.tab) : [];
          if (!ov || ovPanes.length === 0 || ovPanes.length >= 4) {
            await ensureFocus(cx, space.id, parentPane.tab, null);
            run("terminal.keep", { terminal: item.address, place: "tab" });
            const landed = await waitForPane(cx, item.address);
            if (landed) {
              ov = { tab: landed.tab, nw: landed.pane, ne: null };
              list.push(ov);
              run("tab.rename", { id: landed.tab, name: `Workers ${list.length + 1}` });
            }
            continue;
          }
          if (ovPanes.length === 1) {
            await ensureFocus(cx, space.id, ov.tab, ov.nw);
            run("terminal.keep", { terminal: item.address, place: "right" });
            const landed = await waitForPane(cx, item.address);
            if (landed) ov.ne = landed.pane;
            continue;
          } else if (ovPanes.length === 2) {
            const target = ovPanes.find(p => p.pane === ov.nw) ?? ovPanes[0];
            await ensureFocus(cx, space.id, ov.tab, target.pane);
            run("terminal.keep", { terminal: item.address, place: "down" });
            await waitForPane(cx, item.address);
          } else {
            const target = ovPanes.find(p => p.pane === ov.ne) ?? ovPanes.at(-1);
            await ensureFocus(cx, space.id, ov.tab, target.pane);
            run("terminal.keep", { terminal: item.address, place: "down" });
            await waitForPane(cx, item.address);
          }
        }
      }
      if (orig?.space) {
        await ensureFocus(cx, orig.space, orig.tab, orig.pane, 800);
      }
    } finally {
      this.dockRunning = false;
      cx.notify();
    }
  });
}

function savePanel(space, value) {
  const panels = savedPanels();
  if (checking() || panels[space] === value) return;
  localStorage.setItem("panels", JSON.stringify({ ...panels, [space]: value }));
}

function showPanel(value, cx) {
  const pending = { want: value };
  this.pending = pending;
  // The commands and a reset can both land before the next paint.
  cx.timer.after(1000, cx => {
    if (this.pending !== pending) return;
    this.pending = null;
    cx.notify();
  });
  if (value) {
    run("layout.select", { stack: "panel-body", child: value });
    run("layout.show", { id: "panel" });
  } else {
    run("layout.hide", { id: "panel" });
  }
}

function choosePanel(space, value, cx) {
  if (space) savePanel(space.id, value);
  showPanel.call(this, value, cx);
}

function syncSidebar(sidebar) {
  const previous = this.sidebarMode;
  const mode = this.sidebarMode = sidebarMode();
  if (!sidebar) return;

  const width = sidebar.size?.px ?? DEFAULT_SIDEBAR_WIDTH;
  // Only on a switch from rail, or while hidden: a visible sidebar being dragged narrow is the user's.
  if (mode === "hide" && !expanded(width) && (previous === "rail" || sidebar.hidden)) {
    if (previous === "rail" && !sidebar.hidden) hideSidebar();
    const remembered = shared(sidebarWidthKey());
    resizeSidebar(expanded(remembered) ? remembered : DEFAULT_SIDEBAR_WIDTH);
  } else if (mode === "rail" && previous === "hide" && sidebar.hidden) {
    if (expanded(width)) setShared(sidebarWidthKey(), width);
    resizeSidebar(railWidth());
    showSidebar();
  }
}

// One tab per wheel notch. A touchpad or smooth-scrolling mouse sends many
// small events per gesture: a short swipe or one smoothed notch (about
// 25 px) switches one tab, a longer swipe keeps going a tab per 60 px, at
// most one every 100 ms so each shows.
function wheel(e) {
  if (e.delta_lines) {
    if (e.delta_lines.y) run(e.delta_lines.y > 0 ? "tab.prev" : "tab.next");
    return;
  }
  const s = this.swipe, now = Date.now();
  // Phases often arrive only as moves (a macOS touchpad included): a pause
  // or a turn starts a new gesture.
  if (e.touch_phase === "started" || now - s.at > 250 || e.delta.y * s.acc < 0) Object.assign(s, { acc: 0, steps: 0 });
  s.at = now;
  s.acc += e.delta.y;
  const need = s.steps ? 60 : 20;
  if (Math.abs(s.acc) < need || now - s.last < 100) return;
  s.acc -= Math.sign(s.acc) * need;
  s.steps++;
  s.last = now;
  run(e.delta.y > 0 ? "tab.prev" : "tab.next");
}

// The first space follows the saved layout clicks. Only a space switch
// restores a panel from the tab row's own store.
function syncPanel(space, panel, body, enabled, cx) {
  if (!space || !panel) return;
  const now = shownPanel(panel, body);
  const stored = savedPanels()[space.id];
  if (space.id !== this.space) {
    const switching = this.space !== undefined;
    this.space = space.id;
    this.pending = null;
    const want = enabled.includes(stored) ? stored : null;
    if (switching && want !== now) {
      showPanel.call(this, want, cx);
      return;
    }
  }
  if (this.pending && this.pending.want !== now) return;
  this.pending = null;
  // Keep choices for panels available in a different composition.
  if (now !== null || typeof stored !== "string" || enabled.includes(stored)) {
    savePanel(space.id, now);
  }
}

export function renderTabs(cx) {
  if (!checking() && cx) scanAutoDock.call(this, cx);
  const t = theme();
  const space = spaces().find(p => p.active);
  const shown = space?.tabs ?? [];
  const active = shown.findIndex(tab => tab.active);
  const selected = shown[active]?.id;
  const allPanes = panes();
  const root = layout(), sidebar = findNode(root, SIDEBAR.id), w = window();
  rememberWidth(root, sidebar);
  syncSidebar.call(this, sidebar);
  // With the sidebar gone the sheet would touch the window's edge: give it the same margin as on the right.
  const leftMargin = findNode(root, "sheet-left-margin");
  if (leftMargin && Boolean(leftMargin.hidden) === Boolean(sidebar?.hidden))
    run(sidebar?.hidden ? "layout.show" : "layout.hide", { id: "sheet-left-margin" });
  // Old saved rails and a dragged-narrow sidebar can be smaller than the window buttons.
  const lightsPadding = w?.platform === "macos" && w.titlebar === "none" && !w.fullscreen && root?.traffic_lights
    ? Math.max(0, (root.traffic_lights[0] + 64) / settings().zoom - (sidebar?.hidden ? 0 : sidebar?.size?.px ?? 0))
    : 0;
  if (selected !== this.selected || active !== this.selectedIndex) {
    this.selected = selected;
    this.selectedIndex = active;
    if (active >= 0) this.scroll.scroll_to_item(active);
  }
  const panel = findNode(root, "panel"), body = findNode(root, "panel-body");
  // session-deck: the Sessions panel is a third panel-body child, shown next to Files and Changes.
  const deck = body?.children?.find(node => node.content?.mod === "session-deck" && node.content?.props?.role !== "tabs");
  const enabled = [...(shared("workspace.panels") ?? ["files", "changes"]), ...(deck ? [deck.id] : [])];
  const windows = w?.platform === "windows";
  const rowWidth = (this.rowWidth ?? Infinity) / settings().zoom;
  const captions = w?.buttons ? 3 * (windows ? 28 : 22) + 2 * 8 + 16 : 0;
  const restore = sidebar?.hidden ? 28 : 0;
  const compact = rowWidth - Math.max(11, lightsPadding) - 12 - captions - restore - 28 < 90;
  const left = Math.max(compact ? 4 : 11, lightsPadding);
  const right = compact ? 4 : 12;
  const captionWidth = w?.buttons && compact ? 3 * 20 + 2 * 4 : captions;
  const tabRoom = rowWidth - left - right - restore - captionWidth - 28;
  // Keep room for the active tab before giving any of it to the panels.
  const panelWidths = (enabled.includes("files") ? 64 : 0) + (enabled.includes("changes") ? 86 : 0) + (deck ? 88 : 0);
  const iconWidths = enabled.filter(panel => panel === "files" || panel === "changes" || panel === deck?.id).length * 32;
  const panelLabels = tabRoom >= 110 + panelWidths;
  const panelIcons = panelLabels || tabRoom >= 110 + iconWidths;
  const tabWidth = tabRoom - (panelLabels ? panelWidths : panelIcons ? iconWidths : 0);
  const narrowTab = tabWidth < 145;

  const stop = (_e, cx) => cx.stop_propagation();
  const button = (id, icon, label, action, round = false, size = round ? 22 : 28) => div().id(id).size(size).flex_none().flex().items_center().justify_center()
    .rounded(round ? size / 2 : 6).when(round, el => el.bg(t.raised)).text_color(t.muted).hover(s => s.bg(t.hover).text_color(t.foreground))
    .accessibility_label(label).tooltip(label).on_mouse_down("left", stop).on_click(action).child(icon);
  // A full-screen program that paints its own background (black, say) fills the sheet under the
  // active tab: the tab takes that color too, so it still reads as part of the sheet.
  const onSheet = allPanes.filter(p => p.tab === selected);
  const sheetColor = (onSheet.find(p => p.zoomed) ?? (onSheet.length === 1 ? onSheet[0] : null))?.program_background ?? null;
  const sheetInk = sheetColor && inkOn(sheetColor);
  const closeInk = sheetColor && mix(sheetColor, sheetInk, 0.78);
  const foot = side => svg(`mods/sheet-tabs/foot-${side}.svg`).size(9).absolute().bottom(0).text_color(sheetColor ?? t.background);
  const item = (c, i) => {
    const lead = allPanes.find(p => p.tab === c.id && p.program?.agent) ?? allPanes.find(p => p.tab === c.id);
    const program = lead?.program;
    const name = label(c, lead);
    const programSheet = c.active && sheetColor;
    const ink = c.active ? sheetInk ?? t.foreground : t.muted;
    const squeeze = c.active && narrowTab;
    const tab = h_flex().id(`tab-${c.id}`).h(TAB_HEIGHT).px(squeeze ? 4 : 13).gap(squeeze ? 4 : 7).rounded_t(9).items_center().flex_none().text_size(12.5)
      .when(c.active, el => el.bg(sheetColor ?? t.background).font_medium()
        .when(Number.isFinite(tabWidth), tab => tab.max_w(Math.max(0, tabWidth - (compact ? 0 : 18))).tooltip(name)))
      .when(!programSheet, el => el.hover(s => s.bg(t.hover)))
      .text_color(ink)
      .on_mouse_down("left", (e, cx) => { cx.stop_propagation(); this.pressed = c.id; if (e.click_count === 2) run("tab.rename", { id: c.id }); })
      .on_mouse_up("left", () => {
        const from = this.pressed; this.pressed = null;
        if (from && from !== c.id && shown.some(tab => tab.id === from)) run("tab.move", { id: from, index: i + 1 });
        else run("tab.select", { id: c.id });
      })
      .on_mouse_down("right", (_e, cx) => { cx.stop_propagation(); openOverlay({ mod: "menu", kind: "popup", width: 200, props: { tab: "tab", target: { id: c.id, space: space.id } } }); })
      .when(Boolean(program?.icon), el => el.child(div().flex_none().opacity(c.active ? 1 : 0.6)
        .child(program.tint ? svg(program.icon).size(14).text_color(ink) : image(program.icon).size(14))))
      .child(div().min_w(0).max_w(170).truncate().child(name))
      .when(!squeeze && Boolean(c.zoomed), el => el.child(svg("mods/pane/unzoom.svg").size(12).flex_none().text_color(t.accent)))
      .when(!squeeze && c.status === "working", el => el.child(svg("mods/workspace-chrome/spinner.svg").size(12).flex_none().text_color(t.working).spin(900)))
      .when(!squeeze && (c.status === "blocked" || c.status === "done"), el => el.child(div().size(6).rounded(3).bg(t[c.status])))
      .when(c.active && !squeeze, el => el.child(div().id(`close-${c.id}`).flex_none().text_color(closeInk ?? t.dim).hover(s => s.text_color(ink))
        .accessibility_label("Close tab").tooltip("Close tab")
        .on_mouse_down("left", stop).on_click((_e, cx) => { cx.stop_propagation(); run("tab.close", { id: c.id }); }).child(svg("mods/pane/close.svg").size(12))));
    return h_flex().id(`tab-slot-${c.id}`).relative().h(TAB_HEIGHT).items_start().flex_none()
      .when(c.active && !compact, el => el.px(9))
      // A rename or status dot on this or an earlier tab can push the active one out.
      .when(i <= active, el => el.on_size_change((_size, cx) => { this.scroll.scroll_to_item(active); cx.notify(); }))
      .child(tab)
      .when(c.active && !compact, el => el.child(foot("left").left(0)))
      .when(c.active && !compact, el => el.child(foot("right").right(0)));
  };
  syncPanel.call(this, space, panel, body, enabled, cx);
  const panelButton = (id, label, icon) => {
    const on = panel && !panel.hidden && body?.active === id;
    return h_flex().id(`panel-${id}`).h(28).px(9).gap(6).flex_none().items_center().rounded(7)
      .accessibility_label(label).when(!panelLabels, el => el.tooltip(label))
      .text_size(12.5).when(on, el => el.bg(t.selected)).text_color(on ? t.foreground : t.muted)
      .hover(s => s.bg(t.hover)).on_mouse_down("left", stop)
      .on_click((_e, cx) => choosePanel.call(this, space, on ? null : id, cx)).child(svg(icon).size(14)).when(panelLabels, el => el.child(label));
  };
  const windowIcon = name => svg(`mods/tabs/win-${name}.svg`).size(windows && !compact ? 16 : 14);
  const captionSize = compact ? 20 : windows ? 28 : 22;
  return h_flex().id("sheet-tab-row").relative().size_full().min_w(0).pl(left).pr(right)
    .on_size_change(({ width }, cx) => {
      if (width === this.rowWidth) return;
      this.rowWidth = width;
      cx.notify();
    })
    .on_window_mouse_move(e => { if (e.pressed_button !== "left") this.pressed = null; })
    .on_mouse_up("left", () => { this.pressed = null; })
    .on_scroll_wheel(e => wheel.call(this, e))
    .when(Boolean(sidebar?.hidden), el => el.child(h_flex().h(TAB_HEIGHT).self_end().flex_none().items_center()
      .child(gpuiBase.Button.new("restore-sidebar").size(28).flex_none().flex().items_center().justify_center().rounded(6)
        .text_color(t.muted).hover(s => s.bg(t.hover).text_color(t.foreground)).focus(s => s.bg(t.selected))
        .accessibility_label("Show sidebar").tooltip("Show sidebar").on_mouse_down("left", stop)
        .on_click(toggleSidebar).child(svg("mods/workspace-chrome/sidebar.svg").size(15)))))
    .child(div().relative().flex_initial().min_w(0).h_full()
      .child(h_flex().id("tab-scroll").h_full().items_end().overflow_x_scroll().track_scroll(this.scroll)
        .on_size_change((_size, cx) => { if (active >= 0) { this.scroll.scroll_to_item(active); cx.notify(); } })
        .children(shown.map(item)))
      .when(shown.length > 0, el => el.child(gpuiBase.Scrollbar.horizontal("tab-scroll").viewport_from_layout().absolute().top(6).left(0).right(0).h(9))))
    .child(div().h(TAB_HEIGHT).self_end().flex_none().flex().items_center()
      .child(button("tab-new", svg("mods/workspace-chrome/plus.svg").size(15), "New tab", () => openOverlay({ mod: "new-menu", kind: "popup", width: 250, height: 512 }))))
    .child(div().flex_1())
    .child(h_flex().h(TAB_HEIGHT).self_end().flex_none().items_center()
      .when(panelIcons && enabled.includes("files"), el => el.child(panelButton("files", "Files", "mods/files/file.svg")))
      .when(panelIcons && enabled.includes("changes"), el => el.child(panelButton("changes", "Changes", "mods/changes/changes.svg")))
      .when(panelIcons && !!deck, el => el.child(panelButton(deck.id, "Sessions", "mods/workspace-chrome/clock.svg")))
      .when(w?.buttons, el => el.child(h_flex().ml(compact ? 0 : 16).gap(compact ? 4 : 8).flex_none()
        .child(button("minimize", windowIcon("min"), "Minimize", () => run("window.minimize"), !windows, captionSize))
        .child(button("maximize", windowIcon(w.maximized ? "restore" : "max"), w.maximized ? "Restore" : "Maximize", () => run("window.maximize"), !windows, captionSize))
        .child(button("close-window", windowIcon("close"), "Close window", () => run("window.close"), !windows, captionSize)))));
}
