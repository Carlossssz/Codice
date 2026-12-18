//! Font files for the engine. The engine draws with FreeType from font files,
//! not with the WebView's fonts, so each reader family maps to real files.

use std::path::{Path, PathBuf};

/// Gelasio (SIL Open Font License 1.1) has Georgia's metrics. These are its
/// static instances, written to the app's data folder on first use.
const GELASIO: [(&str, &[u8]); 4] = [
    ("Gelasio-Regular.ttf", include_bytes!("../../fonts/Gelasio-Regular.ttf")),
    ("Gelasio-Bold.ttf", include_bytes!("../../fonts/Gelasio-Bold.ttf")),
    ("Gelasio-Italic.ttf", include_bytes!("../../fonts/Gelasio-Italic.ttf")),
    ("Gelasio-BoldItalic.ttf", include_bytes!("../../fonts/Gelasio-BoldItalic.ttf")),
];

pub struct FontSet {
    /// Every file registered with the engine, in registration order.
    pub files: Vec<PathBuf>,
    /// Face name for each reader family, as stored in its font files.
    pub faces: Vec<(String, String)>,
    /// Family names of the fonts that come with the app or the device.
    pub builtin: Vec<String>,
}

impl FontSet {
    pub fn face(&self, family: &str) -> Option<&str> {
        self.faces.iter().find(|(name, _)| name == family).map(|(_, face)| face.as_str())
    }
}

/// Reader family for an imported font: the prefix keeps it apart from the
/// built-in families.
pub const USER_PREFIX: &str = "font:";
/// Largest font file accepted; CJK fonts are the biggest common ones.
pub const MAX_FONT: usize = 40 << 20;

fn user_dir(data: &Path) -> PathBuf {
    data.join("fonts").join("user")
}

/// An imported family and its files (regular, bold, italic…).
#[derive(serde::Serialize, Debug, PartialEq)]
pub struct UserFont {
    pub family: String,
    pub files: usize,
}

/// Imported font files with their family names, sorted by file name. Files
/// that no longer read as fonts are skipped.
fn user_files(data: &Path) -> Vec<(PathBuf, String)> {
    let mut found: Vec<_> = std::fs::read_dir(user_dir(data)).into_iter().flatten().flatten()
        .map(|entry| entry.path())
        .filter(|path| path.extension().is_some_and(|ext| ext == "ttf" || ext == "otf"))
        .filter_map(|path| {
            let bytes = std::fs::read(&path).ok()?;
            check(&bytes).ok().map(|family| (path, family))
        })
        .collect();
    found.sort();
    found
}

pub fn user_fonts(data: &Path) -> Vec<UserFont> {
    let mut fonts: Vec<UserFont> = Vec::new();
    for (_, family) in user_files(data) {
        match fonts.iter_mut().find(|font| font.family == family) {
            Some(font) => font.files += 1,
            None => fonts.push(UserFont { family, files: 1 }),
        }
    }
    fonts.sort_by_key(|font| font.family.to_lowercase());
    fonts
}

