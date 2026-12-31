# Motor de leitura (EraEPUB)

O Códice lê, pagina e desenha os livros com o EraEPUB, o motor de EPUB do ReadEra. Ele faz parte do The OpenReadEra Project, é baseado no CoolReader e é distribuído sob a GPL-2.0. O motor roda como um programa separado: o aplicativo o inicia e conversa com ele por dois pipes nomeados (FIFOs), do mesmo jeito que o ReadEra faz. Se o motor travar, só o processo dele cai, e o aplicativo o reinicia.

## Conteúdo

| Item | Função |
| --- | --- |
| `openreadera-src.zip` | Fontes do motor e das bibliotecas que ele usa, já com o patch abaixo aplicado. O CMake descompacta o arquivo em `openreadera/` na primeira configuração. |
| `openreadera-pdf-src.zip` | Fontes do EraPDF, o programa de PDF do ReadEra (MuPDF modificado, FreeType, jbig2dec e OpenJPEG em `erapdf/`, mais `jpeg-turbo/` e `orecrop/`), do mesmo commit do espelho. Usa o `orebridge` do outro arquivo. |
| `pdf/CMakeLists.txt` | Build do EraPDF como executável (`liberapdf.so` no Android), sem SIMD no libjpeg-turbo e no OpenJPEG. |
| `patches/` | Alterações feitas nas fontes originais. |
| `CMakeLists.txt`, `srcs.cmake`, `compat/` | Build do motor como executável, para Android, Linux e macOS. |
| `android/<abi>/liberaepub.so`, `liberapdf.so` | Motores compilados para o APK. É um executável com nome de biblioteca, para que o Android o instale na pasta de bibliotecas nativas, de onde aplicativos podem executar programas. |
| `build-android.ps1` | Recompila `android/` com o Android NDK. |
| `build-musl.sh` | Recompila `android/` em Linux ou macOS com o Zig, gerando executáveis estáticos. |

Os binários de `android/` foram gerados com `build-musl.sh`. Para usar uma build ligada à libc do Android, execute `.\engine\build-android.ps1` com `ANDROID_HOME` definido. O script usa o NDK e o CMake instalados pelo SDK Manager.

## Origem das fontes

- Espelho: <https://github.com/champignoom/OpenReadEra>, commit `664251abd5584b97b5c6941a3ef5e8856d2c0efc` (versão 21.12.11).
- Origem oficial: <https://readera.org/book-reader/OpenReadEra>.
- `patches/0001-footnotes-bool-return.patch` troca um `return NULL` por `return false` em uma função `bool`. Sem ele, compiladores clang recentes recusam o arquivo.

## Ajustes de compilação

- `-fno-delete-null-pointer-checks`: o código herdado do CoolReader chama métodos em ponteiros nulos e testa `this == NULL` dentro deles (`ldomNode::isNull`). Sem a opção, o otimizador remove esse teste e o motor trava ao abrir livros.
- `compat/ore_prelude.h` inclui cabeçalhos padrão que a libc do Android inclui indiretamente e que as outras plataformas não incluem.
- Quando não há zlib no sistema, o motor usa a cópia do zlib que acompanha o minizip.

## Testes

```powershell
# Linux ou macOS, com o motor compilado para a máquina:
cmake -S engine -B engine/build-host -G Ninja -DCMAKE_BUILD_TYPE=Release
cmake --build engine/build-host
CODICE_ERAEPUB=$PWD/engine/build-host/eraepub npm test
CODICE_ERAEPUB=$PWD/engine/build-host/eraepub CODICE_TEST_EPUB=livro.epub cargo test --manifest-path src-tauri/Cargo.toml
```

Sem `CODICE_ERAEPUB`, os testes do leitor são ignorados.

## PDF (14/12/2026)

O EraPDF fala o mesmo protocolo do EraEPUB, com os comandos de página fixa (`PAGE_INFO`, `SMART_CROP`, `PAGE_FREE`, a matriz de transformação no `PAGE_RENDER`). `src-tauri/src/era/pdf.rs` corta as margens brancas de cada página, encaixa a página na tela e converte as caixas de texto e de links para frações do bitmap. Os XPointers são `/page[N]/block[b]/line[l]/char[c]`; o EraPDF acrescenta `@x:y` aos que entrega, e o app tira esse sufixo, porque a busca de trechos (`RANGE_HITBOX`) compara sem ele. Os binários de `android/` foram gerados com o NDK (`build-android.ps1` compila os dois motores). O código antigo do MuPDF precisa de `-Wno-error=implicit-function-declaration` e afins nos clangs recentes.

## Windows

`build-windows.ps1` compila os dois motores com o Zig (`winget install zig.zig`, alvo `x86_64-windows-gnu`), usando o CMake, o Ninja e o `llvm-ar` do Android SDK, em `windows/eraepub-x86_64-pc-windows-msvc.exe` e `windows/erapdf-x86_64-pc-windows-msvc.exe`. O instalador do app os põe ao lado do executável.

- A ponte (`orebridge`) fica como está: o app cria dois pipes nomeados do Windows e passa os nomes (`\\.\pipe\...`) no lugar dos caminhos dos FIFOs; o `open()`, o `read()` e o `write()` da libc funcionam neles. `compat/windows/win_init.c` põe todos os arquivos em modo binário.
- `compat/windows/ore_win.h` é incluído antes de cada fonte C++: inclui o `<windows.h>` uma vez, tira a macro `ERROR` (que colide com `CRLog::ERROR`) e define `fdatasync` e `nice`. `StSocket_win.cpp` substitui os sockets Unix (o Códice sempre manda o caminho do livro), `sys/mman.h` lê o arquivo inteiro e `dlfcn.h` é vazio.
- `QT_GL=1`: o código do CoolReader para Windows desenha em bitmaps GDI, de baixo para cima. Essa definição só controla esse código e faz o motor usar memória comum, de cima para baixo, como no Android.
- `patches/0002-windows-file-stream.patch`: abrir arquivo por descritor no Windows (o ReadEra só escreveu a versão POSIX). O script aplica o patch se as fontes descompactadas ainda não o tiverem.
- `patches/0003-windows-light-hinting.patch`: no Windows, letras com o ajuste leve do FreeType (só na vertical) em vez das instruções de cada fonte, que deformam as letras em telas de baixa densidade. Aplicado do mesmo jeito.

## Licenças

O motor e as bibliotecas em `openreadera-src.zip` mantêm suas licenças, todas incluídas no arquivo: GPL-2.0 (EraEPUB e CoolReader), AGPL-3.0 (orebridge), FreeType, libjpeg, libpng, libwebp e zlib. Em `openreadera-pdf-src.zip`: AGPL-3.0 (EraPDF e MuPDF), FreeType, jbig2dec, OpenJPEG e libjpeg-turbo. Quem distribuir o APK precisa oferecer estas fontes. Mantê-las nesta pasta cumpre essa exigência.
