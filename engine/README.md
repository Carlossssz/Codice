# Motor de leitura (EraEPUB)

O Códice lê, pagina e desenha os livros com o EraEPUB, o motor de EPUB do ReadEra. Ele faz parte do The OpenReadEra Project, é baseado no CoolReader e é distribuído sob a GPL-2.0. O motor roda como um programa separado: o aplicativo o inicia e conversa com ele por dois pipes nomeados (FIFOs), do mesmo jeito que o ReadEra faz. Se o motor travar, só o processo dele cai, e o aplicativo o reinicia.

## Conteúdo

| Item | Função |
| --- | --- |
| `openreadera-src.zip` | Fontes do motor e das bibliotecas que ele usa, já com o patch abaixo aplicado. O CMake descompacta o arquivo em `openreadera/` na primeira configuração. |
| `patches/` | Alterações feitas nas fontes originais. |
| `CMakeLists.txt`, `srcs.cmake`, `compat/` | Build do motor como executável, para Android, Linux e macOS. |
| `android/<abi>/liberaepub.so` | Motor compilado para o APK. É um executável com nome de biblioteca, para que o Android o instale na pasta de bibliotecas nativas, de onde aplicativos podem executar programas. |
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

## Windows

A ponte do OpenReadEra (`orebridge`) usa FIFOs POSIX. A versão Windows do Códice só vai abrir livros depois que essa ponte for portada para os pipes nomeados do Windows. Até lá, o leitor mostra que o motor não está disponível.

## Licenças

O motor e as bibliotecas em `openreadera-src.zip` mantêm suas licenças, todas incluídas no arquivo: GPL-2.0 (EraEPUB e CoolReader), AGPL-3.0 (orebridge), FreeType, libjpeg, libpng, libwebp e zlib. Quem distribuir o APK precisa oferecer estas fontes. Mantê-las nesta pasta cumpre essa exigência.
