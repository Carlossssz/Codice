package br.com.leitorepub.app

import android.app.PendingIntent
import android.appwidget.AppWidgetManager
import android.appwidget.AppWidgetProvider
import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.graphics.Canvas
import android.graphics.LinearGradient
import android.graphics.Paint
import android.graphics.Path
import android.graphics.Rect
import android.graphics.RectF
import android.graphics.Shader
import android.os.Bundle
import android.util.Base64
import android.util.Log
import android.widget.RemoteViews
import java.io.File
import java.util.concurrent.Executors

internal object CoverWidgets {
    val worker = Executors.newSingleThreadExecutor()
    const val OPEN = "br.com.leitorepub.app.OPEN_WIDGET"
    private val providers = listOf(CompactCover::class.java, LargeCover::class.java)
    private fun prefs(context: Context) = context.getSharedPreferences("cover-widgets", Context.MODE_PRIVATE)
    fun bind(context: Context, widget: Int, book: String) = prefs(context).edit().putString(widget.toString(), book).apply()
    fun forget(context: Context, widget: Int) = prefs(context).edit()
        .remove(widget.toString()).remove("$widget.rotation").remove("$widget.mirror").remove("$widget.style")
        .apply { styles.forEach { remove("$widget.round.$it") } }.apply()
    /** Whether the cover's corners are rounded, per widget and look: "plain"
     * starts rounded (as the launcher rounds widgets), "gold" square. */
    fun rounded(context: Context, widget: Int, style: String = style(context, widget)) =
        prefs(context).getBoolean("$widget.round.$style", style == "plain")
    fun setRounded(context: Context, widget: Int, style: String, on: Boolean) =
        prefs(context).edit().putBoolean("$widget.round.$style", on).apply()
    /** The ribbon's color chosen for a book (in the "gold" look), or null
     * for the gold one. Like the spine's, it belongs to the book. */
    fun ribbonColor(context: Context, book: String): Int? =
        prefs(context).takeIf { it.contains("ribbon.$book") }?.getInt("ribbon.$book", 0)
    fun setRibbonColor(context: Context, book: String, color: Int?) = prefs(context).edit().apply {
        if (color == null) remove("ribbon.$book") else putInt("ribbon.$book", color)
    }.apply()
    /** The gold of the ribbon when no color is chosen. */
    const val GOLD = 0xFFD9B06C.toInt()
    /** How the cover is turned in the widget: 0, 90, 180 or 270 degrees clockwise. */
    fun rotation(context: Context, widget: Int) = prefs(context).getInt("$widget.rotation", 0)
    fun setRotation(context: Context, widget: Int, degrees: Int) = prefs(context).edit().putInt("$widget.rotation", degrees).apply()
    /** The look of every cover widget, chosen in the app's Configurações:
     * "plain" (the whole cover, corners as the launcher rounds them),
     * "wood" (a wooden picture frame with a gold liner) or "gold" (only the
     * gold liner, the default). */
    fun style(context: Context) = prefs(context).getString("style", "gold") ?: "gold"
    /** Chosen in Configurações, the look applies to every widget: the ones
     * given a look of their own in Editar take it too. */
    fun setStyle(context: Context, style: String) {
        if (style !in styles) return
        val prefs = prefs(context)
        prefs.edit().apply {
            putString("style", style)
            prefs.all.keys.filter { it.endsWith(".style") && it.first().isDigit() }.forEach { remove(it) }
        }.apply()
    }
    val styles = listOf("plain", "wood", "gold", "book")
    /** The look of one widget: its own, chosen in Editar, or else the one of
     * Configurações. */
    fun prefsStyle(context: Context, widget: Int): String? = prefs(context).getString("$widget.style", null)
    fun style(context: Context, widget: Int) = prefs(context).getString("$widget.style", null) ?: style(context)
    fun setStyle(context: Context, widget: Int, style: String) {
        if (style in styles) prefs(context).edit().putString("$widget.style", style).apply()
    }
    /** The cover drawn in a look, small, for the previews of Editar. */
    fun preview(cover: Bitmap, style: String, size: Int, title: String, spine: Int?, ink: Int?, round: Boolean, ribbon: Int?): Bitmap =
        framed(cover, size, size, maxOf(1, size / 40), style, 0, false, title, spine, ink, round, ribbon)
    /** Whether the cover is flipped left to right. */
    fun mirrored(context: Context, widget: Int) = prefs(context).getBoolean("$widget.mirror", false)
    fun setMirrored(context: Context, widget: Int, on: Boolean) = prefs(context).edit().putBoolean("$widget.mirror", on).apply()
    fun book(context: Context, widget: Int): String? = prefs(context).getString(widget.toString(), null)
    /** The spine's color chosen for a book (in the "book" style), or null
     * for the automatic one, taken from the cover's left edge. It belongs to
     * the book, so every widget showing it agrees. */
    fun spineColor(context: Context, book: String): Int? =
        prefs(context).takeIf { it.contains("spine.$book") }?.getInt("spine.$book", 0)
    fun setSpineColor(context: Context, book: String, color: Int?) = prefs(context).edit().apply {
        if (color == null) remove("spine.$book") else putInt("spine.$book", color)
    }.apply()
    /** The color of the title on the spine, or null to pick light or dark
     * by the spine's color. */
    fun spineText(context: Context, book: String): Int? =
        prefs(context).takeIf { it.contains("spineText.$book") }?.getInt("spineText.$book", 0)
    fun setSpineText(context: Context, book: String, color: Int?) = prefs(context).edit().apply {
        if (color == null) remove("spineText.$book") else putInt("spineText.$book", color)
    }.apply()
    /** The automatic title color for a spine: light on dark, dark on light. */
    fun autoText(spine: Int): Int {
        val light = 0.299 * android.graphics.Color.red(spine) + 0.587 * android.graphics.Color.green(spine) + 0.114 * android.graphics.Color.blue(spine)
        return if (light < 140) 0xFFF3EDE2.toInt() else 0xFF1E1A16.toInt()
    }
    /** How the book list of the Editar screen is sorted and laid out, as in
     * the library: "added", "title", "author", "progress-desc" or
     * "progress-asc"; "grid", "gridThree" (the default) or "list". */
    fun chooserOrder(context: Context) = prefs(context).getString("chooser.order", "added") ?: "added"
    fun setChooserOrder(context: Context, order: String) = prefs(context).edit().putString("chooser.order", order).apply()
    fun chooserMode(context: Context) = prefs(context).getString("chooser.mode", "gridThree") ?: "gridThree"
    fun setChooserMode(context: Context, mode: String) = prefs(context).edit().putString("chooser.mode", mode).apply()
    /** A small copy of a book's cover for the book list, about [width] pixels wide. */
    fun thumbnail(context: Context, book: String, width: Int): Bitmap? {
        val bytes = coverBytes(context, book) ?: return null
        val bounds = BitmapFactory.Options().apply { inJustDecodeBounds = true }
        BitmapFactory.decodeByteArray(bytes, 0, bytes.size, bounds)
        var sample = 1
        while (bounds.outWidth / (sample * 2) >= width) sample *= 2
        return BitmapFactory.decodeByteArray(bytes, 0, bytes.size, BitmapFactory.Options().apply { inSampleSize = sample })
    }
    /** The cover of a book, decoded, or null. */
    fun cover(context: Context, book: String): Bitmap? =
        coverBytes(context, book)?.let { BitmapFactory.decodeByteArray(it, 0, it.size) }
    /** The automatic spine color: the average of the cover's left edge. */
    fun edgeColor(cover: Bitmap): Int {
        val strip = Bitmap.createBitmap(cover, 0, 0, maxOf(1, cover.width / 12), cover.height)
        val average = Bitmap.createScaledBitmap(strip, 1, 1, true)
        val color = average.getPixel(0, 0) or 0xFF000000.toInt()
        if (average !== strip) average.recycle()
        if (strip !== cover) strip.recycle()
        return color
    }
    /** A few colors from the cover, for choosing a spine: the averages of a
     * 4 by 4 grid, leaving out those too close to one already taken. */
    fun coverColors(cover: Bitmap): List<Int> {
        val grid = Bitmap.createScaledBitmap(cover, 4, 4, true)
        val picked = mutableListOf(edgeColor(cover))
        for (y in 0 until 4) for (x in 0 until 4) {
            val c = grid.getPixel(x, y) or 0xFF000000.toInt()
            val far = picked.all { p ->
                Math.abs(android.graphics.Color.red(p) - android.graphics.Color.red(c)) +
                    Math.abs(android.graphics.Color.green(p) - android.graphics.Color.green(c)) +
                    Math.abs(android.graphics.Color.blue(p) - android.graphics.Color.blue(c)) > 70
            }
            if (far && picked.size < 7) picked.add(c)
        }
        if (grid !== cover) grid.recycle()
        return picked.drop(1)
    }
    fun owned(context: Context, widget: Int): Boolean {
        val info = AppWidgetManager.getInstance(context).getAppWidgetInfo(widget) ?: return false
        return providers.any { ComponentName(context, it) == info.provider }
    }
    // The widgets never open library.sqlite3: Android's SQLite and the app's
    // own (Rust) in one process do not see each other's file locks, which
    // corrupted the library. The app copies what they need to widgets/
    // (Library::widget_snapshot); Tauri's app_local_data_dir is dataDir.
    private fun snapshot(context: Context) = File(context.dataDir, "widgets")
    private fun coverBytes(context: Context, book: String): ByteArray? {
        if (!Regex("^[a-f0-9]{64}$").matches(book)) return null
        val file = File(snapshot(context), "covers/$book.txt")
        val text = runCatching { file.readText() }.getOrNull() ?: return null
        return runCatching { Base64.decode(if (text.startsWith("data:")) text.substringAfter(",") else text, Base64.DEFAULT) }.getOrNull()
    }
    /** The library's books, newest activity first, from the app's copy. */
    private fun shelf(context: Context): List<Pair<Choice, Boolean>> {
        val text = runCatching { File(snapshot(context), "books.json").readText() }.getOrNull() ?: return emptyList()
        val list = runCatching { org.json.JSONArray(text) }.getOrNull() ?: return emptyList()
        return (0 until list.length()).map { list.getJSONObject(it) }.map {
            Choice(it.optString("id"), it.optString("title"), it.optString("author"), it.optInt("progress")) to it.optBoolean("cover")
        }
    }
    private fun title(context: Context, book: String) = shelf(context).firstOrNull { it.first.id == book }?.first?.title ?: ""
    data class Choice(val id: String, val title: String, val author: String, val progress: Int = 0)
    /** The books with a cover, in the order chosen for the Editar screen. */
    fun choices(context: Context, order: String = "added"): List<Choice> = run {
        val books = shelf(context).filter { it.second }.map { it.first }
        val words = java.text.Collator.getInstance(java.util.Locale("pt", "BR")).apply { strength = java.text.Collator.PRIMARY }
        when (order) {
            "title" -> books.sortedWith { a, b -> words.compare(a.title, b.title) }
            "author" -> books.sortedWith { a, b -> words.compare(a.author, b.author).takeIf { it != 0 } ?: words.compare(a.title, b.title) }
            "progress-desc" -> books.sortedByDescending { it.progress }
            "progress-asc" -> books.sortedBy { it.progress }
            else -> books
        }
    }

