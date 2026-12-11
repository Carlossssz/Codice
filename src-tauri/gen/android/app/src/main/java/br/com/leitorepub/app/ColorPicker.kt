package br.com.leitorepub.app

import android.app.AlertDialog
import android.content.Context
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.LinearGradient
import android.graphics.Paint
import android.graphics.Path
import android.graphics.RectF
import android.graphics.Shader
import android.graphics.drawable.GradientDrawable
import android.text.Editable
import android.text.InputFilter
import android.text.TextWatcher
import android.view.Gravity
import android.view.MotionEvent
import android.view.View
import android.widget.EditText
import android.widget.LinearLayout
import android.widget.TextView

/** A color square (saturation across, brightness down) over a hue bar, for
 * choosing any color. */
internal class ColorPickerView(context: Context, initial: Int, private val changed: (Int) -> Unit) : View(context) {
    private val hsv = FloatArray(3).also { Color.colorToHSV(initial, it) }
    private val density = resources.displayMetrics.density
    private val gap = 16 * density
    private val hueHeight = 26 * density
    private val radius = 12 * density
    private val inset = 14 * density // room for the markers at the edges
    private val paint = Paint(Paint.ANTI_ALIAS_FLAG)
    private var dragging = 0 // 1 the square, 2 the hue bar
    private val hues = IntArray(7) { Color.HSVToColor(floatArrayOf(it * 60f % 360f, 1f, 1f)) }.also { it[6] = it[0] }

    val color get() = Color.HSVToColor(hsv)

    fun set(color: Int) {
        Color.colorToHSV(color, hsv)
        invalidate()
    }

    override fun onMeasure(widthSpec: Int, heightSpec: Int) {
        val width = MeasureSpec.getSize(widthSpec)
        setMeasuredDimension(width, (width * 0.62f + gap + hueHeight + 2 * inset).toInt())
    }

    private fun square() = RectF(inset, inset, width - inset, inset + width * 0.62f)
    private fun bar() = RectF(inset, inset + width * 0.62f + gap, width - inset, inset + width * 0.62f + gap + hueHeight)

    override fun onDraw(canvas: Canvas) {
        val square = square()
        canvas.save()
        canvas.clipPath(Path().apply { addRoundRect(square, radius, radius, Path.Direction.CW) })
        paint.shader = null
        paint.color = Color.HSVToColor(floatArrayOf(hsv[0], 1f, 1f))
        canvas.drawRect(square, paint)
        paint.color = Color.BLACK
        paint.shader = LinearGradient(square.left, 0f, square.right, 0f, Color.WHITE, 0x00FFFFFF, Shader.TileMode.CLAMP)
        canvas.drawRect(square, paint)
        paint.color = Color.BLACK
        paint.shader = LinearGradient(0f, square.top, 0f, square.bottom, 0, Color.BLACK, Shader.TileMode.CLAMP)
        canvas.drawRect(square, paint)
        paint.shader = null
        canvas.restore()

        val bar = bar()
        paint.color = Color.BLACK
        paint.shader = LinearGradient(bar.left, 0f, bar.right, 0f, hues, null, Shader.TileMode.CLAMP)
        canvas.drawRoundRect(bar, hueHeight / 2, hueHeight / 2, paint)
        paint.shader = null

        // The markers: a ring on the square and a ring on the bar.
        val x = square.left + hsv[1] * square.width()
        val y = square.top + (1 - hsv[2]) * square.height()
        ring(canvas, x, y, 11 * density, color)
        val hx = bar.left + hueHeight / 2 + hsv[0] / 360f * (bar.width() - hueHeight)
        ring(canvas, hx, bar.centerY(), hueHeight / 2 + 2 * density, Color.HSVToColor(floatArrayOf(hsv[0], 1f, 1f)))
    }

    private fun ring(canvas: Canvas, x: Float, y: Float, r: Float, fill: Int) {
        paint.style = Paint.Style.FILL
        paint.color = fill
        canvas.drawCircle(x, y, r, paint)
        paint.style = Paint.Style.STROKE
        paint.strokeWidth = 3 * density
        paint.color = Color.WHITE
        canvas.drawCircle(x, y, r, paint)
        paint.strokeWidth = 1 * density
        paint.color = 0x66000000
        canvas.drawCircle(x, y, r + 2 * density, paint)
        paint.style = Paint.Style.FILL
    }

