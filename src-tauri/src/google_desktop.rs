//! Google sign-in for the Windows app. Android uses its account picker and
//! the Play Services (GoogleAccount.kt); on Windows the app opens Google's
//! sign-in page in the browser and receives the answer on a local address
//! (OAuth for installed apps: loopback redirect with PKCE).
//!
//! It needs an OAuth client of type "Desktop app" in the same Google Cloud
//! project as the Android client, with the same scopes. Its id and secret go
//! in src-tauri/google-desktop.env (outside git; see build.rs):
//!   CODICE_GOOGLE_CLIENT_ID=....apps.googleusercontent.com
//!   CODICE_GOOGLE_CLIENT_SECRET=...
//! Google treats a desktop client's secret as public; it is not a password.
//!
//! The refresh token is kept in the app's folder, encrypted for the Windows
//! user (DPAPI), so the account stays connected across restarts like on
//! Android. Access tokens live only in memory.

use crate::library::Result;
use base64::Engine;
use serde::Serialize;
use serde_json::Value;
use std::io::{BufRead, BufReader, Write};
use std::net::TcpListener;
use std::path::PathBuf;
use std::sync::atomic::{AtomicU32, Ordering};
use std::time::{Duration, Instant};
use tauri::{AppHandle, Manager};
use tauri_plugin_opener::OpenerExt;

const CLIENT_ID: Option<&str> = option_env!("CODICE_GOOGLE_CLIENT_ID");
const CLIENT_SECRET: Option<&str> = option_env!("CODICE_GOOGLE_CLIENT_SECRET");
const SCOPES: &str = "openid email https://www.googleapis.com/auth/drive.file https://www.googleapis.com/auth/drive.appdata";
const AUTH: &str = "https://accounts.google.com/o/oauth2/v2/auth";
const TOKEN: &str = "https://oauth2.googleapis.com/token";
const REVOKE: &str = "https://oauth2.googleapis.com/revoke";
/// How long the browser page may take before the app gives up.
const SIGN_IN_TIMEOUT: Duration = Duration::from_secs(300);

/// A newer sign-in cancels one still waiting for the browser.
static ATTEMPT: AtomicU32 = AtomicU32::new(0);

fn client() -> Option<(&'static str, &'static str)> {
    Some((CLIENT_ID.filter(|id| !id.is_empty())?, CLIENT_SECRET.unwrap_or("")))
}

#[derive(Serialize)]
pub struct SignedIn {
    account: String,
    token: String,
}

/// Whether this build can sign in to Google on Windows.
#[tauri::command]
pub fn google_desktop_available() -> bool {
    cfg!(windows) && client().is_some()
}

fn random_text(bytes: usize) -> Result<String> {
    let mut buffer = vec![0u8; bytes];
    #[cfg(windows)]
    {
        use windows_sys::Win32::Security::Cryptography::{BCryptGenRandom, BCRYPT_USE_SYSTEM_PREFERRED_RNG};
        let status = unsafe { BCryptGenRandom(std::ptr::null_mut(), buffer.as_mut_ptr(), buffer.len() as u32, BCRYPT_USE_SYSTEM_PREFERRED_RNG) };
        if status != 0 {
            return Err("Falha ao preparar o login.".into());
        }
    }
    Ok(base64::engine::general_purpose::URL_SAFE_NO_PAD.encode(buffer))
}

fn sha256_url(text: &str) -> String {
    use sha2::Digest;
    base64::engine::general_purpose::URL_SAFE_NO_PAD.encode(sha2::Sha256::digest(text.as_bytes()))
}

fn agent() -> ureq::Agent {
    ureq::AgentBuilder::new().timeout_connect(Duration::from_secs(15)).timeout_read(Duration::from_secs(30)).build()
}

fn http_error(error: ureq::Error) -> String {
    match error {
        ureq::Error::Status(400, _) | ureq::Error::Status(401, _) => "O Google recusou o acesso. Entre na conta de novo.".into(),
        ureq::Error::Status(code, _) => format!("O Google respondeu com erro {code}."),
        ureq::Error::Transport(_) => "Sem conexão com o Google.".into(),
    }
}

/// The e-mail in the id token Google returns with the first tokens.
fn email_of(id_token: &str) -> Option<String> {
    let payload = id_token.split('.').nth(1)?;
    let bytes = base64::engine::general_purpose::URL_SAFE_NO_PAD.decode(payload.trim_end_matches('=')).ok()?;
    let claims: Value = serde_json::from_slice(&bytes).ok()?;
    claims.get("email")?.as_str().map(str::to_string)
}

fn saved_path(app: &AppHandle) -> Result<PathBuf> {
    Ok(app.path().app_local_data_dir().map_err(|e| e.to_string())?.join("google-desktop.json"))
}

