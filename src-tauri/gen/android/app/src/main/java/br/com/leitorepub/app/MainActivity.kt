package br.com.leitorepub.app

import android.os.Bundle
import android.appwidget.AppWidgetManager
import android.content.Intent
import android.graphics.Color
import android.graphics.Rect
import android.view.ActionMode
import android.view.Menu
import android.view.MenuItem
import android.view.MotionEvent
import android.view.View
import android.webkit.WebView
import androidx.activity.SystemBarStyle
import androidx.activity.enableEdgeToEdge
import androidx.core.view.ViewCompat
import androidx.core.view.WindowCompat
import androidx.core.view.WindowInsetsCompat
import androidx.core.view.WindowInsetsControllerCompat
import androidx.webkit.JavaScriptReplyProxy
import androidx.webkit.WebViewCompat
import androidx.webkit.WebViewFeature
import org.json.JSONObject

class MainActivity : TauriActivity() {
  private val pendingReads = arrayListOf<String>()
  private var channel: JavaScriptReplyProxy? = null
  private var previousZoomSupport: Boolean? = null
  private var customTextSelection = false
  private var readerWebView: WebView? = null
  // Replies reach the page through the channel it opened with "ready".
  private val google = GoogleAccount(this) { message -> runOnUiThread { channel?.postMessage(message) } }
  private val bookFiles by lazy { BookFiles(this) { message -> channel?.postMessage(message) } }
  private val updater by lazy { AppUpdater(this) { message -> channel?.postMessage(message) } }
  private val translator by lazy { Translator(this) { message -> channel?.postMessage(message) } }
  private val pictures by lazy { Pictures(this) { message -> channel?.postMessage(message) } }

  // WebView consumes selection-handle touches before its documents receive pointer events.
  override fun dispatchTouchEvent(event: MotionEvent): Boolean {
    val receiver = channel ?: return super.dispatchTouchEvent(event)
    val view = readerWebView ?: return super.dispatchTouchEvent(event)
    if (event.actionMasked == MotionEvent.ACTION_DOWN) {
      val origin = IntArray(2)
      view.getLocationOnScreen(origin)
      receiver.postMessage("""{"kind":"reader-touch","phase":"down","x":${event.rawX - origin[0]},"y":${event.rawY - origin[1]}}""")
    }
    val handled = super.dispatchTouchEvent(event)
    if (event.actionMasked == MotionEvent.ACTION_UP || event.actionMasked == MotionEvent.ACTION_CANCEL) {
      receiver.postMessage("""{"kind":"reader-touch","phase":"end"}""")
    }
    return handled
  }

  override fun onWindowStartingActionMode(callback: ActionMode.Callback, type: Int): ActionMode? {
    if (!customTextSelection || type != ActionMode.TYPE_FLOATING) return super.onWindowStartingActionMode(callback, type)
    return super.onWindowStartingActionMode(object : ActionMode.Callback2() {
      override fun onCreateActionMode(mode: ActionMode, menu: Menu): Boolean {
        val created = callback.onCreateActionMode(mode, menu)
        menu.clear()
        return created
      }
      override fun onPrepareActionMode(mode: ActionMode, menu: Menu): Boolean {
        val changed = callback.onPrepareActionMode(mode, menu)
        val hadItems = menu.hasVisibleItems()
        menu.clear()
        return changed || hadItems
      }
      override fun onActionItemClicked(mode: ActionMode, item: MenuItem) = true
      override fun onDestroyActionMode(mode: ActionMode) = callback.onDestroyActionMode(mode)
      override fun onGetContentRect(mode: ActionMode, view: View, outRect: Rect) {
        if (callback is ActionMode.Callback2) callback.onGetContentRect(mode, view, outRect)
        else super.onGetContentRect(mode, view, outRect)
      }
    }, type)
  }

