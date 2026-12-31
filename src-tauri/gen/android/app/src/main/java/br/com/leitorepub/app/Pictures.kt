package br.com.leitorepub.app

import android.app.Activity
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.graphics.ImageDecoder
import android.os.Build
import android.util.Base64
import android.util.Log
import org.json.JSONObject
import java.io.ByteArrayOutputStream
import java.nio.ByteBuffer
import kotlin.concurrent.thread

/** Opens pictures the WebView has no decoder for (HEIC, above all). The page
 * asks with {"kind":"picture","request":n,"data":base64} and hears back
 * {"kind":"picture","request":n,"ok",…"data"}: a JPEG, upright and small
 * enough for a profile's picture (avatarImage.ts). */
internal class Pictures(private val activity: Activity, private val send: (String) -> Unit) {
    fun handle(request: JSONObject) {
        val id = request.optInt("request")
        val data = request.optString("data")
        thread(name = "codice-picture") {
            val reply = JSONObject().put("kind", "picture").put("request", id)
            try {
                val bitmap = decode(Base64.decode(data, Base64.DEFAULT))
                val jpeg = ByteArrayOutputStream()
                val done = bitmap.compress(Bitmap.CompressFormat.JPEG, 92, jpeg)
                bitmap.recycle()
                check(done) { "JPEG" }
                reply.put("ok", true).put("data", Base64.encodeToString(jpeg.toByteArray(), Base64.NO_WRAP))
            } catch (error: Throwable) {
                // Out of memory included: an error in the page, never a crash.
                Log.w("FolioPictures", "decode", error)
                reply.put("ok", false)
            }
            activity.runOnUiThread { send(reply.toString()) }
        }
    }

    private fun decode(bytes: ByteArray): Bitmap {
        if (Build.VERSION.SDK_INT >= 28) {
            return ImageDecoder.decodeBitmap(ImageDecoder.createSource(ByteBuffer.wrap(bytes))) { decoder, info, _ ->
                decoder.allocator = ImageDecoder.ALLOCATOR_SOFTWARE
                val largest = maxOf(info.size.width, info.size.height)
                if (largest > LARGEST) decoder.setTargetSize(
                    maxOf(1, (info.size.width.toLong() * LARGEST / largest).toInt()),
                    maxOf(1, (info.size.height.toLong() * LARGEST / largest).toInt()))
            }
        }
        val options = BitmapFactory.Options().apply { inJustDecodeBounds = true }
        BitmapFactory.decodeByteArray(bytes, 0, bytes.size, options)
        options.inJustDecodeBounds = false
        options.inSampleSize = 1
        while (maxOf(options.outWidth, options.outHeight) / options.inSampleSize > LARGEST) options.inSampleSize *= 2
        return checkNotNull(BitmapFactory.decodeByteArray(bytes, 0, bytes.size, options)) { "bitmap" }
    }

    private companion object { const val LARGEST = 2048 }
}
