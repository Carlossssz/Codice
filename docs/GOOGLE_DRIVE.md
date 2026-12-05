# Preparação para a fase de sincronização

Esta etapa descreve a configuração externa para os testes de integração futuros.

1. No Google Cloud Console, criar ou escolher um projeto para as duas plataformas e habilitar a Google Drive API.
2. Em Google Auth Platform, configurar identificação do aplicativo, público e usuários de teste. Adicionar o escopo `https://www.googleapis.com/auth/drive.file` para os arquivos criados ou explicitamente compartilhados com o aplicativo.
3. Criar um cliente OAuth do tipo Desktop para Windows. Abrir a autorização no navegador do sistema, com PKCE S256, state de uso único e retorno em porta local efêmera. Armazenar credenciais persistentes no cofre do Windows. [OAuth para desktop](https://developers.google.com/identity/protocols/oauth2/native-app)
4. Criar um cliente Android com o package name do aplicativo e SHA-1 do certificado que assina a distribuição em teste. Registrar clientes separados quando as assinaturas de depuração e publicação diferirem. No plugin Kotlin, usar o fluxo do AuthorizationClient para obter autorização e renová-la quando necessário. O Google restringe os redirecionamentos loopback em dispositivos móveis. [Autorização no Android](https://developer.android.com/identity/authorization)
5. Entrar com a mesma conta de teste nos dois dispositivos. Confirmar a visibilidade dos objetos criados pelos clientes do mesmo projeto. A pasta visível Minha Biblioteca conterá Livros, Capas, Fontes e Dados. Identificar os objetos por IDs e propriedades próprias, pois nomes não são únicos no Drive.

## Critérios de implementação

O SQLite deverá manter os IDs remotos, hashes, versão das entidades e fila transacional. Conteúdo imutável usa o hash para deduplicação. Alterações de progresso e anotações trafegam separadamente dos EPUBs. Guardar o cursor de alterações somente após a aplicação durável do lote. Em uploads retomáveis, persistir a sessão e reconciliar o deslocamento com o servidor depois de uma interrupção. [Alterações do Drive](https://developers.google.com/workspace/drive/api/guides/manage-changes) · [Uploads retomáveis](https://developers.google.com/workspace/drive/api/guides/manage-uploads)

A aceitação requer login real, concorrência offline, exclusões com tombstones, restauração de sessão e verificação de idempotência em cada plataforma.
