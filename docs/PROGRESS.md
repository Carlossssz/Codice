# Progresso — 3 de dezembro de 2026

O repositório começou vazio, sem commits. A primeira entrega investiga a viabilidade do leitor local. A aceitação do produto completo permanece aberta.

## Evidência de execução

| Verificação | Resultado observado |
| --- | --- |
| TypeScript e bundle Vite | Compilação de produção concluída no Windows |
| Metadados e capas | Três testes passaram no Edge headless, incluindo capas de EPUB 2 e 3 com caminhos codificados e arquivo sem container |
| Dependências JavaScript | Instalação auditada com zero alertas depois do override do analisador XML para a versão LTS 0.8.15 |
| Ambiente Windows | Rust e MSVC instalados. Executável de desenvolvimento com frontend embarcado compilado. |
| Android instalado | APK debug x86_64 iniciado no emulador Medium_Phone com janela visível. Importação de Dom Casmurro pelo seletor de arquivos do sistema, metadados, abertura e navegação confirmados. |
| Retomada no Android | Após navegar até 6 / 588, voltar à biblioteca, encerrar o processo Android e reabrir o título, o leitor voltou a 6 / 588 no mesmo layout. [Captura do emulador](evidencias/android-dom-casmurro.png). |
| Biblioteca Android | Layout aprovado instalado no emulador. Verificados menu lateral, menu de importação, reimportação pelo seletor nativo, busca, grade e lista, agrupamento por autor e série, favoritos, status de leitura e percentual após abrir o leitor. [Biblioteca](evidencias/android-biblioteca.png) · [Menu lateral](evidencias/android-menu-lateral.png) · [Importação](evidencias/android-menu-importar.png). |
| Leitor Android em tela cheia | Em *Dom Casmurro*, toques nas duas bordas e deslize avançaram ou voltaram uma página por vez. O toque central exibiu as barras e um toque na página as ocultou sem virar. Também foram verificados o modo sem margens, o círculo cromático com saturação e temperatura e a criação de predefinições que persistem após recarregar o app. [Tela cheia](evidencias/android-leitor-tela-cheia.png) · [Controles](evidencias/android-leitor-controles.png) · [Cores](evidencias/android-leitor-circulo-cromatico.png). |
| Navegação por posição no Android | A barra arrastável levou o leitor de *Dom Casmurro* da página 7 à 227 de 383. Também foram verificados os saltos para a primeira e a última página, a abertura pelo sumário e a persistência de marcadores e citações. O círculo cromático passou a ter apenas a barra de luminosidade. [Barra](evidencias/android-leitor-barra-arrastavel.png) · [Sumário](evidencias/android-leitor-indice.png) · [Citações](evidencias/android-leitor-citacoes.png). |
| Índice, marcador e aparências | No emulador, foi verificado que o índice em tela cheia abre com os grupos recolhidos, a contagem fica no centro do rodapé com o alfinete à direita e as alterações e exclusões de aparências persistem após recarregar o app. O cabeçalho segue a ordem Pesquisa, Capítulos e Aparência. [Índice](evidencias/android-leitor-indice.png) · [Rodapé](evidencias/android-leitor-rodape-centralizado.png) · [Aparências](evidencias/android-aparencias-editar-excluir.png). |
| Atalho para predefinições | Criar uma predefinição pelo leitor abre o formulário em Configurações → Aparências. A seta da tela e o botão Voltar do Android retornaram ao mesmo livro e página, e a predefinição criada apareceu no leitor. [Formulário](evidencias/android-criar-aparencia-pelo-leitor.png). |
| Paginação salva | A contagem fica no SQLite por livro e layout. Após encerrar o processo Android, *Dom Casmurro* abriu na mesma página com o mesmo total, sem executar a medição. Alterar o tamanho da fonte gerou um novo mapa sem invalidar o anterior. |
| Abrir EPUB pelo Android | Ao tocar em *Dom Casmurro* no app Arquivos, o Android abriu o Fólio diretamente. O livro voltou a uma página já lida e permaneceu com uma única entrada na biblioteca. [Captura do emulador](evidencias/android-epub-arquivos.png). |
| Prévias no leitor Android | O toque central abre as páginas vizinhas com o recorte da página original. Toques nas laterais e deslizes trocam as páginas de posição no carrossel. O toque central restaura a leitura em tela cheia. [Captura](evidencias/android-leitor-previas.png). |

## Implementação em avaliação

A interface possui catálogo em grade ou lista, filtro de leitura, pesquisa por título/autor, ordenação, importação e edição de metadados. O leitor usa EPUB.js com CFI, navegação paginada, busca, seleção, controles tipográficos e de cores. Os testes de metadados exercitam publicações geradas em memória.

## Aceitação pendente

Verificação de ponta a ponta nos aplicativos instalados, desempenho de arquivos grandes, coleções, temas por livro, fontes particulares, anotações, histórico, virada física 3D, widgets em launcher e pacotes de distribuição da versão local. Os testes de navegador cobrem somente o comportamento exercitado por cada caso.

O Android é a prioridade atual. Depois de concluir, validar e empacotar a versão local do Android, o trabalho passa para a versão local do Windows. A integração e os testes do Google Drive ficam para a última etapa. O roteiro está em [ROADMAP.md](ROADMAP.md).
