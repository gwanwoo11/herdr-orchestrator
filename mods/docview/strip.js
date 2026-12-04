// Page thumbnails beside or below the page, wherever they cost it least:
// below when the fitted page leaves height to spare, on the left when it
// leaves width. Click one to go there.
import { div, image } from "gpui-kit";
import { h_flex, v_flex } from "gpui-base";
import { theme } from "herdr";

export const BELOW = 104, BESIDE = 132;

export function placement(box, page) {
  if (!box || !page?.width || !page?.height) return "below";
  const fit = (w, h) => Math.min(Math.max(0, w) / page.width, Math.max(0, h) / page.height);
  return fit(box.width - BESIDE, box.height) > fit(box.width, box.height - BELOW) + 1e-6 ? "beside" : "below";
}

export function renderStrip(preview, strip, where) {
  const t = theme();
  const below = where === "below";
  const ratio = preview.width && preview.height ? preview.width / preview.height : 0.75;
  const cells = Array.from({ length: preview.pages }, (_, i) => {
    const thumb = strip.thumbs?.[i] ?? { page: i + 1 };
    const r = thumb.width && thumb.height ? thumb.width / thumb.height : ratio;
    const w = below ? Math.round(60 * r) : 96, h = below ? 60 : Math.round(96 / r);
    const current = thumb.page === preview.page;
    return v_flex().id(`docview-thumb-${thumb.page}`).flex_none().items_center().gap(3).p(3).rounded(6).cursor_pointer()
      .when(current, (el) => el.bg(t.selected))
      .when(!current, (el) => el.hover((s) => s.bg(t.hover)))
      .on_click((_e, cx) => strip.go(thumb.page, cx))
      .child(div().border_1().border_color(current ? t.accent : t.border)
        .child(thumb.rel ? image(thumb.rel).w(w).h(h) : div().w(w).h(h).bg(t.hover)))
      .child(div().text_size(10).text_color(current ? t.foreground : t.dim).child(String(thumb.page)));
  });
  const base = (below ? h_flex() : v_flex()).id("docview-strip").flex_none().gap(4).p(6).track_scroll(strip.scroll);
  return below
    ? base.h(BELOW).w_full().items_start().pb(14).overflow_x_scrollbar().border_t(1).border_color(t.border).children(cells)
    : base.w(BESIDE).items_center().pr(14).overflow_y_scrollbar().border_r(1).border_color(t.border).children(cells);
}
