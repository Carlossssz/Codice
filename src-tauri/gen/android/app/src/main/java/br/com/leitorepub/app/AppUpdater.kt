package br.com.leitorepub.app

import android.app.Activity
import android.app.PendingIntent
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.pm.PackageInstaller
import android.net.Uri
import android.os.Build
import android.provider.Settings
import android.util.Log
import org.json.JSONObject
import java.io.File
import java.net.HttpURLConnection
import java.net.URL
import java.util.concurrent.Executors

/** Updates the app without the Play Store: the newest release of the
 * project on GitHub, if its version is higher, is downloaded and handed to
 * Android's installer, which asks the reader to confirm. The page asks with
 * {"kind":"update","action":"check"|"install"} and hears back
 * {"kind":"update","state":...}. */
internal class AppUpdater(private val activity: Activity, private val send: (String) -> Unit) {
    companion object {
        /** GitHub answers with a redirect to the newest release's tag. Plain
         * github.com links, unlike its API, have no limit of requests per
         * address. Each release carries codice.apk and notes.md. */
        const val RELEASES = "https://github.com/Carlossssz/Codice/releases"
        private const val TAG = "FolioUpdate"
        /** The updater of the open app, for Android's answers (UpdateStatus). */
        @Volatile var active: AppUpdater? = null

        /** The Android version code Tauri derives from "major.minor.patch". */
        fun code(version: String): Int? {
            val parts = version.trim().removePrefix("v").split(".").map { it.toIntOrNull() ?: return null }
            if (parts.size != 3) return null
            return parts[0] * 1_000_000 + parts[1] * 1_000 + parts[2]
        }
    }

    private val worker = Executors.newSingleThreadExecutor()
    private var latest: Release? = null
    private var busy = false
    /** Set while the reader is in the settings allowing installs from the app. */
    private var waitingForPermission = false

    private data class Release(val version: String, val notes: String, val apk: String, val size: Long)

    private fun current(): String {
        val info = activity.packageManager.getPackageInfo(activity.packageName, 0)
        return info.versionName ?: ""
    }

    private fun currentCode(): Long {
        val info = activity.packageManager.getPackageInfo(activity.packageName, 0)
        return if (Build.VERSION.SDK_INT >= 28) info.longVersionCode else @Suppress("DEPRECATION") info.versionCode.toLong()
    }

    private fun reply(state: String, extra: JSONObject.() -> Unit = {}) {
        val message = JSONObject().apply {
            put("kind", "update")
            put("state", state)
            put("current", current())
            extra()
        }
        activity.runOnUiThread { send(message.toString()) }
    }

    fun handle(request: JSONObject) {
        when (request.optString("action")) {
            "check" -> check()
            "install" -> install()
        }
    }

    private fun open(url: String, follow: Boolean = true, method: String = "GET") =
        (URL(url).openConnection() as HttpURLConnection).apply {
            connectTimeout = 8000
            readTimeout = 8000
            requestMethod = method
            instanceFollowRedirects = follow
            setRequestProperty("User-Agent", "Codice-Android")
        }

    private fun check() = worker.execute {
        try {
            val probe = open("$RELEASES/latest", follow = false)
            val code = probe.responseCode
            val location = probe.getHeaderField("Location").orEmpty()
            probe.disconnect()
            if (code == 404 || (code in 300..399 && !location.contains("/tag/"))) { latest = null; reply("current"); return@execute }
            if (code !in 300..399) { reply("offline"); return@execute }
            val tag = location.substringAfter("/tag/").substringBefore("?").substringBefore("#")
            val version = tag.removePrefix("v")
            if ((code(version) ?: 0) <= currentCode()) { latest = null; reply("current"); return@execute }
            val base = "$RELEASES/download/$tag"
            val notes = open("$base/notes.md").let { connection ->
                if (connection.responseCode == 200) connection.inputStream.bufferedReader().use { it.readText() } else ""
            }
            val size = open("$base/codice.apk", method = "HEAD").let { connection ->
                if (connection.responseCode == 200) connection.contentLengthLong.coerceAtLeast(0) else -1L
            }
            if (size < 0) { latest = null; reply("current"); return@execute }
            val release = Release(version, notes, "$base/codice.apk", size)
            latest = release
            reply("available") {
                put("version", release.version)
                put("notes", release.notes)
                put("size", release.size)
            }
        } catch (e: Exception) {
            Log.i(TAG, "Sem como verificar atualizações", e)
            reply("offline")
        }
    }

