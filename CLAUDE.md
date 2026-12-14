# Códice: instruções para o Claude

Códice (antes Fólio) é um leitor de EPUB local para Android e Windows, feito com Tauri 2: interface em React/TypeScript dentro do WebView e processo nativo em Rust. Responda em português do Brasil.

## Prioridades do dono do projeto (Carlos)

- O Android vem primeiro. Depois vem a versão local para Windows e, por último, o Google Drive (docs/ROADMAP.md).
- **O design visual é dele e deve ser mantido.** Mudanças no leitor não podem alterar a aparência das barras, do índice, das prévias, do rodapé com a contagem, das aparências ou do menu de seleção.
- A leitura usa o motor do ReadEra (decisão dele, de 05/12/2026). Não volte para o epub.js nem para paginação com CSS.
- A opção "Espaço entre letras" foi removida a pedido dele. Não a recoloque.

## Como a leitura funciona

O leitor usa o **EraEPUB**, o motor de EPUB do ReadEra (The OpenReadEra Project, GPL-2.0, baseado no CoolReader). Ele foi encontrado por engenharia reversa do APK do ReadEra com o REA (github.com/morluto/rea) e o JADX.

1. `src-tauri/src/era/` inicia o motor como **programa separado** e conversa com ele por dois FIFOs, como faz o ReadEra. O protocolo está em `protocol.rs`, o processo e os timeouts em `process.rs`, e os comandos Tauri `era_*` em `mod.rs`. Se o motor cair, ele é reiniciado e o pedido é repetido.
2. O motor carrega a cópia privada do EPUB, monta o livro inteiro como um só documento e o divide em páginas. A **paginação é global**, para o livro todo.
3. `src/reader/era.ts` transforma as preferências em layout para o motor (`layoutFor`) e calcula o `configHash`. `PageCache` guarda os bitmaps RGBA das páginas, que são desenhados em canvas.
4. **Posição** (coluna `positions.cfi` e `reading_items.cfi`): JSON no formato do ReadEra, `{xPath, xPathEnd?, page, pagesCount, ratio, configHash, version: 2}`. A página é sempre encontrada de novo pelo `xPath` (XPointer do CoolReader); `ratio` é a reserva. CFIs do leitor antigo são aceitos e convertidos na abertura (`legacy.rs` e a migração em `Reader.tsx`).
5. Seleção (`selection.ts`), citações (`highlights.ts` e `MarkLayer.tsx`), busca e links usam as caixas de caracteres e os XPointers que o motor informa. A busca só lista os resultados: a página muda ao tocar num deles. Depois de um salto pela busca ou pela barra de progresso, um aviso no rodapé (`reader-return`) oferece "Voltar à página X" (a posição de antes do primeiro salto) ou "Ficar aqui".
6. **Traduzir** (painel da seleção, 14/12/2026): a janela `TranslationCard.tsx` mostra o trecho em português. Com internet usa o Google Tradutor online (`translate.rs`, endpoint público `translate_a/single`, `client=gtx`, não oficial); sem internet, ou se ele falhar, o ML Kit no aparelho (`Translator.kt`, mensagens `translate` no canal `FolioWidget`). Depois de cada tradução online, o app pede o modelo do idioma ao ML Kit, que só baixa no Wi-Fi, para funcionar offline na próxima vez. Pedido do Carlos.
7. **Configurações dentro do livro:** a barra de cima do leitor tem um botão (entre a busca e o Aa) que abre as Configurações inteiras por cima do livro (`readerSettings` = "settings" em `main.tsx`, `readerPage` em `Library.tsx`). Voltar sai primeiro das subpáginas e depois volta ao livro, e a biblioteca fica na seção em que estava. O "Criar" da Aparência continua usando a mesma rota, com "appearance".
8. **Duas páginas:** o motor usa duas colunas e conta páginas por spread. A interface mostra páginas simples (spread × 2). `era_range_boxes` recebe a coluna (2 × spread, + 1 para a direita).

Mapeamento das preferências: altura da linha ÷ 1,25 arredondada para os valores aceitos (80–200%); tamanho × devicePixelRatio. Qualquer alinhamento diferente de "original" descarta o CSS do livro e mantém suas fontes, como no ReadEra. O "original" usa as classes filtradas do ReadEra (`ERA_EMBEDDED_STYLES` = 4, fontes e margens) com `CRE_EMBEDDED_STYLES` = 0. O CSS completo do CoolReader deixava a abertura de 5 a 9 vezes mais lenta (Duna: 7 s contra 1,3 s; 08/12/2026), e por isso não deve voltar. "Georgia" usa a fonte Gelasio (OFL), embutida em `src-tauri/fonts`. As outras famílias usam fontes do sistema (`fonts.rs`).