/// Checks that bytes are a single TrueType or OpenType font whose tables
/// all lie inside the file and include the ones a renderer needs, and
/// returns its family name. Collections (.ttc), WOFF and other files are
/// refused, so a broken file never reaches the engine.
pub fn check(font: &[u8]) -> Result<String, String> {
    const INVALID: &str = "O arquivo não é uma fonte TrueType ou OpenType válida.";
    if font.len() > MAX_FONT {
        return Err("A fonte passa do limite de 40 MiB.".into());
    }
    let u16_at = |at: usize| font.get(at..at + 2).map(|b| u16::from_be_bytes([b[0], b[1]]));
    let u32_at = |at: usize| font.get(at..at + 4).map(|b| u32::from_be_bytes([b[0], b[1], b[2], b[3]]));
    let tag = font.get(0..4).ok_or(INVALID)?;
    if tag == b"ttcf" {
        return Err("Coleções de fontes (.ttc) não são aceitas. Use um arquivo .ttf ou .otf.".into());
    }
    if tag != [0, 1, 0, 0] && tag != b"OTTO" && tag != b"true" {
        return Err(INVALID.into());
    }
    let tables = u16_at(4).ok_or(INVALID)? as usize;
    if tables == 0 || tables > 256 {
        return Err(INVALID.into());
    }
    let mut names = Vec::with_capacity(tables);
    for i in 0..tables {
        let rec = 12 + 16 * i;
        let name = font.get(rec..rec + 4).ok_or(INVALID)?;
        let (offset, len) = (u32_at(rec + 8).ok_or(INVALID)? as usize, u32_at(rec + 12).ok_or(INVALID)? as usize);
        if offset.checked_add(len).is_none_or(|end| end > font.len()) {
            return Err(INVALID.into());
        }
        names.push(name);
    }
    let has = |name: &[u8]| names.contains(&name);
    let outlines = (has(b"glyf") && has(b"loca")) || has(b"CFF ") || has(b"CFF2");
    if !outlines || ![b"cmap", b"head", b"hhea", b"hmtx", b"maxp", b"name"].iter().all(|n| has(*n)) {
        return Err(INVALID.into());
    }
    let family = family_name(font).ok_or(INVALID)?;
    if family.chars().count() > 100 || family.chars().any(char::is_control) {
        return Err("O nome da fonte é inválido.".into());
    }
    Ok(family)
}

/// Installs a checked font file and returns its family. Importing the same
/// file twice keeps one copy.
pub fn install(data: &Path, bytes: &[u8], name: &str, builtin: &[String]) -> Result<String, String> {
    let family = check(bytes)?;
    if builtin.iter().any(|face| face.eq_ignore_ascii_case(&family)) {
        return Err(format!("A fonte {family} já vem com o aparelho."));
    }
    let dir = user_dir(data);
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    let digest = {
        use sha2::Digest;
        sha2::Sha256::digest(bytes).iter().take(8).map(|b| format!("{b:02x}")).collect::<String>()
    };
    let ext = if bytes.starts_with(b"OTTO") || name.to_lowercase().ends_with(".otf") { "otf" } else { "ttf" };
    let path = dir.join(format!("{digest}.{ext}"));
    if !path.exists() {
        let partial = dir.join(format!("{digest}.part"));
        std::fs::write(&partial, bytes).and_then(|_| std::fs::rename(&partial, &path))
            .map_err(|e| format!("Falha ao salvar a fonte: {e}"))?;
    }
    Ok(family)
}

/// Removes every file of an imported family.
pub fn remove(data: &Path, family: &str) -> Result<(), String> {
    let files: Vec<_> = user_files(data).into_iter().filter(|(_, name)| name == family).collect();
    if files.is_empty() {
        return Err("Fonte não encontrada.".into());
    }
    for (path, _) in files {
        std::fs::remove_file(&path).map_err(|e| format!("Falha ao excluir a fonte: {e}"))?;
    }
    Ok(())
}