    private fun install() {
        val release = latest ?: run { check(); return }
        if (busy) return
        if (Build.VERSION.SDK_INT >= 26 && !activity.packageManager.canRequestPackageInstalls()) {
            // Android asks once whether the app may install apps; the install
            // goes on when the reader comes back (onResume).
            waitingForPermission = true
            reply("permission")
            activity.startActivity(Intent(Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES, Uri.parse("package:" + activity.packageName)))
            return
        }
        busy = true
        worker.execute {
            try {
                val folder = File(activity.cacheDir, "updates").apply { mkdirs() }
                folder.listFiles()?.forEach { it.delete() }
                val file = File(folder, "codice-${release.version}.apk")
                val connection = (URL(release.apk).openConnection() as HttpURLConnection).apply {
                    connectTimeout = 10000
                    readTimeout = 20000
                    instanceFollowRedirects = true
                    setRequestProperty("User-Agent", "Codice-Android")
                }
                val total = connection.contentLengthLong.takeIf { it > 0 } ?: release.size
                var done = 0L
                var shown = -1
                connection.inputStream.use { input ->
                    file.outputStream().use { output ->
                        val buffer = ByteArray(64 * 1024)
                        while (true) {
                            val read = input.read(buffer)
                            if (read < 0) break
                            output.write(buffer, 0, read)
                            done += read
                            val percent = if (total > 0) (done * 100 / total).toInt() else 0
                            if (percent != shown) {
                                shown = percent
                                reply("downloading") { put("progress", percent) }
                            }
                        }
                    }
                }
                reply("installing")
                commit(file)
            } catch (e: Exception) {
                Log.e(TAG, "Falha ao baixar a atualização", e)
                reply("error") { put("message", "Não foi possível baixar a atualização.") }
            } finally {
                busy = false
            }
        }
    }

    /** Hands the APK to Android's installer in a session. Where Android
     * allows it (12 and up, once the app installed itself before), it updates
     * without asking; otherwise Android shows its confirmation. */
    private fun commit(file: File) {
        val installer = activity.packageManager.packageInstaller
        val params = PackageInstaller.SessionParams(PackageInstaller.SessionParams.MODE_FULL_INSTALL).apply {
            setAppPackageName(activity.packageName)
            if (Build.VERSION.SDK_INT >= 31) setRequireUserAction(PackageInstaller.SessionParams.USER_ACTION_NOT_REQUIRED)
        }
        val id = installer.createSession(params)
        installer.openSession(id).use { session ->
            session.openWrite("codice.apk", 0, file.length()).use { output ->
                file.inputStream().use { it.copyTo(output) }
                session.fsync(output)
            }
            val flags = PendingIntent.FLAG_UPDATE_CURRENT or (if (Build.VERSION.SDK_INT >= 31) PendingIntent.FLAG_MUTABLE else 0)
            val status = PendingIntent.getBroadcast(activity, id, Intent(activity, UpdateStatus::class.java), flags)
            session.commit(status.intentSender)
        }
    }

    init { active = this }

    /** Android did not install the update: canceled by the reader, or failed. */
    fun failed(status: Int, message: String?) {
        if (status == PackageInstaller.STATUS_FAILURE_ABORTED) {
            latest?.let { release -> reply("available") { put("version", release.version); put("notes", release.notes); put("size", release.size) } }
            return
        }
        val text = when (status) {
            PackageInstaller.STATUS_FAILURE_CONFLICT, PackageInstaller.STATUS_FAILURE_INCOMPATIBLE ->
                "A atualização não combina com esta instalação (assinatura diferente)."
            PackageInstaller.STATUS_FAILURE_STORAGE -> "Falta espaço para instalar a atualização."
            else -> "A instalação falhou" + (message?.let { ": $it" } ?: ".")
        }
        reply("error") { put("message", text) }
    }

    fun resumed() {
        if (!waitingForPermission) return
        waitingForPermission = false
        if (Build.VERSION.SDK_INT < 26 || activity.packageManager.canRequestPackageInstalls()) install()
        else reply("available") {
            latest?.let { put("version", it.version); put("notes", it.notes); put("size", it.size) }
        }
    }
}

/** Android's answer about an update being installed: its confirmation to
 * show, or a failure. Once installed, the app is restarted by Android. */
class UpdateStatus : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        when (intent.getIntExtra(PackageInstaller.EXTRA_STATUS, PackageInstaller.STATUS_FAILURE)) {
            PackageInstaller.STATUS_PENDING_USER_ACTION -> {
                @Suppress("DEPRECATION")
                val confirm = intent.getParcelableExtra<Intent>(Intent.EXTRA_INTENT) ?: return
                context.startActivity(confirm.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
            }
            PackageInstaller.STATUS_SUCCESS -> Unit
            else -> {
                val status = intent.getIntExtra(PackageInstaller.EXTRA_STATUS, PackageInstaller.STATUS_FAILURE)
                val message = intent.getStringExtra(PackageInstaller.EXTRA_STATUS_MESSAGE)
                Log.w("FolioUpdate", "Atualização não instalada: $status $message")
                AppUpdater.active?.failed(status, message)
            }
        }
    }
}