## Estatísticas de leitura (12/12/2026)

- `src/reader/readingSession.ts` conta o tempo e as páginas enquanto o livro está na tela. O tempo corre de uma virada de página até a próxima. Uma pausa de mais de 10 min sem virar página, ou o app sair da tela, encerra a sessão. Só conta como página lida a virada para a página seguinte: saltos pelo índice, pela busca ou pela barra não contam. A sessão em andamento é gravada a cada 30 s e ao fechar (tabela `reading_sessions`, migração 021).
- `src/library/readingStats.ts` calcula o ritmo (só com as sessões em que houve páginas viradas) e o tempo que falta. O número de dias até o fim usa a média diária de leitura dos últimos 14 dias, somando todos os livros. Os resultados aparecem na seção "Sua leitura" da página do livro (`BookPage.tsx`).
- "+10 min de tela" (Configurações › Leitura, ligada por padrão, `keepAwake.ts`): enquanto o livro está aberto, o leitor manda `screen-awake-on` pelo canal `FolioWidget`, e o `MainActivity` põe `FLAG_KEEP_SCREEN_ON`. Depois de 10 min sem toque, tecla ou página virada (o mesmo `IDLE_MS` das sessões), manda `screen-awake-off` e a tela volta a apagar no tempo do sistema.
- **Tempo de leitura** é uma seção do menu lateral, embaixo e separada, junto com Configurações (que fica sempre por último) (`ReadingTime.tsx`, `readingGoal.ts`) mostra a rodinha de hoje, a semana em andamento (7 dias a partir do primeiro dia da sequência atual, em qualquer dia da semana; um dia perdido ou uma semana vencida recomeça do zero), a sequência de dias e a contagem de dias e semanas vencidos (uma semana vencida são 7 dias seguidos com a meta cumprida). A meta é escolhida num seletor de horas e minutos com rolagem infinita (`GoalPicker.tsx`), que sempre abre em 00:00. A meta diária tem histórico (`codice.readingGoals` no localStorage, `{minutes, since}`). Cada valor de meta tem uma contagem só: trocar para uma meta nova começa uma contagem nova, e voltar a uma meta já usada continua a contagem dela (a semana em andamento não atravessa a troca). A página mostra a meta atual e, se houve outras, uma linha por meta (sem datas) e o total. O total junta tudo, com cada dia julgado pela meta da época. A meta fica só no aparelho.
- No topo da Biblioteca, abaixo do cabeçalho, um cartão parecido com o widget (`GoalCard` em `ReadingTime.tsx`) mostra a rodinha de hoje e a semana em andamento. Tocar nele abre o Tempo de leitura. Ele some durante uma busca.
- No leitor, com a página sozinha na tela, a contagem de páginas fica no centro do rodapé e, na ponta direita, uma rodinha com o tempo que falta para a meta de hoje, contando para trás (`GoalCountdown.tsx`; soma as sessões de hoje e a desta leitura até agora, pelo `SessionTracker.sessions()`). Cumprida a meta, ela some. Pedido do Carlos (12/12/2026). A rodinha pode ser desligada em Configurações › Leitura, "Tempo da meta no livro" (`codice.goalTimer`). Quando a meta é cumprida durante a leitura (e não quando já estava cumprida ao abrir), um cartão no topo da página (`reader-goal-cheer`) mostra um anel verde se fechando com um visto, "Meta de hoje cumprida", a meta, a semana e a sequência. Ele some sozinho em cerca de 3 s ou com um toque. Aparece mesmo com a rodinha desligada.
- O tempo total de leitura (todos os livros, de sempre) aparece na Contagem e, depois de cumprida a meta do dia, no lugar da rodinha no topo do Tempo de leitura. Excluir um livro guarda as sessões dele em `archived_sessions` (migração 022), que entram nas estatísticas de todos os livros, mas não nas do livro nem no Drive.
- Rodinhas e dias com a meta cumprida ficam verdes (app e widget).
- "Zerar tempo de leitura" (fim da página Tempo de leitura, com confirmação): apaga `reading_sessions` e `archived_sessions`, guarda o momento em `reading_reset` (migração 023) e marca as sessões de todos os livros para reenvio ao Drive, já vazias. Sessões começadas antes do reset que voltem do Drive são ignoradas (`upsert`). Também apaga o histórico de metas, que volta a 20 min.
- **Lembrete de atenção** (Configurações › Leitura, página própria, `FocusNudgeSettings.tsx`; desligado por padrão; `codice.focusNudge` em `nudgePrefs.ts`): com a página sozinha na tela, depois do tempo escolhido (5 s a 59 min 59 s, nas rodas de minutos e segundos do mesmo seletor da meta) sem virar a página, a página pisca com uma vinheta e estrelinhas (`FocusNudge.tsx`). A cor padrão é "Oposta à página" (`oppositeColor` em `nudgePrefs.ts`, o outro lado do círculo cromático em relação ao papel, com saturação e luz mínimas para aparecer). Também dá para escolher uma das cores sugeridas ou qualquer outra. A opção "Vibrar" (ligada por padrão) manda `vibrate-twice` pelo canal `FolioWidget`, e o `MainActivity` vibra duas vezes curtas (permissão `VIBRATE`, uso `USAGE_ALARM`, para o modo silencioso não cortar). No `dumpsys vibrator_manager`, "scale: 0,00" é o nível de ajuste (nenhum), não força zero. O toque que encerra fica numa camada por cima e termina no `click`, para não virar a página nem abrir as barras. O tempo recomeça a cada página e a cada toque. Pedido do Carlos (13/12/2026). Enquanto o lembrete está na tela, o tempo de leitura e a meta do dia ficam pausados (`SessionTracker.pause`/`resume`); se a pausa passar de 10 min, a sessão termina onde o lembrete apareceu (14/12/2026).
- Widget **Meta de leitura** (`ReadingWidgets.kt`): mostra a rodinha e a semana em andamento, com a mesma regra. Lê `widgets/reading.json`, que `refreshWidgets()` grava pelo `widget_snapshot` (`reading_widget` em `library.rs`) com a meta atual e os últimos 60 dias, cada um com o tempo lido e a sua meta. O widget calcula "hoje" sozinho e se atualiza a cada 30 min, para virar o dia sem o app abrir.