    fun render(context: Context, widget: Int) {
        val views = RemoteViews(context.packageName, R.layout.widget_cover)
        val id = book(context, widget)
        val image = if (id == null) null else cover(context, id)?.let {
            val name = title(context, id)
            views.setContentDescription(R.id.book_cover, name)
            val (width, height, margin) = size(context, widget)
            framed(it, width, height, margin, style(context, widget), rotation(context, widget), mirrored(context, widget), name,
                spineColor(context, id), spineText(context, id), rounded(context, widget), ribbonColor(context, id)).also { _ -> it.recycle() }
        }
        val action = if (image != null) {
            views.setImageViewBitmap(R.id.book_cover, image)
            Intent(context, MainActivity::class.java).setAction(OPEN)
        } else {
            views.setImageViewResource(R.id.book_cover, R.drawable.widget_blank)
            views.setContentDescription(R.id.book_cover, context.getString(R.string.widget_reassign))
            Intent(context, WidgetConfiguration::class.java).setAction(AppWidgetManager.ACTION_APPWIDGET_CONFIGURE)
        }
        action.putExtra(AppWidgetManager.EXTRA_APPWIDGET_ID, widget)
        val click = PendingIntent.getActivity(context, widget, action, PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE)
        views.setOnClickPendingIntent(R.id.book_cover, click)
        AppWidgetManager.getInstance(context).updateAppWidget(widget, views)
    }
    private const val MIUI_RADIUS_DP = 14.5f
    /** The radius with which the home screen rounds a widget's corners. MIUI
     * cuts about 14.5 dp. Other launchers (Samsung's, Pixel's…) cut more, and
     * on Android 12+ the system says how much; 20 dp is the guess before. */
    private fun launcherRadiusDp(context: Context): Float {
        val home = runCatching {
            context.packageManager.resolveActivity(Intent(Intent.ACTION_MAIN).addCategory(Intent.CATEGORY_HOME), 0)?.activityInfo?.packageName
        }.getOrNull()
        if (home == "com.miui.home" || home == "com.mi.android.globallauncher") return MIUI_RADIUS_DP
        val system = if (android.os.Build.VERSION.SDK_INT >= 31) runCatching {
            context.resources.getDimension(android.R.dimen.system_app_widget_background_radius) / context.resources.displayMetrics.density
        }.getOrDefault(0f) else 0f
        return maxOf(20f, system)
    }
    /** The widget's size on the home screen in pixels, capped so the bitmap
     * stays small enough to send, and the transparent margin in the same
     * pixels: a square corner that far in from each edge stays just clear of
     * the launcher's arc (5 dp for MIUI's 14.5 dp). */
    private fun size(context: Context, widget: Int): Triple<Int, Int, Int> {
        val options = AppWidgetManager.getInstance(context).getAppWidgetOptions(widget)
        val portrait = context.resources.configuration.orientation != android.content.res.Configuration.ORIENTATION_LANDSCAPE
        var width = options.getInt(if (portrait) AppWidgetManager.OPTION_APPWIDGET_MIN_WIDTH else AppWidgetManager.OPTION_APPWIDGET_MAX_WIDTH)
        var height = options.getInt(if (portrait) AppWidgetManager.OPTION_APPWIDGET_MAX_HEIGHT else AppWidgetManager.OPTION_APPWIDGET_MIN_HEIGHT)
        if (width <= 0 || height <= 0) { width = 110; height = 110 }
        val density = context.resources.displayMetrics.density
        var w = width * density
        var h = height * density
        val scale = minOf(1f, 640f / maxOf(w, h))
        w *= scale; h *= scale
        val clear = 5.0 * launcherRadiusDp(context) / MIUI_RADIUS_DP
        return Triple(maxOf(1, w.toInt()), maxOf(1, h.toInt()), Math.ceil(clear * density * scale).toInt())
    }

