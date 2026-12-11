package br.com.leitorepub.app

import android.app.PendingIntent
import android.appwidget.AppWidgetManager
import android.appwidget.AppWidgetProvider
import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.graphics.Bitmap
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.Paint
import android.graphics.RectF
import android.graphics.Typeface
import android.os.Bundle
import android.text.Layout
import android.text.StaticLayout
import android.text.TextPaint
import android.text.TextUtils
import android.util.Log
import android.widget.RemoteViews
import org.json.JSONArray
import java.io.File

/** The quote widget: one of the reader's quotes, on a card of the colors
 * chosen, with the book's name below it on the right. Like the covers, it
 * reads only widgets/quotes.json (Library::widget_snapshot), never the
 * database. A tap opens the book at the quote. */
internal object QuoteWidgets {
    const val OPEN = "br.com.leitorepub.app.OPEN_QUOTE"
    const val PAPER = 0xFFF4ECDC.toInt()
    const val INK = 0xFF2B2118.toInt()
    /** The smallest size of a quote (for a card of 320 by 160); a longer one
     * scrolls in the widget at this size instead of shrinking. */
    const val MIN = 15f
    data class Quote(val id: Long, val book: String, val text: String, val title: String, val author: String)

    private fun prefs(context: Context) = context.getSharedPreferences("quote-widgets", Context.MODE_PRIVATE)
    fun quote(context: Context, widget: Int): Long? = prefs(context).getLong("$widget.quote", -1L).takeIf { it >= 0 }
    fun bind(context: Context, widget: Int, quote: Long) = prefs(context).edit().putLong("$widget.quote", quote).apply()
    fun background(context: Context, widget: Int) = prefs(context).getInt("$widget.background", PAPER)
    fun setBackground(context: Context, widget: Int, color: Int) = prefs(context).edit().putInt("$widget.background", color).apply()
    fun ink(context: Context, widget: Int) = prefs(context).getInt("$widget.ink", INK)
    fun setInk(context: Context, widget: Int, color: Int) = prefs(context).edit().putInt("$widget.ink", color).apply()
    fun forget(context: Context, widget: Int) =
        prefs(context).edit().remove("$widget.quote").remove("$widget.background").remove("$widget.ink").apply()

    fun owned(context: Context, widget: Int): Boolean {
        val info = AppWidgetManager.getInstance(context).getAppWidgetInfo(widget) ?: return false
        return ComponentName(context, QuoteProvider::class.java) == info.provider
    }

    fun quotes(context: Context): List<Quote> {
        val file = File(File(context.dataDir, "widgets"), "quotes.json")
        if (!file.exists()) return emptyList()
        val list = JSONArray(file.readText())
        return List(list.length()) { i ->
            val item = list.getJSONObject(i)
            Quote(item.getLong("id"), item.getString("book"), item.getString("text").trim(), item.optString("title"), item.optString("author"))
        }
    }

