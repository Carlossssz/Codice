# Arquitetura do Fólio

A aplicação instalada executa a interface React em WebView2 ou Android System WebView. A biblioteca chama comandos Tauri tipados. O processo Rust controla a base SQLite, os arquivos privados e a validação de contêineres. A identidade de livro deriva dos bytes originais e independe do título ou do dispositivo.

## Importação e leitura

1. O seletor do sistema entrega um File. A interface verifica o tamanho antes de carregar os bytes e solicita a validação do contêiner ao Rust.
2. O importador lê o OPF para recuperar metadados e a capa. O backend verifica os bytes novamente no comando que efetivamente grava o livro.
3. O catálogo apresenta metadados indexados. Ao abrir um título, a tela de leitura recebe o identificador do livro e a última posição salva.
4. O processo Rust inicia o motor EraEPUB como programa separado e conversa com ele por dois FIFOs (`src-tauri/src/era`). O motor carrega a cópia privada do EPUB, monta o livro inteiro como um documento único e o divide em páginas para a largura, a altura e a tipografia atuais.
5. A tela de leitura recebe cada página como bitmap RGBA e a desenha em um canvas. Seleção, citações, busca e links usam as caixas de caracteres e os XPointers que o motor informa.
6. A posição é salva como JSON no formato do ReadEra: XPointer do primeiro caractere da página, número da página, total, proporção de leitura e o hash da configuração. Ao reabrir ou mudar a aparência, a página é encontrada de novo pelo XPointer; a proporção serve de reserva. A fila de gravações preserva a ordem e o fechamento aguarda a última gravação.

## Limites entre módulos

- `src/library` contém o adaptador IPC, extração de metadados e apresentação do catálogo.
- `src/reader` contém o cliente do motor (`era.ts`), o leitor e os controles de leitura.
- `src-tauri/src/era` inicia o motor, aplica o layout e traduz os comandos do leitor para o protocolo do OpenReadEra.
- `engine` contém as fontes do motor, o build e os executáveis para Android.
- `src-tauri` possui a autoridade para manipular o catálogo e o diretório privado. A interface não recebe comandos SQL nem caminhos arbitrários.
- Sincronização e widget são módulos previstos. O sincronizador deverá consumir operações locais persistentes e aplicar um lote remoto em transação. O widget deverá receber uma projeção local de identificadores e capas, com seleção independente por instância.
