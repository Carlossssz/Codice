# Progresso — 6 de dezembro de 2026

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

## Troca do motor: EraEPUB (6 de dezembro de 2026)

O leitor deixou de usar o epub.js. As páginas agora vêm do EraEPUB, o motor do ReadEra (veja [TECHNICAL_DECISIONS.md](TECHNICAL_DECISIONS.md) e [engine/README.md](../engine/README.md)).

| Verificação | Resultado observado |
| --- | --- |
| Motor | Compilado a partir das fontes do OpenReadEra para Linux e para Android (arm64-v8a, armeabi-v7a e x86_64, estáticos). As três builds Android abriram, paginaram e resolveram XPointers em testes executados com QEMU. |
| Cliente Rust | `cargo test` passou, incluindo um teste com o motor real: abertura, desenho, XPointer da página e nova paginação após mudar a fonte. |
| Leitor no navegador | Os 7 testes de `tests/reader.test.mjs` passaram com o motor real: abertura de EPUB 2 e 3, virada por toque e deslize, restauração pelo XPointer, nova paginação mantendo o trecho, busca no terceiro capítulo, barra de páginas, seleção por toque longo com citação destacada e contagem em uma e duas páginas. |
| Android instalado (Redmi, USB) | Passou no aparelho físico, veja a seção abaixo. No emulador x86_64 ainda não foi repetido. |
| Windows | Pendente: portar a ponte do motor para os pipes nomeados do Windows. |

## Teste no celular por USB (6 de dezembro de 2026)

Aparelho: Redmi Note 11 (2201117TG, `spes`), Android 13, arm64-v8a, tela de 1080 × 2400. Foi instalado o APK de depuração (`tauri android build --debug --target aarch64 --apk`, `adb install -r`). Antes disso, `npm install`, `npm run build`, `npm test` e `cargo test` (13 testes) passaram. Os toques são reais, enviados com `adb shell input`. O Playwright lê a WebView pelo CDP (`adb forward` para `webview_devtools_remote_<pid>`) e consulta o motor pelos comandos `era_*`. O roteiro está em `tests/android-usb.mjs`. Ele importa um livro de teste pelo seletor do Android e, no fim, remove o livro e restaura as preferências.

| Verificação | Resultado observado |
| --- | --- |
| Motor no aparelho | O `liberaepub.so` musl (estático) iniciou como processo separado em todas as aberturas, sem recompilar com o NDK. Um livro real (*O retrato de Dorian Gray*, 604 páginas) abriu em cerca de 1 s na posição salva, sem alterá-la. O logcat não registrou `Fatal signal`, `SIGSEGV` nem ANR. As saídas do processo do motor coincidem com os momentos em que o app foi encerrado ou reinstalado. [Livro real](evidencias/android-usb-13-livro-real.png) |
| Virar páginas | Dois toques na borda direita, um na esquerda, dois deslizes para a esquerda e um para a direita: cada gesto andou exatamente uma página no sentido certo. [Toque](evidencias/android-usb-02-toque-borda.png) · [Deslize](evidencias/android-usb-03-deslizar.png) |
| Fechar e reabrir | Voltar à biblioteca, encerrar o processo (`am force-stop`) e reabrir: mesma página e mesmo texto. [Reaberto](evidencias/android-usb-04-reaberto.png) |
| Fonte e tamanho | Ao trocar para "Sem serifa" e mudar o tamanho de 12 para 16 px, o XPointer salvo continua na página mostrada. Ida e volta (+4 e −4) volta à mesma página. [Aparência](evidencias/android-usb-05-aparencia.png) · [Depois](evidencias/android-usb-06-fonte-tamanho.png) |
| Busca | "Trecho 40 do capítulo 2" teve 1 resultado, destacado na página com o painel aberto. Ao tocar no resultado, a página certa abriu (como na versão anterior, o destaque some quando o painel fecha). [Busca](evidencias/android-usb-07-busca.png) · [Resultado](evidencias/android-usb-08-resultado-busca.png) |
| Seleção e citação | O toque longo selecionou uma palavra com as duas alças e abriu o menu (Copiar, Pesquisar na Web, cores). "Amarelo" salvou a citação, que aparece destacada na página e na aba Citações do índice. [Seleção](evidencias/android-usb-09-selecao.png) · [Salva](evidencias/android-usb-10-citacao-salva.png) · [Índice](evidencias/android-usb-11-indice-citacoes.png) |
| Duas páginas | Ao passar de uma para duas páginas, o mesmo trecho ficou na tela e a contagem foi de 15 para 36 páginas simples. [Duas páginas](evidencias/android-usb-12-duas-paginas.png) · [Uma página](evidencias/android-usb-01-uma-pagina.png) |
| Visual | Barras, prévias, rodapé com contagem, painel de Aparência (sem "Espaço entre letras"), menu de seleção e índice seguem o design atual. Nenhum arquivo de interface foi alterado. |

