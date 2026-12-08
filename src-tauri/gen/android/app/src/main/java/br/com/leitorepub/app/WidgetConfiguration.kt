package br.com.leitorepub.app

import android.app.Activity
import android.app.AlertDialog
import android.appwidget.AppWidgetManager
import android.content.Context
import android.content.Intent
import android.content.res.ColorStateList
import android.graphics.Bitmap
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.Paint
import android.graphics.Typeface
import android.graphics.drawable.GradientDrawable
import android.graphics.drawable.RippleDrawable
import android.os.Bundle
import android.text.Editable
import android.text.TextUtils
import android.text.TextWatcher
import android.view.inputmethod.EditorInfo
import android.view.inputmethod.InputMethodManager
import android.widget.EditText
import android.util.Log
import android.view.Gravity
import android.view.View
import android.widget.FrameLayout
import android.widget.ImageView
import android.widget.LinearLayout
import android.widget.ScrollView
import android.widget.TextView
import androidx.core.view.ViewCompat
import androidx.core.view.WindowCompat
import androidx.core.view.WindowInsetsCompat

/** The widget's Editar screen (and the one shown when a widget is added):
 * how the widget looks, and which book it shows, picked from the covers of
 * the library, sorted and laid out as in the library. */
class WidgetConfiguration : Activity() {
    private val ink = Color.rgb(243, 237, 226)
    private val muted = Color.rgb(177, 173, 165)
    private val gold = Color.rgb(229, 182, 110)
    private val card = Color.rgb(26, 23, 20)
    private val line = Color.rgb(58, 48, 37)
    private val blank = Color.rgb(36, 34, 30)

    private var widget = AppWidgetManager.INVALID_APPWIDGET_ID
    private var current: String? = null
    private lateinit var books: LinearLayout
    private lateinit var orderChip: TextView
    private lateinit var modes: LinearLayout
    private lateinit var cancel: TextView
    private var choices: List<CoverWidgets.Choice> = emptyList()
    /** The words typed in the search, without accents or case. */
    private var query = ""
    /** Draws the four looks' previews again, after a change to the options. */
    private var drawPreviews: () -> Unit = {}
    private lateinit var scroller: ScrollView
    private lateinit var searchBox: View
    private val thumbnails = HashMap<String, Bitmap>()
    private val waiting = HashMap<String, MutableList<ImageView>>()
    private var contentWidth = 0

    private val orders by lazy {
        listOf(
            "added" to getString(R.string.widget_order_added),
            "title" to getString(R.string.widget_order_title),
            "author" to getString(R.string.widget_order_author),
            "progress-desc" to getString(R.string.widget_order_progress_desc),
            "progress-asc" to getString(R.string.widget_order_progress_asc),
        )
    }

    override fun onCreate(state: Bundle?) {
        super.onCreate(state)
        setResult(RESULT_CANCELED)
        widget = intent.getIntExtra(AppWidgetManager.EXTRA_APPWIDGET_ID, AppWidgetManager.INVALID_APPWIDGET_ID)
        if (!CoverWidgets.owned(this, widget)) { finish(); return }
        current = CoverWidgets.book(this, widget)
        val shown = current != null
        contentWidth = resources.displayMetrics.widthPixels - dp(36)

        val page = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            setBackgroundColor(Color.BLACK)
        }
        page.addView(text(getString(if (shown) R.string.widget_edit else R.string.widget_choose), 28, ink).apply {
            typeface = Typeface.create(Typeface.SERIF, Typeface.BOLD)
            setPadding(dp(18), dp(14), dp(18), dp(6))
        })

