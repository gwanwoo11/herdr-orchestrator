import { div, svg, image } from "gpui-kit";
import { h_flex, v_flex, Input } from "gpui-base";
import { closeOverlay } from "herdr";

const PROVIDERS = [
  ["agy", "Antigravity", "icons/antigravity.svg", true, true],
  ["claude", "Claude", "icons/claude.svg", true, true],
  ["codex", "Codex", "icons/codex.svg", false, true],
  ["pi", "pi", "icons/pi.svg", true, false],
  ["opencode", "OpenCode", "icons/opencode.svg", true, false],
];
const providerInfo = p => PROVIDERS.find(x => x[0] === p) ?? [p, p, null, true, false];
const providerIcon = (path, tint, size, color) => (tint ? svg(path).size(size).flex_none().text_color(color) : image(path).size(size).flex_none());
const icon = name => "mods/workspace-chrome/" + name + ".svg";
const clean = (v, n = 300) => String(v ?? "").replace(/[\u0000-\u0008\u000b-\u001f\u007f\u200b-\u200f\u202a-\u202e\u2066-\u2069]/g, "").slice(0, n);

/** Sums several machines' `usage` blocks (numbers add; models by provider+model, days by date). */
export function mergeUsage(list) {
  const add = (a, b) => { for (const k in b) if (typeof b[k] === "number") a[k] = (a[k] || 0) + b[k]; return a; };
  const out = { totals: {}, byProvider: {}, byModel: [], byDay: [] }, models = new Map(), days = new Map();
  for (const u of list) {
    add(out.totals, u.totals || {});
    for (const [p, v] of Object.entries(u.byProvider || {})) out.byProvider[p] = add(out.byProvider[p] || {}, v);
    for (const m of u.byModel || []) { const k = m.provider + "\0" + m.model; models.set(k, add(models.get(k) || { provider: m.provider, model: m.model }, m)); }
    for (const d of u.byDay || []) days.set(d.day, add(days.get(d.day) || { day: d.day }, d));
  }
  out.byModel = [...models.values()];
  out.byDay = [...days.values()].sort((a, b) => (a.day < b.day ? -1 : 1));
  return out;
}

export function fmtTokens(n) {
  n = Number(n) || 0;
  if (n >= 1e9) return (n / 1e9).toFixed(2) + "B";
  if (n >= 1e6) return (n / 1e6).toFixed(n >= 1e8 ? 0 : 1) + "M";
  if (n >= 1e3) return (n / 1e3).toFixed(n >= 1e5 ? 0 : 1) + "K";
  return String(Math.round(n));
}
const fmtCost = n => "$" + (Number(n) || 0).toFixed((Number(n) || 0) >= 100 ? 0 : 2);
function ago(iso) {
  const t = new Date(iso).getTime();
  if (!Number.isFinite(t)) return "";
  const m = Math.floor((Date.now() - t) / 60000);
  if (m < 1) return "now";
  if (m < 60) return m + "m";
  if (m < 1440) return Math.floor(m / 60) + "h";
  if (m < 10080) return Math.floor(m / 1440) + "d";
  return new Date(t).toISOString().slice(5, 10);
}
function fmtReset(resetsAt, resetText) {
  if (resetsAt) {
    const ms = new Date(resetsAt).getTime() - Date.now();
    if (!Number.isFinite(ms)) return "";
    if (ms <= 0) return "reset";
    const mins = Math.round(ms / 60000);
    if (mins < 60) return `resets in ${mins}m`;
    const hrs = Math.floor(mins / 60);
    if (hrs < 24) return `resets in ${hrs}h ${mins % 60}m`;
    const days = Math.floor(hrs / 24);
    return `resets in ${days}d ${hrs % 24}h`;
  }
  return resetText ? `resets ${resetText.replace(/\s*\([^)]+\)\s*$/, "")}` : "";
}
const pct = (a, b) => (b > 0 ? Math.max(0, Math.min(100, (a / b) * 100)) : 0);

