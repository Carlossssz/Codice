package br.com.leitorepub.app

import android.app.Activity
import android.appwidget.AppWidgetManager
import android.content.Intent
import android.content.res.ColorStateList
import android.graphics.Color
import android.graphics.Typeface
import android.graphics.drawable.GradientDrawable
import android.graphics.drawable.RippleDrawable
import android.os.Bundle
import android.text.TextUtils
import android.view.Gravity
import android.view.View
import android.widget.FrameLayout
import android.widget.ImageView
import android.widget.LinearLayout
import android.widget.ScrollView
import android.widget.TextView

/** Choosing the quote widget's quote, among those of every book, and the
 * colors of its card and of its text, with a preview of the widget above. */
class QuoteConfiguration : Activity() {
    private val ink = Color.rgb(243, 237, 226)
    private val muted = Color.rgb(177, 173, 165)
    private val gold = Color.rgb(229, 182, 110)
    private val card = Color.rgb(26, 23, 20)
    private val line = Color.rgb(58, 48, 37)

    private val backgrounds = listOf(QuoteWidgets.PAPER, 0xFFFFFFFF.toInt(), 0xFFE9DCC3.toInt(), 0xFFDDE5D6.toInt(),
        0xFF1C1A17.toInt(), 0xFF000000.toInt(), 0xFF1F2A3A.toInt())
    private val inks = listOf(QuoteWidgets.INK, 0xFF000000.toInt(), 0xFF5A3E2B.toInt(), 0xFF1F3A5F.toInt(),
        0xFFFFFFFF.toInt(), 0xFFF3EDE2.toInt(), 0xFFE5B66E.toInt())

    private var widget = AppWidgetManager.INVALID_APPWIDGET_ID
    private var contentWidth = 0
    private lateinit var preview: ImageView
    private lateinit var list: LinearLayout
    private lateinit var close: TextView
    private lateinit var scroller: ScrollView
    private var quotes: List<QuoteWidgets.Quote> = emptyList()

    override fun onCreate(state: Bundle?) {
        super.onCreate(state)
        setResult(RESULT_CANCELED)
        widget = intent.getIntExtra(AppWidgetManager.EXTRA_APPWIDGET_ID, AppWidgetManager.INVALID_APPWIDGET_ID)
        if (!QuoteWidgets.owned(this, widget)) { finish(); return }
        val shown = QuoteWidgets.quote(this, widget) != null
        if (shown) setResult(RESULT_OK, Intent().putExtra(AppWidgetManager.EXTRA_APPWIDGET_ID, widget))
        contentWidth = resources.displayMetrics.widthPixels - dp(36)

        val page = LinearLayout(this).apply { orientation = LinearLayout.VERTICAL; setBackgroundColor(Color.BLACK) }
        page.addView(text(getString(if (shown) R.string.quote_edit else R.string.quote_choose), 28, ink).apply {
            typeface = Typeface.create(Typeface.SERIF, Typeface.BOLD)
            setPadding(dp(18), dp(14), dp(18), dp(6))
        })
        val column = LinearLayout(this).apply { orientation = LinearLayout.VERTICAL; setPadding(dp(18), dp(8), dp(18), dp(16)) }
        scroller = ScrollView(this).apply { addView(column); isVerticalScrollBarEnabled = false }
        page.addView(scroller, LinearLayout.LayoutParams(-1, 0, 1f))

        // The widget as it will look.
        preview = ImageView(this).apply { scaleType = ImageView.ScaleType.FIT_CENTER }
        column.addView(preview, LinearLayout.LayoutParams(-1, contentWidth / 2).apply { bottomMargin = dp(20) })

        column.addView(heading(getString(R.string.quote_colors)))
        val colors = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            setPadding(dp(14), dp(14), dp(14), dp(16))
            background = rounded(card, dp(18).toFloat(), line)
        }
        column.addView(colors, LinearLayout.LayoutParams(-1, -2))
        val backgroundRow = LinearLayout(this).apply { orientation = LinearLayout.VERTICAL }
        val inkRow = LinearLayout(this).apply { orientation = LinearLayout.VERTICAL }
        colors.addView(backgroundRow)
        colors.addView(inkRow, LinearLayout.LayoutParams(-1, -2).apply { topMargin = dp(16) })
        colorRow(backgroundRow, getString(R.string.quote_background), backgrounds, { QuoteWidgets.background(this, widget) }) {
            QuoteWidgets.setBackground(this, widget, it); changed()
        }
        colorRow(inkRow, getString(R.string.quote_ink), inks, { QuoteWidgets.ink(this, widget) }) {
            QuoteWidgets.setInk(this, widget, it); changed()
        }

