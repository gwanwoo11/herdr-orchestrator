// PDF pages as PNG on this computer, with what each platform already has:
// PDFKit through JavaScript for Automation on macOS, the Windows.Data.Pdf
// WinRT API through PowerShell on Windows, poppler's pdftoppm on Linux.
// Also picture sizes, read from file headers.
import { readFile } from "fs/promises";
import { localOS, run, why, fromBase64 } from "./sys.js";

const MAC_RENDER = `function run(argv) {
  ObjC.import("Quartz");
  ObjC.import("AppKit");
  var doc = $.PDFDocument.alloc.initWithURL($.NSURL.fileURLWithPath(argv[0]));
  if (!doc || doc.isNil() || !Number(doc.pageCount)) throw new Error("Cannot open this PDF");
  var count = Number(doc.pageCount);
  var from = Math.max(1, Math.min(count, parseInt(argv[2], 10) || 1));
  var to = argv[4] === "all" ? Math.min(count, parseInt(argv[5], 10) || count) : from;
  var side = Math.max(16, parseInt(argv[3], 10) || 2400);
  for (var n = from; n <= to; n++) {
    var page = doc.pageAtIndex(n - 1);
    var box = page.boundsForBox($.kPDFDisplayBoxMediaBox);
    var w0 = Number(box.size.width), h0 = Number(box.size.height);
    var k = side / Math.max(w0, h0);
    var w = Math.max(1, Math.round(w0 * k)), h = Math.max(1, Math.round(h0 * k));
    var ctx = $.CGBitmapContextCreate(null, w, h, 8, 0, $.CGColorSpaceCreateDeviceRGB(), $.kCGImageAlphaPremultipliedLast);
    $.CGContextSetRGBFillColor(ctx, 1, 1, 1, 1);
    $.CGContextFillRect(ctx, $.CGRectMake(0, 0, w, h));
    $.CGContextScaleCTM(ctx, k, k);
    page.drawWithBoxToContext($.kPDFDisplayBoxMediaBox, ctx);
    var rep = $.NSBitmapImageRep.alloc.initWithCGImage($.CGBitmapContextCreateImage(ctx));
    var png = rep.representationUsingTypeProperties($.NSBitmapImageFileTypePNG, $.NSDictionary.dictionary);
    var out = argv[4] === "all" ? argv[1] + "/p" + n + ".png" : argv[1];
    if (!png.writeToFileAtomically(out, true)) throw new Error("Cannot write the page");
  }
  return count + " " + from;
}`;

const LINUX_RENDER = `
pdf="$1"; out="$2"; page="$3"; side="$4"; mode="$5"; max="$6"
command -v pdftoppm >/dev/null && command -v pdfinfo >/dev/null || { echo "PDF pages need pdftoppm and pdfinfo (poppler-utils)" >&2; exit 1; }
count=$(pdfinfo "$pdf" 2>/dev/null | awk '/^Pages:/ { print $2 }')
[ -n "$count" ] && [ "$count" -gt 0 ] || { echo "Cannot open this PDF" >&2; exit 1; }
[ "$page" -gt "$count" ] && page=$count; [ "$page" -lt 1 ] && page=1
if [ "$mode" = all ]; then
  last=$count; [ "$max" -lt "$last" ] && last=$max
  n=1; while [ "$n" -le "$last" ]; do pdftoppm -png -f "$n" -l "$n" -scale-to "$side" -singlefile "$pdf" "$out/p$n" || exit 1; n=$((n+1)); done
else
  pdftoppm -png -f "$page" -l "$page" -scale-to "$side" -singlefile "$pdf" "\${out%.png}" || exit 1
fi
echo "$count $page"`;

