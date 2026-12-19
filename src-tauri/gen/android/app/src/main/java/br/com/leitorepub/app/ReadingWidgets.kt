package br.com.leitorepub.app

import android.app.PendingIntent
import android.appwidget.AppWidgetManager
import android.appwidget.AppWidgetProvider
import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.graphics.Bitmap
import android.graphics.Canvas
import android.graphics.Paint
import android.graphics.Path
import android.graphics.RectF
import android.graphics.SweepGradient
import android.graphics.Typeface
import android.os.Bundle
import android.util.Log
import android.widget.RemoteViews
import org.json.JSONObject
import java.io.File
import java.time.LocalDate

/** The reading goal widget: today's ring against the daily goal and the last
 * seven days, as Tempo de leitura (side menu) shows them. It reads only
 * widgets/reading.json (written by the app: the goal and the last days, each
 * with its reading and its goal), never the database. Days after the last
 * written count as days without reading, so the widget is right on a new day
 * before the app opens again. A tap opens the app. */
internal object ReadingWidgets {
    private const val CARD = 0xFF151413.toInt()
    private const val BORDER = 0xFF302B25.toInt()
    private const val TRACK = 0xFF352E26.toInt()
    private const val GOLD = 0xFFF0C47F.toInt()
    private const val GOLD_LIGHT = 0xFFEDBD74.toInt()
    private const val GOLD_DARK = 0xFFA96F37.toInt()
    private const val MUTED = 0xFF958C80.toInt()
    private const val TEXT = 0xFFCFC6B9.toInt()
    private const val INK = 0xFF0F2414.toInt()
    // A ring or a day with the goal met turns green.
    private const val GREEN_LIGHT = 0xFF9BDCAA.toInt()
    private const val GREEN_DARK = 0xFF3F9A57.toInt()

    data class Day(val date: LocalDate, val seconds: Int, val goal: Int) {
        val met get() = seconds >= goal * 60
    }
    data class Goal(val goal: Int, val today: Day, val week: List<Day>, val streak: Int)

    /** The goal now, today, the week under way and the days in a row with the
     * goal met, up to today or, while today's is open, yesterday. The week
     * begins on the first day of that run (any day of the week) and starts
     * over on a day missed or after a week won, as in Tempo de leitura
     * (readingGoal.ts, goalSummary). */
    fun goal(context: Context, today: LocalDate = LocalDate.now()): Goal {
        val file = File(File(context.dataDir, "widgets"), "reading.json")
        val data = runCatching { JSONObject(file.readText()) }.getOrNull()
        val goal = data?.optInt("goal", 20)?.takeIf { it > 0 } ?: 20
        val days = HashMap<LocalDate, Day>()
        data?.optJSONArray("days")?.let { list ->
            for (i in 0 until list.length()) {
                val item = list.getJSONObject(i)
                val date = runCatching { LocalDate.parse(item.getString("date")) }.getOrNull() ?: continue
                days[date] = Day(date, item.optInt("seconds"), item.optInt("goal", goal).takeIf { it > 0 } ?: goal)
            }
        }
        fun day(date: LocalDate) = days[date] ?: Day(date, 0, goal)
        val now = day(today)
        var streak = 0
        var date = if (now.met) today else today.minusDays(1)
        while (day(date).met && streak < 400) { streak++; date = date.minusDays(1) }
        val before = if (now.met) (streak - 1) % 7 else streak % 7
        val start = today.minusDays(before.toLong())
        val week = (0 until 7).map { day(start.plusDays(it.toLong())) }
        // A day the app did not write (today, before it opens) has the goal now.
        return Goal(goal, now, week, streak)
    }

    fun refresh(context: Context) {
        val app = context.applicationContext
        CoverWidgets.worker.execute {
            val manager = AppWidgetManager.getInstance(app)
            manager.getAppWidgetIds(ComponentName(app, ReadingProvider::class.java)).forEach { render(app, it) }
        }
    }

    fun render(context: Context, widget: Int) {
        try {
            val views = RemoteViews(context.packageName, R.layout.widget_cover)
            val (width, height, _) = CoverWidgets.size(context, widget)
            val goal = goal(context)
            views.setImageViewBitmap(R.id.book_cover, card(context, goal, width, height))
            views.setContentDescription(R.id.book_cover, context.getString(R.string.reading_widget_description,
                goal.today.seconds / 60, goal.goal, goal.streak))
            val open = Intent(context, MainActivity::class.java).setAction(Intent.ACTION_MAIN).addCategory(Intent.CATEGORY_LAUNCHER)
            views.setOnClickPendingIntent(R.id.book_cover,
                PendingIntent.getActivity(context, widget, open, PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE))
            AppWidgetManager.getInstance(context).updateAppWidget(widget, views)
        } catch (e: Exception) {
            Log.e("FolioWidget", "Falha ao desenhar a meta de leitura da instância $widget", e)
        }
    }

