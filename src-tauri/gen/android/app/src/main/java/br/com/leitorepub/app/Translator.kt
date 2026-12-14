package br.com.leitorepub.app

import android.app.Activity
import android.util.Log
import com.google.mlkit.common.model.DownloadConditions
import com.google.mlkit.common.model.RemoteModelManager
import com.google.mlkit.nl.languageid.LanguageIdentification
import com.google.mlkit.nl.translate.TranslateLanguage
import com.google.mlkit.nl.translate.TranslateRemoteModel
import com.google.mlkit.nl.translate.Translation
import com.google.mlkit.nl.translate.TranslatorOptions
import org.json.JSONObject

/** Translation on the phone (ML Kit), for when the online one can't be
 * reached. The page asks with
 * {"kind":"translate","request":n,"action":"translate","text","target","source"?}
 * and hears back {"kind":"translate","request":n,"ok",…"text","source"|"message"}.
 * {"action":"prefetch","source","target"} downloads both languages' models on
 * Wi-Fi, after an online translation, so the next one works offline too. */
internal class Translator(private val activity: Activity, private val send: (String) -> Unit) {
    private fun reply(request: Int, ok: Boolean, extra: JSONObject.() -> Unit) {
        val message = JSONObject().put("kind", "translate").put("request", request).put("ok", ok).apply(extra)
        activity.runOnUiThread { send(message.toString()) }
    }

    private fun fail(request: Int, text: String) = reply(request, false) { put("message", text) }

    /** ML Kit's code for a language tag (Google's "zh-CN", "iw"…), if it has one. */
    private fun language(tag: String?): String? {
        val base = tag?.substringBefore('-')?.lowercase()?.let { if (it == "iw") "he" else it } ?: return null
        return TranslateLanguage.fromLanguageTag(base)
    }

    /** Any failure of ML Kit becomes an error in the page, never a crash. */
    fun handle(request: JSONObject) {
        val id = request.optInt("request")
        try { dispatch(request, id) } catch (error: Throwable) {
            Log.w("FolioTranslator", "ML Kit", error)
            if (request.optString("action") == "translate") fail(id, "O tradutor do aparelho não está disponível.")
        }
    }

    private fun dispatch(request: JSONObject, id: Int) {
        val target = language(request.optString("target", "pt")) ?: return fail(id, "Idioma de destino sem tradução no aparelho.")
        when (request.optString("action")) {
            "prefetch" -> {
                val source = language(request.optString("source")) ?: return
                if (source == target) return
                val conditions = DownloadConditions.Builder().requireWifi().build()
                Translation.getClient(TranslatorOptions.Builder().setSourceLanguage(source).setTargetLanguage(target).build())
                    .downloadModelIfNeeded(conditions)
            }
            "translate" -> {
                val text = request.optString("text")
                if (text.isBlank()) return fail(id, "Nada para traduzir.")
                val given = request.optString("source").takeIf { it.isNotEmpty() }
                if (given != null) translate(id, text, given, target)
                else LanguageIdentification.getClient().identifyLanguage(text)
                    .addOnSuccessListener { tag -> translate(id, text, tag, target) }
                    .addOnFailureListener { fail(id, "Não foi possível reconhecer o idioma do trecho.") }
            }
        }
    }

    private fun translate(id: Int, text: String, tag: String, target: String) {
        try { translateNow(id, text, tag, target) } catch (error: Throwable) {
            Log.w("FolioTranslator", "ML Kit", error)
            fail(id, "O tradutor do aparelho não está disponível.")
        }
    }

    private fun translateNow(id: Int, text: String, tag: String, target: String) {
        if (tag == "und") return fail(id, "Não foi possível reconhecer o idioma do trecho.")
        val source = language(tag) ?: return fail(id, "O idioma do trecho não tem tradução no aparelho.")
        if (source == target) return reply(id, true) { put("text", text); put("source", source) }
        RemoteModelManager.getInstance().getDownloadedModels(TranslateRemoteModel::class.java)
            .addOnSuccessListener { downloaded ->
                val have = downloaded.map { it.language }.toSet()
                if (source !in have || target !in have) {
                    fail(id, "Sem internet, e a tradução deste idioma ainda não foi baixada. Traduza algo com internet e Wi-Fi uma vez para usá-la offline.")
                    return@addOnSuccessListener
                }
                val client = Translation.getClient(TranslatorOptions.Builder().setSourceLanguage(source).setTargetLanguage(target).build())
                client.translate(text)
                    .addOnSuccessListener { translated -> reply(id, true) { put("text", translated); put("source", source) } }
                    .addOnFailureListener { fail(id, "Falha ao traduzir no aparelho.") }
                    .addOnCompleteListener { client.close() }
            }
            .addOnFailureListener { fail(id, "Falha ao traduzir no aparelho.") }
    }
}
