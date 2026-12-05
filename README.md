# Fólio

Leitor EPUB local para Windows e Android em desenvolvimento. O primeiro marco valida o motor de leitura, a importação e a restauração da posição. Veja o estado dos testes e das entregas em [docs/PROGRESS.md](docs/PROGRESS.md).

## Executar no Windows

Instale Node.js 22.12 ou superior, Rust estável com MSVC, as ferramentas C++ do Visual Studio com o Windows SDK e WebView2. Abra um terminal na pasta do projeto.

```powershell
npm ci
npm run tauri -- dev
```

O comando Tauri inicia o Vite e a aplicação instalada em modo de desenvolvimento. O botão **Importar EPUB** abre o seletor de arquivos. O catálogo mantém uma cópia privada para leitura offline. Clique em uma capa para ler. O comando avulso `npm run dev` serve o frontend e o harness de desenvolvimento, enquanto as operações da biblioteca dependem do processo nativo.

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

Os testes de navegador usam Edge instalado e perfis temporários em modo headless. A suíte gera os EPUBs de teste em memória. Os pacotes Android de distribuição precisam ser assinados com a chave do publicador. O teste de instalação nas plataformas integra os critérios de aceitação.

## Documentação

- [Arquitetura](docs/ARCHITECTURE.md)
- [Etapas de desenvolvimento](docs/ROADMAP.md)
- [Decisões técnicas](docs/TECHNICAL_DECISIONS.md)
- [Plano de testes](docs/TEST_PLAN.md)
- [Configuração futura do Drive](docs/GOOGLE_DRIVE.md)