/// Families offered by the appearance panel. Each lists file name candidates
/// by preference; the first one present on the device is used.
const SYSTEM: [(&str, &[&[&str]]); 2] = [
    ("serif", &[
        &["NotoSerif-Regular.ttf", "NotoSerif-Bold.ttf", "NotoSerif-Italic.ttf", "NotoSerif-BoldItalic.ttf"],
        &["DejaVuSerif.ttf", "DejaVuSerif-Bold.ttf", "DejaVuSerif-Italic.ttf", "DejaVuSerif-BoldItalic.ttf"],
        &["LiberationSerif-Regular.ttf", "LiberationSerif-Bold.ttf", "LiberationSerif-Italic.ttf", "LiberationSerif-BoldItalic.ttf"],
        // Windows
        &["times.ttf", "timesbd.ttf", "timesi.ttf", "timesbi.ttf"],
    ]),
    ("sans-serif", &[
        // Android 12+ ships Roboto as a variable font plus these static faces.
        &["RobotoStatic-Regular.ttf", "RobotoStatic-Bold.ttf", "RobotoStatic-Italic.ttf", "RobotoStatic-BoldItalic.ttf"],
        &["Roboto-Regular.ttf", "Roboto-Bold.ttf", "Roboto-Italic.ttf", "Roboto-BoldItalic.ttf"],
        &["DejaVuSans.ttf", "DejaVuSans-Bold.ttf", "DejaVuSans-Oblique.ttf", "DejaVuSans-BoldOblique.ttf"],
        &["LiberationSans-Regular.ttf", "LiberationSans-Bold.ttf", "LiberationSans-Italic.ttf", "LiberationSans-BoldItalic.ttf"],
        // Windows
        &["segoeui.ttf", "segoeuib.ttf", "segoeuii.ttf", "segoeuiz.ttf"],
        &["arial.ttf", "arialbd.ttf", "ariali.ttf", "arialbi.ttf"],
    ]),
];

/// Fallback faces for characters the chosen font lacks (symbols, Greek, etc.).
const FALLBACK: [&str; 4] = ["NotoSansSymbols-Regular-Subsetted.ttf", "NotoSansSymbols-Regular.ttf", "DejaVuSans.ttf", "seguisym.ttf"];

fn system_dirs() -> Vec<PathBuf> {
    let mut dirs = vec![PathBuf::from("/system/fonts"), PathBuf::from("/product/fonts")];
    if let Some(windows) = std::env::var_os("WINDIR") {
        dirs.push(PathBuf::from(windows).join("Fonts"));
    }
    for root in ["/usr/share/fonts/truetype", "/usr/share/fonts/TTF", "/usr/share/fonts"] {
        if let Ok(entries) = std::fs::read_dir(root) {
            dirs.push(PathBuf::from(root));
            dirs.extend(entries.flatten().map(|e| e.path()).filter(|p| p.is_dir()));
        }
    }
    dirs
}

fn locate(dirs: &[PathBuf], name: &str) -> Option<PathBuf> {
    dirs.iter().map(|dir| dir.join(name)).find(|path| path.is_file())
}

pub fn prepare(data: &Path) -> Result<FontSet, String> {
    let own = data.join("fonts");
    std::fs::create_dir_all(&own).map_err(|e| e.to_string())?;
    let mut files = Vec::new();
    let mut faces = Vec::new();
    for (name, bytes) in GELASIO {
        let path = own.join(name);
        if std::fs::metadata(&path).map(|m| m.len() != bytes.len() as u64).unwrap_or(true) {
            std::fs::write(&path, bytes).map_err(|e| format!("Falha ao instalar a fonte {name}: {e}"))?;
        }
        files.push(path);
    }
    faces.push(("Georgia, serif".to_string(), "Gelasio".to_string()));
    let dirs = system_dirs();
    for (family, choices) in SYSTEM {
        let found = choices.iter().find_map(|names| {
            let paths: Vec<_> = names.iter().filter_map(|name| locate(&dirs, name)).collect();
            (!paths.is_empty()).then_some(paths)
        });
        let Some(paths) = found else { continue };
        if let Some(face) = std::fs::read(&paths[0]).ok().and_then(|bytes| family_name(&bytes)) {
            faces.push((family.to_string(), face));
        }
        for path in paths {
            if !files.contains(&path) {
                files.push(path);
            }
        }
    }
    if let Some(path) = FALLBACK.iter().find_map(|name| locate(&dirs, name)) {
        if !files.contains(&path) {
            files.push(path);
        }
    }
    // "serif" falls back to Gelasio when the device has no serif files.
    if !faces.iter().any(|(family, _)| family == "serif") {
        faces.push(("serif".to_string(), "Gelasio".to_string()));
    }
    // Names of the faces the app registers itself; an imported font may not
    // take one of them, or the engine could not tell the two apart.
    let builtin = files.iter()
        .filter_map(|path| std::fs::read(path).ok().and_then(|bytes| family_name(&bytes)))
        .collect();
    for (path, family) in user_files(data) {
        if !faces.iter().any(|(name, _)| name.strip_prefix(USER_PREFIX) == Some(family.as_str())) {
            faces.push((format!("{USER_PREFIX}{family}"), family));
        }
        files.push(path);
    }
    Ok(FontSet { files, faces, builtin })
}

