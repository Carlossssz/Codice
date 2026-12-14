package br.com.leitorepub.app

import android.Manifest
import android.app.Activity
import android.content.ClipData
import android.content.ContentValues
import android.content.Intent
import android.content.pm.PackageManager
import android.media.MediaScannerConnection
import android.os.Build
import android.os.Environment
import android.provider.MediaStore
import android.util.Log
import androidx.core.content.FileProvider
import org.json.JSONObject
import java.io.File
import java.util.concurrent.Executors

/** A book's EPUB outside the app: saved where the reader sees it, in
 * Download/Códice, or sent to another app (WhatsApp, e-mail…) through
 * Android's share sheet. The page asks with
 * {"kind":"book-file","request":n,"action":"save"|"share","id","title"} and
 * hears back {"kind":"book-file","request":n,"state":"saved"|"shared"|"error"}. */
internal class BookFiles(private val activity: Activity, private val send: (String) -> Unit) {
    companion object {
        private const val TAG = "FolioBookFiles"
        const val MIME = "application/epub+zip"
        const val PDF_MIME = "application/pdf"
        /** The book's file: "<id>.pdf" for a PDF, "<id>.epub" otherwise. */
        fun bookFile(dataDir: File, book: String): File =
            File(dataDir, "books/$book.pdf").takeIf { it.isFile } ?: File(dataDir, "books/$book.epub")
        fun mimeOf(file: File) = if (file.extension == "pdf") PDF_MIME else MIME
        const val FOLDER = "Códice"
    }

    private val worker = Executors.newSingleThreadExecutor()

    private fun reply(request: Int, state: String, extra: JSONObject.() -> Unit = {}) {
        val message = JSONObject().apply {
            put("kind", "book-file")
            put("request", request)
            put("state", state)
            extra()
        }
        activity.runOnUiThread { send(message.toString()) }
    }

    private fun fail(request: Int, text: String) = reply(request, "error") { put("message", text) }

    /** A file name from the title, without the characters file systems refuse. */
    private fun fileName(title: String, file: File): String {
        val clean = title.replace(Regex("[\\\\/:*?\"<>|\\p{Cntrl}]"), " ")
            .replace(Regex("\\s+"), " ").trim().trimEnd('.').take(120).trim()
        return (clean.ifEmpty { "Livro" }) + "." + file.extension
    }

    fun handle(request: JSONObject) {
        val id = request.optInt("request")
        // Several books at once (the library's selection): only shared.
        request.optJSONArray("books")?.let { list ->
            val files = (0 until list.length()).mapNotNull { list.optJSONObject(it) }.mapNotNull { item ->
                val book = item.optString("id")
                val file = bookFile(activity.dataDir, book)
                if (Regex("^[a-f0-9]{64}$").matches(book) && file.isFile) file to fileName(item.optString("title"), file) else null
            }
            if (files.isEmpty()) fail(id, "Baixe os livros antes.") else shareAll(id, files)
            return
        }
        val book = request.optString("id")
        if (!Regex("^[a-f0-9]{64}$").matches(book)) { fail(id, "Livro inválido."); return }
        // Tauri's app_local_data_dir on Android is dataDir (see CoverWidgets).
        val file = bookFile(activity.dataDir, book)
        if (!file.isFile) { fail(id, "Baixe o livro antes."); return }
        val name = fileName(request.optString("title"), file)
        when (request.optString("action")) {
            "save" -> save(id, file, name)
            "share" -> share(id, file, name)
        }
    }

