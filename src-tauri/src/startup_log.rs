//! Why the library did not open at startup (16/12/2026). On Android, stderr
//! goes nowhere, so `eprintln!` left no trace of the failure Carlos saw on
//! the first start after an install ("state not managed for field library").
//! Each failure now goes to logcat (tag "Codice", `adb logcat -s Codice`) and
//! to `startup-errors.log` in the app's folder, kept to its last 64 KiB.

use std::{fs, io::Write, path::Path};

const FILE: &str = "startup-errors.log";
const KEEP: usize = 64 * 1024;

#[cfg(target_os = "android")]
fn logcat(text: &str) {
    use std::ffi::CString;
    extern "C" {
        fn __android_log_write(priority: i32, tag: *const std::ffi::c_char, text: *const std::ffi::c_char) -> i32;
    }
    const ERROR: i32 = 6;
    let (Ok(tag), Ok(text)) = (CString::new("Codice"), CString::new(text.replace('\0', " "))) else { return };
    // SAFETY: both are valid NUL-terminated strings that outlive the call.
    unsafe {
        __android_log_write(ERROR, tag.as_ptr(), text.as_ptr());
    }
}

#[cfg(not(target_os = "android"))]
fn logcat(_: &str) {}

/// Records one failure: stderr, logcat and the file under `root`.
pub(crate) fn note(root: &Path, text: &str) {
    eprintln!("Codice: {text}");
    logcat(text);
    let path = root.join(FILE);
    let seconds = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0);
    let mut body = fs::read(&path).unwrap_or_default();
    body.extend_from_slice(format!("{seconds} {text}\n").as_bytes());
    if body.len() > KEEP {
        body.drain(..body.len() - KEEP);
    }
    let _ = fs::create_dir_all(root);
    if let Ok(mut file) = fs::File::create(&path) {
        let _ = file.write_all(&body);
    }
}

#[cfg(test)]
mod tests {
    #[test]
    fn keeps_the_last_failures() {
        let root = tempfile::tempdir().unwrap();
        super::note(root.path(), "primeira");
        super::note(root.path(), "segunda");
        let text = std::fs::read_to_string(root.path().join(super::FILE)).unwrap();
        assert!(text.contains(" primeira\n") && text.ends_with(" segunda\n"));
    }
}
