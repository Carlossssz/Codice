# Builds the EraEPUB engine for Android with the NDK, one executable per ABI,
# into engine/android/<abi>/liberaepub.so, and EraPDF into liberapdf.so. Gradle packs that folder into the
# APK as native libraries (see src-tauri/gen/android/app/build.gradle.kts).
#
# The folder already holds static builds made with Zig (build-musl.sh). Run
# this script to replace them with NDK builds linked against Android's libc.
#
# Requires: Android SDK with "NDK (Side by side)" and "CMake" installed, and
# ANDROID_HOME (or ANDROID_SDK_ROOT) set. NDK_HOME is used when present.
$ErrorActionPreference = 'Stop'
$here = $PSScriptRoot
$sdk = if ($env:ANDROID_HOME) { $env:ANDROID_HOME } else { $env:ANDROID_SDK_ROOT }
if (-not $sdk) { throw 'Defina ANDROID_HOME com a pasta do Android SDK.' }
$ndk = if ($env:NDK_HOME) { $env:NDK_HOME } else {
  (Get-ChildItem (Join-Path $sdk 'ndk') -Directory | Sort-Object Name -Descending | Select-Object -First 1).FullName
}
if (-not $ndk -or -not (Test-Path (Join-Path $ndk 'build/cmake/android.toolchain.cmake'))) { throw 'NDK não encontrado. Instale-o pelo SDK Manager.' }
$cmakeDir = Get-ChildItem (Join-Path $sdk 'cmake') -Directory | Sort-Object Name -Descending | Select-Object -First 1
if (-not $cmakeDir) { throw 'CMake do SDK não encontrado. Instale-o pelo SDK Manager.' }
$cmake = Join-Path $cmakeDir.FullName 'bin/cmake.exe'
$ninja = Join-Path $cmakeDir.FullName 'bin/ninja.exe'

foreach ($abi in 'arm64-v8a', 'armeabi-v7a', 'x86_64') {
  $build = Join-Path $here "build-$abi"
  & $cmake -S $here -B $build -G Ninja "-DCMAKE_MAKE_PROGRAM=$ninja" -DCMAKE_BUILD_TYPE=Release `
    "-DCMAKE_TOOLCHAIN_FILE=$ndk/build/cmake/android.toolchain.cmake" "-DANDROID_ABI=$abi" `
    -DANDROID_PLATFORM=android-24 -DANDROID_STL=c++_static
  if ($LASTEXITCODE) { throw "Falha ao configurar $abi." }
  & $cmake --build $build
  if ($LASTEXITCODE) { throw "Falha ao compilar $abi." }
  $out = Join-Path $here "android/$abi"
  New-Item -ItemType Directory -Force $out | Out-Null
  Copy-Item (Join-Path $build 'liberaepub.so') (Join-Path $out 'liberaepub.so') -Force
  Write-Host "Motor pronto: $out\liberaepub.so"

  # EraPDF (PDF), from pdf/ and openreadera-pdf-src.zip.
  $pdfBuild = Join-Path $here "build-pdf-$abi"
  & $cmake -S (Join-Path $here 'pdf') -B $pdfBuild -G Ninja "-DCMAKE_MAKE_PROGRAM=$ninja" -DCMAKE_BUILD_TYPE=Release `
    "-DCMAKE_TOOLCHAIN_FILE=$ndk/build/cmake/android.toolchain.cmake" "-DANDROID_ABI=$abi" `
    -DANDROID_PLATFORM=android-24 -DANDROID_STL=c++_static
  if ($LASTEXITCODE) { throw "Falha ao configurar o EraPDF para $abi." }
  & $cmake --build $pdfBuild
  if ($LASTEXITCODE) { throw "Falha ao compilar o EraPDF para $abi." }
  $strip = Get-ChildItem (Join-Path $ndk 'toolchains/llvm/prebuilt/*/bin/llvm-strip*') | Select-Object -First 1
  & $strip.FullName -o (Join-Path $out 'liberapdf.so') (Join-Path $pdfBuild 'liberapdf.so')
  Write-Host "EraPDF pronto: $out\liberapdf.so"
}
