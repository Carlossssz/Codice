fn main() {
    // Google sign-in on Windows (google_desktop.rs): the "Desktop app" OAuth
    // client, from google-desktop.env (outside git) or the environment.
    println!("cargo:rerun-if-changed=google-desktop.env");
    println!("cargo:rerun-if-env-changed=CODICE_GOOGLE_CLIENT_ID");
    println!("cargo:rerun-if-env-changed=CODICE_GOOGLE_CLIENT_SECRET");
    if let Ok(text) = std::fs::read_to_string("google-desktop.env") {
        for line in text.lines().map(str::trim).filter(|line| !line.starts_with('#')) {
            if let Some((key, value)) = line.split_once('=') {
                let key = key.trim();
                if matches!(key, "CODICE_GOOGLE_CLIENT_ID" | "CODICE_GOOGLE_CLIENT_SECRET") {
                    println!("cargo:rustc-env={key}={}", value.trim());
                }
            }
        }
    }
    tauri_build::build()
}