const WIN_RENDER = `param($pdf, $out, $page, $side, $mode, $max)
Add-Type -AssemblyName System.Runtime.WindowsRuntime
$asTask = [System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object { $_.Name -eq 'AsTask' -and $_.GetParameters().Count -eq 1 }
$asOperation = $asTask | Where-Object { $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncOperation\`1' } | Select-Object -First 1
$asAction = $asTask | Where-Object { $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncAction' } | Select-Object -First 1
function Wait-Operation($operation, [Type]$type) { $t = $asOperation.MakeGenericMethod($type).Invoke($null, @($operation)); $t.Wait() | Out-Null; $t.Result }
function Wait-Action($action) { $asAction.Invoke($null, @($action)).Wait() | Out-Null }
[void][Windows.Storage.StorageFile, Windows.Storage, ContentType = WindowsRuntime]
[void][Windows.Storage.StorageFolder, Windows.Storage, ContentType = WindowsRuntime]
[void][Windows.Data.Pdf.PdfDocument, Windows.Data.Pdf, ContentType = WindowsRuntime]
$file = Wait-Operation ([Windows.Storage.StorageFile]::GetFileFromPathAsync($pdf.Replace('/', '\\'))) ([Windows.Storage.StorageFile])
$doc = Wait-Operation ([Windows.Data.Pdf.PdfDocument]::LoadFromFileAsync($file)) ([Windows.Data.Pdf.PdfDocument])
$count = [int]$doc.PageCount
$first = [Math]::Max(1, [Math]::Min([int]$page, $count))
$last = $first
if ($mode -eq 'all') { $first = 1; $last = [Math]::Min($count, [int]$max) }
for ($n = $first; $n -le $last; $n++) {
  $p = $doc.GetPage($n - 1)
  $k = [double]$side / [Math]::Max($p.Size.Width, $p.Size.Height)
  $options = New-Object Windows.Data.Pdf.PdfPageRenderOptions
  $options.DestinationWidth = [uint32][Math]::Max(1, [Math]::Round($p.Size.Width * $k))
  $options.DestinationHeight = [uint32][Math]::Max(1, [Math]::Round($p.Size.Height * $k))
  $target = if ($mode -eq 'all') { Join-Path $out "p$n.png" } else { $out }
  $target = $target.Replace('/', '\\')
  $folder = Wait-Operation ([Windows.Storage.StorageFolder]::GetFolderFromPathAsync([IO.Path]::GetDirectoryName($target))) ([Windows.Storage.StorageFolder])
  $png = Wait-Operation ($folder.CreateFileAsync([IO.Path]::GetFileName($target), [Windows.Storage.CreationCollisionOption]::ReplaceExisting)) ([Windows.Storage.StorageFile])
  $stream = Wait-Operation ($png.OpenAsync([Windows.Storage.FileAccessMode]::ReadWrite)) ([Windows.Storage.Streams.IRandomAccessStream])
  try { Wait-Action ($p.RenderToStreamAsync($stream, $options)) } finally { $stream.Dispose(); $p.Dispose() }
}
[Console]::Out.Write("$count $(if ($mode -eq 'all') { 1 } else { $first })")`;

async function render(pdf, out, page, side, mode, max) {
  const os = localOS();
  const args = [pdf, out, page, side, mode, max];
  const r = os === "macos"
    ? await run(null, { unix: 'osascript -l JavaScript -e "$1" "$2" "$3" "$4" "$5" "$6" "$7"' }, [MAC_RENDER, ...args], { timeout: 180000 })
    : await run(null, { unix: LINUX_RENDER, win: WIN_RENDER }, args, { timeout: 180000 });
  if (r.code !== 0) throw new Error(why(r, "Cannot draw this PDF"));
  const [pages, shown] = r.stdout.trim().split(/\s+/).map(Number);
  if (!(pages > 0)) throw new Error("Cannot draw this PDF");
  return { pages, page: shown || 1 };
}

// One page into out (a .png), its longest side `side` px. { pages, page, width, height }.
export async function renderPage(pdf, page, out, side = 2400) {
  const meta = await render(pdf, out, page, side, "one", 1);
  const size = await pictureSize(out, "png");
  return { ...meta, ...size };
}

// Pages 1..max into dir/p<n>.png. Returns the document's page count.
export async function renderThumbs(pdf, dir, side = 200, max = 500) {
  const meta = await render(pdf, dir, 1, side, "all", max);
  return meta.pages;
}

// The text on page n, for an agent: PDFKit on macOS, pdftotext on Linux, none on Windows.
const MAC_TEXT = `function run(argv) {
  ObjC.import("Quartz");
  var doc = $.PDFDocument.alloc.initWithURL($.NSURL.fileURLWithPath(argv[0]));
  if (!doc || doc.isNil()) return "";
  var page = doc.pageAtIndex(Math.max(0, parseInt(argv[1], 10) - 1));
  var text = page.string;
  return text.isNil() ? "" : ObjC.unwrap(text);
}`;

