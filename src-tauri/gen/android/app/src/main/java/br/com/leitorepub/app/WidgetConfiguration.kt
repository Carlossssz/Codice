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
import android.util.Log
import android.view.Gravity
import android.widget.LinearLayout
import android.widget.ScrollView
import android.widget.TextView
import androidx.core.view.ViewCompat
import androidx.core.view.WindowCompat
import androidx.core.view.WindowInsetsCompat

class WidgetConfiguration : Activity() {
    private lateinit var list: LinearLayout
    private val ink = Color.rgb(243, 237, 226)
    private val gold = Color.rgb(229, 182, 110)

    override fun onCreate(state: Bundle?) {
        super.onCreate(state)
        setResult(RESULT_CANCELED)
        val key = AppWidgetManager.EXTRA_APPWIDGET_ID
        val widget = intent.getIntExtra(key, AppWidgetManager.INVALID_APPWIDGET_ID)
        if (!CoverWidgets.owned(this, widget)) { finish(); return }

        val page = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            setPadding(dp(18), dp(18), dp(18), dp(12))
            setBackgroundColor(Color.BLACK)
        }
        val title = text(getString(R.string.widget_choose), 24, ink).apply { typeface = Typeface.SERIF }
        page.addView(title)
        list = LinearLayout(this).apply { orientation = LinearLayout.VERTICAL }
        val scroll = ScrollView(this).apply { addView(list) }
        page.addView(scroll, LinearLayout.LayoutParams(-1, 0, 1f).apply { topMargin = dp(14) })
        val cancel = choice(getString(R.string.widget_cancel), gold) { finish() }
        page.addView(cancel, row())
        WindowCompat.setDecorFitsSystemWindows(window, false)
        setContentView(page)
        WindowCompat.getInsetsController(window, page).apply {
            isAppearanceLightStatusBars = false
            isAppearanceLightNavigationBars = false
        }
        ViewCompat.setOnApplyWindowInsetsListener(page) { view, insets ->
            val safe = insets.getInsets(WindowInsetsCompat.Type.systemBars() or WindowInsetsCompat.Type.displayCutout())
            view.setPadding(safe.left + dp(18), safe.top + dp(18), safe.right + dp(18), safe.bottom + dp(12))
            insets
        }
        ViewCompat.requestApplyInsets(page)

        CoverWidgets.worker.execute {
            try {
                val books = CoverWidgets.choices(this)
                runOnUiThread {
                    if (isFinishing || isDestroyed) return@runOnUiThread
                    if (books.isEmpty()) list.addView(text(getString(R.string.widget_empty), 16, ink), row())
                    books.forEach { book ->
                        val label = listOf(book.title, book.author).filter(String::isNotBlank).joinToString("\n")
                        list.addView(choice(label, ink) {
                            list.removeAllViews()
                            cancel.isEnabled = false
                            CoverWidgets.worker.execute {
                                try {
                                    CoverWidgets.bind(this, widget, book.id)
                                    CoverWidgets.render(this, widget)
                                    runOnUiThread {
                                        setResult(RESULT_OK, Intent().putExtra(key, widget))
                                        finish()
                                    }
                                } catch (e: Exception) {
                                    fail(e)
                                    runOnUiThread { cancel.isEnabled = true }
                                }
                            }
                        }, row())
                    }
                }
            } catch (e: Exception) { fail(e) }
        }
    }

    private fun row() = LinearLayout.LayoutParams(-1, -2).apply { bottomMargin = dp(8) }
    private fun dp(value: Int) = (value * resources.displayMetrics.density + 0.5f).toInt()

    private fun text(label: String, size: Int, color: Int) = TextView(this).apply {
        text = label
        textSize = size.toFloat()
        setTextColor(color)
    }

    private fun choice(label: String, color: Int, action: () -> Unit) = text(label, 16, color).apply {
        gravity = Gravity.CENTER_VERTICAL
        minHeight = dp(48)
        setPadding(dp(14), dp(10), dp(14), dp(10))
        val surface = GradientDrawable().apply {
            setColor(Color.rgb(24, 24, 24))
            cornerRadius = dp(10).toFloat()
        }
        background = RippleDrawable(ColorStateList.valueOf(0x33E5B66E), surface, null)
        isFocusable = true
        setOnClickListener { action() }
    }

    private fun fail(e: Exception) {
        Log.e("FolioWidget", "Falha ao configurar a capa", e)
        runOnUiThread {
            if (!isFinishing && !isDestroyed) {
                list.removeAllViews()
                list.addView(text(getString(R.string.widget_error), 16, ink), row())
            }
        }
    }
}
