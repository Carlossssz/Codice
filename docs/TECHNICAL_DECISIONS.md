# Decisões técnicas

## Motor de leitura: EraEPUB

A engenharia reversa do ReadEra (APK 26.11.06) mostrou que o aplicativo lê EPUB com o EraEPUB, um programa nativo do The OpenReadEra Project baseado no CoolReader e distribuído sob a GPL-2.0. A camada Java do ReadEra configura o motor (fonte, tamanho, entrelinha, margens, alinhamento, hifenização, colunas, cores), pede páginas como bitmaps e guarda a posição como XPointer, acompanhado da proporção de leitura e de um hash da configuração. O Códice passou a usar o mesmo motor e o mesmo modelo de posição no lugar do epub.js.

- O motor roda em processo separado e se comunica por FIFOs, como no ReadEra. Uma falha dentro dele não derruba o aplicativo, e o cliente reinicia o motor e repete o pedido.
- A paginação é global: o livro inteiro forma um único documento, e a contagem de páginas vale para o livro todo, sem medir capítulo por capítulo.
- As preferências viram a configuração do motor. A altura da linha é dividida por 1,25, a altura natural das fontes usadas, e arredondada para os valores que o motor aceita (80% a 200%). Escolher um alinhamento diferente do original descarta o CSS do livro. As fontes embutidas não são usadas: a escolhida no app vale sempre, porque a do livro passava por cima dela e às vezes vem incompleta (letras viravam caixas). Duas páginas usam o modo de duas colunas do motor.
- Georgia não existe no Android. A fonte Gelasio (OFL), que tem as mesmas métricas, vem embutida no aplicativo. As outras famílias usam as fontes do sistema.
- A opção de espaçamento entre letras foi removida.
- Posições e citações salvas como CFI pelo leitor anterior são convertidas na primeira abertura. A posição é obtida pela proporção do texto antes do CFI, e cada citação é encontrada de novo pelo seu texto.
- No Windows, o motor depende de portar a ponte do OpenReadEra para os pipes nomeados do Windows.

## Motor anterior (epub.js)

EPUB.js dispõe de navegação baseada em spine, renderização paginada em iframe, eventos de relocação e CFI. A versão da prova está fixada em 0.3.93. O sandbox do iframe deve impedir scripts do livro. A contagem exibida pelo objeto displayed diz respeito à seção renderizada. Para o total global, a fase 3 deverá medir o fluxo de cada seção nas dimensões e fontes reais, invalidando o cache após alterações. O indicador local da prova identifica explicitamente o capítulo. [Projeto e documentação de EPUB.js](https://github.com/futurepress/epub.js)

O Readium TypeScript Toolkit oferece uma alternativa modular com modelos de publicação e navegador. Uma eventual migração precisa comprovar a abertura offline de EPUB local e a conversão das posições já armazenadas. A adoção definitiva do motor depende de medições nos dois WebViews, particularmente para RTL, fontes incorporadas e pares de páginas. [Readium TS Toolkit](https://github.com/readium/ts-toolkit)

## Widget Android

Glance usa as primitivas de widgets do Android e permite definir os receptores e metadados no aplicativo. O tauri-plugin-widgets oferece um receptor Glance e configuração compartilhada por grupo. A documentação de instalação examinada não demonstrou a seleção independente por appWidgetId para os dois tamanhos exigidos. O ensaio de integração deve testar dois provedores Kotlin e uma Activity de configuração, com identificador e capa local por instância. [Glance](https://developer.android.com/develop/ui/compose/glance) · [Configuração do plugin](https://s00d.github.io/tauri-plugin-widgets/guide/setup/android)

## Persistência

A cópia privada conserva o EPUB original. Título, autor e capa editáveis pertencem ao catálogo. O hash SHA-256 permite reconhecer reimportações do mesmo conteúdo. As posições persistidas usam o XPointer do motor (antes, CFI) para sobreviver a mudanças de layout. A prova trabalha offline e dispensa uma conta Google.

## Animação

Validar primeiro a troca instantânea e a transição leve. A virada física exigirá prototipagem de curvatura de uma malha ou faixas de página, captura da página anterior e medições em GPU móvel. Um efeito linear não satisfaz esse requisito.