## Google Drive (dezembro de 2026)

- Na pasta visível "Códice" ficam só os EPUBs. O resto vai para a pasta oculta do app no Drive (`appDataFolder`, escopo `drive.appdata`), que não aparece no Drive (decisão do Carlos, 07/12/2026). Um arquivo por tipo, para enviar só o que mudou: `<sha>.details` (título, autor, editora, idioma, descrição, capa), `<sha>.state` (status, porcentagem e posição), `<sha>.items` (citações e marcadores), `<sha>.sessions` (sessões de leitura, para as estatísticas), `colors` (tinta, papel e aparências salvas) e `collections` (as coleções e os livros de cada uma). As outras configurações ficam no aparelho.
- Regras de conflito (`drive_data.rs`): estado e cores, vence a mudança mais recente (`updatedAt` em ms); sessões de leitura se juntam sessão a sessão, e vence a cópia mais longa (`reading_sessions.rs`); citações e marcadores se juntam item a item, e um item apagado fica registrado (`reading_item_deletions`) para não voltar. As coleções seguem a mesma regra, coleção a coleção e livro a livro (`collection_deletions`, `membership_removals`); ao reenviar, o app mantém no arquivo os vínculos de livros que ainda não chegaram a este aparelho. Detalhes: a edição local ainda não enviada vence. Cada aparelho guarda o `md5Checksum` de cada arquivo oculto (`drive_files.version`) e só baixa o que mudou. Não use a `version` do Drive para isso: ela sobe mais uma vez logo depois do envio, e o arquivo que o próprio aparelho escreveu pareceria alterado.
- **Feed de mudanças** (`feed.rs`, tabela `drive_feed`): toda sincronização começa lendo o `changes` do Drive (espaços `drive` e `appDataFolder`). Se nada do app mudou no Drive (`stale` = 0), não há nada a enviar (`drive_pending`) e a última sincronização completa tem menos de 6 h, ela para ali: 1 consulta, cerca de 0,6 s no Redmi, contra 3,7 s antes (medido em 09/12/2026). O que o próprio aparelho escreveu não conta (checksum igual, EPUB já ligado ao livro). A sincronização completa lista os EPUBs e os arquivos ocultos em paralelo e sincroniza até 6 livros ao mesmo tempo (`in_parallel`).
- Ordenar por **Autor** (fora da seção Autores) separa os livros em uma prateleira por autor, em ordem alfabética, com os livros por título; também ignora "Separar os não baixados".
- Ordenar por **Coleção** (Biblioteca) mostra primeiro "Recentes" (os 10 últimos livros abertos, o último à esquerda; abertos = com posição, na ordem de `activity_order`) e "Todos os livros", menores que a Grade de 3, num bloco que abre e fecha (fechado por padrão; a escolha fica em `codice.collectionHighlights`), e depois uma prateleira por coleção, no tamanho da Grade de 3, na ordem de Coleções, com "Sem coleção" no fim. Um livro de duas coleções aparece nas duas. Nas grades, cada coleção é uma fileira de capas com rolagem lateral (`books-row`); na lista, uma caixa de altura máxima com rolagem vertical própria (`books-column`). Nesse modo, "Separar os não baixados" é ignorado: as prévias ficam junto da coleção, sem o cinza.
- Editar detalhes (`BookEditor.tsx`) tem "Restaurar dados originais" (só com o EPUB baixado): lê o arquivo de novo (`readMetadata`) e põe no formulário o título, o autor e a capa do próprio EPUB. Só fica valendo ao tocar em Salvar, que sincroniza como uma edição comum.
- Status e porcentagem vivem no localStorage (`libraryState.ts`) e são copiados para `book_state` no banco, que a sincronização lê. Excluir um livro apaga também os arquivos ocultos dele; a pasta "Códice/Dados" das versões anteriores é migrada e vai para a lixeira.
- Escopo `drive.file`: o app só enxerga o que ele mesmo criou. Os arquivos são marcados com `appProperties` (`codice`=`book`/`data`/`folder`, `sha`=id do livro).
- Login só no Android: o seletor de contas do Android e o `AuthorizationClient` do Play Services (`GoogleAccount.kt`, escopos `drive.file` e `drive.appdata`), pelo canal `FolioWidget` (`src/library/google.ts`). O token vive só na memória. O HTTP do Drive está em Rust (`src-tauri/src/drive.rs`, ureq).
- Um livro sem EPUB local é uma prévia (capa em cinza, no fim da biblioteca, depois do marcador "Não baixados"). Tocar nela só baixa o livro; sem internet, um aviso rápido (`app-toast`) diz isso. O widget do Android baixa e abre. "Remover download" mantém a prévia. Excluir manda os arquivos para a lixeira do Drive (`drive_trash`, refeito na sincronização). A sincronização roda ao abrir o app, depois de importar ou editar metadados, ao puxar a biblioteca para baixo, ao voltar ao app depois de 5 min e, se houver algo pendente (`drive_pending`), ao fechar um livro ou sair do app.
- Funcionar exige um cliente OAuth "Android" no Google Cloud (pacote `br.com.leitorepub.app` + SHA-1 da assinatura). Sem ele o login falha com o erro 10.