  override fun onCreate(savedInstanceState: Bundle?) {
    if (savedInstanceState != null) {
      pendingReads.addAll(savedInstanceState.getStringArrayList("pendingReads").orEmpty())
    }
    enableEdgeToEdge(
      statusBarStyle = SystemBarStyle.dark(Color.TRANSPARENT),
      navigationBarStyle = SystemBarStyle.dark(Color.TRANSPARENT)
    )
    super.onCreate(savedInstanceState)
    val content = findViewById<View>(android.R.id.content)
    content.setBackgroundColor(Color.BLACK)
    ViewCompat.setOnApplyWindowInsetsListener(content) { view, insets ->
      val safe = insets.getInsets(
        WindowInsetsCompat.Type.systemBars() or WindowInsetsCompat.Type.displayCutout()
      )
      view.setPadding(safe.left, safe.top, safe.right, safe.bottom)
      insets
    }
    ViewCompat.requestApplyInsets(content)
    if (savedInstanceState == null) acceptReadIntent(intent)
  }

  override fun onResume() {
    super.onResume()
    // Back from the settings that allow the app to install its update.
    if (AppUpdater.active != null) updater.resumed()
  }

  override fun onSaveInstanceState(state: Bundle) {
    state.putStringArrayList("pendingReads", ArrayList(pendingReads))
    super.onSaveInstanceState(state)
  }

  private fun buzzTwice() {
    val vibrator = if (android.os.Build.VERSION.SDK_INT >= 31)
      getSystemService(android.os.VibratorManager::class.java)?.defaultVibrator
    else @Suppress("DEPRECATION") (getSystemService(VIBRATOR_SERVICE) as? android.os.Vibrator)
    if (vibrator == null || !vibrator.hasVibrator()) return
    val pattern = longArrayOf(0, 60, 120, 60)
    // As an alarm, so the phone on silent does not mute it (a
    // plain vibration there is played at strength 0).
    when {
      android.os.Build.VERSION.SDK_INT >= 33 -> vibrator.vibrate(android.os.VibrationEffect.createWaveform(pattern, -1),
        android.os.VibrationAttributes.createForUsage(android.os.VibrationAttributes.USAGE_ALARM))
      android.os.Build.VERSION.SDK_INT >= 26 -> @Suppress("DEPRECATION") vibrator.vibrate(android.os.VibrationEffect.createWaveform(pattern, -1),
        android.media.AudioAttributes.Builder().setUsage(android.media.AudioAttributes.USAGE_ALARM).build())
      else -> @Suppress("DEPRECATION") vibrator.vibrate(pattern, -1)
    }
  }

  override fun onNewIntent(intent: Intent) {
    super.onNewIntent(intent)
    acceptReadIntent(intent)
  }

  private fun acceptReadIntent(intent: Intent) {
    when (intent.action) {
      CoverWidgets.OPEN -> {
        val widget = intent.getIntExtra(AppWidgetManager.EXTRA_APPWIDGET_ID, AppWidgetManager.INVALID_APPWIDGET_ID)
        if (!CoverWidgets.owned(this, widget)) return
        if (CoverWidgets.showsCollection(this, widget)) {
          // A collection's widget opens the collection in the app or, if so
          // chosen in Editar, the book in front (after the widget turned).
          // With books of the whole library, always the book in front.
          val id = CoverWidgets.collection(this, widget)
          val front = if (id != CoverWidgets.ANY && CoverWidgets.collectionTap(this, widget) != "book") null
            else CoverWidgets.chosenShelf(this, widget)
              ?.let { shelf -> CoverWidgets.placedBooks(this, widget, shelf).firstOrNull { it.isNotEmpty() } }
          if (front != null) queueRead(front)
          else id?.takeIf { Regex("^[A-Za-z0-9_-]{1,80}$").matches(it) }
            ?.let { queueRead("""{"kind":"collection","id":"$it"}""") }
        } else CoverWidgets.book(this, widget)?.let(::queueRead)
      }
      QuoteWidgets.OPEN -> {
        // The quote widget opens its book at the quote.
        val widget = intent.getIntExtra(AppWidgetManager.EXTRA_APPWIDGET_ID, AppWidgetManager.INVALID_APPWIDGET_ID)
        if (!QuoteWidgets.owned(this, widget)) return
        val id = QuoteWidgets.quote(this, widget) ?: return
        val quote = QuoteWidgets.quotes(this).firstOrNull { it.id == id } ?: return
        if (Regex("^[a-f0-9]{64}$").matches(quote.book)) queueRead("""{"kind":"quote","book":"${quote.book}","item":$id}""")
      }
      Intent.ACTION_VIEW -> ExternalEpubs.receive(applicationContext, intent) { message ->
        runOnUiThread { if (!isDestroyed) queueRead(message) }
      }
    }
  }

