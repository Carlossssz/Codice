# Compila os motores do Windows, eraepub.exe (EPUB) e erapdf.exe (PDF), em
# engine/windows/, com o clang do Zig e a MinGW-w64 (winget install zig.zig).
# Os nomes levam o "target triple" que o Tauri pede para programas que vão
# junto do app (externalBin em src-tauri/tauri.windows.conf.json); o
# instalador os põe ao lado do Códice.exe, onde o app os procura.
#
# Requer: Zig, e o CMake e o NDK do Android SDK (para o Ninja e o llvm-ar).
# Ferramentas nativas escrevem avisos no stderr: as falhas são vistas pelo
# código de saída.
$ErrorActionPreference = 'Continue'
$here = $PSScriptRoot
$root = Split-Path $here -Parent
$zig = (Get-Command zig -ErrorAction SilentlyContinue).Source
if (-not $zig) {
  $zig = Get-ChildItem "$env:LOCALAPPDATA\Microsoft\WinGet\Packages\zig.zig_*\*\zig.exe" -ErrorAction SilentlyContinue | Select-Object -First 1 -ExpandProperty FullName
}
if (-not $zig) { throw 'Zig não encontrado. Instale com: winget install zig.zig' }
$sdk = if ($env:ANDROID_HOME) { $env:ANDROID_HOME } elseif ($env:ANDROID_SDK_ROOT) { $env:ANDROID_SDK_ROOT } else { "$env:LOCALAPPDATA\Android\Sdk" }
$cmakeDir = Get-ChildItem (Join-Path $sdk 'cmake') -Directory | Sort-Object Name -Descending | Select-Object -First 1
$cmake = Join-Path $cmakeDir.FullName 'bin/cmake.exe'
$ninja = Join-Path $cmakeDir.FullName 'bin/ninja.exe'
$ndk = Get-ChildItem (Join-Path $sdk 'ndk') -Directory | Sort-Object Name -Descending | Select-Object -First 1
$llvm = Get-ChildItem (Join-Path $ndk.FullName 'toolchains/llvm/prebuilt/*/bin') | Select-Object -First 1
$toolchain = Join-Path $here 'compat/windows/zig-toolchain.cmake'
$common = @('-G', 'Ninja', "-DCMAKE_MAKE_PROGRAM=$ninja", '-DCMAKE_BUILD_TYPE=Release', "-DCMAKE_TOOLCHAIN_FILE=$toolchain",
  "-DZIG=$($zig -replace '\\','/')", "-DLLVM_AR=$(Join-Path $llvm.FullName 'llvm-ar.exe')", "-DLLVM_RANLIB=$(Join-Path $llvm.FullName 'llvm-ranlib.exe')")
$out = Join-Path $here 'windows'
New-Item -ItemType Directory -Force $out | Out-Null

foreach ($job in @(@{ src = $here; build = 'build-win'; exe = 'eraepub.exe' }, @{ src = (Join-Path $here 'pdf'); build = 'build-pdf-win'; exe = 'erapdf.exe' })) {
  $build = Join-Path $here $job.build
  & $cmake -S $job.src -B $build @common
  if ($LASTEXITCODE) { throw "Falha ao configurar $($job.exe)." }
  # As fontes são descompactadas na configuração; o leitor de arquivos do
  # CoolReader precisa de um ajuste para o Windows (patches/0002).
  $stream = Join-Path $here 'openreadera/eraepub/src/lvstream.cpp'
  if (-not (Select-String -Path $stream -Pattern '_get_osfhandle' -Quiet)) {
    git -C $root apply --directory=engine/openreadera engine/patches/0002-windows-file-stream.patch
    if ($LASTEXITCODE) { throw 'Falha ao aplicar patches/0002-windows-file-stream.patch.' }
  }
  # Letras com ajuste leve à grade de pixels: o das próprias fontes as
  # deforma na densidade de uma tela de PC (patches/0003).
  $fonts = Join-Path $here 'openreadera/eraepub/include/lvfntman.h'
  if (-not (Select-String -Path $fonts -Pattern 'HINTING_MODE_LIGHT' -Quiet)) {
    git -C $root apply --directory=engine/openreadera engine/patches/0003-windows-light-hinting.patch
    if ($LASTEXITCODE) { throw 'Falha ao aplicar patches/0003-windows-light-hinting.patch.' }
  }
  & $cmake --build $build
  if ($LASTEXITCODE) { throw "Falha ao compilar $($job.exe)." }
  $name = $job.exe -replace '\.exe$', '-x86_64-pc-windows-msvc.exe'
  Copy-Item (Join-Path $build $job.exe) (Join-Path $out $name) -Force -ErrorAction Stop
  Write-Host "Pronto: $out\$name"
}
