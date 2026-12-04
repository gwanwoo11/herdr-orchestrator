# Render a document's pages to PNG so an agent can look at them (Windows):
# PDF directly, Office files through LibreOffice, Hancom files through rhwp,
# pages through the built-in Windows.Data.Pdf API. No per-page text here.
#
#   powershell -ExecutionPolicy Bypass -File render.ps1 FILE [-Out DIR] [-Side PX] [-First N] [-Last N]
param(
  [Parameter(Mandatory = $true)][string]$File,
  [string]$Out = "",
  [int]$Side = 1600,
  [int]$First = 1,
  [int]$Last = 0
)
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
$File = (Resolve-Path -LiteralPath $File).Path
if (-not $Out) { $Out = Join-Path ([IO.Path]::GetTempPath()) ("docview-render-" + [Guid]::NewGuid().ToString('N').Substring(0, 8)) }
New-Item -ItemType Directory -Force -Path $Out | Out-Null
$Out = (Resolve-Path -LiteralPath $Out).Path
$ext = [IO.Path]::GetExtension($File).TrimStart('.').ToLower()
$pdf = Join-Path $Out 'document.pdf'
$cache = Join-Path $env:LOCALAPPDATA 'docview-render'

function Find-First($paths) { $paths | Where-Object { $_ -and (Test-Path -LiteralPath $_) } | Select-Object -First 1 }