## Amigos: removido (09/12/2026)

- A seção Amigos (trocar livros com outras contas pelo compartilhamento do Drive) foi tirada a pedido do Carlos. Ler o que outra conta compartilhou exige o escopo restrito `drive.readonly`, e com ele a verificação do Google com avaliação de segurança paga (CASA). Não recoloque sem ele pedir.
- As migrações 012 a 019 continuam na lista (o `user_version` conta por elas). A 020 apaga as tabelas e colunas de Amigos e as cópias de leitura de livros de amigos. Se a conta tinha amigos neste aparelho (`cloud.leftovers`), a sincronização seguinte desfaz no Drive o que Amigos deixou: tira o acesso dos amigos aos EPUBs, manda o catálogo e o convite para a lixeira e apaga o arquivo oculto `friends` (`remove_friends`, em `drive.rs`).

## Atualizações sem a Play Store (dezembro de 2026)

- O app Android segue o redirecionamento de `github.com/Carlossssz/Codice/releases/latest` até a tag (`AppUpdater.kt`; a API do GitHub tem limite de 60 consultas por hora por IP, por isso não é usada). Se a tag `vX.Y.Z` for maior que a versão instalada (versionCode = X·1000000 + Y·1000 + Z) e o release tiver os anexos `codice.apk` e `notes.md`, aparece a janela "Nova versão" com o texto do release (`UpdateDialog.tsx`, `updates.ts`). "Depois" esconde até o app abrir de novo (ou voltar depois de 10 min); "Atualizar" baixa e entrega ao instalador do Android. Configurações › Sobre mostra a versão e o botão.
- **Sempre que o Carlos pedir um commit:** subir a versão (patch para correções, minor para novidades), escrever as novidades em `docs/releases/<versão>.md` (linhas com "- ", em português, do ponto de vista de quem usa o app), fazer o commit e rodar `scripts/release.ps1 <versão>` (no PowerShell, `.\scripts\release.ps1`), que muda a versão em `tauri.conf.json` e `package.json`, compila o APK assinado (arm64 e x86_64) e cria o GitHub Release. Publicar exige o `gh` autenticado.
- A assinatura vem de `src-tauri/gen/android/keystore.properties` (fora do git), que aponta para a mesma chave do app instalado (`~/.android/debug.keystore`). Sem a mesma chave o Android recusa a atualização, e o SHA-1 do OAuth do Google também depende dela.
- Depois que uma versão maior for instalada, um APK de debug com versão menor não instala por cima (downgrade): suba a versão antes de testar.

