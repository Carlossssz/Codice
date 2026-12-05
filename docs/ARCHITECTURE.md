# Arquitetura do Fólio

A aplicação instalada executa a interface React em WebView2 ou Android System WebView. A biblioteca chama comandos Tauri tipados. O processo Rust controla a base SQLite, os arquivos privados e a validação de contêineres. A identidade de livro deriva dos bytes originais e independe do título ou do dispositivo.

## Importação e leitura

1. O seletor do sistema entrega um File. A interface verifica o tamanho antes de carregar os bytes e solicita a validação do contêiner ao Rust.
2. O importador lê o OPF para recuperar metadados e a capa. O backend verifica os bytes novamente no comando que efetivamente grava o livro.
3. O catálogo apresenta metadados indexados. Ao abrir um título, o adaptador solicita os bytes pelo identificador do livro. A tela de leitura recebe bytes e a última posição CFI.
4. O motor comunica mudanças de posição à biblioteca. A fila de gravações preserva a ordem e o fechamento aguarda a última gravação.

## Limites entre módulos

- `src/library` contém o adaptador IPC, extração de metadados e apresentação do catálogo.
- `src/reader` contém a integração com o motor e os controles de leitura.
- `src-tauri` possui a autoridade para manipular o catálogo e o diretório privado. A interface não recebe comandos SQL nem caminhos arbitrários.
- Sincronização e widget são módulos previstos. O sincronizador deverá consumir operações locais persistentes e aplicar um lote remoto em transação. O widget deverá receber uma projeção local de identificadores e capas, com seleção independente por instância.
