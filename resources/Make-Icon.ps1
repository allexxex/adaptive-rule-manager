param([string]$Windres = 'windres.exe')
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Drawing
Push-Location -LiteralPath $PSScriptRoot
try {
    $sizes = @(16, 24, 32, 48, 64, 128, 256)
    $images = [Collections.Generic.List[byte[]]]::new()
    foreach ($size in $sizes) {
        $canvas = [Drawing.Bitmap]::new($size,$size)
        $g = [Drawing.Graphics]::FromImage($canvas)
        $g.SmoothingMode = [Drawing.Drawing2D.SmoothingMode]::AntiAlias
        $g.ScaleTransform($size/64.0,$size/64.0)
        $shape = [Drawing.Drawing2D.GraphicsPath]::new()
        $shape.AddArc(1,1,28,28,180,90)
        $shape.AddArc(35,1,28,28,270,90)
        $shape.AddArc(35,35,28,28,0,90)
        $shape.AddArc(1,35,28,28,90,90)
        $shape.CloseFigure()
        $teal = [Drawing.Drawing2D.LinearGradientBrush]::new([Drawing.Point]::new(0,0),[Drawing.Point]::new(64,64),[Drawing.Color]::FromArgb(18,180,156),[Drawing.Color]::FromArgb(0,104,100))
        $g.FillPath($teal,$shape)
        $pen = [Drawing.Pen]::new([Drawing.Color]::White,5)
        $pen.StartCap = $pen.EndCap = [Drawing.Drawing2D.LineCap]::Round
        $g.DrawLine($pen,18,16,18,47)
        $g.DrawBezier($pen,18,46,18,28,46,36,46,18)
        $g.FillEllipse([Drawing.Brushes]::White,11,9,14,14)
        $g.FillEllipse([Drawing.Brushes]::White,11,40,14,14)
        $g.FillEllipse([Drawing.Brushes]::White,39,9,14,14)
        $g.FillEllipse($teal,15,13,6,6)
        $g.FillEllipse($teal,43,13,6,6)
        $g.FillEllipse($teal,15,44,6,6)
        $png = [IO.MemoryStream]::new()
        $canvas.Save($png,[Drawing.Imaging.ImageFormat]::Png)
        $images.Add($png.ToArray())
        $png.Dispose()
        $shape.Dispose()
        $pen.Dispose()
        $teal.Dispose()
        $g.Dispose()
        $canvas.Dispose()
    }
    $writer=[IO.BinaryWriter]::new([IO.File]::Create((Join-Path $PSScriptRoot 'manager.ico')))
    try {
        $writer.Write([uint16]0)
        $writer.Write([uint16]1)
        $writer.Write([uint16]$images.Count)
        $offset=6+16*$images.Count
        for ($i=0;$i -lt $sizes.Count;$i++) {
            $writer.Write([byte]($sizes[$i] % 256))
            $writer.Write([byte]($sizes[$i] % 256))
            $writer.Write([uint16]0)
            $writer.Write([uint16]1)
            $writer.Write([uint16]32)
            $writer.Write([uint32]$images[$i].Length)
            $writer.Write([uint32]$offset)
            $offset+=$images[$i].Length
        }
        foreach ($data in $images) { $writer.Write($data) }
    } finally { $writer.Dispose() }
    [IO.File]::WriteAllBytes((Join-Path $PSScriptRoot '../web/manager.png'),$images[4])
    & $Windres -i manager.rc -O coff -o ../manager_windows_amd64.syso
    if ($LASTEXITCODE) { throw 'Compiling the application icon failed' }
} finally { Pop-Location }