    /** The cover, cropped to the widget's shape, in the chosen style: alone
     * ("plain"), or in a frame, a dark wooden molding ("wood") and a thin gold
     * liner with a little shadow where the picture meets it. A transparent
     * margin around a frame keeps its corners square where the launcher
     * rounds the widget's. */
    /** A color moved toward white (amount > 0) or black (amount < 0). */
    private fun shade(color: Int, amount: Float): Int {
        val target = if (amount > 0) 255 else 0
        val a = kotlin.math.abs(amount)
        fun mix(c: Int) = (c + (target - c) * a).toInt().coerceIn(0, 255)
        return android.graphics.Color.rgb(mix(android.graphics.Color.red(color)), mix(android.graphics.Color.green(color)), mix(android.graphics.Color.blue(color)))
    }

    private fun framed(cover: Bitmap, fullWidth: Int, fullHeight: Int, frameMargin: Int, style: String, rotation: Int, mirror: Boolean, title: String = "", spine: Int? = null, ink: Int? = null,
                       round: Boolean = style == "plain", ribbon: Int? = null): Bitmap {
        // The book drawn as an object is shrunk only as far as its corners
        // need to stay inside the launcher's arc (the frame margin is 5/14.5
        // of that radius, see size()).
        if (style == "book") return book(cover, fullWidth, fullHeight, frameMargin * MIUI_RADIUS_DP / 5f, rotation, mirror, title, spine, ink)
        val out = Bitmap.createBitmap(fullWidth, fullHeight, Bitmap.Config.ARGB_8888)
        val canvas = Canvas(out)
        val plain = style == "plain"
        val curved = round && style != "wood"
        // Rounded without a frame, the cover fills the widget and its corners
        // follow the launcher's arc (about 14.5 dp); square, it keeps clear of it.
        val margin = if (plain && curved) 0 else frameMargin
        val radius = if (!curved) 0f else frameMargin * if (plain) 2.9f else 2.2f
        canvas.translate(margin.toFloat(), margin.toFloat())
        val width = fullWidth - 2 * margin
        val height = fullHeight - 2 * margin
        val paint = Paint(Paint.ANTI_ALIAS_FLAG or Paint.FILTER_BITMAP_FLAG)
        val short = minOf(width, height).toFloat()
        val wood = if (style == "wood") short * 0.075f else 0f
        val gold = if (plain) 0f else maxOf(2f, short * 0.022f)
        val w = width.toFloat()
        val h = height.toFloat()

        // The picture, cropped like centerCrop, turned and flipped as chosen.
        val inner = RectF(wood + gold, wood + gold, w - wood - gold, h - wood - gold)
        val sideways = rotation == 90 || rotation == 270
        val ratio = if (sideways) inner.height() / inner.width() else inner.width() / inner.height()
        val source = if (cover.width.toFloat() / cover.height > ratio) {
            val cut = ((cover.width - cover.height * ratio) / 2).toInt()
            Rect(cut, 0, cover.width - cut, cover.height)
        } else {
            val cut = ((cover.height - cover.width / ratio) / 2).toInt()
            Rect(0, cut, cover.width, cover.height - cut)
        }
        val innerRadius = maxOf(0f, radius - gold)
        val window = Path().apply { addRoundRect(inner, innerRadius, innerRadius, Path.Direction.CW) }
        canvas.save()
        if (curved) canvas.clipPath(window) else canvas.clipRect(inner)
        canvas.translate(inner.centerX(), inner.centerY())
        canvas.rotate(rotation.toFloat())
        if (mirror) canvas.scale(-1f, 1f)
        val halfW = (if (sideways) inner.height() else inner.width()) / 2
        val halfH = (if (sideways) inner.width() else inner.height()) / 2
        canvas.drawBitmap(cover, source, RectF(-halfW, -halfH, halfW, halfH), paint)
        canvas.restore()

        if (wood > 0f) {
            // The molding: four mitred sides, each shaded across its width like a
            // rounded profile, then lit by side.
            val profile = intArrayOf(0xFF1E0F08.toInt(), 0xFF5A3522.toInt(), 0xFF3F2416.toInt(), 0xFF2A160D.toInt())
            val stops = floatArrayOf(0f, 0.35f, 0.7f, 1f)
            val light = intArrayOf(0x26FFFFFF, 0x0DFFFFFF, 0x33000000, 0x4D000000) // top, left, right, bottom
            val sides = listOf(
                floatArrayOf(0f, 0f, w, 0f, w - wood, wood, wood, wood) to floatArrayOf(0f, 0f, 0f, wood),
                floatArrayOf(0f, 0f, wood, wood, wood, h - wood, 0f, h) to floatArrayOf(0f, 0f, wood, 0f),
                floatArrayOf(w, 0f, w, h, w - wood, h - wood, w - wood, wood) to floatArrayOf(w, 0f, w - wood, 0f),
                floatArrayOf(0f, h, wood, h - wood, w - wood, h - wood, w, h) to floatArrayOf(0f, h, 0f, h - wood),
            )
            sides.forEachIndexed { i, (points, axis) ->
                val path = Path().apply {
                    moveTo(points[0], points[1])
                    for (k in 2 until points.size step 2) lineTo(points[k], points[k + 1])
                    close()
                }
                paint.color = 0xFF000000.toInt()
                paint.shader = LinearGradient(axis[0], axis[1], axis[2], axis[3], profile, stops, Shader.TileMode.CLAMP)
                canvas.drawPath(path, paint)
                paint.shader = null
                paint.color = light[i]
                canvas.drawPath(path, paint)
            }
            // The mitre joints, as fine dark lines.
            paint.style = Paint.Style.STROKE
            paint.strokeWidth = maxOf(1f, short * 0.003f)
            paint.color = 0x59000000
            canvas.drawLine(0f, 0f, wood, wood, paint)
            canvas.drawLine(w, 0f, w - wood, wood, paint)
            canvas.drawLine(0f, h, wood, h - wood, paint)
            canvas.drawLine(w, h, w - wood, h - wood, paint)
            canvas.drawRect(0.5f, 0.5f, w - 0.5f, h - 0.5f, paint)
        }

        if (plain) return out

        // The liner (the ribbon) around the picture: gold, or the book's
        // color with the same metallic play of light.
        paint.style = Paint.Style.STROKE
        paint.strokeWidth = gold
        paint.color = 0xFF000000.toInt()
        val tones = if (ribbon == null || style == "wood") intArrayOf(0xFFF1D49A.toInt(), 0xFFB8863F.toInt(), 0xFFE5C390.toInt(), 0xFF8A6430.toInt())
            else intArrayOf(shade(ribbon, 0.35f), shade(ribbon, -0.15f), shade(ribbon, 0.15f), shade(ribbon, -0.4f))
        paint.shader = LinearGradient(0f, 0f, w, h, tones, floatArrayOf(0f, 0.4f, 0.65f, 1f), Shader.TileMode.CLAMP)
        val line = RectF(wood + gold / 2, wood + gold / 2, w - wood - gold / 2, h - wood - gold / 2)
        val lineRadius = maxOf(0f, radius - gold / 2)
        if (curved) canvas.drawRoundRect(line, lineRadius, lineRadius, paint) else canvas.drawRect(line, paint)
        paint.shader = null
        paint.style = Paint.Style.FILL
        canvas.save()
        if (curved) canvas.clipPath(window)

        // The frame's shadow falling on the picture, from the top left.
        val shade = gold * 2.2f
        paint.color = 0xFF000000.toInt()
        paint.shader = LinearGradient(0f, inner.top, 0f, inner.top + shade, 0x66000000, 0, Shader.TileMode.CLAMP)
        canvas.drawRect(inner.left, inner.top, inner.right, inner.top + shade, paint)
        paint.color = 0xFF000000.toInt()
        paint.shader = LinearGradient(inner.left, 0f, inner.left + shade, 0f, 0x4D000000, 0, Shader.TileMode.CLAMP)
        canvas.drawRect(inner.left, inner.top, inner.left + shade, inner.bottom, paint)
        paint.shader = null
        canvas.restore()
        return out
    }

