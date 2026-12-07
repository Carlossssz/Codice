# Fólio

Leitor EPUB local para Windows e Android em desenvolvimento. O primeiro marco valida o motor de leitura, a importação e a restauração da posição. Veja o estado dos testes e das entregas em [docs/PROGRESS.md](docs/PROGRESS.md).

## Executar no Windows

Instale Node.js 22.12 ou superior, Rust estável com MSVC, as ferramentas C++ do Visual Studio com o Windows SDK e WebView2. Abra um terminal na pasta do projeto.

```powershell
npm ci
npm run tauri -- dev
```

O comando Tauri inicia o Vite e a aplicação instalada em modo de desenvolvimento. O botão **Importar EPUB** abre o seletor de arquivos. O catálogo mantém uma cópia privada para leitura offline. Clique em uma capa para ler. O comando avulso `npm run dev` serve o frontend e o harness de desenvolvimento, enquanto as operações da biblioteca dependem do processo nativo.

## Motor de leitura

O leitor usa o EraEPUB, o motor de EPUB do ReadEra (The OpenReadEra Project, GPL-2.0). Ele lê o livro, monta todas as páginas e as desenha como imagens. O motor fica em `engine/`, com as fontes e os executáveis para Android. O Gradle inclui esses executáveis no APK. No Windows, o motor ainda não está disponível.

## Executar no Android

Configure Android Studio, JDK, SDK, platform-tools, NDK e as variáveis JAVA_HOME, ANDROID_HOME e NDK_HOME. Instale os alvos Rust do Android e conecte o emulador ou aparelho em modo de desenvolvimento. [Pré-requisitos do Tauri](https://v2.tauri.app/start/prerequisites/)

```powershell
rustup target add aarch64-linux-android armv7-linux-androideabi i686-linux-android x86_64-linux-android
npm run tauri -- android init
npm run tauri -- android dev
```

Execute android init apenas quando o projeto Gradle ainda precisar ser gerado.

## Verificar e empacotar

```powershell
npm run build
npm test
cargo test --manifest-path src-tauri/Cargo.toml
npm run tauri -- build
npm run tauri -- android build --apk --aab
```

Os testes do leitor abrem os EPUBs gerados em memória com o motor real, por meio de uma ponte de teste. Eles precisam de `CODICE_ERAEPUB` apontando para um motor compilado para a máquina e são ignorados sem essa variável (veja [engine/README.md](engine/README.md)). Os testes usam o Edge instalado; `PLAYWRIGHT_CHANNEL` escolhe outro navegador. Os pacotes Android de distribuição precisam ser assinados com a chave do publicador. O teste de instalação nas plataformas integra os critérios de aceitação.

## Documentação

- [Arquitetura](docs/ARCHITECTURE.md)
- [Etapas de desenvolvimento](docs/ROADMAP.md)
- [Decisões técnicas](docs/TECHNICAL_DECISIONS.md)
- [Plano de testes](docs/TEST_PLAN.md)
- [Configuração futura do Drive](docs/GOOGLE_DRIVE.md)
- [Motor de leitura EraEPUB](engine/README.md)

## Licença

O Códice é software livre, sob a [GNU GPL versão 3](LICENSE). O motor de leitura em `engine/` mantém as licenças originais: EraEPUB sob a GPL-2.0 e orebridge sob a AGPL-3.0. Ele roda como programa separado, e os detalhes estão em [engine/README.md](engine/README.md). A fonte Gelasio, em `src-tauri/fonts`, usa a SIL Open Font License.

Dúvidas, erros e sugestões: [issues do projeto](https://github.com/Carlossssz/Codice/issues).