        column.addView(heading(getString(R.string.quote_heading)), LinearLayout.LayoutParams(-1, -2).apply { topMargin = dp(28) })
        list = LinearLayout(this).apply { orientation = LinearLayout.VERTICAL }
        column.addView(list, LinearLayout.LayoutParams(-1, -2))

        close = button(getString(if (shown) R.string.widget_close else R.string.widget_cancel)) { finish() }.apply { gravity = Gravity.CENTER }
        page.addView(FrameLayout(this).apply {
            setPadding(dp(18), dp(8), dp(18), dp(10))
            addView(close, FrameLayout.LayoutParams(-1, -2))
        })
        // Black bars, as in the cover widgets' Editar; the theme's colored
        // status bar showed above the black page.
        androidx.core.view.WindowCompat.setDecorFitsSystemWindows(window, false)
        @Suppress("DEPRECATION")
        window.statusBarColor = Color.BLACK
        @Suppress("DEPRECATION")
        window.navigationBarColor = Color.BLACK
        setContentView(page)
        androidx.core.view.WindowCompat.getInsetsController(window, page).apply {
            isAppearanceLightStatusBars = false
            isAppearanceLightNavigationBars = false
        }
        androidx.core.view.ViewCompat.setOnApplyWindowInsetsListener(page) { view, insets ->
            val safe = insets.getInsets(androidx.core.view.WindowInsetsCompat.Type.systemBars() or androidx.core.view.WindowInsetsCompat.Type.displayCutout())
            view.setPadding(safe.left, safe.top, safe.right, safe.bottom)
            insets
        }
        androidx.core.view.ViewCompat.requestApplyInsets(page)