export async function pageText(pdf, page) {
  const os = localOS();
  if (os === "windows") return "";
  const r = os === "macos"
    ? await run(null, { unix: 'osascript -l JavaScript -e "$1" "$2" "$3"' }, [MAC_TEXT, pdf, page]).catch(() => null)
    : await run(null, { unix: 'command -v pdftotext >/dev/null && pdftotext -layout -f "$2" -l "$2" "$1" -' }, [pdf, page]).catch(() => null);
  return r?.code === 0 ? r.stdout.replace(/\r/g, "").replace(/[ \t]+$/gm, "").replace(/\n{3,}/g, "\n\n").trim() : "";
}

// Picture size from the first bytes: PNG, JPEG, GIF, WebP, BMP, ICO, SVG.
export function sizeFromBytes(b, ext) {
  const u16 = (i) => b[i] | (b[i + 1] << 8), u16be = (i) => (b[i] << 8) | b[i + 1];
  const u32be = (i) => ((b[i] << 24) >>> 0) + (b[i + 1] << 16) + (b[i + 2] << 8) + b[i + 3];
  const u32 = (i) => b[i] + (b[i + 1] << 8) + (b[i + 2] << 16) + ((b[i + 3] << 24) >>> 0);
  if (b[0] === 0x89 && b[1] === 0x50) return { width: u32be(16), height: u32be(20) };
  if (b[0] === 0x47 && b[1] === 0x49) return { width: u16(6), height: u16(8) };
  if (b[0] === 0x42 && b[1] === 0x4d) return { width: u32(18), height: Math.abs(u32(22) | 0) };
  if (b[0] === 0x52 && b[1] === 0x49 && b[8] === 0x57) {
    const kind = String.fromCharCode(b[12], b[13], b[14], b[15]);
    if (kind === "VP8 ") return { width: u16(26) & 0x3fff, height: u16(28) & 0x3fff };
    if (kind === "VP8L") { const v = u32(21); return { width: (v & 0x3fff) + 1, height: ((v >> 14) & 0x3fff) + 1 }; }
    if (kind === "VP8X") return { width: 1 + (b[24] | (b[25] << 8) | (b[26] << 16)), height: 1 + (b[27] | (b[28] << 8) | (b[29] << 16)) };
  }
  if (b[0] === 0xff && b[1] === 0xd8) {
    let i = 2;
    while (i + 9 < b.length) {
      if (b[i] !== 0xff) { i++; continue; }
      const marker = b[i + 1];
      if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker)) return { width: u16be(i + 7), height: u16be(i + 5) };
      i += 2 + u16be(i + 2);
    }
  }
  if (b[0] === 0 && b[1] === 0 && b[2] === 1 && b[3] === 0) return { width: b[6] || 256, height: b[7] || 256 };
  if (ext === "svg") {
    const text = String.fromCharCode(...b.subarray(0, Math.min(b.length, 4096)));
    const num = (name) => Number((text.match(new RegExp(`<svg[^>]*\\s${name}="([\\d.]+)(px)?"`)) || [])[1]);
    const box = (text.match(/viewBox="[\d.\-]+[ ,]+[\d.\-]+[ ,]+([\d.]+)[ ,]+([\d.]+)"/) || []);
    const width = num("width") || Number(box[1]) || 1024, height = num("height") || Number(box[2]) || 1024;
    const k = 2048 / Math.max(width, height);
    return k > 1 ? { width: Math.round(width * k), height: Math.round(height * k) } : { width, height };
  }
  return null;
}

// Size of a picture on this computer. Files under the app folder are read
// directly; elsewhere the first 64 KiB come through a script.
export async function pictureSize(path, ext) {
  let bytes;
  try {
    bytes = await readFile(path);
  } catch {
    const r = await run(null, {
      unix: 'head -c 65536 "$1" | base64',
      win: "param($p) $f = [IO.File]::OpenRead($p); try { $b = New-Object byte[] 65536; $n = $f.Read($b, 0, 65536); [Console]::Out.Write([Convert]::ToBase64String($b, 0, $n)) } finally { $f.Close() }",
    }, [path]);
    if (r.code !== 0) return null;
    bytes = fromBase64(r.stdout);
  }
  return sizeFromBytes(bytes, ext);
}