    /** The card: the ring with today's minutes, the seven days with their
     * initials and the run of days. Side by side when the widget is wide,
     * one above the other when it is tall. */
    fun card(context: Context, goal: Goal, width: Int, height: Int): Bitmap {
        val out = Bitmap.createBitmap(width, height, Bitmap.Config.ARGB_8888)
        val canvas = Canvas(out)
        val paint = Paint(Paint.ANTI_ALIAS_FLAG)
        val unit = minOf(width, height) / 160f
        val radius = CoverWidgets.launcherRadiusDp(context) * context.resources.displayMetrics.density
        paint.color = CARD
        val frame = RectF(0f, 0f, width.toFloat(), height.toFloat())
        canvas.drawRoundRect(frame, radius, radius, paint)
        paint.style = Paint.Style.STROKE; paint.strokeWidth = maxOf(1f, unit * 0.6f); paint.color = BORDER
        canvas.drawRoundRect(RectF(frame).apply { inset(paint.strokeWidth / 2, paint.strokeWidth / 2) }, radius, radius, paint)
        paint.style = Paint.Style.FILL

        val wide = width >= height * 1.45f
        val pad = 12f * unit
        val ring: RectF
        val week: RectF
        if (wide) {
            val size = minOf(height - pad * 2, width * 0.42f)
            ring = RectF(pad * 1.4f, (height - size) / 2, pad * 1.4f + size, (height + size) / 2)
            week = RectF(ring.right + pad * 1.6f, pad, width - pad * 1.4f, height - pad)
        } else {
            val size = minOf(width - pad * 2, height * 0.5f)
            ring = RectF((width - size) / 2, pad, (width + size) / 2, pad + size)
            week = RectF(pad, ring.bottom + pad * 0.6f, width - pad, height - pad * 0.8f)
        }
        drawRing(context, canvas, goal, ring)
        drawWeek(context, canvas, goal, week)
        return out
    }

    private fun drawRing(context: Context, canvas: Canvas, goal: Goal, box: RectF) {
        val stroke = box.width() * 0.075f
        val oval = RectF(box).apply { inset(stroke / 2, stroke / 2) }
        val paint = Paint(Paint.ANTI_ALIAS_FLAG).apply { style = Paint.Style.STROKE; strokeWidth = stroke; strokeCap = Paint.Cap.ROUND }
        paint.color = TRACK
        canvas.drawOval(oval, paint)
        val today = goal.today
        val share = (today.seconds / (today.goal * 60f)).coerceIn(0f, 1f)
        if (share > 0f) {
            val (light, dark) = if (share >= 1f) GREEN_LIGHT to GREEN_DARK else GOLD_LIGHT to GOLD_DARK
            paint.shader = SweepGradient(oval.centerX(), oval.centerY(), intArrayOf(light, dark, light), floatArrayOf(0f, 0.5f, 1f))
                .apply { setLocalMatrix(android.graphics.Matrix().apply { setRotate(-90f, oval.centerX(), oval.centerY()) }) }
            canvas.drawArc(oval, -90f, 360f * share, false, paint)
            paint.shader = null
        }
        val text = Paint(Paint.ANTI_ALIAS_FLAG).apply { textAlign = Paint.Align.CENTER }
        text.color = if (share >= 1f) GREEN_LIGHT else GOLD; text.textSize = box.width() * 0.3f; text.typeface = Typeface.create(Typeface.DEFAULT, Typeface.BOLD)
        canvas.drawText((today.seconds / 60).toString(), box.centerX(), box.centerY() + text.textSize * 0.2f, text)
        text.color = MUTED; text.textSize = box.width() * 0.1f; text.typeface = Typeface.DEFAULT
        canvas.drawText(context.getString(R.string.reading_widget_of, goalText(today.goal)), box.centerX(), box.centerY() + box.width() * 0.22f, text)
    }