    /** The card: the quote as large as fits, in a serif, and the book's name
     * below on the right, smaller and fainter. The corners are rounded about
     * as the launcher rounds a widget's. */
    fun card(context: Context, quote: Quote?, background: Int, ink: Int, width: Int, height: Int): Bitmap {
        val out = Bitmap.createBitmap(width, height, Bitmap.Config.ARGB_8888)
        val canvas = Canvas(out)
        // The measures below are for a card about 320 by 160; the bitmap may
        // be drawn smaller than the widget (CoverWidgets.size), so they scale
        // with it rather than with the screen.
        val density = minOf(width / 320f, height / 160f).coerceAtLeast(0.5f)
        val paint = Paint(Paint.ANTI_ALIAS_FLAG).apply { color = background }
        val radius = CoverWidgets.launcherRadiusDp(context) * context.resources.displayMetrics.density
        canvas.drawRoundRect(RectF(0f, 0f, width.toFloat(), height.toFloat()), radius, radius, paint)
        val pad = 16f * density
        val inner = (width - pad * 2).toInt().coerceAtLeast(1)
        val text = quote?.let { "“" + it.text + "”" } ?: context.getString(R.string.quote_none)
        val name = quote?.title?.takeIf { it.isNotBlank() } ?: ""
        val namePaint = TextPaint(Paint.ANTI_ALIAS_FLAG).apply {
            color = Color.argb(170, Color.red(ink), Color.green(ink), Color.blue(ink))
            typeface = Typeface.create(Typeface.SERIF, Typeface.ITALIC)
            textSize = 12f * density
        }
        val nameHeight = if (name.isEmpty()) 0f else namePaint.fontSpacing + 8f * density
        val room = height - pad * 2 - nameHeight
        val quotePaint = TextPaint(Paint.ANTI_ALIAS_FLAG).apply {
            color = ink
            typeface = Typeface.SERIF
        }
        // The largest size from 22 down to MIN at which the whole quote fits;
        // past that (the widget scrolls then, render), the smallest, cut with
        // an ellipsis.
        var layout: StaticLayout? = null
        var size = 22f
        while (size >= MIN) {
            quotePaint.textSize = size * density
            val attempt = StaticLayout.Builder.obtain(text, 0, text.length, quotePaint, inner)
                .setLineSpacing(0f, 1.12f).setBreakStrategy(Layout.BREAK_STRATEGY_HIGH_QUALITY).build()
            if (attempt.height <= room) { layout = attempt; break }
            size -= 1f
        }
        if (layout == null) {
            quotePaint.textSize = MIN * density
            val lines = maxOf(1, (room / (quotePaint.fontSpacing * 1.12f)).toInt())
            layout = StaticLayout.Builder.obtain(text, 0, text.length, quotePaint, inner)
                .setLineSpacing(0f, 1.12f).setMaxLines(lines).setEllipsize(TextUtils.TruncateAt.END).build()
        }
        // The quote and the name together, in the middle of the card.
        val block = layout.height + nameHeight
        val top = pad + (height - pad * 2 - block) / 2f
        canvas.save()
        canvas.translate(pad, top)
        layout.draw(canvas)
        canvas.restore()
        if (name.isNotEmpty()) {
            val shown = TextUtils.ellipsize(name, namePaint, inner.toFloat(), TextUtils.TruncateAt.END).toString()
            canvas.drawText(shown, width - pad - namePaint.measureText(shown), top + layout.height + 8f * density - namePaint.ascent(), namePaint)
        }
        return out
    }

    /** Whether the whole quote fits the card at MIN or larger, by the
     * measures of card(). */
    fun fits(context: Context, quote: Quote, width: Int, height: Int): Boolean {
        val unit = minOf(width / 320f, height / 160f).coerceAtLeast(0.5f)
        val pad = 16f * unit
        val inner = (width - pad * 2).toInt().coerceAtLeast(1)
        val namePaint = TextPaint(Paint.ANTI_ALIAS_FLAG).apply { typeface = Typeface.create(Typeface.SERIF, Typeface.ITALIC); textSize = 12f * unit }
        val nameHeight = if (quote.title.isBlank()) 0f else namePaint.fontSpacing + 8f * unit
        val text = "“" + quote.text + "”"
        val paint = TextPaint(Paint.ANTI_ALIAS_FLAG).apply { typeface = Typeface.SERIF; textSize = MIN * unit }
        val layout = StaticLayout.Builder.obtain(text, 0, text.length, paint, inner)
            .setLineSpacing(0f, 1.12f).setBreakStrategy(Layout.BREAK_STRATEGY_HIGH_QUALITY).build()
        return layout.height <= height - pad * 2 - nameHeight
    }

    /** The widget's size on the screen, in pixels, and the unit of card()'s
     * measures at that size. */
    fun screenUnit(context: Context, widget: Int): Float {
        val options = AppWidgetManager.getInstance(context).getAppWidgetOptions(widget)
        val portrait = context.resources.configuration.orientation != android.content.res.Configuration.ORIENTATION_LANDSCAPE
        var width = options.getInt(if (portrait) AppWidgetManager.OPTION_APPWIDGET_MIN_WIDTH else AppWidgetManager.OPTION_APPWIDGET_MAX_WIDTH)
        var height = options.getInt(if (portrait) AppWidgetManager.OPTION_APPWIDGET_MAX_HEIGHT else AppWidgetManager.OPTION_APPWIDGET_MIN_HEIGHT)
        if (width <= 0 || height <= 0) { width = 250; height = 110 }
        val density = context.resources.displayMetrics.density
        return minOf(width * density / 320f, height * density / 160f).coerceAtLeast(0.5f)
    }