**Defeito encontrado e corrigido:** mudar o tamanho da fonte várias vezes seguidas, ou ir e voltar, fazia a leitura recuar. No aparelho, a posição foi da página 13 para a 5 em quatro trocas, e a posição errada era salva. Havia duas causas em `src/reader/Reader.tsx`:

1. Uma resposta de `era.pageXPath` pedida para um layout podia chegar depois de o motor já ter recebido o layout seguinte. Ela trazia o XPointer de outra página. Agora cada sessão guarda o número do `era.open` que a criou (`epoch`), e respostas de outro layout são descartadas.
2. A cada novo layout, a âncora passava a ser o início da página de chegada, que fica um pouco antes. Agora a âncora anterior é mantida até o leitor virar a página, como no ReadEra.

Depois da correção, 8 de 8 trocas (espaçadas e rápidas) mantiveram a posição, e a ida e volta voltou à mesma página.

**Tempo de abertura:** medido no Redmi, o motor leva cerca de 1,0–1,3 s para abrir e paginar o livro inteiro (*Nárnia*, *Duna*), ~90 ms para desenhar uma página e 450–710 ms para paginar de novo depois de uma troca de fonte. Ao abrir, a área da página ficava 8 px mais estreita uns 30 ms depois de montada, e o leitor já tinha começado a paginar com a largura antiga. Com isso o livro era paginado duas vezes. Agora a primeira paginação espera 50 ms. A segunda abertura de *Duna* caiu de 2,27 s para 1,61 s e a de *Nárnia* para 1,43 s. O que sobra é o tempo do próprio motor.

**Capítulos dentro das partes (regressão corrigida):** o sumário de *Duna* só lista "Livro primeiro", "Livro segundo" e "Livro terceiro". Com o epub.js, o índice acrescentava "Capítulo 1, 2…" sob essas partes, um para cada arquivo do livro até a próxima entrada. Essa regra se perdeu na troca do motor. Agora ela está em `withSections` (`src/reader/era.ts`), que usa a página de início de cada arquivo (`/body/DocFragment[N]`) informada pelo motor. A regra vale para entradas sem subitens chamadas Livro, Parte, Volume, Tomo, Book ou Part. Um livro sem sumário ganha um capítulo por arquivo. No Redmi, o índice de *Duna* passou a mostrar 22, 15 e 11 capítulos nas três partes, que é a divisão do original. Os rótulos de citações e marcadores continuam com o título do sumário do livro. [Índice](evidencias/android-usb-14-indice-capitulos.png)

## Implementação

A interface possui catálogo em grade ou lista, filtro de leitura, pesquisa por título/autor, ordenação, importação e edição de metadados. O leitor desenha as páginas do EraEPUB em canvas. Ele tem navegação paginada global, busca, seleção, citações destacadas, links internos, controles tipográficos e de cores. A posição é salva por XPointer.

## Aceitação pendente

Verificação de ponta a ponta nos aplicativos instalados, desempenho de arquivos grandes, coleções, temas por livro, fontes particulares, anotações, histórico, virada física 3D, widgets em launcher e pacotes de distribuição da versão local. Os testes de navegador cobrem somente o comportamento exercitado por cada caso.

O Android é a prioridade atual. Depois de concluir, validar e empacotar a versão local do Android, o trabalho passa para a versão local do Windows. A integração e os testes do Google Drive ficam para a última etapa. O roteiro está em [ROADMAP.md](ROADMAP.md).
