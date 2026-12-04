#!/bin/sh
# Render a document's pages to PNG, with each page's text, so an agent can look
# at them: PDF directly, Word/Excel/PowerPoint/OpenDocument through LibreOffice,
# Hancom HWP/HWPX through rhwp. macOS and Linux.
#
#   render.sh FILE [--out DIR] [--side PX] [--first N] [--last N]
#
# Prints the PDF, the page count, and one line per page: its PNG, size and text file.
set -eu

usage() { echo "usage: render.sh FILE [--out DIR] [--side PX] [--first N] [--last N]" >&2; exit 2; }
[ $# -ge 1 ] || usage
file=$1; shift
out=""; side=1600; first=1; last=0
while [ $# -gt 0 ]; do
  case "$1" in
    --out) out=$2; shift 2 ;;
    --side) side=$2; shift 2 ;;
    --first) first=$2; shift 2 ;;
    --last) last=$2; shift 2 ;;
    *) usage ;;
  esac
done
[ -f "$file" ] || { echo "no such file: $file" >&2; exit 1; }
file=$(cd "$(dirname "$file")" && pwd)/$(basename "$file")
[ -n "$out" ] || out=$(mktemp -d "${TMPDIR:-/tmp}/docview-render.XXXXXX")
mkdir -p "$out"; out=$(cd "$out" && pwd)
os=$(uname -s)
cache=${XDG_CACHE_HOME:-$HOME/.cache}/docview-render
ext=$(printf %s "${file##*.}" | tr 'A-Z' 'a-z')
pdf="$out/document.pdf"

# ---- to PDF ----
find_soffice() {
  for p in /Applications/LibreOffice.app/Contents/MacOS/soffice "$HOME/Applications/LibreOffice.app/Contents/MacOS/soffice"; do
    [ -x "$p" ] && { echo "$p"; return; }
  done
  command -v soffice || command -v libreoffice || true
}
find_rhwp() {
  for p in "${HERDR_APP_HOME:-$HOME/.config/herdr-app}/data/docview/bin/rhwp" "$HOME/.cargo/bin/rhwp" /opt/homebrew/bin/rhwp /usr/local/bin/rhwp; do
    [ -x "$p" ] && { echo "$p"; return; }
  done
  command -v rhwp || true
}

case "$ext" in
  pdf) cp -f "$file" "$pdf" ;;
  hwp|hwpx|hml)
    rhwp=$(find_rhwp)
    [ -n "$rhwp" ] || { echo "HWP needs rhwp: https://github.com/edwardkim/rhwp/releases (put it on PATH)" >&2; exit 1; }
    "$rhwp" export-pdf "$file" -o "$pdf" --backend direct >/dev/null ;;
  doc|docx|docm|dot|dotx|rtf|odt|xls|xlsx|xlsm|xlsb|ods|csv|ppt|pptx|pptm|pps|ppsx|odp)
    soffice=$(find_soffice)
    [ -n "$soffice" ] || { echo "Office files need LibreOffice: https://www.libreoffice.org" >&2; exit 1; }
    profile="$cache/libreoffice"
    mkdir -p "$profile/user"
    # Korean as LibreOffice's CJK default.
    [ -f "$profile/user/registrymodifications.xcu" ] || cat > "$profile/user/registrymodifications.xcu" <<'XCU'
<?xml version="1.0" encoding="UTF-8"?>
<oor:items xmlns:oor="http://openoffice.org/2001/registry" xmlns:xs="http://www.w3.org/2001/XMLSchema" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance">
<item oor:path="/org.openoffice.Office.Linguistic/General"><prop oor:name="DefaultLocale_CJK" oor:op="fuse"><value>ko-KR</value></prop></item>
</oor:items>
XCU
    if [ "$os" = Darwin ]; then
      # Headless soffice on macOS finds fonts through its bundled fontconfig,
      # which knows no macOS font folders: without this, CJK text disappears.
      own="${soffice%/MacOS/soffice}/Resources/fonts/truetype"
      export FONTCONFIG_FILE="$cache/fonts.conf"
      cat > "$FONTCONFIG_FILE" <<FONTS
<?xml version="1.0"?>
<!DOCTYPE fontconfig SYSTEM "fonts.dtd">
<fontconfig>
  <dir>/System/Library/Fonts</dir>
  <dir>/System/Library/Fonts/Supplemental</dir>
  <dir>/Library/Fonts</dir>
  <dir>~/Library/Fonts</dir>
  <dir>$own</dir>
  <cachedir>$cache/fontcache</cachedir>
  <include ignore_missing="yes">$own/fc_local.conf</include>
  <alias binding="same"><family>Malgun Gothic</family><prefer><family>Apple SD Gothic Neo</family></prefer></alias>
  <alias binding="same"><family>맑은 고딕</family><prefer><family>Apple SD Gothic Neo</family></prefer></alias>
  <alias binding="same"><family>Gulim</family><prefer><family>Apple SD Gothic Neo</family></prefer></alias>
  <alias binding="same"><family>굴림</family><prefer><family>Apple SD Gothic Neo</family></prefer></alias>
  <alias binding="same"><family>Dotum</family><prefer><family>Apple SD Gothic Neo</family></prefer></alias>
  <alias binding="same"><family>돋움</family><prefer><family>Apple SD Gothic Neo</family></prefer></alias>
  <alias binding="same"><family>Batang</family><prefer><family>AppleMyungjo</family></prefer></alias>
  <alias binding="same"><family>바탕</family><prefer><family>AppleMyungjo</family></prefer></alias>
  <alias><family>sans-serif</family><prefer><family>Helvetica Neue</family><family>Apple SD Gothic Neo</family></prefer></alias>
  <alias><family>serif</family><prefer><family>Times New Roman</family><family>AppleMyungjo</family></prefer></alias>
  <match target="pattern"><test name="lang" compare="contains"><string>ko</string></test><edit name="family" mode="append"><string>Apple SD Gothic Neo</string></edit></match>
