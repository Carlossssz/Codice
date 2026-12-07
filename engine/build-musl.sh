#!/bin/sh
# Static engine builds for Android made on Linux or macOS with Zig's musl
# toolchain (pip install ziglang). A static executable does not use Android's
# libc, and Android runs it from the app's native library folder.
# build-android.ps1 makes the equivalent builds with the Android NDK.
set -e
here=$(cd "$(dirname "$0")" && pwd)
mkdir -p "$here/zig"
for pair in aarch64-linux-musl:arm64-v8a x86_64-linux-musl:x86_64 arm-linux-musleabihf:armeabi-v7a; do
  target=${pair%%:*}; abi=${pair##*:}
  printf '#!/bin/sh\nexec python3 -m ziglang cc -target %s "$@"\n' "$target" > "$here/zig/cc-$target"
  printf '#!/bin/sh\nexec python3 -m ziglang c++ -target %s "$@"\n' "$target" > "$here/zig/cxx-$target"
  chmod +x "$here/zig/cc-$target" "$here/zig/cxx-$target"
  cmake -S "$here" -B "$here/build-$abi" -G Ninja -DCMAKE_BUILD_TYPE=Release \
    -DCMAKE_SYSTEM_NAME=Linux -DCMAKE_C_COMPILER="$here/zig/cc-$target" -DCMAKE_CXX_COMPILER="$here/zig/cxx-$target" \
    -DCODICE_STATIC=ON >/dev/null
  cmake --build "$here/build-$abi"
  mkdir -p "$here/android/$abi"
  cp "$here/build-$abi/eraepub" "$here/android/$abi/liberaepub.so"
done