        val column = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            setPadding(dp(18), dp(8), dp(18), dp(16))
        }
        scroller = ScrollView(this).apply { addView(column); isVerticalScrollBarEnabled = false }
        page.addView(scroller, LinearLayout.LayoutParams(-1, 0, 1f))

        // How the widget looks: turned, flipped and, in the "book" look, the
        // spine's colors. Turning and flipping apply at once to a widget that
        // already shows a book; for a new one, when its book is chosen.
        val redraw = { if (current != null) CoverWidgets.worker.execute { CoverWidgets.updateSafely(this, widget) } }
        column.addView(heading(getString(R.string.widget_appearance)))
        val looks = section()
        column.addView(looks, LinearLayout.LayoutParams(-1, -2))
        val turns = LinearLayout(this).apply { orientation = LinearLayout.HORIZONTAL }
        lateinit var rotate: TextView
        rotate = button(getString(R.string.widget_rotate, CoverWidgets.rotation(this, widget))) {
            val next = (CoverWidgets.rotation(this, widget) + 90) % 360
            CoverWidgets.setRotation(this, widget, next)
            rotate.text = getString(R.string.widget_rotate, next)
            redraw()
        }
        lateinit var mirror: TextView
        val mirrorLabel = { on: Boolean -> getString(if (on) R.string.widget_mirror_on else R.string.widget_mirror_off) }
        mirror = button(mirrorLabel(CoverWidgets.mirrored(this, widget))) {
            val next = !CoverWidgets.mirrored(this, widget)
            CoverWidgets.setMirrored(this, widget, next)
            mirror.text = mirrorLabel(next)
            redraw()
        }
        turns.addView(rotate, LinearLayout.LayoutParams(0, -2, 1f).apply { marginEnd = dp(8) })
        turns.addView(mirror, LinearLayout.LayoutParams(0, -2, 1f))
        looks.addView(turns, LinearLayout.LayoutParams(-1, -2))
        // The look of this widget, with a preview of each; the spine's colors
        // only for the "book" look.
        looks.addView(text(getString(R.string.widget_model), 14, muted).apply { setPadding(dp(2), 0, 0, 0) },
            LinearLayout.LayoutParams(-2, -2).apply { topMargin = dp(18) })
        val models = LinearLayout(this).apply { orientation = LinearLayout.HORIZONTAL; isBaselineAligned = false }
        looks.addView(models, LinearLayout.LayoutParams(-1, -2).apply { topMargin = dp(10) })
        // The options of the look chosen: the spine's colors ("book"), the
        // ribbon's color and the corners ("gold"), the corners ("plain").
        val spineBox = LinearLayout(this).apply { orientation = LinearLayout.VERTICAL }
        looks.addView(spineBox, LinearLayout.LayoutParams(-1, -2))
        val changedLook = { redraw(); drawPreviews() }
        val showSpine = {
            spineBox.removeAllViews()
            val bookId = current
            when (CoverWidgets.style(this, widget)) {
                "book" -> if (bookId != null) spineColors(spineBox, bookId, changedLook)
                "gold" -> {
                    if (bookId != null) ribbonColors(spineBox, bookId, changedLook)
                    corners(spineBox, "gold", changedLook)
                }
                "plain" -> corners(spineBox, "plain", changedLook)
            }
        }
        showModels(models) {
            showSpine()
            redraw()
        }
        showSpine()

        // The book: sorted and laid out as in the library, then the covers.
        val bar = LinearLayout(this).apply { orientation = LinearLayout.HORIZONTAL; gravity = Gravity.CENTER_VERTICAL }
        bar.addView(heading(getString(R.string.widget_book)).apply { setPadding(dp(2), 0, 0, 0) }, LinearLayout.LayoutParams(0, -2, 1f))
        orderChip = chip { chooseOrder() }
        bar.addView(orderChip, LinearLayout.LayoutParams(-2, dp(38)).apply { marginEnd = dp(8) })
        modes = LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER_VERTICAL
            background = rounded(card, dp(19).toFloat(), line)
            setPadding(dp(3), dp(3), dp(3), dp(3))
        }
        listOf("grid" to R.string.widget_mode_grid, "gridThree" to R.string.widget_mode_three, "list" to R.string.widget_mode_list).forEach { (mode, label) ->
            modes.addView(ModeIcon(this, mode).apply {
                tag = mode
                contentDescription = getString(label)
                isFocusable = true
                setOnClickListener {
                    CoverWidgets.setChooserMode(this@WidgetConfiguration, mode)
                    showModes()
                    showBooks()
                }
            }, LinearLayout.LayoutParams(dp(36), dp(32)))
        }
        bar.addView(modes, LinearLayout.LayoutParams(-2, dp(38)))
        column.addView(bar, LinearLayout.LayoutParams(-1, -2).apply { topMargin = dp(28); bottomMargin = dp(12) })
        searchBox = searchField()
        column.addView(searchBox, LinearLayout.LayoutParams(-1, dp(48)).apply { bottomMargin = dp(16) })
        books = LinearLayout(this).apply { orientation = LinearLayout.VERTICAL }
        column.addView(books, LinearLayout.LayoutParams(-1, -2))
        showOrder()
        showModes()

        cancel = button(getString(if (shown) R.string.widget_close else R.string.widget_cancel)) { finish() }.apply { gravity = Gravity.CENTER }
        val footer = FrameLayout(this).apply { setPadding(dp(18), dp(8), dp(18), dp(10)) }
        footer.addView(cancel, FrameLayout.LayoutParams(-1, -2))
        page.addView(footer)

        WindowCompat.setDecorFitsSystemWindows(window, false)
        // The theme's colored status bar showed above the black page.
        @Suppress("DEPRECATION")
        window.statusBarColor = Color.BLACK
        @Suppress("DEPRECATION")
        window.navigationBarColor = Color.BLACK
        setContentView(page)
        WindowCompat.getInsetsController(window, page).apply {
            isAppearanceLightStatusBars = false
            isAppearanceLightNavigationBars = false
        }
        ViewCompat.setOnApplyWindowInsetsListener(page) { view, insets ->
            val safe = insets.getInsets(WindowInsetsCompat.Type.systemBars() or WindowInsetsCompat.Type.displayCutout())
            // The keyboard, while searching, takes the bottom of the page.
            val keyboard = insets.getInsets(WindowInsetsCompat.Type.ime()).bottom
            view.setPadding(safe.left, safe.top, safe.right, maxOf(safe.bottom, keyboard))
            contentWidth = resources.displayMetrics.widthPixels - safe.left - safe.right - dp(36)
            insets
        }
        ViewCompat.requestApplyInsets(page)
        loadBooks()
    }

    // ---- The look ---------------------------------------------------------------

    /** The four looks side by side, each drawn by the widget itself with
     * this widget's cover (or the library's first), the chosen one framed in
     * gold. */
    private fun showModels(models: LinearLayout, changed: () -> Unit) {
        val labels = listOf(R.string.widget_model_plain, R.string.widget_model_wood, R.string.widget_model_gold, R.string.widget_model_book)
        val gap = dp(8)
        val inner = contentWidth - dp(28)
        val cell = (inner - gap * 3) / 4
        val pictures = CoverWidgets.styles.mapIndexed { i, style ->
            val picture = ImageView(this).apply {
                scaleType = ImageView.ScaleType.FIT_CENTER
                setPadding(dp(6), dp(6), dp(6), dp(6))
            }
            val tile = LinearLayout(this).apply {
                orientation = LinearLayout.VERTICAL
                gravity = Gravity.CENTER_HORIZONTAL
                isFocusable = true
                contentDescription = getString(labels[i])
            }
            tile.addView(picture, LinearLayout.LayoutParams(cell, cell))
            tile.addView(text(getString(labels[i]), 11, muted).apply {
                gravity = Gravity.CENTER
                maxLines = 2
                setPadding(0, dp(6), 0, 0)
            }, LinearLayout.LayoutParams(cell, -2))
            models.addView(tile, LinearLayout.LayoutParams(cell, -2).apply { if (i > 0) marginStart = gap })
            style to (tile to picture)
        }
        val mark = {
            val chosen = CoverWidgets.style(this, widget)
            pictures.forEach { (style, views) ->
                val (tile, picture) = views
                val on = style == chosen
                picture.background = rounded(Color.rgb(36, 31, 26), dp(12).toFloat(), if (on) gold else line, if (on) dp(2) else dp(1))
                (tile.getChildAt(1) as TextView).setTextColor(if (on) gold else muted)
            }
        }
        pictures.forEach { (style, views) ->
            views.first.setOnClickListener {
                if (CoverWidgets.style(this, widget) == style) return@setOnClickListener
                CoverWidgets.setStyle(this, widget, style)
                mark()
                changed()
            }
        }
        mark()
        val book = current
        drawPreviews = { CoverWidgets.worker.execute {
            try {
                val id = book ?: CoverWidgets.choices(this).firstOrNull()?.id ?: return@execute
                val cover = CoverWidgets.cover(this, id) ?: return@execute
                val title = CoverWidgets.choices(this).firstOrNull { it.id == id }?.title ?: ""
                val size = maxOf(1, cell - dp(12))
                val drawn = CoverWidgets.styles.map { style ->
                    style to CoverWidgets.preview(cover, style, size, title, CoverWidgets.spineColor(this, id), CoverWidgets.spineText(this, id),
                        CoverWidgets.rounded(this, widget, style), CoverWidgets.ribbonColor(this, id))
                }
                cover.recycle()
                runOnUiThread {
                    if (isFinishing || isDestroyed) return@runOnUiThread
                    drawn.forEach { (style, bitmap) -> pictures.first { it.first == style }.second.second.setImageBitmap(bitmap) }
                }
            } catch (e: Exception) {
                Log.e("FolioWidget", "Falha ao desenhar as prévias", e)
            }
        } }
        drawPreviews()
    }

    // ---- The ribbon and the corners --------------------------------------------

    private fun ribbonColors(into: LinearLayout, book: String, changed: () -> Unit) {
        val row = LinearLayout(this).apply { orientation = LinearLayout.VERTICAL }
        into.addView(row, LinearLayout.LayoutParams(-1, -2).apply { topMargin = dp(18) })
        CoverWidgets.worker.execute {
            val cover = try { CoverWidgets.cover(this, book) } catch (e: Exception) { null }
            val fromCover = cover?.let { CoverWidgets.coverColors(it) }.orEmpty().take(1)
            cover?.recycle()
            runOnUiThread {
                if (isFinishing || isDestroyed) return@runOnUiThread
                // Five at a glance: one's own, gold (the default) and three presets.
                val presets = (fromCover + listOf(0xFFF3EDE2, 0xFF1B1A19, 0xFF8E1F2C).map { it.toInt() }).take(3)
                val show = colorRow(row, getString(R.string.widget_ribbon), getString(R.string.widget_ribbon_auto),
                    presets, { CoverWidgets.GOLD }, { CoverWidgets.ribbonColor(this, book) }, autoMark = null) {
                    CoverWidgets.setRibbonColor(this, book, it)
                    changed()
                }
                show()
            }
        }
    }

    /** Rounded or square corners, for this widget in this look. */
    private fun corners(into: LinearLayout, style: String, changed: () -> Unit) {
        val box = LinearLayout(this).apply { orientation = LinearLayout.VERTICAL }
        box.addView(text(getString(R.string.widget_corners), 14, muted).apply { setPadding(dp(2), 0, 0, 0) })
        val choices = LinearLayout(this).apply { orientation = LinearLayout.HORIZONTAL; isBaselineAligned = false }
        box.addView(choices, LinearLayout.LayoutParams(-1, -2).apply { topMargin = dp(10) })
        val options = listOf(true to R.string.widget_corners_round, false to R.string.widget_corners_square)
        val views = options.map { (round, label) ->
            text(getString(label), 14, ink).apply {
                gravity = Gravity.CENTER
                isFocusable = true
                setOnClickListener {
                    if (CoverWidgets.rounded(this@WidgetConfiguration, widget, style) == round) return@setOnClickListener
                    CoverWidgets.setRounded(this@WidgetConfiguration, widget, style, round)
                    mark(choices, style)
                    changed()
                }
            }
        }
        views.forEachIndexed { i, view ->
            choices.addView(view, LinearLayout.LayoutParams(0, dp(44), 1f).apply { if (i > 0) marginStart = dp(8) })
        }
        mark(choices, style)
        into.addView(box, LinearLayout.LayoutParams(-1, -2).apply { topMargin = dp(18) })
    }

    private fun mark(choices: LinearLayout, style: String) {
        val round = CoverWidgets.rounded(this, widget, style)
        for (i in 0 until choices.childCount) {
            val on = (i == 0) == round
            (choices.getChildAt(i) as TextView).apply {
                setTextColor(if (on) gold else ink)
                background = rounded(if (on) Color.rgb(53, 41, 29) else card, dp(22).toFloat(), if (on) gold else line, if (on) dp(2) else dp(1))
            }
        }
    }

    // ---- The spine's colors -------------------------------------------------

    private fun spineColors(into: LinearLayout, book: String, redraw: () -> Unit) {
        val spineRow = LinearLayout(this).apply { orientation = LinearLayout.VERTICAL }
        val textRow = LinearLayout(this).apply { orientation = LinearLayout.VERTICAL }
        into.addView(spineRow, LinearLayout.LayoutParams(-1, -2).apply { topMargin = dp(18) })
        into.addView(textRow, LinearLayout.LayoutParams(-1, -2).apply { topMargin = dp(16) })
        CoverWidgets.worker.execute {
            val cover = try { CoverWidgets.cover(this, book) } catch (e: Exception) { null }
            val auto = cover?.let { CoverWidgets.edgeColor(it) } ?: Color.DKGRAY
            val fromCover = cover?.let { CoverWidgets.coverColors(it) }.orEmpty().take(2)
            cover?.recycle()
            runOnUiThread {
                if (isFinishing || isDestroyed) return@runOnUiThread
                var showText: () -> Unit = {}
                // Five at a glance: one's own, automatic and three presets.
                val spinePresets = (fromCover.take(1) + listOf(0xFF1B1A19, 0xFF5E1A22, 0xFF1C2A44).map { it.toInt() }).take(3)
                val textPresets = listOf(0xFFF3EDE2, 0xFF1E1A16, 0xFFD4AF6A).map { it.toInt() }
                val showSpine = colorRow(spineRow, getString(R.string.widget_spine), getString(R.string.widget_spine_auto),
                    spinePresets, { auto }, { CoverWidgets.spineColor(this, book) }) {
                    CoverWidgets.setSpineColor(this, book, it)
                    showText() // the automatic title color follows the spine
                    redraw()
                }
                showText = colorRow(textRow, getString(R.string.widget_spine_text), getString(R.string.widget_text_auto),
                    textPresets, { CoverWidgets.autoText(CoverWidgets.spineColor(this, book) ?: auto) }, { CoverWidgets.spineText(this, book) }) {
                    CoverWidgets.setSpineText(this, book, it)
                    redraw()
                }
                showSpine()
                showText()
            }
        }
    }

    /** A labeled row of five color swatches: first a color of one's own
     * (the one chosen, or a rainbow with "+"), then automatic ("A") and three
     * presets. Returns a function that draws the row again. */
    private fun colorRow(row: LinearLayout, label: String, autoLabel: String, presets: List<Int>,
                         auto: () -> Int, chosen: () -> Int?, autoMark: String? = "A", choose: (Int?) -> Unit): () -> Unit {
        lateinit var show: () -> Unit
        show = {
            row.removeAllViews()
            row.addView(text(label, 14, muted).apply { setPadding(dp(2), 0, 0, 0) })
            val swatches = LinearLayout(this).apply { orientation = LinearLayout.HORIZONTAL; isBaselineAligned = false; setPadding(0, dp(10), 0, dp(2)) }
            row.addView(swatches, LinearLayout.LayoutParams(-1, -2))
            val picked = chosen()
            val own = picked?.takeIf { it !in presets }
            swatches.addView(TextView(this).apply {
                text = "+"
                gravity = Gravity.CENTER
                textSize = 22f
                setTextColor(Color.WHITE)
                setShadowLayer(4f, 0f, 1f, 0x99000000.toInt())
                contentDescription = getString(R.string.widget_custom)
                background = GradientDrawable().apply {
                    shape = GradientDrawable.OVAL
                    if (own != null) {
                        setColor(own)
                        setStroke(dp(3), gold)
                    } else {
                        gradientType = GradientDrawable.SWEEP_GRADIENT
                        setColors(intArrayOf(0xFFFF5252.toInt(), 0xFFFFD740.toInt(), 0xFF69F0AE.toInt(), 0xFF40C4FF.toInt(), 0xFFE040FB.toInt(), 0xFFFF5252.toInt()))
                    }
                }
                isFocusable = true
                setOnClickListener {
                    pickColor(this@WidgetConfiguration, label, picked ?: auto()) { color ->
                        choose(color)
                        show()
                    }
                }
            }, LinearLayout.LayoutParams(dp(42), dp(42)).apply { marginEnd = dp(12) })
            (listOf<Int?>(null) + presets).forEach { color ->
                val fill = color ?: auto()
                swatches.addView(swatch(fill, color == picked, if (color == null) autoMark else null, if (color == null) autoLabel else null) {
                    choose(color)
                    show()
                }, LinearLayout.LayoutParams(dp(42), dp(42)).apply { marginEnd = dp(12) })
            }
        }
        return show
    }

    private fun swatch(fill: Int, selected: Boolean, mark: String?, description: String?, action: () -> Unit) = TextView(this).apply {
        gravity = Gravity.CENTER
        textSize = 14f
        typeface = Typeface.DEFAULT_BOLD
        if (mark != null) {
            text = mark
            setTextColor(CoverWidgets.autoText(fill))
        }
        contentDescription = description ?: String.format("#%06X", fill and 0xFFFFFF)
        background = GradientDrawable().apply {
            shape = GradientDrawable.OVAL
            setColor(fill)
            // The gold ring of the chosen one turns light on a golden swatch.
            val golden = Math.abs(Color.red(fill) - Color.red(gold)) + Math.abs(Color.green(fill) - Color.green(gold)) + Math.abs(Color.blue(fill) - Color.blue(gold)) < 90
            if (selected) setStroke(dp(3), if (golden) ink else gold) else setStroke(dp(1), 0x40FFFFFF)
        }
        isFocusable = true
        setOnClickListener { action() }
    }

    // ---- The books ------------------------------------------------------------

    private fun loadBooks() {
        val order = CoverWidgets.chooserOrder(this)
        CoverWidgets.worker.execute {
            try {
                val list = CoverWidgets.choices(this, order)
                runOnUiThread {
                    if (isFinishing || isDestroyed) return@runOnUiThread
                    choices = list
                    showBooks()
                }
                // The covers, small, one after another.
                val width = maxOf(1, contentWidth / 2)
                for (book in list) {
                    if (isFinishing || isDestroyed) break
                    if (thumbnails.containsKey(book.id)) continue
                    val bitmap = try { CoverWidgets.thumbnail(this, book.id, width) } catch (e: Exception) { null } ?: continue
                    runOnUiThread {
                        thumbnails[book.id] = bitmap
                        waiting.remove(book.id)?.forEach { it.setImageBitmap(bitmap) }
                    }
                }
            } catch (e: Exception) { fail(e) }
        }
    }

    private fun plain(text: String) = java.text.Normalizer.normalize(text, java.text.Normalizer.Form.NFD)
        .replace(Regex("\\p{M}+"), "").lowercase()

    /** The search over titles and authors: every word typed must appear. */
    private fun searchField(): View {
        val field = EditText(this).apply {
            hint = getString(R.string.widget_search)
            setHintTextColor(muted)
            setTextColor(ink)
            textSize = 15f
            isSingleLine = true
            imeOptions = EditorInfo.IME_ACTION_SEARCH
            inputType = android.text.InputType.TYPE_CLASS_TEXT
            background = rounded(card, dp(24).toFloat(), line)
            setPadding(dp(46), 0, dp(16), 0)
            // Typing, the search goes to the top so the books found show below it.
            setOnFocusChangeListener { _, focused ->
                if (focused) scroller.postDelayed({ scroller.smoothScrollTo(0, searchBox.top - dp(8)) }, 300)
            }
            setOnEditorActionListener { view, _, _ ->
                (getSystemService(Context.INPUT_METHOD_SERVICE) as InputMethodManager).hideSoftInputFromWindow(view.windowToken, 0)
                view.clearFocus()
                true
            }
            addTextChangedListener(object : TextWatcher {
                override fun beforeTextChanged(s: CharSequence?, start: Int, count: Int, after: Int) {}
                override fun onTextChanged(s: CharSequence?, start: Int, before: Int, count: Int) {}
                override fun afterTextChanged(s: Editable?) {
                    val next = plain(s?.toString()?.trim() ?: "")
                    if (next == query) return
                    query = next
                    // Room below the search, so it can stay at the top with few books.
                    books.minimumHeight = if (query.isEmpty()) 0 else scroller.height
                    showBooks()
                    scroller.post { scroller.scrollTo(0, searchBox.top - dp(8)) }
                }
            })
        }
        return FrameLayout(this).apply {
            addView(field, FrameLayout.LayoutParams(-1, -1))
            addView(SearchIcon(this@WidgetConfiguration), FrameLayout.LayoutParams(dp(20), dp(20), Gravity.CENTER_VERTICAL or Gravity.START).apply { marginStart = dp(16) })
        }
    }

    private fun showBooks() {
        books.removeAllViews()
        waiting.clear()
        if (choices.isEmpty()) {
            books.addView(text(getString(R.string.widget_empty), 15, muted))
            return
        }
        val words = query.split(' ').filter { it.isNotEmpty() }
        val choices = if (words.isEmpty()) choices else choices.filter { book ->
            val text = plain(book.title + " " + book.author)
            words.all { text.contains(it) }
        }
        if (choices.isEmpty()) {
            books.addView(text(getString(R.string.widget_no_match), 15, muted).apply { setPadding(dp(2), dp(4), 0, dp(4)) })
            return
        }
        val mode = CoverWidgets.chooserMode(this)
        if (mode == "list") {
            choices.forEach { book -> books.addView(listRow(book), LinearLayout.LayoutParams(-1, -2).apply { bottomMargin = dp(8) }) }
            return
        }
        val columns = if (mode == "gridThree") 3 else 2
        val gap = dp(if (columns == 3) 10 else 14)
        val cell = (contentWidth - gap * (columns - 1)) / columns
        choices.chunked(columns).forEach { group ->
            val row = LinearLayout(this).apply { orientation = LinearLayout.HORIZONTAL }
            group.forEachIndexed { i, book ->
                row.addView(gridCell(book, cell, columns), LinearLayout.LayoutParams(cell, -2).apply { if (i > 0) marginStart = gap })
            }
            books.addView(row, LinearLayout.LayoutParams(-1, -2).apply { bottomMargin = dp(if (columns == 3) 14 else 18) })
        }
    }

    private fun coverView(book: CoverWidgets.Choice, radius: Float) = ImageView(this).apply {
        scaleType = ImageView.ScaleType.CENTER_CROP
        background = rounded(blank, radius, null)
        clipToOutline = true
        contentDescription = book.title
        val bitmap = thumbnails[book.id]
        if (bitmap != null) setImageBitmap(bitmap) else waiting.getOrPut(book.id) { mutableListOf() }.add(this)
    }

    private fun gridCell(book: CoverWidgets.Choice, width: Int, columns: Int): View {
        val chosen = book.id == current
        val cell = LinearLayout(this).apply { orientation = LinearLayout.VERTICAL }
        val frame = FrameLayout(this).apply {
            // The book the widget shows has a gold frame around its cover.
            val pad = if (chosen) dp(3) else 0
            setPadding(pad, pad, pad, pad)
            background = if (chosen) rounded(Color.TRANSPARENT, dp(12).toFloat(), gold, dp(2)) else null
        }
        val inner = width - (if (chosen) dp(6) else 0)
        frame.addView(coverView(book, dp(9).toFloat()), FrameLayout.LayoutParams(-1, (inner * 1.5f).toInt()))
        cell.addView(frame, LinearLayout.LayoutParams(-1, -2))
        cell.addView(text(book.title, if (columns == 3) 13 else 15, if (chosen) gold else ink).apply {
            maxLines = 2
            ellipsize = TextUtils.TruncateAt.END
            typeface = Typeface.create(Typeface.SERIF, Typeface.BOLD)
            setPadding(dp(2), dp(8), dp(2), 0)
        })
        if (book.author.isNotBlank()) cell.addView(text(book.author, if (columns == 3) 11 else 13, muted).apply {
            maxLines = 1
            ellipsize = TextUtils.TruncateAt.END
            setPadding(dp(2), dp(2), dp(2), dp(2))
        })
        cell.isFocusable = true
        cell.foreground = RippleDrawable(ColorStateList.valueOf(0x33E5B66E), null, rounded(Color.WHITE, dp(12).toFloat(), null))
        cell.setOnClickListener { pick(book) }
        return cell
    }

    private fun listRow(book: CoverWidgets.Choice): View {
        val chosen = book.id == current
        val row = LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER_VERTICAL
            setPadding(dp(10), dp(10), dp(14), dp(10))
            val surface = rounded(card, dp(14).toFloat(), if (chosen) gold else line, if (chosen) dp(2) else dp(1))
            background = RippleDrawable(ColorStateList.valueOf(0x33E5B66E), surface, null)
            isFocusable = true
            setOnClickListener { pick(book) }
        }
        row.addView(coverView(book, dp(6).toFloat()), LinearLayout.LayoutParams(dp(52), dp(78)))
        val texts = LinearLayout(this).apply { orientation = LinearLayout.VERTICAL; setPadding(dp(14), 0, 0, 0) }
        texts.addView(text(book.title, 16, if (chosen) gold else ink).apply {
            maxLines = 2
            ellipsize = TextUtils.TruncateAt.END
            typeface = Typeface.create(Typeface.SERIF, Typeface.BOLD)
        })
        if (book.author.isNotBlank()) texts.addView(text(book.author, 13, muted).apply {
            maxLines = 1
            ellipsize = TextUtils.TruncateAt.END
            setPadding(0, dp(3), 0, 0)
        })
        row.addView(texts, LinearLayout.LayoutParams(0, -2, 1f))
        return row
    }

    private fun pick(book: CoverWidgets.Choice) {
        books.alpha = 0.5f
        cancel.isEnabled = false
        for (i in 0 until books.childCount) books.getChildAt(i).isEnabled = false
        CoverWidgets.worker.execute {
            try {
                CoverWidgets.bind(this, widget, book.id)
                CoverWidgets.render(this, widget)
                runOnUiThread {
                    setResult(RESULT_OK, Intent().putExtra(AppWidgetManager.EXTRA_APPWIDGET_ID, widget))
                    finish()
                }
            } catch (e: Exception) {
                fail(e)
                runOnUiThread { cancel.isEnabled = true; books.alpha = 1f }
            }
        }
    }

    private fun showOrder() {
        val order = CoverWidgets.chooserOrder(this)
        orderChip.text = (orders.firstOrNull { it.first == order } ?: orders[0]).second + "  ▾"
    }

    private fun showModes() {
        val mode = CoverWidgets.chooserMode(this)
        for (i in 0 until modes.childCount) {
            val icon = modes.getChildAt(i) as ModeIcon
            icon.chosen = icon.tag == mode
        }
    }

    private fun chooseOrder() {
        val order = CoverWidgets.chooserOrder(this)
        val list = LinearLayout(this).apply { orientation = LinearLayout.VERTICAL; setPadding(dp(10), dp(4), dp(10), dp(12)) }
        val title = text(getString(R.string.widget_order), 20, ink).apply {
            typeface = Typeface.SERIF
            setPadding(dp(22), dp(20), dp(22), dp(8))
        }
        val dialog = AlertDialog.Builder(this, android.R.style.Theme_DeviceDefault_Dialog_Alert)
            .setCustomTitle(title).setView(list).create()
        orders.forEach { (value, label) ->
            val chosen = value == order
            list.addView(text(label, 16, if (chosen) gold else ink).apply {
                gravity = Gravity.CENTER_VERTICAL
                minHeight = dp(48)
                setPadding(dp(14), 0, dp(14), 0)
                background = RippleDrawable(ColorStateList.valueOf(0x33E5B66E),
                    if (chosen) rounded(Color.rgb(36, 29, 21), dp(12).toFloat(), null) else null,
                    rounded(Color.WHITE, dp(12).toFloat(), null))
                isFocusable = true
                setOnClickListener {
                    dialog.dismiss()
                    if (value != order) {
                        CoverWidgets.setChooserOrder(this@WidgetConfiguration, value)
                        showOrder()
                        loadBooks()
                    }
                }
            }, LinearLayout.LayoutParams(-1, -2))
        }
        dialog.window?.setBackgroundDrawable(rounded(card, dp(20).toFloat(), null))
        dialog.show()
    }

    // ---- Small pieces -----------------------------------------------------------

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

    private fun section() = LinearLayout(this).apply {
        orientation = LinearLayout.VERTICAL
        setPadding(dp(14), dp(14), dp(14), dp(16))
        background = rounded(card, dp(18).toFloat(), line)
    }

    private fun button(label: String, action: () -> Unit) = text(label, 16, gold).apply {
        gravity = Gravity.CENTER_VERTICAL
        minHeight = dp(48)
        setPadding(dp(14), dp(10), dp(14), dp(10))
        background = RippleDrawable(ColorStateList.valueOf(0x33E5B66E), rounded(Color.rgb(36, 31, 26), dp(12).toFloat(), null), null)
        isFocusable = true
        setOnClickListener { action() }
    }

    private fun chip(action: () -> Unit) = text("", 14, ink).apply {
        gravity = Gravity.CENTER
        setPadding(dp(14), 0, dp(12), 0)
        background = RippleDrawable(ColorStateList.valueOf(0x33E5B66E), rounded(card, dp(19).toFloat(), line), null)
        isFocusable = true
        setOnClickListener { action() }
    }

    private fun fail(e: Exception) {
        Log.e("FolioWidget", "Falha ao configurar a capa", e)
        runOnUiThread {
            if (!isFinishing && !isDestroyed) {
                books.removeAllViews()
                books.addView(text(getString(R.string.widget_error), 15, muted))
            }
        }
    }

    /** The little drawings of the three layouts: a grid of 2, a grid of 3
     * and a list. */
    private class ModeIcon(context: Context, private val mode: String) : View(context) {
        private val paint = Paint(Paint.ANTI_ALIAS_FLAG)
        private val density = resources.displayMetrics.density
        var chosen = false
            set(value) { field = value; invalidate() }

        override fun onDraw(canvas: Canvas) {
            if (chosen) {
                paint.color = Color.rgb(58, 46, 32)
                canvas.drawRoundRect(0f, 0f, width.toFloat(), height.toFloat(), 16 * density, 16 * density, paint)
            }
            paint.color = if (chosen) Color.rgb(229, 182, 110) else Color.rgb(177, 173, 165)
            val size = 14 * density
            val left = (width - size) / 2
            val top = (height - size) / 2
            if (mode == "list") {
                for (i in 0 until 3) {
                    val y = top + i * size * 0.4f
                    canvas.drawRoundRect(left, y, left + size, y + size * 0.2f, density, density, paint)
                }
            } else {
                val n = if (mode == "gridThree") 3 else 2
                val gap = density * 1.6f
                val cell = (size - gap * (n - 1)) / n
                for (r in 0 until n) for (c in 0 until n) {
                    val x = left + c * (cell + gap)
                    val y = top + r * (cell + gap)
                    canvas.drawRoundRect(x, y, x + cell, y + cell, density, density, paint)
                }
            }
        }
    }
}

/** The magnifier at the start of the search field. */
private class SearchIcon(context: Context) : View(context) {
    private val paint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
        style = Paint.Style.STROKE
        strokeCap = Paint.Cap.ROUND
        color = Color.rgb(229, 182, 110)
    }
    override fun onDraw(canvas: Canvas) {
        val u = width / 24f
        paint.strokeWidth = 2f * u
        canvas.drawCircle(10.5f * u, 10.5f * u, 6.5f * u, paint)
        canvas.drawLine(15.5f * u, 15.5f * u, 20.5f * u, 20.5f * u, paint)
    }
}
