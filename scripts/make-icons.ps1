# Builds the PWA icons and the agent .ico from the logo. Usage: powershell -File scripts/make-icons.ps1 docs/logo.webp
param([Parameter(Mandatory)][string]$Source)
Add-Type -AssemblyName PresentationCore, WindowsBase
$root = Split-Path $PSScriptRoot
$fs = [IO.File]::OpenRead((Resolve-Path $Source)); $frame = [Windows.Media.Imaging.BitmapDecoder]::Create($fs, 'None', 'OnLoad').Frames[0]; $fs.Close()

function Render([int]$size, [bool]$opaque) {
  $dv = New-Object Windows.Media.DrawingVisual; [Windows.Media.RenderOptions]::SetBitmapScalingMode($dv, 'HighQuality'); $dc = $dv.RenderOpen()
  if ($opaque) { $dc.DrawRectangle([Windows.Media.Brushes]::Black, $null, (New-Object Windows.Rect(0, 0, $size, $size))) }
  $dc.DrawImage($frame, (New-Object Windows.Rect(0, 0, $size, $size))); $dc.Close()
  $rt = New-Object Windows.Media.Imaging.RenderTargetBitmap($size, $size, 96, 96, [Windows.Media.PixelFormats]::Pbgra32); $rt.Render($dv)
  $enc = New-Object Windows.Media.Imaging.PngBitmapEncoder; $enc.Frames.Add([Windows.Media.Imaging.BitmapFrame]::Create($rt))
  $ms = New-Object IO.MemoryStream; $enc.Save($ms); , $ms.ToArray()
}

# iOS applies its own rounded mask and turns transparency black/white, so its icon is an opaque square.
[IO.File]::WriteAllBytes("$root\apps\web\public\apple-touch-icon.png", (Render 180 $true))
[IO.File]::WriteAllBytes("$root\apps\web\public\icon-192.png", (Render 192 $false))
[IO.File]::WriteAllBytes("$root\apps\web\public\icon-512.png", (Render 512 $false))
[IO.File]::WriteAllBytes("$root\apps\web\public\favicon.png", (Render 32 $false))

# .ico with PNG-compressed entries (supported since Vista).
$sizes = 16, 24, 32, 48, 64, 256; $imgs = $sizes | ForEach-Object { , (Render $_ $false) }
$ms = New-Object IO.MemoryStream; $bw = New-Object IO.BinaryWriter($ms)
$bw.Write([uint16]0); $bw.Write([uint16]1); $bw.Write([uint16]$sizes.Count)
$off = 6 + 16 * $sizes.Count
for ($i = 0; $i -lt $sizes.Count; $i++) {
  $b = if ($sizes[$i] -ge 256) { 0 } else { $sizes[$i] }
  $bw.Write([byte]$b); $bw.Write([byte]$b); $bw.Write([byte]0); $bw.Write([byte]0); $bw.Write([uint16]1); $bw.Write([uint16]32)
  $bw.Write([uint32]$imgs[$i].Length); $bw.Write([uint32]$off); $off += $imgs[$i].Length
}
foreach ($im in $imgs) { $bw.Write($im) }; $bw.Flush()
[IO.File]::WriteAllBytes("$root\agent\PCControl.Agent\app.ico", $ms.ToArray())