/// Reads the typographic family name (name ID 16, else 1) from a TrueType or
/// OpenType file. The engine selects faces by this name.
pub fn family_name(font: &[u8]) -> Option<String> {
    let u16_at = |at: usize| font.get(at..at + 2).map(|b| u16::from_be_bytes([b[0], b[1]]));
    let u32_at = |at: usize| font.get(at..at + 4).map(|b| u32::from_be_bytes([b[0], b[1], b[2], b[3]]));
    let tables = u16_at(4)? as usize;
    let table = (0..tables).map(|i| 12 + 16 * i).find(|&rec| font.get(rec..rec + 4) == Some(b"name"))?;
    let base = u32_at(table + 8)? as usize;
    let count = u16_at(base + 2)? as usize;
    let strings = base + u16_at(base + 4)? as usize;
    let mut best: Option<(u8, String)> = None;
    for i in 0..count {
        let rec = base + 6 + 12 * i;
        let (platform, encoding, id) = (u16_at(rec)?, u16_at(rec + 2)?, u16_at(rec + 6)?);
        let (len, offset) = (u16_at(rec + 8)? as usize, u16_at(rec + 10)? as usize);
        let rank = match id { 16 => 2, 1 => 1, _ => continue };
        let raw = font.get(strings + offset..strings + offset + len)?;
        let text = match (platform, encoding) {
            (0, _) | (3, 1) | (3, 10) => String::from_utf16_lossy(
                &raw.chunks_exact(2).map(|c| u16::from_be_bytes([c[0], c[1]])).collect::<Vec<_>>(),
            ),
            (1, 0) => raw.iter().map(|&b| b as char).collect(),
            _ => continue,
        };
        if !text.trim().is_empty() && best.as_ref().is_none_or(|(r, _)| rank > *r) {
            best = Some((rank, text.trim().to_string()));
        }
    }
    best.map(|(_, name)| name)
}

#[cfg(test)]
mod tests {
    #[test]
    fn reads_the_bundled_family_name() {
        assert_eq!(super::family_name(super::GELASIO[0].1).as_deref(), Some("Gelasio"));
    }

    #[test]
    fn refuses_files_that_are_not_whole_fonts() {
        let font = super::GELASIO[0].1;
        assert_eq!(super::check(font).as_deref(), Ok("Gelasio"));
        assert!(super::check(b"PK\x03\x04 not a font").is_err());
        assert!(super::check(&font[..font.len() / 2]).is_err());
        let mut collection = font.to_vec();
        collection[..4].copy_from_slice(b"ttcf");
        assert!(super::check(&collection).is_err());
    }

    #[test]
    fn imports_lists_and_removes_fonts() {
        let root = tempfile::tempdir().unwrap();
        let data = root.path();
        let [(_, regular), (_, bold), ..] = super::GELASIO;
        assert!(super::install(data, regular, "a.ttf", &["Gelasio".into()]).is_err());
        assert_eq!(super::install(data, regular, "a.ttf", &[]).unwrap(), "Gelasio");
        super::install(data, regular, "copia.ttf", &[]).unwrap();
        super::install(data, bold, "b.ttf", &[]).unwrap();
        assert_eq!(super::user_fonts(data), vec![super::UserFont { family: "Gelasio".into(), files: 2 }]);
        let set = super::prepare(data).unwrap();
        assert_eq!(set.face("font:Gelasio"), Some("Gelasio"));
        super::remove(data, "Gelasio").unwrap();
        assert!(super::user_fonts(data).is_empty());
        assert!(super::remove(data, "Gelasio").is_err());
    }
}