    /** A plain card of the background color, behind the scrolling quote. */
    private fun plainCard(context: Context, background: Int, width: Int, height: Int): Bitmap {
        val out = Bitmap.createBitmap(width, height, Bitmap.Config.ARGB_8888)
        val radius = CoverWidgets.launcherRadiusDp(context) * context.resources.displayMetrics.density
        Canvas(out).drawRoundRect(RectF(0f, 0f, width.toFloat(), height.toFloat()), radius, radius,
            Paint(Paint.ANTI_ALIAS_FLAG).apply { color = background })
        return out
    }

    fun render(context: Context, widget: Int) {
        val id = quote(context, widget)
        val chosen = id?.let { q -> quotes(context).firstOrNull { it.id == q } }
        val (width, height, _) = CoverWidgets.size(context, widget)
        if (chosen != null && !fits(context, chosen, width, height)) return renderScrolling(context, widget, chosen, width, height)
        val views = RemoteViews(context.packageName, R.layout.widget_cover)
        views.setImageViewBitmap(R.id.book_cover, card(context, chosen, background(context, widget), ink(context, widget), width, height))
        views.setContentDescription(R.id.book_cover, chosen?.text ?: context.getString(R.string.quote_none))
        val action = if (chosen != null) Intent(context, MainActivity::class.java).setAction(OPEN)
        else Intent(context, QuoteConfiguration::class.java).setAction(AppWidgetManager.ACTION_APPWIDGET_CONFIGURE)
        action.putExtra(AppWidgetManager.EXTRA_APPWIDGET_ID, widget)
        val click = PendingIntent.getActivity(context, widget, action, PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE)
        views.setOnClickPendingIntent(R.id.book_cover, click)
        AppWidgetManager.getInstance(context).updateAppWidget(widget, views)
    }

    /** A quote too long for the card at MIN: it scrolls up and down at that
     * size (a one-row list, QuoteListService), over a plain card. */
    private fun renderScrolling(context: Context, widget: Int, quote: Quote, width: Int, height: Int) {
        val views = RemoteViews(context.packageName, R.layout.widget_quote_list)
        views.setImageViewBitmap(R.id.quote_background, plainCard(context, background(context, widget), width, height))
        // The quote scrolls; the book's name stays at the foot, on the right.
        val unit = screenUnit(context, widget)
        val pad = (16f * unit).toInt()
        views.setViewPadding(R.id.quote_list, pad, pad, pad, 0)
        val ink = ink(context, widget)
        views.setTextViewText(R.id.quote_footer, quote.title)
        views.setTextColor(R.id.quote_footer, Color.argb(170, Color.red(ink), Color.green(ink), Color.blue(ink)))
        views.setTextViewTextSize(R.id.quote_footer, android.util.TypedValue.COMPLEX_UNIT_PX, 12f * unit)
        views.setViewPadding(R.id.quote_footer, pad, (8f * unit).toInt(), pad, (12f * unit).toInt())
        views.setViewVisibility(R.id.quote_footer, if (quote.title.isBlank()) android.view.View.GONE else android.view.View.VISIBLE)
        val adapter = Intent(context, QuoteListService::class.java).putExtra(AppWidgetManager.EXTRA_APPWIDGET_ID, widget)
        adapter.data = android.net.Uri.parse(adapter.toUri(Intent.URI_INTENT_SCHEME))
        @Suppress("DEPRECATION")
        views.setRemoteAdapter(R.id.quote_list, adapter)
        val open = Intent(context, MainActivity::class.java).setAction(OPEN).putExtra(AppWidgetManager.EXTRA_APPWIDGET_ID, widget)
        val mutable = if (android.os.Build.VERSION.SDK_INT >= 31) PendingIntent.FLAG_MUTABLE else 0
        views.setPendingIntentTemplate(R.id.quote_list, PendingIntent.getActivity(context, widget, open, PendingIntent.FLAG_UPDATE_CURRENT or mutable))
        views.setOnClickPendingIntent(R.id.quote_footer, PendingIntent.getActivity(context, widget + 1_000_000, open,
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE))
        val manager = AppWidgetManager.getInstance(context)
        manager.updateAppWidget(widget, views)
        @Suppress("DEPRECATION")
        manager.notifyAppWidgetViewDataChanged(widget, R.id.quote_list)
    }

