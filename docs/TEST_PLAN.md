# Plano de testes

| Área | Procedimento | Resultado exigido |
| --- | --- | --- |
| Formatos | Abrir EPUB 2 com NCX e EPUB 3 com nav, depois livros com muitas seções, imagens, RTL e fontes | Ordem, capa e conteúdo corretos, ausência de scripts da publicação |
| Arquivos | Importar duas vezes, reiniciar, tentar ZIP inválido, nomes relativos inseguros, expansão excessiva e DRM | Um livro privado por hash e erro legível para arquivos recusados |
| Paginação | Registrar a posição (XPointer), mudar largura, cor, fonte, margens, orientação e uma/duas páginas | Texto preservado ao restaurar; total global conferido contra navegação manual antes de exibi-lo |
| Interação | Selecionar com mouse e toque, pesquisar frase em outro capítulo, voltar pelo CFI | Resultado correto após reflow e reinício |
| Histórico | Alternar entre leitura, inatividade e segundo plano | Tempo inativo excluído e sessões idempotentes |
| Drive | Fazer login em dois dispositivos; interromper upload e editar offline em ambos; reconectar duas vezes | Sem duplicação; exclusões e versões reconciliadas; conflitos preservados |
| Widget | Adicionar duas instâncias com livros diferentes, trocar capa, fechar o app e tocar em cada capa | Atualização independente e abertura na posição correta |
| Plataformas | Executar a matriz no Windows 10/11 e Android, incluindo aparelho de tela pequena e tablet | Registrar SO, WebView, corpus, resultado e falhas |

A suíte de navegador isola o motor para reproduzir regressões rapidamente. A aceitação da aplicação instalada requer testes adicionais de IPC, ciclo de vida, armazenamento e launcher.

## Execução do leitor no Edge

Em 3 de dezembro de 2026, cinco casos de `node --test tests/reader.test.mjs` passaram no Microsoft Edge headless 158.0.4370.45, Windows build 26300. A suíte gera localmente duas publicações refluíveis com três capítulos cada, em português, com navegação NCX no EPUB 2 e XHTML no EPUB 3.

| Cobertura | Resultado observado |
| --- | --- |
| Abrir, selecionar e retomar o livro | Ambos os formatos renderizaram o primeiro capítulo. O teste selecionou um parágrafo no DOM, avançou uma página, fechou, recarregou a aplicação de teste e recebeu novamente o CFI da mesma página. |
| Isolamento | Os dois iframes de leitura tinham o atributo sandbox e a execução de scripts da publicação estava desativada. |
| Aparência e reflow | O texto exibiu a família monoespaçada a 40 px e as cores escolhidas. O total global aumentou após a mudança de tipografia e layout. |
| Pesquisa | Ctrl+F e Enter localizaram uma frase no terceiro capítulo. Esc fechou a busca. |
| Contagem de páginas | Em uma e duas páginas, o teste avançou até o último capítulo e comparou cada mudança do indicador com a navegação real e o total final. |

O harness importa o componente real do leitor e guarda seu callback de posição no armazenamento do navegador. A persistência nativa no SQLite, o gesto de seleção por toque e a composição no WebView Android exigem ensaios próprios.