        CoverWidgets.worker.execute {
            val found = try { QuoteWidgets.quotes(this) } catch (e: Exception) { emptyList() }
            runOnUiThread {
                if (isFinishing || isDestroyed) return@runOnUiThread
                quotes = found
                showQuotes()
                drawPreview()
            }
        }
    }

    /** The preview and the widget, after a change. */
    private fun changed() {
        drawPreview()
        if (QuoteWidgets.quote(this, widget) != null) CoverWidgets.worker.execute { QuoteWidgets.updateSafely(this, widget) }
    }

    private fun drawPreview() {
        val chosen = QuoteWidgets.quote(this, widget)?.let { id -> quotes.firstOrNull { it.id == id } } ?: quotes.firstOrNull()
        val background = QuoteWidgets.background(this, widget)
        val color = QuoteWidgets.ink(this, widget)
        CoverWidgets.worker.execute {
            val bitmap = QuoteWidgets.card(this, chosen, background, color, contentWidth, contentWidth / 2)
            runOnUiThread { if (!isFinishing && !isDestroyed) preview.setImageBitmap(bitmap) }
        }
    }

    /** Every quote, with its book; the one shown framed in gold. A tap shows
     * it on the widget. */
    private fun showQuotes() {
        list.removeAllViews()
        if (quotes.isEmpty()) {
            list.addView(text(getString(R.string.quote_empty), 15, muted).apply { setPadding(dp(2), dp(4), dp(2), dp(4)) })
            return
        }
        val chosen = QuoteWidgets.quote(this, widget)
        quotes.forEach { quote ->
            val on = quote.id == chosen
            val row = LinearLayout(this).apply {
                orientation = LinearLayout.VERTICAL
                setPadding(dp(16), dp(14), dp(16), dp(12))
                background = RippleDrawable(ColorStateList.valueOf(0x33E5B66E),
                    rounded(card, dp(14).toFloat(), if (on) gold else line, if (on) dp(2) else dp(1)), null)
                isFocusable = true
                contentDescription = quote.text
                setOnClickListener { pick(quote) }
            }
            row.addView(text("“" + quote.text + "”", 16, ink).apply {
                typeface = Typeface.SERIF
                maxLines = 5
                ellipsize = TextUtils.TruncateAt.END
                setLineSpacing(0f, 1.1f)
            })
            row.addView(text(quote.title, 13, if (on) gold else muted).apply {
                typeface = Typeface.create(Typeface.SERIF, Typeface.ITALIC)
                gravity = Gravity.END
                maxLines = 1
                ellipsize = TextUtils.TruncateAt.END
                setPadding(0, dp(8), 0, 0)
            }, LinearLayout.LayoutParams(-1, -2))
            list.addView(row, LinearLayout.LayoutParams(-1, -2).apply { bottomMargin = dp(10) })
        }
    }

    private fun pick(quote: QuoteWidgets.Quote) {
        QuoteWidgets.bind(this, widget, quote.id)
        setResult(RESULT_OK, Intent().putExtra(AppWidgetManager.EXTRA_APPWIDGET_ID, widget))
        close.text = getString(R.string.widget_close)
        showQuotes()
        changed()
        // Up to the preview, to see the quote chosen.
        scroller.smoothScrollTo(0, 0)
    }

    /** A row of swatches: a "+" for any color, then the presets. */
    private fun colorRow(row: LinearLayout, label: String, presets: List<Int>, chosen: () -> Int, choose: (Int) -> Unit) {
        lateinit var show: () -> Unit
        show = {
            row.removeAllViews()
            row.addView(text(label, 14, muted).apply { setPadding(dp(2), 0, 0, 0) })
            val swatches = LinearLayout(this).apply { orientation = LinearLayout.HORIZONTAL; isBaselineAligned = false; setPadding(0, dp(10), 0, dp(2)) }
            row.addView(android.widget.HorizontalScrollView(this).apply {
                isHorizontalScrollBarEnabled = false
                overScrollMode = View.OVER_SCROLL_NEVER
                addView(swatches)
            }, LinearLayout.LayoutParams(-1, -2))
            val picked = chosen()
            val own = picked.takeIf { it !in presets }
            swatches.addView(TextView(this).apply {
                text = "+"
                gravity = Gravity.CENTER
                textSize = 22f
                setTextColor(Color.WHITE)
                setShadowLayer(4f, 0f, 1f, 0x99000000.toInt())
                contentDescription = getString(R.string.widget_custom)
                background = GradientDrawable().apply {
                    shape = GradientDrawable.OVAL
                    if (own != null) { setColor(own); setStroke(dp(3), gold) }
                    else {
                        gradientType = GradientDrawable.SWEEP_GRADIENT
                        colors = intArrayOf(0xFFFF5252.toInt(), 0xFFFFD740.toInt(), 0xFF69F0AE.toInt(), 0xFF40C4FF.toInt(), 0xFFE040FB.toInt(), 0xFFFF5252.toInt())
                    }
                }
                isFocusable = true
                setOnClickListener { pickColor(this@QuoteConfiguration, label, picked) { choose(it); show() } }
            }, LinearLayout.LayoutParams(dp(42), dp(42)).apply { marginEnd = dp(12) })
            presets.forEach { color ->
                swatches.addView(TextView(this).apply {
                    contentDescription = String.format("#%06X", color and 0xFFFFFF)
                    background = GradientDrawable().apply {
                        shape = GradientDrawable.OVAL
                        setColor(color)
                        if (color == picked) setStroke(dp(3), if (color == gold) ink else gold) else setStroke(dp(1), 0x40FFFFFF)
                    }
                    isFocusable = true
                    setOnClickListener { choose(color); show() }
                }, LinearLayout.LayoutParams(dp(42), dp(42)).apply { marginEnd = dp(12) })
            }
        }
        show()
    }

    private fun dp(value: Int) = (value * resources.displayMetrics.density + 0.5f).toInt()
    private fun rounded(color: Int, radius: Float, stroke: Int?, width: Int = dp(1)) = GradientDrawable().apply {
        setColor(color)
        cornerRadius = radius
        if (stroke != null) setStroke(width, stroke)
    }
    private fun text(label: String, size: Int, color: Int) = TextView(this).apply {
        text = label
        textSize = size.toFloat()
        setTextColor(color)
    }
    private fun heading(label: String) = text(label, 15, gold).apply {
        typeface = Typeface.DEFAULT_BOLD
        setPadding(dp(2), 0, 0, dp(10))
    }
    private fun button(label: String, action: () -> Unit) = text(label, 16, gold).apply {
        minHeight = dp(48)
        setPadding(dp(14), dp(10), dp(14), dp(10))
        background = RippleDrawable(ColorStateList.valueOf(0x33E5B66E), rounded(Color.rgb(36, 31, 26), dp(12).toFloat(), null), null)
        isFocusable = true
        setOnClickListener { action() }
    }
}