    fun updateSafely(context: Context, widget: Int) {
        try { render(context, widget) }
        catch (e: Exception) { Log.e("FolioWidget", "Falha ao atualizar a citação " + widget, e) }
    }

    fun refresh(context: Context) {
        val app = context.applicationContext
        CoverWidgets.worker.execute {
            AppWidgetManager.getInstance(app).getAppWidgetIds(ComponentName(app, QuoteProvider::class.java)).forEach { updateSafely(app, it) }
        }
    }
}

class QuoteProvider : AppWidgetProvider() {
    override fun onUpdate(context: Context, manager: AppWidgetManager, ids: IntArray) {
        val result = goAsync()
        CoverWidgets.worker.execute {
            try { ids.forEach { QuoteWidgets.updateSafely(context, it) } }
            finally { result.finish() }
        }
    }
    override fun onAppWidgetOptionsChanged(context: Context, manager: AppWidgetManager, widget: Int, options: Bundle) {
        val result = goAsync()
        CoverWidgets.worker.execute {
            try { QuoteWidgets.updateSafely(context, widget) }
            finally { result.finish() }
        }
    }
    override fun onDeleted(context: Context, ids: IntArray) = ids.forEach { QuoteWidgets.forget(context, it) }
    override fun onRestored(context: Context, oldIds: IntArray, newIds: IntArray) {
        oldIds.zip(newIds.toList()).forEach { (old, new) ->
            QuoteWidgets.quote(context, old)?.let { QuoteWidgets.bind(context, new, it) }
            QuoteWidgets.setBackground(context, new, QuoteWidgets.background(context, old))
            QuoteWidgets.setInk(context, new, QuoteWidgets.ink(context, old))
            QuoteWidgets.forget(context, old)
        }
    }
}

/** The one row of a scrolling quote widget: the quote at MIN, then the
 * book's name on the right, in the widget's colors. */
class QuoteListService : android.widget.RemoteViewsService() {
    override fun onGetViewFactory(intent: Intent): RemoteViewsFactory =
        QuoteRow(applicationContext, intent.getIntExtra(AppWidgetManager.EXTRA_APPWIDGET_ID, AppWidgetManager.INVALID_APPWIDGET_ID))
}

private class QuoteRow(private val context: Context, private val widget: Int) : android.widget.RemoteViewsService.RemoteViewsFactory {
    private var quote: QuoteWidgets.Quote? = null
    override fun onCreate() {}
    override fun onDataSetChanged() {
        quote = try {
            QuoteWidgets.quote(context, widget)?.let { id -> QuoteWidgets.quotes(context).firstOrNull { it.id == id } }
        } catch (e: Exception) { null }
    }
    override fun onDestroy() {}
    override fun getCount() = if (quote == null) 0 else 1
    override fun getViewAt(position: Int): RemoteViews {
        val views = RemoteViews(context.packageName, R.layout.widget_quote_item)
        val chosen = quote ?: return views
        val unit = QuoteWidgets.screenUnit(context, widget)
        val ink = QuoteWidgets.ink(context, widget)
        views.setTextViewText(R.id.quote_text, "“" + chosen.text + "”")
        views.setTextColor(R.id.quote_text, ink)
        views.setTextViewTextSize(R.id.quote_text, android.util.TypedValue.COMPLEX_UNIT_PX, QuoteWidgets.MIN * unit)
        views.setOnClickFillInIntent(R.id.quote_item, Intent())
        return views
    }
    override fun getLoadingView(): RemoteViews? = null
    override fun getViewTypeCount() = 1
    override fun getItemId(position: Int) = position.toLong()
    override fun hasStableIds() = true
}