#[cfg(windows)]
fn protect(data: &[u8], encrypt: bool) -> Result<Vec<u8>> {
    use windows_sys::Win32::Foundation::LocalFree;
    use windows_sys::Win32::Security::Cryptography::{CryptProtectData, CryptUnprotectData, CRYPT_INTEGER_BLOB};
    let input = CRYPT_INTEGER_BLOB { cbData: data.len() as u32, pbData: data.as_ptr() as *mut u8 };
    let mut output = CRYPT_INTEGER_BLOB { cbData: 0, pbData: std::ptr::null_mut() };
    let ok = unsafe {
        if encrypt {
            CryptProtectData(&input, std::ptr::null(), std::ptr::null(), std::ptr::null(), std::ptr::null(), 0, &mut output)
        } else {
            CryptUnprotectData(&input, std::ptr::null_mut(), std::ptr::null(), std::ptr::null(), std::ptr::null(), 0, &mut output)
        }
    };
    if ok == 0 {
        return Err("Falha ao ler o acesso guardado ao Google.".into());
    }
    let bytes = unsafe { std::slice::from_raw_parts(output.pbData, output.cbData as usize) }.to_vec();
    unsafe { LocalFree(output.pbData as _) };
    Ok(bytes)
}

#[cfg(not(windows))]
fn protect(_: &[u8], _: bool) -> Result<Vec<u8>> {
    Err("Só no Windows.".into())
}

fn save(app: &AppHandle, account: &str, refresh: &str) -> Result<()> {
    let sealed = base64::engine::general_purpose::STANDARD.encode(protect(refresh.as_bytes(), true)?);
    let text = serde_json::json!({ "account": account, "refresh": sealed }).to_string();
    let path = saved_path(app)?;
    if let Some(dir) = path.parent() {
        std::fs::create_dir_all(dir).map_err(|e| e.to_string())?;
    }
    std::fs::write(path, text).map_err(|e| format!("Falha ao guardar o acesso ao Google: {e}"))
}

/// The refresh token kept for this account, if any.
fn saved(app: &AppHandle, account: &str) -> Option<String> {
    let text = std::fs::read_to_string(saved_path(app).ok()?).ok()?;
    let value: Value = serde_json::from_str(&text).ok()?;
    if value.get("account")?.as_str()? != account {
        return None;
    }
    let sealed = base64::engine::general_purpose::STANDARD.decode(value.get("refresh")?.as_str()?).ok()?;
    String::from_utf8(protect(&sealed, false).ok()?).ok()
}

/// Waits for the browser to come back to http://127.0.0.1:<port>/?code=…
fn receive_code(listener: TcpListener, state: &str, attempt: u32) -> Result<String> {
    listener.set_nonblocking(true).map_err(|e| e.to_string())?;
    let deadline = Instant::now() + SIGN_IN_TIMEOUT;
    loop {
        if ATTEMPT.load(Ordering::SeqCst) != attempt {
            return Err("cancelled".into());
        }
        if Instant::now() > deadline {
            return Err("cancelled".into());
        }
        let (mut stream, _) = match listener.accept() {
            Ok(connection) => connection,
            Err(e) if e.kind() == std::io::ErrorKind::WouldBlock => {
                std::thread::sleep(Duration::from_millis(100));
                continue;
            }
            Err(e) => return Err(e.to_string()),
        };
        let _ = stream.set_nonblocking(false);
        let _ = stream.set_read_timeout(Some(Duration::from_secs(5)));
        let mut line = String::new();
        if BufReader::new(&stream).read_line(&mut line).is_err() {
            continue;
        }
        // GET /?state=…&code=… HTTP/1.1
        let Some(target) = line.split_whitespace().nth(1) else { continue };
        let Ok(url) = url::Url::parse(&format!("http://127.0.0.1{target}")) else { continue };
        let query: std::collections::HashMap<_, _> = url.query_pairs().into_owned().collect();
        if !query.contains_key("code") && !query.contains_key("error") {
            // The browser asking for a favicon, or anything else.
            let _ = stream.write_all(b"HTTP/1.1 404 Not Found\r\nContent-Length: 0\r\nConnection: close\r\n\r\n");
            continue;
        }
        let ok = query.get("state").map(String::as_str) == Some(state) && query.contains_key("code");
        let message = if ok { "Pronto! Pode fechar esta aba e voltar ao Códice." } else { "O login não foi concluído. Volte ao Códice e tente de novo." };
        let page = format!("<!doctype html><meta charset=utf-8><title>Códice</title><body style=\"font:18px system-ui;background:#181918;color:#f1eee8;display:grid;place-items:center;height:90vh\"><p>{message}</p>");
        let _ = write!(stream, "HTTP/1.1 200 OK\r\nContent-Type: text/html; charset=utf-8\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{page}", page.len());
        let _ = stream.flush();
        return match (ok, query.get("code")) {
            (true, Some(code)) => Ok(code.clone()),
            _ => Err("cancelled".into()),
        };
    }
}

