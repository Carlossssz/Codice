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
    private lateinit var collectionList: LinearLayout
    private lateinit var collectionScroll: android.widget.HorizontalScrollView
    private lateinit var picksPart: LinearLayout
    private lateinit var picksGrid: LinearLayout
    private lateinit var picksPreview: ImageView
    private lateinit var bookPart: LinearLayout
    private lateinit var collectionPart: LinearLayout
    private lateinit var tapPart: View
    /** The books in the widget's three places, when they are picked from the
     * whole library ([picking]). */
    private var places: List<String> = emptyList()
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
        // A widget already showing a book or a collection is being edited.
        val shown = current != null || (CoverWidgets.showsCollection(this, widget) && CoverWidgets.collection(this, widget) != null)
        // A new widget starts as the book ("book"); the looks are still all offered.
        if (!shown && CoverWidgets.prefsStyle(this, widget) == null) CoverWidgets.setStyle(this, widget, "book")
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
        // Below the look: the books to choose from, or, in the "collection"
        // look, the collections (and the books too, for the whole library).
        bookPart = LinearLayout(this).apply { orientation = LinearLayout.VERTICAL }
        collectionPart = LinearLayout(this).apply { orientation = LinearLayout.VERTICAL }
        collectionList = LinearLayout(this).apply { orientation = LinearLayout.HORIZONTAL; isBaselineAligned = false }
        collectionScroll = android.widget.HorizontalScrollView(this).apply {
            isHorizontalScrollBarEnabled = false
            overScrollMode = View.OVER_SCROLL_NEVER
            addView(collectionList)
        }
        picksPart = LinearLayout(this).apply { orientation = LinearLayout.VERTICAL; visibility = View.GONE }
        picksGrid = LinearLayout(this).apply { orientation = LinearLayout.VERTICAL }
        picksPreview = ImageView(this).apply { scaleType = ImageView.ScaleType.FIT_CENTER }
        tapPart = tapChoice()
        val showContent = {
            showParts()
            if (CoverWidgets.showsCollection(this, widget)) { showCollections(collectionList); showPicks() }
            else if (choices.isNotEmpty()) showBooks()
        }
        val showSpine = {
            showContent()
            spineBox.removeAllViews()
            val bookId = current
            when (CoverWidgets.style(this, widget)) {
                "book", "open" -> if (bookId != null) spineColors(spineBox, bookId, changedLook)
                "gold" -> {
                    if (bookId != null) ribbonColors(spineBox, bookId, changedLook)
                    corners(spineBox, "gold", changedLook)
                }
                "plain" -> corners(spineBox, "plain", changedLook)
                // The collections, in the looks' tray, below the looks.
                "collection", "collection-book" -> {
                    spineBox.addView(text(getString(R.string.widget_collection), 14, muted).apply { setPadding(dp(2), 0, 0, 0) },
                        LinearLayout.LayoutParams(-2, -2).apply { topMargin = dp(18) })
                    (collectionScroll.parent as? android.view.ViewGroup)?.removeView(collectionScroll)
                    spineBox.addView(collectionScroll, LinearLayout.LayoutParams(-1, -2).apply { topMargin = dp(10) })
                }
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
        bookPart.addView(bar, LinearLayout.LayoutParams(-1, -2).apply { topMargin = dp(28); bottomMargin = dp(12) })
        searchBox = searchField()
        bookPart.addView(searchBox, LinearLayout.LayoutParams(-1, dp(48)).apply { bottomMargin = dp(16) })
        books = LinearLayout(this).apply { orientation = LinearLayout.VERTICAL }
        bookPart.addView(books, LinearLayout.LayoutParams(-1, -2))
        // The books of the chosen collection the widget shows, and their order.
        picksPart.addView(heading(getString(R.string.widget_collection_books)).apply { setPadding(dp(2), 0, 0, 0) },
            LinearLayout.LayoutParams(-1, -2).apply { topMargin = dp(28); bottomMargin = dp(6) })
        picksPart.addView(text(getString(R.string.widget_collection_order), 14, muted).apply { setPadding(dp(2), 0, dp(2), 0) })
        picksPart.addView(picksPreview, LinearLayout.LayoutParams(-1, dp(190)).apply { topMargin = dp(10); bottomMargin = dp(12) })
        picksPart.addView(picksGrid, LinearLayout.LayoutParams(-1, -2))
        // Below the looks' tray (where the collections are): what a tap
        // opens, then the chosen collection's books.
        collectionPart.addView(tapPart, LinearLayout.LayoutParams(-1, -2).apply { topMargin = dp(24) })
        collectionPart.addView(picksPart, LinearLayout.LayoutParams(-1, -2))
        column.addView(collectionPart, LinearLayout.LayoutParams(-1, -2))
        column.addView(bookPart, LinearLayout.LayoutParams(-1, -2))
        showOrder()
        showModes()

        cancel = button(getString(if (shown) R.string.widget_close else R.string.widget_cancel)) { leave() }.apply { gravity = Gravity.CENTER }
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
        val labels = listOf(R.string.widget_model_plain, R.string.widget_model_wood, R.string.widget_model_gold, R.string.widget_model_book,
            R.string.widget_model_open, R.string.widget_model_collection, R.string.widget_model_collection_book)
        // The looks in one row that scrolls sideways; a little over three in
        // view, so the next one shows there are more.
        val gap = dp(8)
        val inner = contentWidth - dp(28)
        val cell = ((inner - gap * 3) / 3.4f).toInt()
        val strip = LinearLayout(this).apply { orientation = LinearLayout.HORIZONTAL; isBaselineAligned = false }
        val scroll = android.widget.HorizontalScrollView(this).apply {
            isHorizontalScrollBarEnabled = false
            overScrollMode = View.OVER_SCROLL_NEVER
            addView(strip)
        }
        models.addView(scroll, LinearLayout.LayoutParams(-1, -2))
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
            strip.addView(tile, LinearLayout.LayoutParams(cell, -2).apply { if (i > 0) marginStart = gap })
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
        // The look in use in view.
        scroll.post {
            pictures.firstOrNull { it.first == CoverWidgets.style(this, widget) }?.second?.first?.let { tile ->
                scroll.scrollTo(maxOf(0, tile.left + tile.width / 2 - scroll.width / 2), 0)
            }
        }
        val book = current
        drawPreviews = { CoverWidgets.worker.execute {
            try {
                val id = book ?: CoverWidgets.choices(this).firstOrNull()?.id ?: return@execute
                val cover = CoverWidgets.cover(this, id) ?: return@execute
                val title = CoverWidgets.choices(this).firstOrNull { it.id == id }?.title ?: ""
                val size = maxOf(1, cell - dp(12))
                val drawn = CoverWidgets.styles.map { style ->
                    style to if (style in CoverWidgets.collectionStyles) fanPreview(cover, size, style)
                    else CoverWidgets.preview(cover, style, size, title, CoverWidgets.spineColor(this, id), CoverWidgets.spineText(this, id),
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

    /** The "collection" look's preview: this widget's collection, or else the
     * first one with books, or else three times the cover of the others. */
    private fun fanPreview(cover: Bitmap, size: Int, style: String): Bitmap {
        val shelf = CoverWidgets.chosenShelf(this, widget)
            ?: CoverWidgets.collections(this).firstOrNull { it.books.isNotEmpty() }
        if (shelf == null) return if (style == "collection-book") CoverWidgets.bookFan(this, listOf(current ?: ""), size, size)
            else CoverWidgets.fan(listOf(cover, cover, cover), size, size)
        return CoverWidgets.collectionPicture(this, style, CoverWidgets.shownBooks(this, widget, shelf), size, size)
    }

    // ---- The collection ----------------------------------------------------------

    /** Whether the widget's three books are picked from the whole library. */
    private fun picking() = CoverWidgets.showsCollection(this, widget) && CoverWidgets.collection(this, widget) == CoverWidgets.ANY

    /** The parts below the look: the library's books for one book or for
     * [picking], and the collection's (without its tap for [picking], where
     * there is no collection to open). */
    private fun showParts() {
        val shelf = CoverWidgets.showsCollection(this, widget)
        bookPart.visibility = if (!shelf || picking()) View.VISIBLE else View.GONE
        collectionPart.visibility = if (shelf) View.VISIBLE else View.GONE
        tapPart.visibility = if (picking()) View.GONE else View.VISIBLE
    }

    /** The whole library, then the collections to choose from, each with
     * its fan of covers, its name and how many books it has; the one the
     * widget shows framed in gold. */
    private fun showCollections(into: LinearLayout) {
        val keep = collectionScroll.scrollX
        CoverWidgets.worker.execute {
            val list = try { CoverWidgets.shelves(this) } catch (e: Exception) { fail(e); return@execute }
            runOnUiThread {
                if (isFinishing || isDestroyed) return@runOnUiThread
                into.removeAllViews()
                val chosen = CoverWidgets.collection(this, widget)
                // Tiles as the looks': the fan in a framed square, the name
                // and the count below; the chosen one in gold.
                val gap = dp(8)
                val cell = ((contentWidth - dp(28) - gap * 3) / 3.4f).toInt()
                var chosenCard: View? = null
                list.forEachIndexed { i, shelf ->
                    val on = shelf.id == chosen
                    val tile = LinearLayout(this).apply {
                        orientation = LinearLayout.VERTICAL
                        gravity = Gravity.CENTER_HORIZONTAL
                        isFocusable = true
                        contentDescription = shelf.name
                        setOnClickListener { pickCollection(shelf) }
                    }
                    if (on) chosenCard = tile
                    val picture = ImageView(this).apply {
                        scaleType = ImageView.ScaleType.FIT_CENTER
                        setPadding(dp(6), dp(6), dp(6), dp(6))
                        background = rounded(Color.rgb(36, 31, 26), dp(12).toFloat(), if (on) gold else line, if (on) dp(2) else dp(1))
                    }
                    tile.addView(picture, LinearLayout.LayoutParams(cell, cell))
                    tile.addView(text(shelf.name, 11, if (on) gold else muted).apply {
                        gravity = Gravity.CENTER
                        maxLines = 1
                        ellipsize = TextUtils.TruncateAt.END
                        setPadding(0, dp(6), 0, 0)
                    }, LinearLayout.LayoutParams(cell, -2))
                    tile.addView(text(resources.getQuantityString(R.plurals.widget_collection_count, shelf.books.size, shelf.books.size), 10, muted)
                        .apply { gravity = Gravity.CENTER; alpha = 0.75f }, LinearLayout.LayoutParams(cell, -2))
                    into.addView(tile, LinearLayout.LayoutParams(cell, -2).apply { if (i > 0) marginStart = gap })
                    val side = maxOf(1, cell - dp(12))
                    CoverWidgets.worker.execute {
                        val covers = CoverWidgets.fanCovers(this, if (on) CoverWidgets.shownBooks(this, widget, shelf) else shelf.books)
                        val bitmap = CoverWidgets.fan(covers, side, side)
                        covers.forEach { it?.recycle() }
                        runOnUiThread { picture.setImageBitmap(bitmap) }
                    }
                }
                // Where the row was, or else the chosen one in view.
                val target = chosenCard
                collectionScroll.post {
                    if (keep > 0) collectionScroll.scrollTo(keep, 0)
                    else if (target != null) collectionScroll.scrollTo(maxOf(0, target.left + target.width / 2 - collectionScroll.width / 2), 0)
                }
            }
        }
    }

    /** Choosing a collection shows it at once on the widget and, above the
     * list, its books to pick those shown and their order. */
    private fun pickCollection(shelf: CoverWidgets.Shelf) {
        CoverWidgets.worker.execute {
            try {
                if (!CoverWidgets.showsCollection(this, widget)) CoverWidgets.setStyle(this, widget, "collection")
                if (CoverWidgets.collection(this, widget) != shelf.id || CoverWidgets.collectionBooks(this, widget) == null) {
                    // A new collection starts with none chosen: the books are
                    // picked below, or drawn at random on leaving. Going from
                    // a collection to the whole library keeps its books.
                    val kept = if (shelf.id != CoverWidgets.ANY) emptyList()
                        else CoverWidgets.chosenShelf(this, widget)?.let { CoverWidgets.shownBooks(this, widget, it) } ?: emptyList()
                    CoverWidgets.bindCollection(this, widget, shelf.id)
                    CoverWidgets.setCollectionBooks(this, widget, kept)
                }
                CoverWidgets.render(this, widget)
                runOnUiThread {
                    if (isFinishing || isDestroyed) return@runOnUiThread
                    setResult(RESULT_OK, Intent().putExtra(AppWidgetManager.EXTRA_APPWIDGET_ID, widget))
                    cancel.text = getString(R.string.widget_close)
                    showParts()
                    showCollections(collectionList)
                    showPicks()
                    scroller.post { scroller.smoothScrollTo(0, (picksPart.parent as View).top + picksPart.top - dp(8)) }
                }
            } catch (e: Exception) { fail(e) }
        }
    }

    @Deprecated("Activity's back", ReplaceWith("leave()"))
    override fun onBackPressed() = leave()

    /** Closing a collection's widget asks for its three books (or as many as
     * it has); leaving anyway fills the missing places at random. */
    private fun leave() {
        wheel?.let { it(); return }
        CoverWidgets.worker.execute {
            val shelf = if (CoverWidgets.showsCollection(this, widget)) CoverWidgets.chosenShelf(this, widget) else null
            val shown = shelf?.let { CoverWidgets.shownBooks(this, widget, it) } ?: emptyList()
            val needed = minOf(3, shelf?.books?.size ?: 0)
            runOnUiThread {
                if (isFinishing || isDestroyed) return@runOnUiThread
                if (shelf == null || shown.count { it.isNotEmpty() } >= needed) { finish(); return@runOnUiThread }
                val dialog = AlertDialog.Builder(this, android.R.style.Theme_DeviceDefault_Dialog_Alert)
                    .setTitle(R.string.widget_collection_missing_title)
                    .setMessage(resources.getQuantityString(R.plurals.widget_collection_missing, needed, needed))
                    .setPositiveButton(R.string.widget_collection_pick) { _, _ ->
                        scroller.post { scroller.smoothScrollTo(0, (picksPart.parent as View).top + picksPart.top - dp(8)) }
                    }
                    .setNegativeButton(R.string.widget_collection_random) { _, _ ->
                        // The empty places, in order, get books drawn from the rest.
                        val pool = shelf.books.filter { it !in shown }.shuffled().iterator()
                        val filled = List(3) { shown.getOrElse(it) { "" } }.map { if (it.isEmpty() && pool.hasNext()) pool.next() else it }
                        CoverWidgets.setCollectionBooks(this, widget, filled)
                        CoverWidgets.worker.execute {
                            CoverWidgets.updateSafely(this, widget)
                            runOnUiThread { finish() }
                        }
                    }
                    .show()
                dialog.getButton(AlertDialog.BUTTON_POSITIVE)?.setTextColor(gold)
                dialog.getButton(AlertDialog.BUTTON_NEGATIVE)?.setTextColor(Color.rgb(177, 173, 165))
            }
        }
    }

    /** The chosen collection's books, as covers: those the widget shows carry
     * their place, 1 in front, 2 behind to the left, 3 behind to the right.
     * A tap adds a book at the next place or takes it out; with three, a new
     * one takes the third place. For the whole library, the covers are those
     * of [showBooks], with its search and order. */
    private fun showPicks() {
        CoverWidgets.worker.execute {
            val shelf = CoverWidgets.chosenShelf(this, widget)
            val any = shelf?.id == CoverWidgets.ANY
            val titles = if (shelf == null || any) emptyMap() else shelf.books.associateWith { CoverWidgets.title(this, it) }
            val shown = shelf?.let { CoverWidgets.shownBooks(this, widget, it) } ?: emptyList()
            val preview = shelf?.let {
                CoverWidgets.collectionPicture(this, CoverWidgets.style(this, widget), shown, contentWidth, dp(190))
            }
            runOnUiThread {
                if (isFinishing || isDestroyed) return@runOnUiThread
                picksGrid.removeAllViews()
                if (shelf == null || shelf.books.isEmpty()) { picksPart.visibility = View.GONE; return@runOnUiThread }
                picksPart.visibility = View.VISIBLE
                picksPreview.setImageBitmap(preview)
                if (any) {
                    places = shown
                    if (picking() && choices.isNotEmpty()) showBooks()
                    return@runOnUiThread
                }
                val columns = 3
                val gap = dp(10)
                val cell = (contentWidth - gap * (columns - 1)) / columns
                shelf.books.chunked(columns).forEach { group ->
                    val row = LinearLayout(this).apply { orientation = LinearLayout.HORIZONTAL }
                    group.forEachIndexed { i, book ->
                        row.addView(pickCell(book, titles[book] ?: "", shown.indexOf(book), cell) { place -> putBook(book, place, shown) },
                            LinearLayout.LayoutParams(cell, -2).apply { if (i > 0) marginStart = gap })
                    }
                    picksGrid.addView(row, LinearLayout.LayoutParams(-1, -2).apply { bottomMargin = dp(14) })
                }
            }
        }
    }

    /** The book goes to that place, replacing the one there; its own place
     * again takes it out. */
    private fun putBook(book: String, place: Int, shown: List<String>) {
        val next = MutableList(3) { shown.getOrElse(it) { "" } }
        if (next[place] == book) next[place] = ""
        else { next.replaceAll { if (it == book) "" else it }; next[place] = book }
        CoverWidgets.setCollectionBooks(this, widget, next)
        CoverWidgets.worker.execute { CoverWidgets.updateSafely(this, widget) }
        showPicks()
    }

    /** The places wheel open over a cover, if any. */
    private var wheel: (() -> Unit)? = null

    /** Moves a view on the clock, frame by frame. View.animate() would follow
     * the phone's animator scale and jump to the end with "Remove animations"
     * on, which is not to change the app (pedido do Carlos, 23/12/2026). A new
     * movement of the same view takes the place of the one under way. */
    private fun glide(
        view: View, x: Float, y: Float, scale: Float, alpha: Float, delay: Long, duration: Long,
        curve: android.view.animation.Interpolator = android.view.animation.AccelerateDecelerateInterpolator(),
        end: () -> Unit = {},
    ) {
        val began = android.os.SystemClock.uptimeMillis() + delay
        val from = floatArrayOf(view.translationX, view.translationY, view.scaleX, view.alpha)
        val step = object : Runnable {
            override fun run() {
                if (view.tag !== this) return
                val time = ((android.os.SystemClock.uptimeMillis() - began).toFloat() / duration).coerceIn(0f, 1f)
                val at = curve.getInterpolation(time)
                fun between(start: Float, stop: Float) = start + (stop - start) * at
                view.translationX = between(from[0], x)
                view.translationY = between(from[1], y)
                between(from[2], scale).let { view.scaleX = it; view.scaleY = it }
                view.alpha = between(from[3], alpha).coerceIn(0f, 1f)
                if (time < 1f) view.postOnAnimation(this) else { view.tag = null; end() }
            }
        }
        view.tag = step
        view.postOnAnimation(step)
    }

    /** The three places as round buttons that spring out of the cover's
     * middle and rise above the book, over everything: 2 to the left, 1 at
     * the top, 3 to the right, as they stand in the fan. The book's own place
     * is filled in gold. The rest of the screen dims, the cover stays lit;
     * a tap outside closes it. */
    private fun openWheel(frame: View, place: Int, choose: (Int) -> Unit) {
        wheel?.invoke()
        val root = findViewById<FrameLayout>(android.R.id.content)
        val at = IntArray(2).also { frame.getLocationInWindow(it) }
        val origin = IntArray(2).also { root.getLocationInWindow(it) }
        val left = (at[0] - origin[0]).toFloat()
        val top = (at[1] - origin[1]).toFloat()
        val cx = left + frame.width / 2f
        val cy = top + frame.height / 2f
        val layer = FrameLayout(this).apply {
            alpha = 0f
            isClickable = true
            clipChildren = false
            // Dims all but the cover.
            background = object : android.graphics.drawable.Drawable() {
                val paint = Paint().apply { color = 0xB3000000.toInt() }
                override fun draw(canvas: Canvas) {
                    canvas.save()
                    if (android.os.Build.VERSION.SDK_INT >= 26) canvas.clipOutRect(left, top, left + frame.width, top + frame.height)
                    else @Suppress("DEPRECATION") canvas.clipRect(left, top, left + frame.width, top + frame.height, android.graphics.Region.Op.DIFFERENCE)
                    canvas.drawPaint(paint)
                    canvas.restore()
                }
                override fun setAlpha(alpha: Int) {}
                override fun setColorFilter(filter: android.graphics.ColorFilter?) {}
                @Deprecated("Drawable") override fun getOpacity() = android.graphics.PixelFormat.TRANSLUCENT
            }
        }
        val bubbles = ArrayList<View>()
        // Closing, the bubbles go back down into the cover's middle, in the
        // reverse order they came out, as the screen lights up again.
        val close = {
            wheel = null
            layer.isClickable = false
            bubbles.forEach { it.isClickable = false }
            bubbles.reversed().forEachIndexed { order, bubble ->
                glide(bubble, 0f, 0f, 0.2f, 0f, order * 30L, 190, android.view.animation.AnticipateInterpolator(1.1f))
            }
            glide(layer, 0f, 0f, 1f, 0f, 150, 140) { root.removeView(layer) }
        }
        layer.setOnClickListener { close() }
        root.addView(layer, FrameLayout.LayoutParams(-1, -1))
        glide(layer, 0f, 0f, 1f, 1f, 0, 120)
        val size = dp(46)
        // Above the book's top edge, in an arch; kept on the screen.
        val spread = dp(58).toFloat()
        val rise = maxOf(top - cy - size * 0.75f, dp(8) + size / 2f - cy)
        val margin = dp(6) + size / 2f
        val shift = when {
            cx - spread < margin -> margin - (cx - spread)
            cx + spread > root.width - margin -> root.width - margin - (cx + spread)
            else -> 0f
        }
        listOf(1 to Pair(-spread + shift, rise + dp(22)), 0 to Pair(shift, rise), 2 to Pair(spread + shift, rise + dp(22)))
            .forEachIndexed { order, (index, offset) ->
                val on = index == place
                val bubble = text((index + 1).toString(), 18, if (on) Color.rgb(36, 26, 13) else gold).apply {
                    gravity = Gravity.CENTER
                    typeface = Typeface.DEFAULT_BOLD
                    background = rounded(if (on) gold else Color.rgb(30, 25, 20), size / 2f, gold, dp(2))
                    elevation = dp(6).toFloat()
                    contentDescription = getString(R.string.widget_collection_place, index + 1)
                    scaleX = 0.2f; scaleY = 0.2f; alpha = 0f
                    setOnClickListener { close(); choose(index) }
                }
                bubbles.add(bubble)
                layer.addView(bubble, FrameLayout.LayoutParams(size, size, Gravity.TOP or Gravity.START).apply {
                    leftMargin = (cx - size / 2f).toInt()
                    topMargin = (cy - size / 2f).toInt()
                })
                glide(bubble, offset.first, offset.second, 1f, 1f, order * 35L, 230, android.view.animation.OvershootInterpolator(1.2f))
            }
        wheel = close
    }

    private fun pickCell(book: String, title: String, place: Int, width: Int, choose: (Int) -> Unit): View {
        val chosen = place >= 0
        val cell = LinearLayout(this).apply { orientation = LinearLayout.VERTICAL }
        val frame = FrameLayout(this).apply {
            val pad = if (chosen) dp(3) else 0
            setPadding(pad, pad, pad, pad)
            background = if (chosen) rounded(Color.TRANSPARENT, dp(12).toFloat(), gold, dp(2)) else null
        }
        val inner = width - (if (chosen) dp(6) else 0)
        val cover = ImageView(this).apply {
            scaleType = ImageView.ScaleType.CENTER_CROP
            background = rounded(blank, dp(9).toFloat(), null)
            clipToOutline = true
            contentDescription = title
            alpha = if (chosen) 1f else 0.75f
        }
        thumbnails[book]?.let { cover.setImageBitmap(it) } ?: CoverWidgets.worker.execute {
            val bitmap = try { CoverWidgets.thumbnail(this, book, maxOf(1, contentWidth / 2)) } catch (e: Exception) { null }
            if (bitmap != null) runOnUiThread { thumbnails[book] = bitmap; cover.setImageBitmap(bitmap) }
        }
        frame.addView(cover, FrameLayout.LayoutParams(-1, (inner * 1.5f).toInt()))
        if (chosen) frame.addView(placeBadge(place), FrameLayout.LayoutParams(dp(28), dp(28), Gravity.TOP or Gravity.END)
            .apply { topMargin = dp(6); marginEnd = dp(6) })
        cell.addView(frame, LinearLayout.LayoutParams(-1, -2))
        cell.addView(text(title, 13, if (chosen) gold else ink).apply {
            maxLines = 2
            ellipsize = TextUtils.TruncateAt.END
            typeface = Typeface.create(Typeface.SERIF, Typeface.BOLD)
            setPadding(dp(2), dp(8), dp(2), 0)
        })
        cell.isFocusable = true
        cell.contentDescription = if (chosen) "$title, ${place + 1}" else title
        cell.foreground = RippleDrawable(ColorStateList.valueOf(0x33E5B66E), null, rounded(Color.WHITE, dp(12).toFloat(), null))
        cell.setOnClickListener { openWheel(frame, place, choose) }
        return cell
    }

    /** The number of the place a book has in the widget. */
    private fun placeBadge(place: Int) = text((place + 1).toString(), 15, Color.rgb(36, 26, 13)).apply {
        gravity = Gravity.CENTER
        typeface = Typeface.DEFAULT_BOLD
        background = rounded(gold, dp(14).toFloat(), null)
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

    /** What a tap on the widget opens: the collection, or the book in place 1.
     * Two choices in the look of the corners'. */
    private fun tapChoice(): View {
        val box = LinearLayout(this).apply { orientation = LinearLayout.VERTICAL }
        box.addView(text(getString(R.string.widget_collection_tap), 14, muted).apply { setPadding(dp(2), 0, 0, 0) })
        val choices = LinearLayout(this).apply { orientation = LinearLayout.HORIZONTAL; isBaselineAligned = false }
        box.addView(choices, LinearLayout.LayoutParams(-1, -2).apply { topMargin = dp(10) })
        val options = listOf("collection" to R.string.widget_collection_tap_collection, "book" to R.string.widget_collection_tap_book)
        val show = {
            val chosen = CoverWidgets.collectionTap(this, widget)
            options.forEachIndexed { i, (value, _) ->
                val on = value == chosen
                (choices.getChildAt(i) as TextView).apply {
                    setTextColor(if (on) gold else ink)
                    background = rounded(if (on) Color.rgb(53, 41, 29) else card, dp(22).toFloat(), if (on) gold else line, if (on) dp(2) else dp(1))
                }
            }
        }
        options.forEachIndexed { i, (value, label) ->
            choices.addView(text(getString(label), 14, ink).apply {
                gravity = Gravity.CENTER
                isFocusable = true
                setOnClickListener { CoverWidgets.setCollectionTap(this@WidgetConfiguration, widget, value); show() }
            }, LinearLayout.LayoutParams(0, dp(44), 1f).apply { if (i > 0) marginStart = dp(8) })
        }
        show()
        return box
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
                if (focused) scroller.postDelayed({ scroller.smoothScrollTo(0, bookPart.top + searchBox.top - dp(8)) }, 300)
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
                    scroller.post { scroller.scrollTo(0, bookPart.top + searchBox.top - dp(8)) }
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
        val place = if (picking()) places.indexOf(book.id) else -1
        val chosen = if (picking()) place >= 0 else book.id == current
        val cell = LinearLayout(this).apply { orientation = LinearLayout.VERTICAL }
        val frame = FrameLayout(this).apply {
            // The book the widget shows has a gold frame around its cover.
            val pad = if (chosen) dp(3) else 0
            setPadding(pad, pad, pad, pad)
            background = if (chosen) rounded(Color.TRANSPARENT, dp(12).toFloat(), gold, dp(2)) else null
        }
        val inner = width - (if (chosen) dp(6) else 0)
        frame.addView(coverView(book, dp(9).toFloat()).apply { if (picking() && !chosen) alpha = 0.75f },
            FrameLayout.LayoutParams(-1, (inner * 1.5f).toInt()))
        if (place >= 0) frame.addView(placeBadge(place), FrameLayout.LayoutParams(dp(28), dp(28), Gravity.TOP or Gravity.END)
            .apply { topMargin = dp(6); marginEnd = dp(6) })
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
        if (place >= 0) cell.contentDescription = "${book.title}, ${place + 1}"
        cell.setOnClickListener {
            if (picking()) openWheel(frame, place) { putBook(book.id, it, places) } else pick(book)
        }
        return cell
    }

    private fun listRow(book: CoverWidgets.Choice): View {
        val place = if (picking()) places.indexOf(book.id) else -1
        val chosen = if (picking()) place >= 0 else book.id == current
        val cover = coverView(book, dp(6).toFloat())
        val row = LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER_VERTICAL
            setPadding(dp(10), dp(10), dp(14), dp(10))
            val surface = rounded(card, dp(14).toFloat(), if (chosen) gold else line, if (chosen) dp(2) else dp(1))
            background = RippleDrawable(ColorStateList.valueOf(0x33E5B66E), surface, null)
            isFocusable = true
            if (place >= 0) contentDescription = "${book.title}, ${place + 1}"
            setOnClickListener {
                if (picking()) openWheel(cover, place) { putBook(book.id, it, places) } else pick(book)
            }
        }
        row.addView(cover, LinearLayout.LayoutParams(dp(52), dp(78)))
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
        if (place >= 0) row.addView(placeBadge(place), LinearLayout.LayoutParams(dp(28), dp(28)).apply { marginStart = dp(10) })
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
