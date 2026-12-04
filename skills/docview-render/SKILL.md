---
name: docview-render
description: Render PowerPoint, Word, Excel, Hancom HWP/HWPX and PDF files to page images (and per-page text) so you can see how a document actually looks. Use after creating or editing a .pptx/.docx/.xlsx/.hwp/.pdf to check it page by page (text overflowing boxes, clipped or overlapping shapes, missing Korean glyphs, wrong fonts, broken tables), when asked to review a document's layout, or when a message starts with "[docview]".
license: MIT
compatibility: macOS and Linux (scripts/render.sh), Windows (scripts/render.ps1, images only). Office files need LibreOffice; HWP needs rhwp; Linux needs poppler-utils.
---

# docview-render

Look at documents the way a person would: as pages.

## Render

```sh
scripts/render.sh path/to/deck.pptx --out /tmp/deck-pages          # macOS, Linux
scripts/render.sh report.docx --first 3 --last 5 --side 2000       # some pages, sharper
```

```powershell
powershell -ExecutionPolicy Bypass -File scripts\render.ps1 deck.pptx -Out $env:TEMP\deck-pages   # Windows
```

Run the script from this skill's directory (or by its full path). It prints:

```
document: /abs/deck.pptx
pdf: /tmp/deck-pages/document.pdf
pages: 12
page 1: /tmp/deck-pages/page-001.png (1600x900) text: /tmp/deck-pages/page-001.txt
...
fonts:
  AppleSDGothicNeo-Regular
  Carlito
```

Without `--out` it renders into a new temporary folder. Defaults: 1600 px on the longest side, every page. Spreadsheets render one page per sheet. On Windows there are no `.txt` files.

## Check

Open each page image (your image-reading tool) and look for:

- Text running past its box, cut off at a slide or page edge, or overlapping other text or shapes.
- Squares, blanks or `?` where Korean (or other non-Latin) text should be.
- Fonts that changed: the `fonts:` list shows what was really used. A Windows font missing on this machine is replaced (Malgun Gothic → Apple SD Gothic Neo, Calibri → Carlito), which changes widths.
- Tables and charts: cut columns, unreadable sizes, wrong numbers.
- Page count and order you expected; blank pages.

Use the `.txt` files to proofread wording and to find which page holds a phrase (`grep -l`). Fix the source, render again, and look again until the pages are right. Say which pages you checked.

Rendering goes through LibreOffice (Office) or rhwp (HWP), not Microsoft Office or Hancom Office: small layout differences from those apps are possible. Judge real problems (overflow, missing text), not a pixel or two.

## Messages from the docview panel

The Herdr docview panel's **Ask agent** button pastes context like:

```
[docview] deck.pptx — page 3 of 12
file: C:\Users\me\deck.pptx (on machine "desktop")
picture: /home/me/.local/state/herdr-core/default/files/t2/p3.png
```

or, for a spreadsheet cell:

```
[docview] budget.xlsx — sheet "Sales", cell C7
file: /Users/me/budget.xlsx (on this computer)
value: 1,234
formula: =SUM(C2:C6)
column header (C1): Q3
row label (A7): Total
```

followed by the person's request. `picture` is that page as the person sees it, on your machine: open it to see what they mean. `file` is the document on its own machine. After you change the document, render it again to check your change.

## Needs

- Office files: LibreOffice (`/Applications/LibreOffice.app`, `soffice` on PATH, or Program Files on Windows).
- HWP/HWPX: rhwp (https://github.com/edwardkim/rhwp/releases) on PATH, or in `~/.config/herdr-app/data/docview/bin`.
- Linux: `pdftoppm` and `pdfinfo` (poppler-utils); `pdftotext` for text.