/// Opens Google's sign-in in the browser; `current` suggests the account.
#[tauri::command]
pub async fn google_desktop_connect(app: AppHandle, current: Option<String>) -> Result<SignedIn> {
    let (id, secret) = client().ok_or("O login do Google não está configurado nesta versão do Windows.")?;
    let attempt = ATTEMPT.fetch_add(1, Ordering::SeqCst) + 1;
    tauri::async_runtime::spawn_blocking(move || {
        let listener = TcpListener::bind("127.0.0.1:0").map_err(|e| format!("Falha ao preparar o login: {e}"))?;
        let redirect = format!("http://127.0.0.1:{}", listener.local_addr().map_err(|e| e.to_string())?.port());
        let verifier = random_text(48)?;
        let state = random_text(16)?;
        let mut params = vec![
            ("client_id", id.to_string()), ("redirect_uri", redirect.clone()), ("response_type", "code".into()),
            ("scope", SCOPES.into()), ("code_challenge", sha256_url(&verifier)), ("code_challenge_method", "S256".into()),
            ("state", state.clone()), ("access_type", "offline".into()), ("prompt", "select_account consent".into()),
        ];
        if let Some(hint) = current.filter(|hint| !hint.is_empty()) {
            params.push(("login_hint", hint));
        }
        let url = url::Url::parse_with_params(AUTH, &params).map_err(|e| e.to_string())?;
        app.opener().open_url(url.as_str(), None::<&str>).map_err(|e| format!("Falha ao abrir o navegador: {e}"))?;
        let code = receive_code(listener, &state, attempt)?;
        let reply: Value = agent().post(TOKEN).send_form(&[
            ("code", code.as_str()), ("client_id", id), ("client_secret", secret), ("redirect_uri", redirect.as_str()),
            ("grant_type", "authorization_code"), ("code_verifier", verifier.as_str()),
        ]).map_err(http_error)?.into_json().map_err(|e| e.to_string())?;
        let token = reply.get("access_token").and_then(Value::as_str).ok_or("O Google não enviou acesso ao Drive.")?.to_string();
        let scopes = reply.get("scope").and_then(Value::as_str).unwrap_or_default();
        if !scopes.contains("drive.file") || !scopes.contains("drive.appdata") {
            return Err("Permita o acesso ao Google Drive para usar a sincronização.".into());
        }
        let account = reply.get("id_token").and_then(Value::as_str).and_then(email_of).ok_or("O Google não informou a conta.")?;
        if let Some(refresh) = reply.get("refresh_token").and_then(Value::as_str) {
            save(&app, &account, refresh)?;
        }
        Ok(SignedIn { account, token })
    }).await.map_err(|e| e.to_string())?
}

/// A fresh access token for the connected account, without the browser.
#[tauri::command]
pub async fn google_desktop_token(app: AppHandle, account: String) -> Result<String> {
    let (id, secret) = client().ok_or("O login do Google não está configurado nesta versão do Windows.")?;
    tauri::async_runtime::spawn_blocking(move || {
        let refresh = saved(&app, &account).ok_or("Entre na conta Google de novo.")?;
        let reply: Value = agent().post(TOKEN).send_form(&[
            ("client_id", id), ("client_secret", secret), ("refresh_token", refresh.as_str()), ("grant_type", "refresh_token"),
        ]).map_err(http_error)?.into_json().map_err(|e| e.to_string())?;
        reply.get("access_token").and_then(Value::as_str).map(str::to_string).ok_or_else(|| "O Google não enviou acesso ao Drive.".into())
    }).await.map_err(|e| e.to_string())?
}

/// Forgets the account here and revokes the app's access to it.
#[tauri::command]
pub async fn google_desktop_disconnect(app: AppHandle, account: String) -> Result<()> {
    ATTEMPT.fetch_add(1, Ordering::SeqCst);
    tauri::async_runtime::spawn_blocking(move || {
        if let Some(refresh) = saved(&app, &account) {
            let _ = agent().post(REVOKE).send_form(&[("token", refresh.as_str())]);
        }
        let _ = std::fs::remove_file(saved_path(&app)?);
        Ok(())
    }).await.map_err(|e| e.to_string())?
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_the_account_from_the_id_token() {
        let payload = base64::engine::general_purpose::URL_SAFE_NO_PAD.encode(br#"{"email":"leitor@example.com"}"#);
        assert_eq!(email_of(&format!("x.{payload}.y")).as_deref(), Some("leitor@example.com"));
        assert_eq!(email_of("nada"), None);
    }

    #[cfg(windows)]
    #[test]
    fn seals_tokens_for_the_user() {
        let sealed = protect(b"segredo", true).unwrap();
        assert_ne!(sealed, b"segredo");
        assert_eq!(protect(&sealed, false).unwrap(), b"segredo");
    }
}