</fontconfig>
FONTS
    fi
    work="$out/.work"; rm -rf "$work"; mkdir -p "$work"
    cp -f "$file" "$work/document.$ext"
    case "$ext" in xls|xlsx|xlsm|xlsb|ods|csv) filter='pdf:calc_pdf_Export:{"SinglePageSheets":{"type":"boolean","value":"true"}}' ;; *) filter=pdf ;; esac
    "$soffice" -env:UserInstallation="file://$profile" --headless --norestore --nologo --convert-to "$filter" --outdir "$work" "$work/document.$ext" >/dev/null 2>&1 || true
    [ -s "$work/document.pdf" ] || { echo "LibreOffice could not convert $file" >&2; exit 1; }
    mv -f "$work/document.pdf" "$pdf"; rm -rf "$work" ;;
  *) echo "unsupported file type: .$ext" >&2; exit 1 ;;
esac

# ---- pages ----
if [ "$os" = Darwin ]; then
  osascript -l JavaScript - "$pdf" "$out" "$side" "$first" "$last" <<'JXA' > "$out/.count"
function run(argv) {
  ObjC.import("Quartz"); ObjC.import("AppKit");
  var doc = $.PDFDocument.alloc.initWithURL($.NSURL.fileURLWithPath(argv[0]));
  if (!doc || doc.isNil()) throw new Error("Cannot open the PDF");
  var count = Number(doc.pageCount), side = parseInt(argv[2], 10);
  var first = Math.max(1, parseInt(argv[3], 10)), last = parseInt(argv[4], 10) || count;
  last = Math.min(last, count);
  for (var n = first; n <= last; n++) {
    var page = doc.pageAtIndex(n - 1), box = page.boundsForBox($.kPDFDisplayBoxMediaBox);
    var w0 = Number(box.size.width), h0 = Number(box.size.height), k = side / Math.max(w0, h0);
    var w = Math.max(1, Math.round(w0 * k)), h = Math.max(1, Math.round(h0 * k));
    var ctx = $.CGBitmapContextCreate(null, w, h, 8, 0, $.CGColorSpaceCreateDeviceRGB(), $.kCGImageAlphaPremultipliedLast);
    $.CGContextSetRGBFillColor(ctx, 1, 1, 1, 1); $.CGContextFillRect(ctx, $.CGRectMake(0, 0, w, h));
    $.CGContextScaleCTM(ctx, k, k); page.drawWithBoxToContext($.kPDFDisplayBoxMediaBox, ctx);
    var rep = $.NSBitmapImageRep.alloc.initWithCGImage($.CGBitmapContextCreateImage(ctx));
    var name = argv[1] + "/page-" + ("00" + n).slice(-3);
    rep.representationUsingTypeProperties($.NSBitmapImageFileTypePNG, $.NSDictionary.dictionary).writeToFileAtomically(name + ".png", true);
    var text = page.string; $(text.isNil() ? "" : ObjC.unwrap(text)).writeToFileAtomicallyEncodingError(name + ".txt", true, $.NSUTF8StringEncoding, null);
  }
  return count + " " + first + " " + last;
}
JXA
  read count first last < "$out/.count"; rm -f "$out/.count"
else
  command -v pdftoppm >/dev/null && command -v pdfinfo >/dev/null || { echo "rendering needs pdftoppm and pdfinfo (poppler-utils)" >&2; exit 1; }
  count=$(pdfinfo "$pdf" | awk '/^Pages:/ { print $2 }')
  [ "$last" -gt 0 ] && [ "$last" -lt "$count" ] || last=$count
  n=$first
  while [ "$n" -le "$last" ]; do
    name="$out/page-$(printf %03d "$n")"
    pdftoppm -png -f "$n" -l "$n" -scale-to "$side" -singlefile "$pdf" "$name"
    if command -v pdftotext >/dev/null; then pdftotext -layout -f "$n" -l "$n" "$pdf" "$name.txt"; else : > "$name.txt"; fi
    n=$((n + 1))
  done
fi

size() { # PNG width x height from its header
  od -An -tu1 -j16 -N8 "$1" | tr -s ' \n' '  ' | awk '{ printf "%dx%d", ($1*16777216)+($2*65536)+($3*256)+$4, ($5*16777216)+($6*65536)+($7*256)+$8 }'
}
echo "document: $file"
echo "pdf: $pdf"
echo "pages: $count"
n=$first
while [ "$n" -le "$last" ]; do
  name="$out/page-$(printf %03d "$n")"
  echo "page $n: $name.png ($(size "$name.png")) text: $name.txt"
  n=$((n + 1))
done
if command -v pdffonts >/dev/null; then
  echo "fonts:"; pdffonts "$pdf" 2>/dev/null | tail -n +3 | awk '{ print "  " $1 }' | sed 's/^  [A-Z]\{6\}+/  /' | sort -u
fi
