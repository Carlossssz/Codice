package br.com.leitorepub.app

import android.accounts.Account
import android.accounts.AccountManager
import android.app.Activity
import android.net.ConnectivityManager
import android.net.NetworkCapabilities
import androidx.activity.result.IntentSenderRequest
import androidx.activity.result.contract.ActivityResultContracts
import androidx.appcompat.app.AppCompatActivity
import com.google.android.gms.auth.api.identity.AuthorizationRequest
import com.google.android.gms.auth.api.identity.AuthorizationResult
import com.google.android.gms.auth.api.identity.Identity
import com.google.android.gms.auth.api.identity.RevokeAccessRequest
import com.google.android.gms.common.api.ApiException
import com.google.android.gms.common.api.Scope
import org.json.JSONObject

/**
 * Google sign-in for the books kept in Google Drive. The account is chosen in
 * Android's own account picker; Google Play services then grants access to
 * the files the app creates in Drive (scope drive.file) and to its hidden
 * folder, where the reading data goes (drive.appdata), and hands out
 * short-lived access tokens. Nothing here is stored: the app keeps the
 * account's address and asks for a token when it needs one.
 *
 * Messages come from the web page as JSON:
 * {"kind":"google","action":"connect"|"token"|"disconnect","request":n,"account":"..."}
 * and each gets one reply with the same request number.
 */
class GoogleAccount(private val activity: AppCompatActivity, private val reply: (String) -> Unit) {
  private val scopes = listOf(
    Scope("https://www.googleapis.com/auth/drive.file"),
    Scope("https://www.googleapis.com/auth/drive.appdata"),
  )
  private var pending: Int? = null
  private var pendingAccount: String? = null

  private val chooser = activity.registerForActivityResult(ActivityResultContracts.StartActivityForResult()) { result ->
    val request = pending ?: return@registerForActivityResult
    val name = result.data?.getStringExtra(AccountManager.KEY_ACCOUNT_NAME)
    if (result.resultCode != Activity.RESULT_OK || name.isNullOrEmpty()) fail(request, "cancelled", "Nenhuma conta escolhida.")
    else authorize(request, name)
  }

  private val consent = activity.registerForActivityResult(ActivityResultContracts.StartIntentSenderForResult()) { result ->
    val request = pending ?: return@registerForActivityResult
    val account = pendingAccount ?: return@registerForActivityResult
    if (result.resultCode != Activity.RESULT_OK) {
      fail(request, "cancelled", "O acesso ao Google Drive não foi permitido.")
      return@registerForActivityResult
    }
    try {
      val granted = Identity.getAuthorizationClient(activity).getAuthorizationResultFromIntent(result.data)
      deliver(request, account, granted)
    } catch (error: ApiException) {
      fail(request, "error", describe(error))
    }
  }

  fun handle(message: JSONObject) {
    val request = message.optInt("request", -1)
    if (request < 0) return
    val account = message.optString("account").takeIf { it.contains('@') }
    // A new request replaces one still waiting for the user.
    pending?.let { fail(it, "cancelled", "Pedido substituído.") }
    pending = request
    pendingAccount = account
    when (message.optString("action")) {
      "connect" -> chooser.launch(AccountManager.newChooseAccountIntent(
        account?.let { Account(it, "com.google") }, null, arrayOf("com.google"), null, null, null, null))
      "token" -> if (account == null) fail(request, "error", "Nenhuma conta conectada.") else authorize(request, account)
      "disconnect" -> if (account == null) succeed(request, null, null) else revoke(request, account)
      else -> fail(request, "error", "Pedido desconhecido.")
    }
  }

  private fun authorize(request: Int, account: String) {
    pendingAccount = account
    val authorization = AuthorizationRequest.builder()
      .setRequestedScopes(scopes)
      .setAccount(Account(account, "com.google"))
      .build()
    Identity.getAuthorizationClient(activity).authorize(authorization)
      .addOnSuccessListener { result ->
        if (pending != request) return@addOnSuccessListener
        val intent = result.pendingIntent
        if (result.hasResolution() && intent != null) {
          // On a network with no real internet (Wi-Fi without connection),
          // Play services can't hand out the token quietly and asks for its
          // own screen, which only fails. Opening it took the page away and
          // back, and each return started another sync: an endless loop.
          if (!online()) fail(request, "error", OFFLINE)
          else consent.launch(IntentSenderRequest.Builder(intent.intentSender).build())
        } else deliver(request, account, result)
      }
      .addOnFailureListener { error -> if (pending == request) fail(request, "error", if (online()) describe(error) else OFFLINE) }
  }

  /** Whether Android confirmed that the network reaches the internet. */
  private fun online(): Boolean {
    val manager = activity.getSystemService(ConnectivityManager::class.java) ?: return true
    val capabilities = manager.getNetworkCapabilities(manager.activeNetwork ?: return false) ?: return false
    return capabilities.hasCapability(NetworkCapabilities.NET_CAPABILITY_VALIDATED)
  }

  private fun revoke(request: Int, account: String) {
    val revoke = RevokeAccessRequest.builder()
      .setAccount(Account(account, "com.google"))
      .setScopes(scopes)
      .build()
    Identity.getAuthorizationClient(activity).revokeAccess(revoke)
      // The app forgets the account either way; a failed revocation only
      // leaves the permission listed in the Google account.
      .addOnCompleteListener { if (pending == request) succeed(request, null, null) }
  }

  private fun deliver(request: Int, account: String, result: AuthorizationResult) {
    val token = result.accessToken
    if (token.isNullOrEmpty()) fail(request, "error", "O Google não enviou acesso ao Drive.")
    else succeed(request, account, token)
  }

  private fun describe(error: Exception): String {
    val code = (error as? ApiException)?.statusCode
    return when (code) {
      // DEVELOPER_ERROR: the app's OAuth client is missing or does not match this build.
      10 -> "O Códice ainda não está registrado no Google Cloud para este aparelho (erro 10)."
      7 -> OFFLINE
      else -> error.localizedMessage ?: "Falha ao entrar com o Google."
    }
  }

  private fun succeed(request: Int, account: String?, token: String?) {
    if (pending == request) { pending = null; pendingAccount = null }
    reply(JSONObject().put("kind", "google").put("request", request).put("ok", true)
      .put("account", account ?: JSONObject.NULL).put("token", token ?: JSONObject.NULL).toString())
  }

  private fun fail(request: Int, reason: String, message: String) {
    if (pending == request) { pending = null; pendingAccount = null }
    reply(JSONObject().put("kind", "google").put("request", request).put("ok", false)
      .put("reason", reason).put("message", message).toString())
  }

  private companion object {
    const val OFFLINE = "Sem conexão com o Google."
  }
}
