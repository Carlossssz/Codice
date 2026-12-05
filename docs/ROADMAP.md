# Etapas de entrega

Concluir e validar a versão local no Android antes de retomar o desenvolvimento e os testes no Windows. A integração com o Google Drive vem depois das duas versões locais.

| Etapa | Entrega | Critério de saída |
| --- | --- | --- |
| 1 | Prova do motor, casca nativa e importação local no Android | Evidência no WebView Android para leitura, CFI, seleção, estilo e paginação |
| 2 | Biblioteca, metadados, coleções e armazenamento privado | Reimportação idempotente, edição e reinício sem perda |
| 3 | Leitor e preferências | Contagem global reproduzível no layout atual, restauração do CFI e transições estáveis após reflow |
| 4 | Interação e histórico | Pesquisa de todos os capítulos, anotações por CFI, fontes e sessões verificadas |
| 5 | Widgets | Duas entradas no launcher, seleção por instância e abertura direta offline |
| 6 | Polimento | Auditoria de toque, teclado, acessibilidade, memória e arquivos grandes |
| 7 | Distribuição da versão local no Android | Instalação limpa via APK, AAB assinado e testes de atualização |
| 8 | Versão local no Windows | Biblioteca e leitor validados de ponta a ponta no WebView2, com testes de instalação limpa e atualização |
| 9 | Google Drive | Dois dispositivos reais autenticados, reconciliação incremental, recuperação após falha e novos pacotes validados com sincronização |

O estado de execução está em PROGRESS.md.
