# Publica uma versão do Códice (Android e Windows) como atualização do app.
#
#   .\scripts\release.ps1 0.2.0            # muda a versão, compila e publica
#   .\scripts\release.ps1 0.2.0 -NoPublish # só muda a versão e compila
#
# As novidades ficam em docs/releases/<versão>.md: é o texto da janela
# "Nova versão" no app (linhas com "- " viram itens). O APK é assinado com a
# chave de src-tauri/gen/android/keystore.properties, a mesma do app
# instalado, e vai para um GitHub Release "v<versão>", que o app consulta.
# Publicar exige o GitHub CLI autenticado (gh auth login).
param(
  [Parameter(Mandatory = $true)][string]$Version,
  [switch]$NoPublish
)
$ErrorActionPreference = 'Stop'
$root = Split-Path $PSScriptRoot -Parent
Set-Location $root

if ($Version -notmatch '^\d+\.\d+\.\d+$') { throw "Versão inválida: $Version (use 1.2.3)" }
$notes = Join-Path $root "docs/releases/$Version.md"
if (-not (Test-Path $notes)) { throw "Faltam as novidades em docs/releases/$Version.md" }
if (-not (Test-Path (Join-Path $root 'src-tauri/gen/android/keystore.properties'))) {
  throw 'Falta src-tauri/gen/android/keystore.properties (a chave que assina as atualizações).'
}
if (-not $NoPublish -and -not (Get-Command gh -ErrorAction SilentlyContinue)) {
  throw 'O GitHub CLI não está instalado: winget install GitHub.cli e depois gh auth login.'
}

function Set-Version([string]$file) {
  $path = Join-Path $root $file
  $text = [IO.File]::ReadAllText($path)
  $changed = [regex]::new('"version":\s*"[^"]*"').Replace($text, "`"version`": `"$Version`"", 1)
  [IO.File]::WriteAllText($path, $changed, (New-Object Text.UTF8Encoding $false))
}
Set-Version 'src-tauri/tauri.conf.json'
Set-Version 'package.json'

# O PowerShell 5.1 trata o stderr de programas como erro: só o código de saída vale.
$ErrorActionPreference = 'Continue'
# arm64 para celulares; x86_64 para Chromebooks, emuladores e o emulador de testes
# (o código ARM traduzido trava o motor ao iniciar).
npm run tauri -- android build --apk --target aarch64 x86_64
$ErrorActionPreference = 'Stop'
if ($LASTEXITCODE -ne 0) { throw 'A compilação falhou.' }

$built = Join-Path $root 'src-tauri/gen/android/app/build/outputs/apk/universal/release/app-universal-release.apk'
if (-not (Test-Path $built)) { throw "APK não encontrado: $built" }
$out = Join-Path $root 'src-tauri/gen/android/app/build/outputs/release'
New-Item -ItemType Directory -Force $out | Out-Null
# Nomes fixos: o app baixa releases/download/v<versão>/codice.apk e notes.md.
$apk = Join-Path $out "codice.apk"
Copy-Item $built $apk -Force
$notesAsset = Join-Path $out "notes.md"
# notes.md junta as novidades das últimas versões, da mais nova para a mais
# antiga, cada uma sob "## Versão X.Y.Z": o app mostra só as que são mais
# novas que a instalada. A 0.2.0, a primeira que se atualiza sozinha, fica de
# fora (quem a tem já a conhece) e mostra o arquivo inteiro.
$byNumber = { param($v) $p = $v.Split('.'); [int]$p[0] * 1000000 + [int]$p[1] * 1000 + [int]$p[2] }
$newest = & $byNumber $Version
$sections = Get-ChildItem (Join-Path $root 'docs/releases') -Filter '*.md' |
  Where-Object { $_.BaseName -match '^\d+\.\d+\.\d+$' } |
  Where-Object { (& $byNumber $_.BaseName) -gt (& $byNumber '0.2.0') -and (& $byNumber $_.BaseName) -le $newest } |
  Sort-Object { & $byNumber $_.BaseName } -Descending |
  Select-Object -First 10 |
  ForEach-Object { "## Versão $($_.BaseName)`n" + [IO.File]::ReadAllText($_.FullName, [Text.Encoding]::UTF8).Trim() }
[IO.File]::WriteAllText($notesAsset, ($sections -join "`n`n") + "`n", (New-Object Text.UTF8Encoding $false))
Write-Host "APK: $apk"

# Windows: o instalador (NSIS), com os motores ao lado do app. O app do
# Windows baixa releases/download/v<versão>/codice-setup.exe.
if (-not (Test-Path (Join-Path $root 'engine/windows/eraepub-x86_64-pc-windows-msvc.exe'))) {
  & (Join-Path $root 'engine/build-windows.ps1')
}
$ErrorActionPreference = 'Continue'
npm run tauri -- build --bundles nsis
$ErrorActionPreference = 'Stop'
if ($LASTEXITCODE -ne 0) { throw 'A compilação do Windows falhou.' }
$setupBuilt = Get-ChildItem (Join-Path $root 'src-tauri/target/release/bundle/nsis') -Filter "*_$($Version)_x64-setup.exe" | Select-Object -First 1
if (-not $setupBuilt) { throw 'Instalador do Windows não encontrado.' }
$setup = Join-Path $out 'codice-setup.exe'
Copy-Item $setupBuilt.FullName $setup -Force
Write-Host "Windows: $setup"

if ($NoPublish) { return }
$ErrorActionPreference = 'Continue'
gh release create "v$Version" $apk $setup $notesAsset --repo Carlossssz/Codice --title "Códice $Version" --notes-file $notes
if ($LASTEXITCODE -ne 0) { throw 'O GitHub Release não foi criado.' }
Write-Host "Publicado: v$Version"
