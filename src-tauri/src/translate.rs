//! Translation of a selected passage, online, by Google Translate's public
//! endpoint (the one its web page uses). Without the network it fails at once,
//! and the page falls back to the translator on the phone (ML Kit, Android).
use serde::Serialize;
use std::time::Duration;

#[derive(Serialize)]
pub struct Translation {
    pub text: String,
    /// The passage's language, as Google detected it (ISO 639-1).
    pub source: String,
}

/// Google's reply: [[["translated", "original", …], …], null, "en", …].
pub(crate) fn parse(reply: &serde_json::Value) -> Option<Translation> {
    let parts = reply.get(0)?.as_array()?;
    let text: String = parts.iter().filter_map(|part| part.get(0)?.as_str()).collect();
    let source = reply.get(2).and_then(|s| s.as_str()).unwrap_or("").to_string();
    (!text.trim().is_empty()).then(|| Translation { text: text.trim().to_string(), source })
}

#[tauri::command]
pub async fn translate_text(text: String, target: String) -> Result<Translation, String> {
    if text.trim().is_empty() {
        return Err("Nada para traduzir.".into());
    }
    if !target.chars().all(|c| c.is_ascii_alphabetic() || c == '-') || target.len() > 8 {
        return Err("Idioma inválido.".into());
    }
    tauri::async_runtime::spawn_blocking(move || {
        let agent = ureq::AgentBuilder::new()
            .timeout_connect(Duration::from_secs(5))
            .timeout(Duration::from_secs(12))
            .build();
        let reply: serde_json::Value = agent
            .post("https://translate.googleapis.com/translate_a/single")
            .query("client", "gtx")
            .query("sl", "auto")
            .query("tl", &target)
            .query("dt", "t")
            .send_form(&[("q", &text)])
            .map_err(|error| match error {
                ureq::Error::Status(code, _) => format!("O tradutor respondeu com erro {code}."),
                ureq::Error::Transport(_) => "Sem conexão com o tradutor.".into(),
            })?
            .into_json()
            .map_err(|_| "Resposta inesperada do tradutor.".to_string())?;
        parse(&reply).ok_or_else(|| "Resposta inesperada do tradutor.".to_string())
    })
    .await
    .map_err(|error| error.to_string())?
}

#[cfg(test)]
mod tests {
    #[test]
    fn junta_os_pedacos_e_le_o_idioma() {
        let reply = serde_json::json!([[["Olá, ", "Hello, ", null], ["mundo.", "world.", null]], null, "en"]);
        let got = super::parse(&reply).unwrap();
        assert_eq!(got.text, "Olá, mundo.");
        assert_eq!(got.source, "en");
    }
}
