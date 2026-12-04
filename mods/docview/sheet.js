// Spreadsheets as data: sheets from LibreOffice's HTML export (every sheet in
// order, with names, shown values, alignment, merged cells and formulas) or
// from CSV/TSV text. A sheet is { name, rows: [[cell]], widths: [px] } where a
// cell is { text, align?, formula?, span? }, null when empty, or { cover: "col" | "row" }
// where a merged cell to the left ("col") or above ("row") covers it.

export const MAX_ROWS = 50000, MAX_COLS = 200;
const DEFAULT_WIDTH = 96, MIN_WIDTH = 40, MAX_WIDTH = 360;

export function columnName(n) {
  let s = "";
  for (n += 1; n > 0; n = Math.floor((n - 1) / 26)) s = String.fromCharCode(65 + ((n - 1) % 26)) + s;
  return s;
}

export function address(row, col) {
  return `${columnName(col)}${row + 1}`;
}

// LibreOffice writes formulas in R1C1 (=RC[-2]+RC[-1]); show them as A1 from (row, col).
export function toA1(formula, row, col) {
  if (!formula) return formula;
  return formula.replace(/(?<![A-Za-z_])R(\[-?\d+\]|\d+)?C(\[-?\d+\]|\d+)?(?![A-Za-z_(])/g, (_m, r, c) => {
    const pick = (part, here) => (!part ? [here, false] : part[0] === "[" ? [here + Number(part.slice(1, -1)), false] : [Number(part) - 1, true]);
    const [rr, rAbs] = pick(r, row), [cc, cAbs] = pick(c, col);
    if (rr < 0 || cc < 0) return _m;
    return `${cAbs ? "$" : ""}${columnName(cc)}${rAbs ? "$" : ""}${rr + 1}`;
  });
}

const ENTITIES = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " " };
function decode(text) {
  return text.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, e) => {
    if (e[0] === "#") return String.fromCodePoint(e[1] === "x" || e[1] === "X" ? parseInt(e.slice(2), 16) : Number(e.slice(1)));
    return ENTITIES[e.toLowerCase()] ?? m;
  });
}

function attr(tag, name) {
  const m = tag.match(new RegExp(`\\s${name}=(?:"([^"]*)"|'([^']*)'|([^\\s>]+))`, "i"));
  return m ? decode(m[1] ?? m[2] ?? m[3]) : null;
}

function widthsOf(table) {
  const out = [];
  for (const m of table.matchAll(/<col(?:group)?\b[^>]*>/gi)) {
    const span = Number(attr(m[0], "span")) || 1, width = Number(attr(m[0], "width"));
    if (!/^<colgroup/i.test(m[0]) || !/<col\b/i.test(table)) for (let i = 0; i < span; i++) out.push(width || DEFAULT_WIDTH);
  }
  return out;
}

function parseTable(table) {
  const rows = [], taken = [];
  let maxCols = 0;
  const trs = table.match(/<tr\b[\s\S]*?<\/tr>/gi) ?? [];
  for (let r = 0; r < trs.length && r < MAX_ROWS; r++) {
    const row = rows[r] ?? (rows[r] = []);
    let c = 0;
    for (const m of trs[r].matchAll(/<t([dh])\b([^>]*)>([\s\S]*?)<\/t\1>/gi)) {
      while (taken[r]?.[c]) { if (c < MAX_COLS) row[c] = { cover: taken[r][c] }; c++; }
      const colspan = Number(attr(m[2], "colspan")) || 1, rowspan = Number(attr(m[2], "rowspan")) || 1;
      const text = decode(m[3].replace(/<br\s*\/?>/gi, "\n").replace(/<[^>]+>/g, "")).replace(/[ \t]+\n/g, "\n").trim();
      const formula = attr(m[2], "data-sheets-formula");
      if (c < MAX_COLS) {
        row[c] = text || formula ? { text, align: attr(m[2], "align") || undefined, formula: formula ? toA1(formula, r, c) : undefined, span: colspan > 1 || rowspan > 1 ? [rowspan, colspan] : undefined } : null;
      }
      for (let dr = 0; dr < rowspan; dr++) for (let dc = 0; dc < colspan; dc++) {
        if (dr || dc) (taken[r + dr] ??= [])[c + dc] = dr ? "row" : "col";
      }
      c += colspan;
      maxCols = Math.max(maxCols, Math.min(c, MAX_COLS));
    }
    for (const [k, kind] of Object.entries(taken[r] ?? {})) if (Number(k) < MAX_COLS && row[k] === undefined) row[k] = { cover: kind };
  }
  return { rows, cols: maxCols };
}

// [{ name, rows, widths }] from LibreOffice Calc's HTML.
export function sheetsFromHtml(html) {
  const sheets = [];
  const marks = [...html.matchAll(/<h1>\s*(?:<a[^>]*>\s*<\/a>\s*)?Sheet\s+\d+:\s*<em>([\s\S]*?)<\/em>\s*<\/h1>/gi)];
  for (let i = 0; i < marks.length; i++) {
    const part = html.slice(marks[i].index, marks[i + 1]?.index ?? html.length);
    const table = part.match(/<table\b[\s\S]*?<\/table>/i)?.[0] ?? "";
    const { rows, cols } = parseTable(table);
    const widths = widthsOf(table);
    sheets.push({ name: decode(marks[i][1].replace(/<[^>]+>/g, "")).trim(), rows, widths: fill(widths, cols) });
  }
  if (!sheets.length) {
    const table = html.match(/<table\b[\s\S]*?<\/table>/i)?.[0];
    if (table) { const { rows, cols } = parseTable(table); sheets.push({ name: "Sheet1", rows, widths: fill(widthsOf(table), cols) }); }
  }
  return sheets;
}

function fill(widths, cols) {
  const out = [];
  for (let c = 0; c < Math.max(cols, 1); c++) out.push(Math.max(MIN_WIDTH, Math.min(MAX_WIDTH, Math.round((widths[c] || DEFAULT_WIDTH) * 1.25))));
  return out;
}

// One sheet from CSV or TSV text (RFC 4180 quoting).
export function sheetFromDelimited(text, name, delimiter) {
  const rows = [];
  let row = [], cell = "", quoted = false, cols = 0;
  const push = () => { if (row.length < MAX_COLS) row.push(cell ? { text: cell, align: /^-?[\d,.]+%?$/.test(cell.trim()) ? "right" : undefined } : null); cell = ""; };
  for (let i = 0; i < text.length && rows.length < MAX_ROWS; i++) {
    const ch = text[i];
    if (quoted) {
      if (ch === '"' && text[i + 1] === '"') { cell += '"'; i++; }
      else if (ch === '"') quoted = false;
      else cell += ch;
    } else if (ch === '"' && !cell) quoted = true;
    else if (ch === delimiter) push();
    else if (ch === "\n" || ch === "\r") {
      if (ch === "\r" && text[i + 1] === "\n") i++;
      push(); rows.push(row); cols = Math.max(cols, row.length); row = [];
    } else cell += ch;
  }
  if (cell || row.length) { push(); rows.push(row); cols = Math.max(cols, row.length); }
  const widths = [];
  for (let c = 0; c < Math.max(cols, 1); c++) {
    let longest = 4;
    for (let r = 0; r < Math.min(rows.length, 200); r++) longest = Math.max(longest, Math.min(40, (rows[r][c]?.text ?? "").length));
    widths.push(Math.max(MIN_WIDTH, Math.min(MAX_WIDTH, longest * 8 + 16)));
  }
  return { name, rows, widths };
}
