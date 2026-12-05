package br.com.leitorepub.app

import android.app.PendingIntent
import android.appwidget.AppWidgetManager
import android.appwidget.AppWidgetProvider
import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.database.sqlite.SQLiteDatabase
import android.graphics.BitmapFactory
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
    fun forget(context: Context, widget: Int) = prefs(context).edit().remove(widget.toString()).apply()
    fun book(context: Context, widget: Int): String? = prefs(context).getString(widget.toString(), null)
    fun owned(context: Context, widget: Int): Boolean {
        val info = AppWidgetManager.getInstance(context).getAppWidgetInfo(widget) ?: return false
        return providers.any { ComponentName(context, it) == info.provider }
    }
    private fun database(context: Context): SQLiteDatabase? {
        // The Android Tauri PathPlugin returns dataDir for app_local_data_dir.
        val file = File(context.dataDir, "library.sqlite3")
        if (!file.isFile) return null
        return SQLiteDatabase.openDatabase(file.absolutePath, null, SQLiteDatabase.OPEN_READONLY)
    }
    data class Choice(val id: String, val title: String, val author: String)
    fun choices(context: Context): List<Choice> = database(context)?.use { db ->
        db.rawQuery("SELECT id,title,author FROM books WHERE cover IS NOT NULL ORDER BY title COLLATE NOCASE", null).use { cursor ->
            buildList { while (cursor.moveToNext()) add(Choice(cursor.getString(0), cursor.getString(1), cursor.getString(2))) }
        }
    }.orEmpty()

    fun render(context: Context, widget: Int) {
        val views = RemoteViews(context.packageName, R.layout.widget_cover)
        val id = book(context, widget)
        val image = if (id == null) null else database(context)?.use { db ->
            db.rawQuery("SELECT title,cover FROM books WHERE id=?", arrayOf(id)).use { cursor ->
                if (cursor.moveToFirst() && !cursor.isNull(1)) {
                    val encoded = cursor.getString(1).removePrefix("data:image/jpeg;base64,")
                    val bytes = Base64.decode(encoded, Base64.DEFAULT)
                    val options = BitmapFactory.Options().apply { inSampleSize = 2 }
                    val bitmap = BitmapFactory.decodeByteArray(bytes, 0, bytes.size, options)
                    bitmap?.also { views.setContentDescription(R.id.book_cover, cursor.getString(0)) }
                } else null
            }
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
    override fun onDeleted(context: Context, ids: IntArray) = ids.forEach { CoverWidgets.forget(context, it) }
    override fun onRestored(context: Context, oldIds: IntArray, newIds: IntArray) {
        oldIds.zip(newIds.toList()).forEach { (old, new) ->
            CoverWidgets.book(context, old)?.let { CoverWidgets.bind(context, new, it) }
            CoverWidgets.forget(context, old)
        }
    }
}
class CompactCover : CoverProvider()
class LargeCover : CoverProvider()