    /** The title as a spine shows it: without the series or subtitle. */
    private fun spineTitle(title: String) = title.split(" (", ": ", " - ", " – ", " — ").first().trim()

    /** The book itself standing on the home screen: the whole cover, never
     * cropped, seen from a little to the left, so the spine shows beside it,
     * with a soft shadow underneath. The book keeps the cover's shape and
     * sits in the middle of the widget; the rest stays transparent. The
     * spine has no picture of its own: it takes the color of the cover's
     * left edge and the book's title. */
    private fun book(cover: Bitmap, fullWidth: Int, fullHeight: Int, corner: Float, rotation: Int, mirror: Boolean, title: String, spine: Int?, ink: Int?): Bitmap {
        val out = Bitmap.createBitmap(fullWidth, fullHeight, Bitmap.Config.ARGB_8888)
        val canvas = Canvas(out)
        val paint = Paint(Paint.ANTI_ALIAS_FLAG or Paint.FILTER_BITMAP_FLAG)
        val sideways = rotation == 90 || rotation == 270
        val boxW = (if (sideways) fullHeight else fullWidth).toFloat()
        val boxH = (if (sideways) fullWidth else fullHeight).toFloat()

        // The book is a box seen in perspective, so all its edges agree: turned
        // to show the spine on the left and tipped to show a little of the top.
        // Measured in widths of the cover.
        val coverH = cover.height.toFloat() / cover.width
        val depth = 0.22f // the book's thickness
        val turn = Math.toRadians(-30.0)
        val tip = Math.toRadians(9.0)
        val eye = 4.5f // the eye's distance: a gentle perspective
        val below = 0.5f * coverH // the book sits this far below the eye, near its top
        val cosT = Math.cos(turn).toFloat(); val sinT = Math.sin(turn).toFloat()
        val cosP = Math.cos(tip).toFloat(); val sinP = Math.sin(tip).toFloat()
        fun project(x: Float, y: Float, z: Float): List<Float> {
            val px = x - 0.5f; val py = y - coverH / 2; val pz = z - depth / 2
            val x1 = px * cosT + pz * sinT
            val z1 = -px * sinT + pz * cosT
            val y2 = py * cosP - z1 * sinP
            val z2 = py * sinP + z1 * cosP
            val scale = eye / (eye + z2)
            return listOf(x1 * scale, (y2 + below) * scale)
        }
        fun face(vararg corners: Triple<Float, Float, Float>) =
            corners.flatMap { (x, y, z) -> project(x, y, z) }.toFloatArray()
        val frontTopLeft = Triple(0f, 0f, 0f)
        val frontTopRight = Triple(1f, 0f, 0f)
        val frontBottomRight = Triple(1f, coverH, 0f)
        val frontBottomLeft = Triple(0f, coverH, 0f)
        val backTopLeft = Triple(0f, 0f, depth)
        val backTopRight = Triple(1f, 0f, depth)
        val backBottomLeft = Triple(0f, coverH, depth)
        val coverPoints = face(frontTopLeft, frontTopRight, frontBottomRight, frontBottomLeft)
        val spinePoints = face(backTopLeft, frontTopLeft, frontBottomLeft, backBottomLeft)
        val topPoints = face(backTopLeft, frontTopLeft, frontTopRight, backTopRight)
        val all = coverPoints + spinePoints + topPoints
        val xs = all.filterIndexed { i, _ -> i % 2 == 0 }
        val ys = all.filterIndexed { i, _ -> i % 2 == 1 }
        val bookW = xs.max() - xs.min()
        val bookH = ys.max() - ys.min()
        // Just enough room for the shadow, mostly below and to the right, so
        // the book fills the widget.
        val padLeft = 0.012f; val padRight = 0.022f; val padTop = 0.006f; val padBottom = 0.034f
        fun placed(k: Float) = android.graphics.Matrix().apply {
            preTranslate(fullWidth / 2f, fullHeight / 2f)
            preRotate(rotation.toFloat())
            if (mirror) preScale(-1f, 1f)
            preScale(k, k)
            preTranslate(-(xs.max() + padRight + xs.min() - padLeft) / 2, -(ys.max() + padBottom + ys.min() - padTop) / 2)
        }
        // When the widget has nearly the book's shape (the smallest size), the
        // book's corners land where the launcher rounds the widget's and get
        // cut. The book is made just small enough for every corner to clear
        // the arc; elsewhere it keeps filling the widget.
        fun clear(m: android.graphics.Matrix): Boolean {
            val points = all.copyOf().also { m.mapPoints(it) }
            val r = corner + 1f
            for (i in points.indices step 2) {
                val dx = maxOf(r - points[i], points[i] - (fullWidth - r), 0f)
                val dy = maxOf(r - points[i + 1], points[i + 1] - (fullHeight - r), 0f)
                if (dx > 0f && dy > 0f && dx * dx + dy * dy > corner * corner) return false
            }
            return true
        }
        val fill = minOf(boxW / (bookW + padLeft + padRight), boxH / (bookH + padTop + padBottom))
        var k = fill
        while (k > fill * 0.6f && !clear(placed(k))) k *= 0.99f
        val place = placed(k)
        val hinge = coverPoints[0] // where the spine meets the cover
        val right = coverPoints[2]
        fun quad(vararg p: Float) = Path().apply {
            moveTo(p[0], p[1]); lineTo(p[2], p[3]); lineTo(p[4], p[5]); lineTo(p[6], p[7]); close()
        }
        val spinePath = quad(*spinePoints)
        val coverPath = quad(*coverPoints)
        val topPath = quad(*topPoints)

        // The shadow on the "shelf", a little below and to the right.
        // Drawn in pixels: a blur measured in cover widths spread over the
        // whole widget, and its cut edges showed as a gray box.
        val outline = Path().apply {
            addPath(spinePath); addPath(coverPath); addPath(topPath)
            transform(android.graphics.Matrix().apply { setTranslate(0.006f, 0.014f); postConcat(place) })
        }
        paint.color = 0x59000000
        paint.maskFilter = android.graphics.BlurMaskFilter(0.016f * k, android.graphics.BlurMaskFilter.Blur.NORMAL)
        canvas.drawPath(outline, paint)
        paint.maskFilter = null
        canvas.concat(place)

        // The top: the page edges, cream with fine lines along them, between
        // the boards of the two covers.
        paint.color = 0xFF000000.toInt()
        paint.shader = LinearGradient(0f, topPoints[1], 0f, topPoints[3], 0xFFD9D1C1.toInt(), 0xFFF1EBDF.toInt(), Shader.TileMode.CLAMP)
        canvas.drawPath(topPath, paint)
        paint.shader = null
        canvas.save()
        canvas.clipPath(topPath)
        paint.style = Paint.Style.STROKE
        paint.strokeWidth = 0.0022f
        paint.color = 0x1F000000
        for (i in 1..9) {
            val (x0, y0) = project(0f, 0f, depth * i / 10f)
            val (x1, y1) = project(1f, 0f, depth * i / 10f)
            canvas.drawLine(x0, y0, x1, y1, paint)
        }
        paint.style = Paint.Style.FILL
        canvas.restore()

        // The spine: one color, chosen for the book or else the average of the cover's left edge, with
        // the title running down it, shaded as a rounded back.
        val spineColor = spine ?: edgeColor(cover)
        canvas.save()
        canvas.clipPath(spinePath)
        paint.color = spineColor
        canvas.drawPath(spinePath, paint)
        val name = spineTitle(title)
        if (name.isNotEmpty()) {
            // The title is set on a flat spine, in pixels, and then laid on the
            // slanted one, so it follows the spine’s perspective.
            val flatW = depth * k
            val flatH = coverH * k
            canvas.save()
            canvas.concat(android.graphics.Matrix().apply {
                setPolyToPoly(floatArrayOf(0f, 0f, flatW, 0f, flatW, flatH, 0f, flatH), 0, spinePoints, 0, 4)
            })
            canvas.translate(flatW / 2, flatH / 2)
            canvas.rotate(90f)
            val text = Paint(Paint.ANTI_ALIAS_FLAG or Paint.SUBPIXEL_TEXT_FLAG).apply {
                color = ink ?: autoText(spineColor)
                typeface = android.graphics.Typeface.create(android.graphics.Typeface.SERIF, android.graphics.Typeface.BOLD)
                textAlign = Paint.Align.CENTER
                textSize = flatW * 0.42f
                letterSpacing = 0.08f
            }
            val room = flatH * 0.8f
            if (text.measureText(name) > room) text.textSize *= room / text.measureText(name)
            val label = android.text.TextUtils.ellipsize(name, android.text.TextPaint(text), room, android.text.TextUtils.TruncateAt.END).toString()
            canvas.drawText(label, 0f, -(text.descent() + text.ascent()) / 2, text)
            canvas.restore()
        }
        paint.color = 0xFF000000.toInt()
        paint.shader = LinearGradient(spinePoints[0], 0f, hinge, 0f,
            intArrayOf(0x99000000.toInt(), 0x4D000000, 0x14FFFFFF, 0x66000000),
            floatArrayOf(0f, 0.45f, 0.8f, 1f), Shader.TileMode.CLAMP)
        canvas.drawPath(spinePath, paint)
        paint.shader = null
        canvas.restore()

        // The cover, whole, with the hinge's groove and a little gloss.
        canvas.save()
        canvas.clipPath(coverPath)
        val toCover = android.graphics.Matrix().apply {
            setPolyToPoly(floatArrayOf(0f, 0f, cover.width.toFloat(), 0f, cover.width.toFloat(), cover.height.toFloat(), 0f, cover.height.toFloat()), 0, coverPoints, 0, 4)
        }
        paint.color = 0xFF000000.toInt()
        canvas.drawBitmap(cover, toCover, paint)
        paint.color = 0xFF000000.toInt()
        paint.shader = LinearGradient(hinge, 0f, hinge + 0.07f, 0f,
            intArrayOf(0x59000000, 0x1FFFFFFF, 0x40000000, 0),
            floatArrayOf(0f, 0.3f, 0.55f, 1f), Shader.TileMode.CLAMP)
        canvas.drawRect(hinge, ys.min(), hinge + 0.07f, ys.max(), paint)
        paint.color = 0xFF000000.toInt()
        paint.shader = LinearGradient(coverPoints[0], coverPoints[1], coverPoints[4], coverPoints[5],
            intArrayOf(0x24FFFFFF, 0, 0x1F000000), floatArrayOf(0f, 0.45f, 1f), Shader.TileMode.CLAMP)
        canvas.drawPath(coverPath, paint)
        paint.color = 0xFF000000.toInt()
        paint.shader = LinearGradient(right - 0.02f, 0f, right, 0f, 0, 0x33000000, Shader.TileMode.CLAMP)
        canvas.drawRect(right - 0.02f, ys.min(), right, ys.max(), paint)
        paint.shader = null
        canvas.restore()

        // A fine dark edge around the book.
        paint.style = Paint.Style.STROKE
        paint.strokeWidth = 0.004f
        paint.color = 0x40000000
        canvas.drawPath(topPath, paint)
        canvas.drawPath(spinePath, paint)
        canvas.drawPath(coverPath, paint)
        return out
    }

