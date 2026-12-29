$ErrorActionPreference = 'Stop'
$font = Join-Path $env:RUNNER_TEMP 'NotoSansCJKsc-Regular.otf'
gh api repos/notofonts/noto-cjk/git/blobs/dc15562470b4f842321894787a0d066879ccff8b -H 'Accept: application/vnd.github.raw+json' > $font
if ($LASTEXITCODE -ne 0 -or (Get-FileHash -LiteralPath $font).Hash -ne '2c76254f6fc379fddfce0a7e84fb5385bb135d3e399294f6eeb6680d0365b74b') { throw 'Invalid CJK font' }
Add-Type -Namespace Dsh -Name Fonts -MemberDefinition @'
[System.Runtime.InteropServices.DllImport("gdi32.dll", CharSet = System.Runtime.InteropServices.CharSet.Unicode)]
public static extern int AddFontResource(string path);
'@
if ([Dsh.Fonts]::AddFontResource($font) -lt 1) { throw 'CJK font unavailable' }
$key = 'HKCU:\Software\Microsoft\Windows NT\CurrentVersion\Fonts'
if (-not (Test-Path -LiteralPath $key)) { New-Item -Path $key -Force | Out-Null }
New-ItemProperty -Path $key -Name 'Noto Sans CJK SC (OpenType)' -Value $font -Force | Out-Null
