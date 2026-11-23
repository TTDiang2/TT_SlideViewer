Add-Type -AssemblyName System.Drawing
$S = 1024
$bmp = New-Object System.Drawing.Bitmap($S, $S)
$g = [System.Drawing.Graphics]::FromImage($bmp)
$g.SmoothingMode = [System.Drawing.Drawing2D.SmoothingMode]::AntiAlias
$g.TextRenderingHint = [System.Drawing.Text.TextRenderingHint]::AntiAliasGridFit
$g.Clear([System.Drawing.Color]::Transparent)

# rounded square, dark graphite
$r = 200
$path = New-Object System.Drawing.Drawing2D.GraphicsPath
$path.AddArc(0, 0, $r, $r, 180, 90)
$path.AddArc($S - $r, 0, $r, $r, 270, 90)
$path.AddArc($S - $r, $S - $r, $r, $r, 0, 90)
$path.AddArc(0, $S - $r, $r, $r, 90, 90)
$path.CloseFigure()
$bg = New-Object System.Drawing.SolidBrush([System.Drawing.Color]::FromArgb(255, 27, 27, 30))
$g.FillPath($bg, $path)

# thin gold rule under the monogram, echoing the app's accent
$gold = [System.Drawing.Color]::FromArgb(255, 201, 162, 39)
$pen = New-Object System.Drawing.Pen($gold, 10)
$g.DrawLine($pen, 300, 690, 724, 690)

$font = New-Object System.Drawing.Font('Segoe UI Semibold', 320, [System.Drawing.FontStyle]::Regular, [System.Drawing.GraphicsUnit]::Pixel)
$fmt = New-Object System.Drawing.StringFormat
$fmt.Alignment = [System.Drawing.StringAlignment]::Center
$fmt.LineAlignment = [System.Drawing.StringAlignment]::Center
$rect = New-Object System.Drawing.RectangleF(0, -30, $S, $S)
$brush = New-Object System.Drawing.SolidBrush($gold)
$g.DrawString('TT', $font, $brush, $rect, $fmt)

$g.Dispose()
$bmp.Save((Join-Path $PSScriptRoot 'app-icon.png'), [System.Drawing.Imaging.ImageFormat]::Png)
$bmp.Dispose()
Write-Output 'wrote app-icon.png'