    override fun onTouchEvent(event: MotionEvent): Boolean {
        if (event.action == MotionEvent.ACTION_DOWN) {
            dragging = if (event.y <= square().bottom + gap / 2) 1 else 2
            parent?.requestDisallowInterceptTouchEvent(true)
        }
        if (event.action == MotionEvent.ACTION_UP || event.action == MotionEvent.ACTION_CANCEL) {
            dragging = 0
            return true
        }
        if (dragging == 1) {
            val square = square()
            hsv[1] = ((event.x - square.left) / square.width()).coerceIn(0f, 1f)
            hsv[2] = 1 - ((event.y - square.top) / square.height()).coerceIn(0f, 1f)
        } else if (dragging == 2) {
            val bar = bar()
            hsv[0] = ((event.x - bar.left - hueHeight / 2) / (bar.width() - hueHeight) * 360f).coerceIn(0f, 359.9f)
            // From white, black or a gray, a hue alone changes nothing: the
            // color takes it in full, so one can start from the bar.
            if (event.action == MotionEvent.ACTION_DOWN && (hsv[1] < 0.15f || hsv[2] < 0.15f)) {
                hsv[1] = maxOf(hsv[1], 0.75f)
                hsv[2] = maxOf(hsv[2], 0.85f)
            }
        }
        invalidate()
        changed(color)
        return true
    }
}

/** Opens a dialog for choosing a color of one's own, starting at [initial]. */
internal fun pickColor(context: Context, title: String, initial: Int, chosen: (Int) -> Unit) {
    val density = context.resources.displayMetrics.density
    fun dp(v: Int) = (v * density + 0.5f).toInt()
    val ink = Color.rgb(243, 237, 226)
    val box = LinearLayout(context).apply {
        orientation = LinearLayout.VERTICAL
        setPadding(dp(8), dp(0), dp(8), dp(4))
    }
    val preview = View(context)
    val swatch = GradientDrawable().apply { shape = GradientDrawable.OVAL; setStroke(dp(1), 0x40FFFFFF) }
    preview.background = swatch
    val hex = EditText(context).apply {
        setTextColor(ink)
        textSize = 16f
        typeface = android.graphics.Typeface.MONOSPACE
        filters = arrayOf(InputFilter.LengthFilter(7), InputFilter.AllCaps())
        isSingleLine = true
        background = GradientDrawable().apply {
            setColor(Color.rgb(32, 29, 25))
            cornerRadius = dp(10).toFloat()
            setStroke(dp(1), Color.rgb(58, 48, 37))
        }
        setPadding(dp(14), dp(10), dp(14), dp(10))
    }
    var typing = false
    // The code written from the picker must not come back to it: read back
    // as RGB, the hue drifts (more the darker or grayer), and the bar and the
    // square would move under the finger.
    var writing = false
    fun show(color: Int) {
        swatch.setColor(color)
        if (!typing) { writing = true; hex.setText(String.format("#%06X", color and 0xFFFFFF)); writing = false }
    }
    val picker = ColorPickerView(context, initial) { show(it) }
    hex.addTextChangedListener(object : TextWatcher {
        override fun beforeTextChanged(s: CharSequence?, start: Int, count: Int, after: Int) {}
        override fun onTextChanged(s: CharSequence?, start: Int, before: Int, count: Int) {}
        override fun afterTextChanged(s: Editable?) {
            if (writing) return
            val text = s?.toString()?.removePrefix("#") ?: return
            if (text.length != 6) return
            val value = text.toLongOrNull(16) ?: return
            typing = true
            val color = (0xFF000000 or value).toInt()
            picker.set(color)
            show(color)
            typing = false
        }
    })
    box.addView(picker, LinearLayout.LayoutParams(-1, -2))
    val row = LinearLayout(context).apply { orientation = LinearLayout.HORIZONTAL; gravity = Gravity.CENTER_VERTICAL }
    row.addView(preview, LinearLayout.LayoutParams(dp(40), dp(40)).apply { marginEnd = dp(14) })
    row.addView(hex, LinearLayout.LayoutParams(0, -2, 1f))
    box.addView(row, LinearLayout.LayoutParams(-1, -2).apply { topMargin = dp(8); marginStart = dp(14); marginEnd = dp(14) })
    show(initial)
    val heading = TextView(context).apply {
        text = title
        textSize = 20f
        setTextColor(ink)
        typeface = android.graphics.Typeface.SERIF
        setPadding(dp(22), dp(20), dp(22), dp(10))
    }
    val dialog = AlertDialog.Builder(context, android.R.style.Theme_DeviceDefault_Dialog_Alert)
        .setCustomTitle(heading)
        .setView(box)
        .setNegativeButton(R.string.widget_cancel, null)
        .setPositiveButton(R.string.widget_use) { _, _ -> chosen(picker.color) }
        .create()
    dialog.window?.setBackgroundDrawable(GradientDrawable().apply {
        setColor(Color.rgb(26, 23, 20))
        cornerRadius = dp(20).toFloat()
    })
    dialog.show()
    val gold = Color.rgb(229, 182, 110)
    dialog.getButton(AlertDialog.BUTTON_POSITIVE)?.setTextColor(gold)
    dialog.getButton(AlertDialog.BUTTON_NEGATIVE)?.setTextColor(Color.rgb(177, 173, 165))
}