    fun refresh(context: Context) {
        val app = context.applicationContext
        worker.execute {
            val manager = AppWidgetManager.getInstance(app)
            providers.forEach { provider ->
                manager.getAppWidgetIds(ComponentName(app, provider)).forEach { updateSafely(app, it) }
            }
        }
    }
    fun updateSafely(context: Context, widget: Int) {
        try { render(context, widget) }
        catch (e: Exception) { Log.e("FolioWidget", "Falha ao atualizar a capa da instância " + widget, e) }
    }
}

abstract class CoverProvider : AppWidgetProvider() {
    override fun onUpdate(context: Context, manager: AppWidgetManager, ids: IntArray) {
        val result = goAsync()
        CoverWidgets.worker.execute {
            try { ids.forEach { CoverWidgets.updateSafely(context, it) } }
            finally { result.finish() }
        }
    }
    override fun onAppWidgetOptionsChanged(context: Context, manager: AppWidgetManager, widget: Int, options: Bundle) {
        // A new size needs the frame drawn again to fit it.
        val result = goAsync()
        CoverWidgets.worker.execute {
            try { CoverWidgets.updateSafely(context, widget) }
            finally { result.finish() }
        }
    }
    override fun onDeleted(context: Context, ids: IntArray) = ids.forEach { CoverWidgets.forget(context, it) }
    override fun onRestored(context: Context, oldIds: IntArray, newIds: IntArray) {
        oldIds.zip(newIds.toList()).forEach { (old, new) ->
            CoverWidgets.book(context, old)?.let { CoverWidgets.bind(context, new, it) }
            CoverWidgets.setRotation(context, new, CoverWidgets.rotation(context, old))
            CoverWidgets.setMirrored(context, new, CoverWidgets.mirrored(context, old))
            CoverWidgets.prefsStyle(context, old)?.let { CoverWidgets.setStyle(context, new, it) }
            listOf("plain", "gold").forEach { CoverWidgets.setRounded(context, new, it, CoverWidgets.rounded(context, old, it)) }
            CoverWidgets.forget(context, old)
        }
    }
}
class CompactCover : CoverProvider()
class LargeCover : CoverProvider()
