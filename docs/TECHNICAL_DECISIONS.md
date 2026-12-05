# Decisões técnicas

## Motor em avaliação

EPUB.js dispõe de navegação baseada em spine, renderização paginada em iframe, eventos de relocação e CFI. A versão da prova está fixada em 0.3.93. O sandbox do iframe deve impedir scripts do livro. A contagem exibida pelo objeto displayed diz respeito à seção renderizada. Para o total global, a fase 3 deverá medir o fluxo de cada seção nas dimensões e fontes reais, invalidando o cache após alterações. O indicador local da prova identifica explicitamente o capítulo. [Projeto e documentação de EPUB.js](https://github.com/futurepress/epub.js)

O Readium TypeScript Toolkit oferece uma alternativa modular com modelos de publicação e navegador. Uma eventual migração precisa comprovar a abertura offline de EPUB local e a conversão das posições já armazenadas. A adoção definitiva do motor depende de medições nos dois WebViews, particularmente para RTL, fontes incorporadas e pares de páginas. [Readium TS Toolkit](https://github.com/readium/ts-toolkit)

## Widget Android

Glance usa as primitivas de widgets do Android e permite definir os receptores e metadados no aplicativo. O tauri-plugin-widgets oferece um receptor Glance e configuração compartilhada por grupo. A documentação de instalação examinada não demonstrou a seleção independente por appWidgetId para os dois tamanhos exigidos. O ensaio de integração deve testar dois provedores Kotlin e uma Activity de configuração, com identificador e capa local por instância. [Glance](https://developer.android.com/develop/ui/compose/glance) · [Configuração do plugin](https://s00d.github.io/tauri-plugin-widgets/guide/setup/android)

## Persistência

A cópia privada conserva o EPUB original. Título, autor e capa editáveis pertencem ao catálogo. O hash SHA-256 permite reconhecer reimportações do mesmo conteúdo. As posições persistidas usam CFI para sobreviver a mudanças de layout. A prova trabalha offline e dispensa uma conta Google.

## Animação

Validar primeiro a troca instantânea e a transição leve. A virada física exigirá prototipagem de curvatura de uma malha ou faixas de página, captura da página anterior e medições em GPU móvel. Um efeito linear não satisfaz esse requisito.
