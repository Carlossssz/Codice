package br.com.leitorepub.app

import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.os.Process
import android.provider.OpenableColumns
import android.util.Log
import org.json.JSONObject
import java.io.File
import java.io.IOException
import java.util.UUID
import java.util.concurrent.Executors

internal object ExternalEpubs {
    private const val LIMIT = 64L * 1024 * 1024
    private const val EXPIRY = 24L * 60 * 60 * 1000
    private val worker = Executors.newSingleThreadExecutor()
    private val types = setOf("application/epub+zip", "application/x-epub+zip")

    fun receive(context: Context, intent: Intent, deliver: (String) -> Unit) {
        worker.execute {
            val message = try {
                copy(context, intent)
            } catch (e: SecurityException) {
                error("O Android não concedeu acesso a este arquivo EPUB.")
            } catch (e: IllegalArgumentException) {
                error(e.message ?: "Arquivo EPUB inválido.")
            } catch (e: Exception) {
                Log.w("FolioExternalEpub", "Falha ao receber EPUB", e)
                error("Não foi possível ler o EPUB recebido.")
            }
            deliver(message.toString())
        }
    }

    private fun error(message: String) = JSONObject().put("kind", "epub-error").put("message", message)

    private fun copy(context: Context, intent: Intent): JSONObject {
        val uri = intent.data ?: throw IllegalArgumentException("Nenhum EPUB foi compartilhado.")
        require(uri.scheme == "content") { "O EPUB precisa ser aberto a partir de um aplicativo de arquivos." }
        if (context.checkUriPermission(uri, Process.myPid(), Process.myUid(), Intent.FLAG_GRANT_READ_URI_PERMISSION)
            != PackageManager.PERMISSION_GRANTED) throw SecurityException("URI sem permissão de leitura.")
        // A document URI granted by Android is the source. Paths and names supplied by other apps are never used for storage.
        val resolver = context.contentResolver
        var name = uri.lastPathSegment?.substringAfterLast('/')?.takeIf { it.isNotBlank() } ?: "Livro.epub"
        resolver.query(uri, arrayOf(OpenableColumns.DISPLAY_NAME, OpenableColumns.SIZE), null, null, null)?.use { cursor ->
            if (cursor.moveToFirst()) {
                val display = cursor.getColumnIndex(OpenableColumns.DISPLAY_NAME)
                if (display >= 0 && !cursor.isNull(display)) name = cursor.getString(display)
                val size = cursor.getColumnIndex(OpenableColumns.SIZE)
                require(size < 0 || cursor.isNull(size) || cursor.getLong(size) <= LIMIT) {
                    "O limite de importação é de 64 MiB por arquivo."
                }
            }
        }
        require(intent.type in types || resolver.getType(uri) in types || name.endsWith(".epub", ignoreCase = true)) {
            "O arquivo selecionado não é um EPUB."
        }
        val dir = File(context.cacheDir, "external-epub")
        if (!dir.isDirectory && !dir.mkdirs()) throw IOException("Cache indisponível.")
        val cutoff = System.currentTimeMillis() - EXPIRY
        dir.listFiles()?.filter { it.isFile && it.lastModified() < cutoff }?.forEach { it.delete() }
        val token = UUID.randomUUID().toString().replace("-", "")
        val partial = File(dir, "$token.part")
        val ready = File(dir, "$token.epub")
        try {
            val stream = resolver.openInputStream(uri) ?: throw IOException("Arquivo indisponível.")
            stream.use { input ->
                partial.outputStream().use { output ->
                    val bytes = ByteArray(64 * 1024)
                    var total = 0L
                    while (true) {
                        val n = input.read(bytes)
                        if (n < 0) break
                        total += n
                        require(total <= LIMIT) { "O limite de importação é de 64 MiB por arquivo." }
                        output.write(bytes, 0, n)
                    }
                    require(total > 0) { "O arquivo EPUB está vazio." }
                }
            }
            if (!partial.renameTo(ready)) throw IOException("Não foi possível preparar o EPUB.")
        } finally { partial.delete() }
        return JSONObject().put("kind", "epub").put("token", token).put("name", name.take(240))
    }
}