  private fun queueRead(message: String) {
    pendingReads.add(message)
    deliver()
  }

  private fun deliver() {
    val receiver = channel ?: return
    pendingReads.forEach { receiver.postMessage(it) }
    pendingReads.clear()
  }

  override fun onWebViewCreate(view: WebView) {
    super.onWebViewCreate(view)
    if (!WebViewFeature.isFeatureSupported(WebViewFeature.WEB_MESSAGE_LISTENER)) return
    val origins = mutableSetOf("http://tauri.localhost", "https://tauri.localhost")
    if (BuildConfig.DEBUG) origins.add("http://localhost:1420")
    WebViewCompat.addWebMessageListener(view, "FolioWidget", origins) { _, message, _, mainFrame, reply ->
      if (mainFrame) when (message.data) {
        "ready" -> { channel = reply; deliver() }
        "refresh" -> CoverWidgets.refresh(this)
        // The app stays upright, auto-rotate on or off (the manifest); only
        // the reader's button turns the book on its side, either way the
        // sensor finds, and back.
        "orientation-landscape" -> requestedOrientation = android.content.pm.ActivityInfo.SCREEN_ORIENTATION_SENSOR_LANDSCAPE
        "orientation-portrait" -> requestedOrientation = android.content.pm.ActivityInfo.SCREEN_ORIENTATION_PORTRAIT
        // The attention reminder starting: two short buzzes (FocusNudge.tsx).
        "vibrate-twice" -> buzzTwice()
        // "+10 min de tela": the reader keeps the screen on while a book is
        // open, and lets it go after a while without a touch (keepAwake.ts).
        "screen-awake-on" -> window.addFlags(android.view.WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
        "screen-awake-off" -> window.clearFlags(android.view.WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
        "reader-viewport" -> {
          val content = findViewById<View>(android.R.id.content)
          val cutout = ViewCompat.getRootWindowInsets(content)?.getInsets(WindowInsetsCompat.Type.displayCutout())
          val width = content.width - (cutout?.left ?: 0) - (cutout?.right ?: 0)
          val height = content.height - (cutout?.top ?: 0) - (cutout?.bottom ?: 0)
          reply.postMessage("""{"kind":"reader-viewport","width":${width},"height":${height}}""")
        }
        "reader-fullscreen" -> {
          readerWebView = view
          if (previousZoomSupport == null) previousZoomSupport = view.settings.supportZoom()
          view.settings.setSupportZoom(false)
          WindowCompat.getInsetsController(window, view).apply {
            systemBarsBehavior = WindowInsetsControllerCompat.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE
            hide(WindowInsetsCompat.Type.systemBars())
          }
        }
        "reader-exit" -> {
          readerWebView = null
          customTextSelection = false
          previousZoomSupport?.let { view.settings.setSupportZoom(it) }
          previousZoomSupport = null
          WindowCompat.getInsetsController(window, view).show(WindowInsetsCompat.Type.systemBars())
        }
        "reader-selection-custom" -> { customTextSelection = true }
        "reader-selection-default" -> { customTextSelection = false }
        // Back on the library's main page: the app goes to the background, as
        // Android does when nothing handles back.
        "app-background" -> { moveTaskToBack(true) }
        else -> {
          val request = message.data?.takeIf { it.startsWith("{") }?.let { runCatching { JSONObject(it) }.getOrNull() }
          if (request?.optString("kind") == "google") { channel = reply; google.handle(request) }
          if (request?.optString("kind") == "update") { channel = reply; updater.handle(request) }
          if (request?.optString("kind") == "book-file") { channel = reply; bookFiles.handle(request) }
          if (request?.optString("kind") == "translate") { channel = reply; translator.handle(request) }
          if (request?.optString("kind") == "picture") { channel = reply; pictures.handle(request) }
        }
      }
    }
  }
}
