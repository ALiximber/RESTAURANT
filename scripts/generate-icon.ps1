$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Drawing
$assetDirectory = Join-Path $PSScriptRoot '../build'
New-Item -ItemType Directory -Force -Path $assetDirectory | Out-Null
$bitmap = New-Object System.Drawing.Bitmap 256, 256
$graphics = [System.Drawing.Graphics]::FromImage($bitmap)
$graphics.SmoothingMode = [System.Drawing.Drawing2D.SmoothingMode]::AntiAlias
$path = New-Object System.Drawing.Drawing2D.GraphicsPath
$path.AddArc(0, 0, 96, 96, 180, 90)
$path.AddArc(160, 0, 96, 96, 270, 90)
$path.AddArc(160, 160, 96, 96, 0, 90)
$path.AddArc(0, 160, 96, 96, 90, 90)
$path.CloseFigure()
$brush = New-Object System.Drawing.SolidBrush ([System.Drawing.Color]::FromArgb(19, 109, 96))
$graphics.FillPath($brush, $path)
$pen = New-Object System.Drawing.Pen ([System.Drawing.Color]::White), 13
$pen.StartCap = [System.Drawing.Drawing2D.LineCap]::Round
$pen.EndCap = [System.Drawing.Drawing2D.LineCap]::Round
$graphics.DrawLine($pen, 80, 65, 80, 109)
$graphics.DrawLine($pen, 101, 65, 101, 187)
$graphics.DrawLine($pen, 122, 65, 122, 109)
$graphics.DrawArc($pen, 80, 88, 42, 42, 0, 180)
$graphics.DrawLine($pen, 173, 65, 173, 187)
$graphics.DrawLine($pen, 153, 75, 153, 125)
$graphics.DrawLine($pen, 153, 125, 173, 125)
$graphics.DrawLine($pen, 153, 75, 173, 65)
$stream = New-Object System.IO.MemoryStream
$bitmap.Save($stream, [System.Drawing.Imaging.ImageFormat]::Png)
$bytes = $stream.ToArray()
$target = Join-Path $assetDirectory 'icon.ico'
$file = [System.IO.File]::Create($target)
$writer = New-Object System.IO.BinaryWriter $file
$writer.Write([uint16]0); $writer.Write([uint16]1); $writer.Write([uint16]1)
$writer.Write([byte]0); $writer.Write([byte]0); $writer.Write([byte]0); $writer.Write([byte]0)
$writer.Write([uint16]1); $writer.Write([uint16]32)
$writer.Write([uint32]$bytes.Length); $writer.Write([uint32]22); $writer.Write($bytes)
$writer.Dispose(); $file.Dispose(); $stream.Dispose(); $pen.Dispose(); $brush.Dispose(); $path.Dispose(); $graphics.Dispose(); $bitmap.Dispose()
Write-Output "Icon created: $target"