if ($ext -eq 'pdf') {
  Copy-Item -Force -LiteralPath $File -Destination $pdf
} elseif ($ext -in 'hwp', 'hwpx', 'hml') {
  $appHome = if ($env:HERDR_APP_HOME) { $env:HERDR_APP_HOME } else { Join-Path $HOME '.config\herdr-app' }
  $rhwp = Find-First (@((Join-Path $appHome 'data\docview\bin\rhwp.exe')) + @((Get-Command rhwp -ErrorAction SilentlyContinue).Source))
  if (-not $rhwp) { throw 'HWP needs rhwp: https://github.com/edwardkim/rhwp/releases (put rhwp.exe on PATH)' }
  & $rhwp export-pdf $File -o $pdf --backend direct | Out-Null
  if ($LASTEXITCODE -ne 0) { throw "rhwp could not convert $File" }
} elseif ($ext -in 'doc', 'docx', 'docm', 'dot', 'dotx', 'rtf', 'odt', 'xls', 'xlsx', 'xlsm', 'xlsb', 'ods', 'csv', 'ppt', 'pptx', 'pptm', 'pps', 'ppsx', 'odp') {
  $soffice = Find-First (@("$env:ProgramFiles\LibreOffice\program\soffice.com", "${env:ProgramFiles(x86)}\LibreOffice\program\soffice.com") + @((Get-Command soffice.com -ErrorAction SilentlyContinue).Source))
  if (-not $soffice) { throw 'Office files need LibreOffice: https://www.libreoffice.org' }
  $loProfile = Join-Path $cache 'libreoffice'
  New-Item -ItemType Directory -Force -Path (Join-Path $loProfile 'user') | Out-Null
  $xcu = Join-Path $loProfile 'user\registrymodifications.xcu'
  if (-not (Test-Path -LiteralPath $xcu)) {
    Set-Content -LiteralPath $xcu -Encoding UTF8 -Value '<?xml version="1.0" encoding="UTF-8"?><oor:items xmlns:oor="http://openoffice.org/2001/registry" xmlns:xs="http://www.w3.org/2001/XMLSchema" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance"><item oor:path="/org.openoffice.Office.Linguistic/General"><prop oor:name="DefaultLocale_CJK" oor:op="fuse"><value>ko-KR</value></prop></item></oor:items>'
  }
  $work = Join-Path $Out '.work'
  Remove-Item -Recurse -Force -LiteralPath $work -ErrorAction SilentlyContinue
  New-Item -ItemType Directory -Force -Path $work | Out-Null
  Copy-Item -Force -LiteralPath $File -Destination (Join-Path $work "document.$ext")
  $filter = if ($ext -in 'xls', 'xlsx', 'xlsm', 'xlsb', 'ods', 'csv') { 'pdf:calc_pdf_Export:{"SinglePageSheets":{"type":"boolean","value":"true"}}' } else { 'pdf' }
  $url = 'file:///' + $loProfile.Replace('\', '/')
  & $soffice "-env:UserInstallation=$url" --headless --norestore --nologo --convert-to $filter --outdir $work (Join-Path $work "document.$ext") | Out-Null
  if (-not (Test-Path -LiteralPath (Join-Path $work 'document.pdf'))) { throw "LibreOffice could not convert $File" }
  Move-Item -Force -LiteralPath (Join-Path $work 'document.pdf') -Destination $pdf
  Remove-Item -Recurse -Force -LiteralPath $work
} else {
  throw "unsupported file type: .$ext"
}

Add-Type -AssemblyName System.Runtime.WindowsRuntime
$asTask = [System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object { $_.Name -eq 'AsTask' -and $_.GetParameters().Count -eq 1 }
$asOperation = $asTask | Where-Object { $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncOperation`1' } | Select-Object -First 1
$asAction = $asTask | Where-Object { $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncAction' } | Select-Object -First 1
function Wait-Operation($operation, [Type]$type) { $t = $asOperation.MakeGenericMethod($type).Invoke($null, @($operation)); $t.Wait() | Out-Null; $t.Result }
function Wait-Action($action) { $asAction.Invoke($null, @($action)).Wait() | Out-Null }
[void][Windows.Storage.StorageFile, Windows.Storage, ContentType = WindowsRuntime]
[void][Windows.Storage.StorageFolder, Windows.Storage, ContentType = WindowsRuntime]
[void][Windows.Data.Pdf.PdfDocument, Windows.Data.Pdf, ContentType = WindowsRuntime]
$doc = Wait-Operation ([Windows.Data.Pdf.PdfDocument]::LoadFromFileAsync((Wait-Operation ([Windows.Storage.StorageFile]::GetFileFromPathAsync($pdf)) ([Windows.Storage.StorageFile])))) ([Windows.Data.Pdf.PdfDocument])
$folder = Wait-Operation ([Windows.Storage.StorageFolder]::GetFolderFromPathAsync($Out)) ([Windows.Storage.StorageFolder])
$count = [int]$doc.PageCount
if ($Last -le 0 -or $Last -gt $count) { $Last = $count }
"document: $File"
"pdf: $pdf"
"pages: $count"
for ($n = [Math]::Max(1, $First); $n -le $Last; $n++) {
  $p = $doc.GetPage($n - 1)
  $k = [double]$Side / [Math]::Max($p.Size.Width, $p.Size.Height)
  $options = New-Object Windows.Data.Pdf.PdfPageRenderOptions
  $options.DestinationWidth = [uint32][Math]::Max(1, [Math]::Round($p.Size.Width * $k))
  $options.DestinationHeight = [uint32][Math]::Max(1, [Math]::Round($p.Size.Height * $k))
  $name = 'page-{0:D3}.png' -f $n
  $png = Wait-Operation ($folder.CreateFileAsync($name, [Windows.Storage.CreationCollisionOption]::ReplaceExisting)) ([Windows.Storage.StorageFile])
  $stream = Wait-Operation ($png.OpenAsync([Windows.Storage.FileAccessMode]::ReadWrite)) ([Windows.Storage.Streams.IRandomAccessStream])
  try { Wait-Action ($p.RenderToStreamAsync($stream, $options)) } finally { $stream.Dispose(); $p.Dispose() }
  $bytes = [IO.File]::ReadAllBytes((Join-Path $Out $name))
  $w = ([int]$bytes[16] -shl 24) + ([int]$bytes[17] -shl 16) + ([int]$bytes[18] -shl 8) + [int]$bytes[19]
  $h = ([int]$bytes[20] -shl 24) + ([int]$bytes[21] -shl 16) + ([int]$bytes[22] -shl 8) + [int]$bytes[23]
  "page ${n}: $(Join-Path $Out $name) (${w}x$h)"
}