    private fun drawWeek(context: Context, canvas: Canvas, goal: Goal, box: RectF) {
        val columns = 7
        val column = box.width() / columns
        val done = goal.week.count { it.met }
        val title = if (done == 7) context.getString(R.string.reading_widget_week_done) else context.getString(R.string.reading_widget_week, done)
        val circle = minOf(column * 0.78f, box.height() * 0.36f)
        val letterSize = circle * 0.42f
        val titleSize = minOf(circle * 0.5f, box.width() / 14f)
        // From top: the run of days, the initials, the circles.
        val total = titleSize * 1.9f + letterSize * 1.5f + circle
        var y = box.centerY() - total / 2
        val text = Paint(Paint.ANTI_ALIAS_FLAG)
        text.color = GOLD; text.textSize = titleSize; text.typeface = Typeface.create(Typeface.DEFAULT, Typeface.BOLD)
        text.textAlign = Paint.Align.CENTER
        canvas.drawText(title, box.centerX(), y + titleSize, text)
        y += titleSize * 1.9f
        text.textSize = letterSize
        // Monday first, as java.time counts; in the language of the device.
        val initials = java.time.DayOfWeek.values().map { it.getDisplayName(java.time.format.TextStyle.NARROW, java.util.Locale.getDefault()).uppercase(java.util.Locale.getDefault()) }
        val paint = Paint(Paint.ANTI_ALIAS_FLAG)
        for ((index, day) in goal.week.withIndex()) {
            val cx = box.left + column * (index + 0.5f)
            val today = day.date == goal.today.date
            val future = day.date.isAfter(goal.today.date)
            text.color = if (today) GOLD else if (future) 0xFF5E564C.toInt() else MUTED
            text.typeface = Typeface.create(Typeface.DEFAULT, Typeface.BOLD)
            canvas.drawText(initials[day.date.dayOfWeek.value - 1], cx, y + letterSize, text)
            val cy = y + letterSize * 1.5f + circle / 2
            val r = circle / 2
            if (day.met) {
                paint.style = Paint.Style.FILL
                paint.shader = android.graphics.LinearGradient(cx, cy - r, cx, cy + r, GREEN_LIGHT, 0xFF4FA865.toInt(), android.graphics.Shader.TileMode.CLAMP)
                canvas.drawCircle(cx, cy, r, paint)
                paint.shader = null
                paint.style = Paint.Style.STROKE; paint.strokeWidth = r * 0.17f; paint.color = INK
                paint.strokeCap = Paint.Cap.ROUND; paint.strokeJoin = Paint.Join.ROUND
                canvas.drawPath(Path().apply {
                    moveTo(cx - r * 0.42f, cy + r * 0.02f); lineTo(cx - r * 0.1f, cy + r * 0.34f); lineTo(cx + r * 0.45f, cy - r * 0.3f)
                }, paint)
            } else {
                val stroke = r * 0.2f
                val oval = RectF(cx - r + stroke / 2, cy - r + stroke / 2, cx + r - stroke / 2, cy + r - stroke / 2)
                paint.style = Paint.Style.STROKE; paint.strokeWidth = stroke; paint.strokeCap = Paint.Cap.BUTT
                paint.color = if (future) 0xFF241F1A.toInt() else TRACK
                canvas.drawOval(oval, paint)
                val share = (day.seconds / (day.goal * 60f)).coerceIn(0f, 1f)
                if (share > 0f) { paint.color = 0xFFC58C4C.toInt(); canvas.drawArc(oval, -90f, 360f * share, false, paint) }
                if (today) {
                    paint.strokeWidth = maxOf(1f, r * 0.06f); paint.color = 0xFF5A4328.toInt()
                    canvas.drawCircle(cx, cy, r + r * 0.18f, paint)
                }
            }
        }
        text.color = TEXT
    }

    /** "20 min", "1 h", "1 h 30 min". */
    private fun goalText(minutes: Int) = when {
        minutes < 60 -> "$minutes min"
        minutes % 60 == 0 -> "${minutes / 60} h"
        else -> "${minutes / 60} h ${minutes % 60} min"
    }
}

class ReadingProvider : AppWidgetProvider() {
    override fun onUpdate(context: Context, manager: AppWidgetManager, ids: IntArray) {
        val result = goAsync()
        CoverWidgets.worker.execute {
            try { ids.forEach { ReadingWidgets.render(context, it) } }
            finally { result.finish() }
        }
    }
    override fun onAppWidgetOptionsChanged(context: Context, manager: AppWidgetManager, widget: Int, options: Bundle) {
        val result = goAsync()
        CoverWidgets.worker.execute {
            try { ReadingWidgets.render(context, widget) }
            finally { result.finish() }
        }
    }
}