## Widgets e o banco (dezembro de 2026)

- **O Kotlin nunca abre `library.sqlite3`.** O Rust usa o SQLite embutido (rusqlite, WAL) e o Android tem o dele. As duas cópias, no mesmo processo, não enxergam as travas uma da outra e corromperam o banco. Ao achar o banco corrompido, o `DefaultDatabaseErrorHandler` do Android ainda apagou o arquivo, e a biblioteca do Carlos sumiu (08/12/2026).
- O modelo dos widgets de capa é escolhido em cada widget (Editar). Um widget novo já abre com "Livro" marcado. As Configurações não têm mais a escolha geral (removida a pedido do Carlos, 13/12/2026). Widgets antigos sem modelo próprio continuam com o modelo geral que estava gravado.
- As prévias do seletor de widgets do Android são imagens fixas (`res/drawable-nodpi/widget_preview_*.png`, `android:previewImage`), desenhadas uma vez com o próprio código dos widgets e dados de exemplo (capa inventada e uma citação de Machado de Assis, de domínio público). Se um widget mudar de visual, refaça as prévias.
- Os widgets leem `widgets/books.json`, `widgets/covers/<id>.txt`, `widgets/collections.json` (modelo Coleção) e `widgets/quotes.json` (widget Citação, `QuoteWidgets.kt`), que `Library::widget_snapshot` grava a cada `refreshWidgets()`.
- O app fica sempre em retrato (manifesto). Só o botão de girar do leitor põe o livro na horizontal (`setLandscape`, mensagens `orientation-*` no canal `FolioWidget`), e sair do livro volta ao retrato. Ao abrir, o app roda `PRAGMA quick_check`. Se o banco estiver danificado, ele copia o que estiver legível (`VACUUM INTO`) e guarda o arquivo danificado ao lado.

## Motor (`engine/`)

- `openreadera-src.zip`: fontes do motor com o patch de `patches/`. O CMake descompacta o arquivo em `engine/openreadera/` (ignorado pelo git).
- `android/<abi>/liberaepub.so`: executáveis estáticos (musl, Zig). O Gradle os inclui como jniLibs (`useLegacyPackaging = true`), e o Rust os encontra pela pasta da própria biblioteca (`dladdr`).
- `build-android.ps1` recompila com o NDK, se o executável musl não rodar no aparelho. `build-musl.sh` recompila com o Zig.
- Para compilar é obrigatório usar `-fno-delete-null-pointer-checks`. Sem isso o motor trava ao abrir livros. Detalhes em engine/README.md.
- **Windows:** o orebridge usa FIFOs POSIX, então no Windows `Process::spawn` devolve "motor indisponível". O próximo passo dessa etapa é portar a fila (`orebridge/StQueue.cpp`) para os pipes nomeados do Windows e gerar `eraepub.exe` ao lado do executável.

## Comandos

```powershell
npm install
npm run build                      # tsc + vite
npm run tauri -- android dev       # emulador ou aparelho
npm test                           # metadados; o leitor só roda com CODICE_ERAEPUB
cargo test --manifest-path src-tauri/Cargo.toml
```

Os testes do leitor (`tests/reader.test.mjs`) usam `tests/era-bridge.mjs`, uma ponte que roda o motor real para o navegador. Eles exigem `CODICE_ERAEPUB` apontando para um motor compilado para a máquina e usam o Edge, a menos que `PLAYWRIGHT_CHANNEL` diga outro. `CODICE_ERAEPUB` também substitui o caminho do motor no app.

## Pendências (dezembro de 2026)

1. Repetir no emulador x86_64 o teste que passou no Redmi (06/12/2026, `node tests/android-usb.mjs <serial>`, evidências em docs/PROGRESS.md). Se o motor não iniciar, rodar `engine\build-android.ps1`.
2. Versão Windows do motor (ver acima).

## Mais contexto

- docs/ARCHITECTURE.md, docs/TECHNICAL_DECISIONS.md, docs/PROGRESS.md e engine/README.md.
- Projeto "Engenharia Reversa" no claude.ai: notas da instalação do REA, achados do ReadEra (chaves de configuração, formato da posição, banco de dados) e o progresso desta troca de motor.