    private fun save(request: Int, file: File, name: String) {
        if (Build.VERSION.SDK_INT < 29 &&
            activity.checkSelfPermission(Manifest.permission.WRITE_EXTERNAL_STORAGE) != PackageManager.PERMISSION_GRANTED) {
            activity.requestPermissions(arrayOf(Manifest.permission.WRITE_EXTERNAL_STORAGE), 41)
            fail(request, "Permita o acesso aos arquivos e toque de novo.")
            return
        }
        worker.execute {
            try {
                if (Build.VERSION.SDK_INT >= 29) {
                    val resolver = activity.contentResolver
                    val values = ContentValues().apply {
                        put(MediaStore.Downloads.DISPLAY_NAME, name)
                        put(MediaStore.Downloads.MIME_TYPE, mimeOf(file))
                        put(MediaStore.Downloads.RELATIVE_PATH, Environment.DIRECTORY_DOWNLOADS + "/" + FOLDER)
                        put(MediaStore.Downloads.IS_PENDING, 1)
                    }
                    val uri = resolver.insert(MediaStore.Downloads.EXTERNAL_CONTENT_URI, values)
                        ?: throw IllegalStateException("MediaStore recusou o arquivo")
                    try {
                        resolver.openOutputStream(uri)!!.use { output -> file.inputStream().use { it.copyTo(output) } }
                        resolver.update(uri, ContentValues().apply { put(MediaStore.Downloads.IS_PENDING, 0) }, null, null)
                    } catch (e: Exception) {
                        resolver.delete(uri, null, null)
                        throw e
                    }
                } else {
                    @Suppress("DEPRECATION")
                    val folder = File(Environment.getExternalStoragePublicDirectory(Environment.DIRECTORY_DOWNLOADS), FOLDER)
                    folder.mkdirs()
                    var target = File(folder, name)
                    var copy = 1
                    val ext = "." + file.extension
                    while (target.exists()) target = File(folder, name.removeSuffix(ext) + " (${copy++})" + ext)
                    file.copyTo(target)
                    MediaScannerConnection.scanFile(activity, arrayOf(target.path), arrayOf(mimeOf(file)), null)
                }
                reply(request, "saved") { put("where", "Download/$FOLDER") }
            } catch (e: Exception) {
                Log.e(TAG, "Falha ao salvar o livro", e)
                fail(request, "Não foi possível salvar o livro.")
            }
        }
    }

    private fun share(request: Int, file: File, name: String) = shareAll(request, listOf(file to name))

    private fun shareAll(request: Int, files: List<Pair<File, String>>) = worker.execute {
        try {
            // A copy named after the title, since the receiving app shows the
            // file name; the previous shares are cleared first.
            val folder = File(activity.cacheDir, "share").apply { mkdirs() }
            folder.listFiles()?.forEach { it.delete() }
            val used = mutableSetOf<String>()
            val uris = files.map { (file, name) ->
                // Two books with the same title get "(2)", "(3)"… after it.
                var unique = name
                var n = 2
                val ext = "." + file.extension
                while (!used.add(unique.lowercase())) unique = name.removeSuffix(ext) + " (${n++})" + ext
                val copy = File(folder, unique)
                file.copyTo(copy, overwrite = true)
                unique to FileProvider.getUriForFile(activity, activity.packageName + ".fileprovider", copy)
            }
            val intent = if (uris.size == 1) Intent(Intent.ACTION_SEND).apply {
                putExtra(Intent.EXTRA_STREAM, uris[0].second)
                putExtra(Intent.EXTRA_TITLE, uris[0].first)
            } else Intent(Intent.ACTION_SEND_MULTIPLE).apply {
                putParcelableArrayListExtra(Intent.EXTRA_STREAM, ArrayList(uris.map { it.second }))
            }
            // Mixed EPUBs and PDFs go as generic documents.
            intent.type = files.map { mimeOf(it.first) }.distinct().singleOrNull() ?: "application/*"
            intent.clipData = ClipData.newRawUri(uris[0].first, uris[0].second).apply {
                uris.drop(1).forEach { addItem(ClipData.Item(it.second)) }
            }
            intent.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
            activity.runOnUiThread {
                activity.startActivity(Intent.createChooser(intent, if (uris.size == 1) "Compartilhar livro" else "Compartilhar livros"))
                reply(request, "shared")
            }
        } catch (e: Exception) {
            Log.e(TAG, "Falha ao compartilhar o livro", e)
            fail(request, "Não foi possível compartilhar o livro.")
        }
    }
}