export function renderDeck(v, cx, t) {
  const color = { agy: t.ansi4, claude: t.ansi3, codex: t.ansi2, pi: t.ansi5, opencode: t.ansi6 };
  const wide = v.width >= 700;
  const text = (value, c = t.foreground, size = 12) => div().min_w(0).text_size(size).text_color(c).child(clean(value, 4000));
  const stop = (_e, cx) => cx.stop_propagation();

  // Herdr-native monochrome pill (matches Changes/Files/Tabs styling)
  const pill = (id, label, on, action, opts = {}) => h_flex().id(id).h(opts.h ?? 26).px(8).gap(5).flex_none().items_center().rounded(6)
    .text_size(12).bg(on ? t.selected : t.background).text_color(on ? t.foreground : t.muted)
    .when(on, e => e.font_medium())
    .hover(s => s.bg(on ? t.selected : t.hover).text_color(t.foreground)).cursor_pointer().on_mouse_down("left", stop)
    .on_click((_e, cx) => action(cx))
    .when(!!opts.svgPath, e => e.child(providerIcon(opts.svgPath, opts.tint !== false, 13, on ? t.foreground : t.muted)))
    .when(!!opts.icon, e => e.child(svg(icon(opts.icon)).size(13).text_color(on ? t.foreground : t.muted)))
    .child(label);

  const iconButton = (id, name, action, spin = false) => div().id(id).size(26).flex_none().flex().items_center().justify_center().rounded(6)
    .text_color(t.dim).hover(s => s.bg(t.hover).text_color(t.foreground)).cursor_pointer().on_mouse_down("left", stop)
    .on_click((_e, cx) => action(cx)).child(spin ? svg(icon("spinner")).size(13).text_color(t.muted).spin(900) : svg(icon(name)).size(13));

  const action = (id, label, enabled, run, primary = false) => h_flex().id(id).h(30).px(12).gap(6).flex_none().items_center().justify_center().rounded(8)
    .text_size(12).font_medium()
    .bg(!enabled ? t.raised : primary ? t.solid : t.background).text_color(!enabled ? t.dim : primary ? t.solid_foreground : t.foreground)
    .when(!primary, e => e.border_1().border_color(t.border))
    .when(enabled, e => e.cursor_pointer().hover(s => s.bg(primary ? t.accent : t.hover)).on_click((_e, cx) => run(cx)))
    .child(label);

  const countBadge = (label) => div().px(5).py(1).rounded(4).border_1().border_color(t.border).text_size(10).text_color(t.muted).flex_none().child(clean(label, 40));
  const tag = (label) => div().px(5).py(1).rounded(4).bg(t.raised).text_size(10).text_color(t.muted).flex_none().child(clean(label, 40));
  const empty = (title, body) => v_flex().flex_1().items_center().justify_center().gap(6).p(24)
    .child(text(title, t.foreground, 13).font_medium()).child(text(body, t.dim, 12));

  const machine = v.machine(), mkey = machine ?? "", scan = v.scans[mkey];
  const loading = v.busy();
  const needle = (v.query || "").trim().toLowerCase();
  const sessions = (scan?.sessions ?? []).filter(s =>
    (v.provider === "all" || s.provider === v.provider) &&
    (!needle || [s.title, s.snippet, s.cwd, s.project, s.id, s.model].some(x => (x || "").toLowerCase().includes(needle)))
  );

  // Match Herdr's native Changes/Files panel: a card (rounded 10, 1px border) unless embedded bare in the sheet layout.
  const bare = v.bare && !v.overlay;
  const root = v_flex().id("session-deck").track_focus(v.handle).on_key_down((e, cx) => v.key(e, cx))
    .on_size_change((size, cx) => { if (Math.abs(v.width - size.width) > 1) { v.width = size.width; cx.notify(); } })
    .size_full().min_w(0).min_h(0).overflow_hidden().bg(t.background).text_color(t.foreground).text_size(13)
    .when(!v.overlay && !bare, e => e.rounded(10).border_1().border_color(t.border));

  // Header: matches the Changes panel header (h 42 + rule as a card, h 32 at 12.5 when bare)
  root.child(h_flex().h(bare ? 32 : 42).flex_none().px(14).gap(8).items_center()
    .when(bare, e => e.text_size(12.5)).when(!bare, e => e.border_b_1().border_color(t.border))
    .child((bare ? div().font_medium() : div().font_semibold()).child(v.mode === "usage" ? "Usage" : "Sessions"))
    .when(v.mode === "sessions", e => e.child(countBadge(`${sessions.length}`)))
    .child(div().flex_1())
    .child(h_flex().gap(2)
      .child(pill("mode-sessions", "Sessions", v.mode === "sessions", cx => v.set(cx, { mode: "sessions" }), { h: 24 }))
      .child(pill("mode-usage", "Usage", v.mode === "usage", cx => v.set(cx, { mode: "usage" }), { h: 24 })))
    .child(iconButton("refresh", "spinner", cx => v.reload(cx, true), loading))
    .when(!!v.overlay, e => e.child(iconButton("close", "x", () => closeOverlay(v.overlay)))));

  // Machine selector bar (subtle, monochrome, matching Herdr tabs)
  const auto = v.target === "auto";
  root.child(h_flex().px(10).py(6).gap(4).flex_none().flex_wrap().items_center().border_b_1().border_color(t.border).bg(t.chrome)
    .child(pill("m-auto", auto ? "Auto · " + (machine ?? "This computer") : "Auto", auto, cx => v.set(cx, { target: "auto" }), { h: 24, icon: "monitor" }))
    .child(pill("m-local", "This computer", v.target === "", cx => v.set(cx, { target: "" }), { h: 24 }))
    .children(v.remotes.map((m, i) => pill("m-r" + i, m, v.target === m, cx => v.set(cx, { target: m }), { h: 24, icon: "server" }))));

  const errs = Object.entries(v.errors).filter(([k, e]) => e && (v.mode === "usage" && v.scope === "all" ? true : k === mkey));
  for (const [k, e] of errs) root.child(h_flex().px(14).py(7).gap(8).items_center().bg(t.surface).border_b_1().border_color(t.border)
    .child(div().size(6).rounded(3).bg(t.ansi1)).child(text((k || "Local") + ": " + e, t.ansi1, 11.5).flex_1()));
  if (scan?.warnings?.length) root.child(text(scan.warnings.slice(0, 3).join(" · "), t.dim, 11).px(14).py(5).border_b_1().border_color(t.border));

  if (v.mode === "usage") return root.child(usageView());
  return root.child(sessionsView());

  function sessionsView() {
    const list = v_flex().min_h(0).min_w(0).flex_1()
      .child(v_flex().flex_none().px(10).pt(10).pb(8).gap(6)
        .child(h_flex().id("search").h(32).px(10).gap(8).items_center().rounded(8).bg(t.background).border_1().border_color(t.border)
          .on_click(() => v.search.focus())
          .child(svg(icon("search")).size(13).text_color(t.dim))
          .child(Input.new(v.search).flex_1().min_w(0).text_size(12).text_color(t.foreground)))
        .child(h_flex().gap(2).flex_wrap()
          .child(pill("p-all", "All", v.provider === "all", cx => v.set(cx, { provider: "all" }), { h: 24 }))
          .children(PROVIDERS.map(([p, n, svgPath, tint]) => pill("p-" + p, n, v.provider === p, cx => v.set(cx, { provider: p }), { h: 24, svgPath, tint })))));

    const body = v_flex().id("session-list").flex_1().min_h(0).overflow_y_scrollbar().px(6).pb(6).gap(2);
    if (!scan && loading) body.child(h_flex().p(20).gap(8).justify_center().child(svg(icon("spinner")).size(13).text_color(t.muted).spin(900))
      .child(text("Scanning " + (machine ?? "this computer") + "…", t.dim)));
    else if (!sessions.length) body.child(empty("No conversations", v.query ? "Nothing matches this search." : "No sessions found on " + (machine ?? "this computer") + "."));

    sessions.forEach((s, i) => {
      const on = v.selected?.id === s.id && v.selected?.provider === s.provider;
      const [, pName, pIcon, pTint] = providerInfo(s.provider);
      const snip = s.snippet && s.snippet !== s.title ? s.snippet : "";
      body.child(v_flex().id("s-" + i).flex_none().px(9).py(7).gap(3).rounded(7).bg(on ? t.selected : t.background).cursor_pointer()
        .hover(e => e.bg(on ? t.selected : t.hover)).on_click((_e, cx) => v.choose(s, cx))
        .child(h_flex().gap(7).items_center()
          .when(!!pIcon, e => e.child(providerIcon(pIcon, pTint, 13, on ? t.foreground : t.muted)))
          .child(text(s.title || s.id, t.foreground, 12.5).font_medium().truncate().flex_1())
          .child(text(ago(s.updatedAt), t.dim, 11).flex_none()))
        .when(!!snip, e => e.child(div().pl(20).min_w(0).child(text(snip, t.muted, 11).truncate())))
        .child(h_flex().pl(20).gap(5).items_center().min_w(0)
          .child(text(pName, t.dim, 10.5).flex_none())
          .child(text("·", t.dim, 10)).child(text(s.project || "—", t.dim, 10.5).truncate())
          .child(div().flex_1())
          .when(!!s.model, e => e.child(tag(s.model)))
          .when(!!s.tokens?.total, e => e.child(text(fmtTokens(s.tokens.total), t.dim, 10.5).flex_none()))));
    });

    list.child(body).child(h_flex().h(26).flex_none().px(12).items_center().border_t_1().border_color(t.border).bg(t.chrome)
      .child(text(`${sessions.length} sessions` + (scan ? ` · ${scan.hostname ?? ""} · ${scan.scanMs ?? "?"}ms` : ""), t.dim, 10.5)));

    if (wide) return h_flex().flex_1().min_h(0)
      .child(v_flex().w(340).flex_none().h_full().border_r_1().border_color(t.border).child(list))
      .child(detail());
    return v.selected ? detail() : list;
  }

  function detail() {
    const s = v.selected;
    if (!s) return empty("Select a conversation", "Preview messages and continue, split, or fork in one click.");
    const [, pName, pIcon, pTint] = providerInfo(s.provider);
    const pane = v_flex().flex_1().h_full().min_w(0).min_h(0).overflow_hidden().bg(t.background);
    const head = v_flex().flex_none().px(14).pt(12).pb(10).gap(8).border_b_1().border_color(t.border)
      .child(h_flex().gap(8).items_center()
        .when(!wide, e => e.child(iconButton("back", "chevron-left", cx => { v.selected = null; cx.notify(); })))
        .when(!!pIcon, e => e.child(providerIcon(pIcon, pTint, 15, t.muted)))
        .child(text(s.title || s.id, t.foreground, 13.5).font_semibold().flex_1()))
      .child(h_flex().gap(5).flex_wrap().items_center()
        .child(tag(pName)).when(!!s.model, e => e.child(tag(s.model)))
        .child(tag(v.selectedMachine ?? "This computer"))
        .child(tag(fmtTokens(s.tokens?.total) + " tok")).child(tag(fmtCost(s.costUsd) + " est.")))
      .child(text(s.cwd || "(no folder)", t.muted, 11).truncate())
      .child(h_flex().gap(6).flex_wrap().pt(2)
        .child(action("continue", "Continue", s.canResume !== false, cx => v.launch("continue", cx), true))
        .child(action("split", "Split", s.canResume !== false && v.canSplit(), cx => v.launch("split", cx)))
        .child(action("fork", "Fork", !!s.canFork, cx => v.launch("fork", cx)))
        .child(action("copy", "Copy ID", true, cx => { cx.write_to_clipboard(s.id); cx.notify(); })));

    const msgs = v_flex().id("preview").size_full().overflow_y_scrollbar().p(12).gap(8);
    if (v.previewLoading) msgs.child(h_flex().gap(8).child(svg(icon("spinner")).size(13).text_color(t.muted).spin(900)).child(text("Loading conversation…", t.dim)));
    else if (v.previewError) msgs.child(text(v.previewError, t.ansi1, 11.5));
    else if (!v.preview?.messages?.length) msgs.child(text("No messages to preview.", t.dim));
    (v.preview?.messages ?? []).forEach((m, i) => {
      const user = m.role === "user";
      msgs.child(h_flex().id("msg-" + i).flex_none().when(user, e => e.justify_end())
        .child(v_flex().max_w("88%").min_w(0).px(11).py(8).gap(4).rounded(8)
          .bg(user ? t.raised : t.chrome).border_1().border_color(t.border)
          .child(h_flex().gap(6).child(text(user ? "You" : pName, user ? t.foreground : t.muted, 10.5).font_medium())
            .when(!!m.ts, e => e.child(text(ago(m.ts), t.dim, 10))))
          .child(text(m.text, t.foreground, 12).line_height("18px"))));
    });
    if (v.preview?.truncated) msgs.child(text("Showing the latest messages only.", t.dim, 10.5));
    return pane.child(head).child(div().flex_1().min_h(0).relative().child(div().absolute().inset_0().child(msgs)));
  }

  function usageView() {
    const all = v.scope === "all";
    const sources = all ? [null, ...v.remotes].map(m => v.scans[m ?? ""]?.usage).filter(Boolean) : [scan?.usage].filter(Boolean);
    const u = all ? mergeUsage(sources) : sources[0];
    const body = v_flex().id("usage").size_full().overflow_y_scrollbar().p(12).gap(10);
    const wrap = el => div().flex_1().min_h(0).relative().child(div().absolute().inset_0().child(el));
    const bar = h_flex().gap(6).flex_wrap().items_center().flex_none()
      .child(h_flex().p(2).gap(2).rounded(7).bg(t.chrome).border_1().border_color(t.border)
        .children([["7", "7d"], ["30", "30d"], ["all", "All"]].map(([d, l]) => pill("d-" + d, l, v.days === d, cx => v.set(cx, { days: d }), { h: 24 }))))
      .child(div().flex_1())
      .child(h_flex().p(2).gap(2).rounded(7).bg(t.chrome).border_1().border_color(t.border)
        .child(pill("sc-cur", "Current", !all, cx => v.set(cx, { scope: "current" }), { h: 24 }))
        .child(pill("sc-all", "All Machines", all, cx => v.set(cx, { scope: "all" }), { h: 24, icon: "server" })));
    body.child(bar);
    if (!u) return wrap(body.child(loading ? h_flex().p(20).gap(8).justify_center().child(svg(icon("spinner")).size(13).text_color(t.muted).spin(900)).child(text("Aggregating usage…", t.dim))
      : empty("No usage yet", "Nothing recorded in this period.")));
    if (all) body.child(text(`Combined from ${sources.length} of ${v.remotes.length + 1} machines` + (loading ? " · loading…" : ""), t.dim, 11));

    const T = u.totals || {};
    const cacheRatio = pct(T.cacheRead || 0, (T.cacheRead || 0) + (T.input || 0));
    const card = (label, value, sub) => v_flex().flex_1().min_w(130).p(12).gap(3).rounded(8).bg(t.chrome).border_1().border_color(t.border)
      .child(text(label, t.muted, 11)).child(text(value, t.foreground, 18).font_semibold()).child(text(sub, t.dim, 10.5));
    body.child(h_flex().gap(8).flex_wrap()
      .child(card("Total Tokens", fmtTokens(T.total), `${fmtTokens(T.input)} in · ${fmtTokens(T.output)} out`))
      .child(card("Est. Cost", fmtCost(T.costUsd), "API-equivalent est."))
      .child(card("Sessions", String(T.sessions || 0), v.days === "all" ? "all time" : `last ${v.days} days`))
      .child(card("Cache Hit", cacheRatio.toFixed(0) + "%", `${fmtTokens(T.cacheRead)} cached`)));

    const section = title => v_flex().gap(8).p(12).rounded(8).bg(t.chrome).border_1().border_color(t.border).child(text(title, t.foreground, 12.5).font_semibold());
    const meter = (share, c) => div().h(6).w_full().rounded(3).bg(t.raised).child(div().h_full().w(`${share}%`).rounded(3).bg(c));

    // Live Remaining Quota (Antigravity /quota, Claude /usage, Codex rate_limits)
    const q = v.quotas[mkey], qBusy = !!v.quotaLoading[mkey], qErr = v.quotaErrors[mkey];
    const quotaBox = v_flex().gap(8).p(12).rounded(8).bg(t.chrome).border_1().border_color(t.border)
      .child(h_flex().gap(8).items_center()
        .child(text("Remaining Quota", t.foreground, 12.5).font_semibold())
        .when(!!q?.fetchedAt, e => e.child(text("· " + ago(q.fetchedAt), t.dim, 10.5)))
        .child(div().flex_1())
        .child(pill("q-refresh", qBusy ? "Checking…" : "Refresh quota", false, cx => v.loadQuota(machine, cx, true), { h: 22 })));
    if (qErr) quotaBox.child(text(qErr, t.ansi1, 11));
    const qCards = h_flex().gap(8).flex_wrap();
    for (const [p, n, pIcon, pTint, hasQuota] of PROVIDERS) {
      if (!hasQuota) continue;
      const info = q?.providers?.[p];
      const wins = info?.windows ?? [];
      const w7 = u.rolling?.last7d?.[p];
      const qCard = v_flex().flex_1().min_w(190).p(10).gap(7).rounded(7).bg(t.background).border_1().border_color(t.border)
        .child(h_flex().gap(6).items_center()
          .child(providerIcon(pIcon, pTint, 13, t.muted))
          .child(text(n, t.foreground, 12).font_medium().flex_1())
          .when(!!w7?.total, e => e.child(text(`7d ${fmtTokens(w7.total)}`, t.dim, 10))));
      if (qBusy && !wins.length) {
        qCard.child(h_flex().gap(6).items_center().child(svg(icon("spinner")).size(12).text_color(t.muted).spin(900)).child(text("Checking live limit…", t.dim, 11)));
      } else if (wins.length) {
        for (const w of wins.slice(0, 4)) {
          const rem = Math.max(0, Math.min(100, Number(w.remainingPct) || 0));
          const barColor = rem >= 50 ? t.ansi2 : rem >= 20 ? t.ansi3 : t.ansi1;
          const rst = fmtReset(w.resetsAt, w.resetText);
          qCard.child(v_flex().gap(3)
            .child(h_flex().gap(6).items_center()
              .child(text(w.label, t.muted, 11).truncate().flex_1())
              .child(text(`${Math.round(rem)}% left`, t.foreground, 11).font_semibold().flex_none()))
            .child(meter(rem, barColor))
            .when(!!rst, e => e.child(text(rst, t.dim, 10))));
        }
      } else {
        qCard.child(text(info?.error || "Click Refresh quota to query CLI", t.dim, 10.5));
      }
      qCards.child(qCard);
    }
    quotaBox.child(qCards);
    body.child(quotaBox);

    const byP = section("By Provider"), pTotal = PROVIDERS.reduce((a, [p]) => a + (u.byProvider?.[p]?.total || 0), 0);
    for (const [p, n, pIcon, pTint] of PROVIDERS) {
      const x = u.byProvider?.[p] || {};
      byP.child(v_flex().gap(4)
        .child(h_flex().gap(6).items_center()
          .child(providerIcon(pIcon, pTint, 13, t.muted))
          .child(text(n, t.foreground, 12).font_medium().flex_1())
          .child(text(`${fmtTokens(x.total)} · ${fmtCost(x.costUsd)} · ${x.sessions || 0} sess`, t.muted, 11)))
        .child(meter(pct(x.total || 0, pTotal), color[p])));
    }
    body.child(byP);

    const models = [...(u.byModel || [])].sort((a, b) => (b.total || 0) - (a.total || 0)).slice(0, 12);
    const byM = section("By Model"), mMax = models[0]?.total || 0;
    if (!models.length) byM.child(text("No model data.", t.dim, 11));
    for (const m of models) {
      const [, , pIcon, pTint] = providerInfo(m.provider);
      byM.child(v_flex().gap(3)
        .child(h_flex().gap(6).items_center()
          .when(!!pIcon, e => e.child(providerIcon(pIcon, pTint, 12, t.muted)))
          .child(text(m.model || "unknown", t.foreground, 11.5).truncate().flex_1())
          .child(text(`${fmtTokens(m.total)} · ${fmtCost(m.costUsd)}`, t.muted, 10.5).flex_none()))
        .child(meter(pct(m.total || 0, mMax), color[m.provider] ?? t.muted)));
    }
    body.child(byM);

    const byDay = new Map((u.byDay || []).map(d => [d.day, d]));
    const days = Array.from({ length: 14 }, (_, i) => new Date(Date.now() - (13 - i) * 86400000).toISOString().slice(0, 10)).map(d => byDay.get(d) || { day: d });
    const dMax = Math.max(0, ...days.map(d => d.total || 0));
    const daily = section("Daily Activity · 14 days")
      .child(h_flex().gap(10).flex_wrap().children(PROVIDERS.map(([p, n]) => h_flex().gap(4).items_center().child(div().size(7).rounded(4).bg(color[p])).child(text(n, t.muted, 10.5)))));
    for (const d of days) {
      const total = d.total || 0, stack = h_flex().h(8).w(`${pct(total, dMax)}%`).rounded(3).overflow_hidden();
      for (const [p] of PROVIDERS) if (d[p]) stack.child(div().h_full().w(`${pct(d[p], total)}%`).bg(color[p]));
      daily.child(h_flex().gap(8).items_center()
        .child(text(d.day.slice(5), t.dim, 10.5).w(38).flex_none())
        .child(h_flex().flex_1().min_w(0).child(stack))
        .child(text(total ? fmtTokens(total) : "—", t.muted, 10.5).w(48).flex_none().text_right()));
    }
    body.child(daily);
    body.child(text("Costs are estimates from a per-model USD/1M table, not billing.", t.dim, 10.5));
    return wrap(body);
  }
}
