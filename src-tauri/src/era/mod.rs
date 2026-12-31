//! The reading engine. Códice lays out and paints EPUB pages with EraEPUB, the
//! engine ReadEra uses (The OpenReadEra Project, GPL-2.0, based on CoolReader).
//! It runs as a separate program; this module starts it, keeps one book open
//! and translates the reader's requests into the engine's protocol.
//!
//! Positions follow ReadEra's model: the start of a page is an XPointer such
//! as `/body/DocFragment[3]/body/p[12]/text().45`, which survives any change
//! of font, size or screen. The page number is derived from it for the
//! current layout, and the reading ratio is kept as a fallback.

mod fonts;
mod legacy;
mod pdf;
mod process;
mod protocol;

use crate::library::{Library, Result};
use process::Process;
use protocol::{Fields, Value};
use serde::{Deserialize, Serialize};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU32, Ordering};
use std::sync::Mutex;
use tauri::{ipc::Response, AppHandle, Manager, State};

const DOC_FORMAT_EPUB: u32 = 1;

// Configuration keys, from orebridge/include/openreadera.h.
const CRE_EMBEDDED_STYLES: u32 = 101;
const CRE_EMBEDDED_FONTS: u32 = 102;
const CRE_FONT_FACE_MAIN: u32 = 103;
const CRE_FONT_COLOR: u32 = 105;
const CRE_FONT_SIZE: u32 = 106;
const CRE_FONT_GAMMA: u32 = 107;
const CRE_FONT_ANTIALIASING: u32 = 108;
const CRE_INTERLINE: u32 = 110;
const CRE_BACKGROUND_COLOR: u32 = 111;
const CRE_PAGES_COLUMNS: u32 = 112;
const CRE_MARGIN_TOP: u32 = 113;
const CRE_MARGIN_BOTTOM: u32 = 114;
const CRE_MARGIN_LEFT: u32 = 115;
const CRE_MARGIN_RIGHT: u32 = 116;
const CRE_PAGE_WIDTH: u32 = 117;
const CRE_PAGE_HEIGHT: u32 = 118;
const CRE_TEXT_ALIGN: u32 = 119;
const CRE_HYPHENATION: u32 = 120;
const CRE_FLOATING_PUNCTUATION: u32 = 121;
const CRE_FIRSTPAGE_THUMB: u32 = 122;
const ERA_EMBEDDED_STYLES: u32 = 201;
const ERA_VERTICAL_MODE: u32 = 203;
const ERA_TEXT_INDENT: u32 = 204;
const ERA_PARAGRAPH_MARGIN: u32 = 205;
const ERA_INDENT_MARGIN_OVERRIDE: u32 = 206;

const LINK_TARGET_PAGE: u16 = 1;

/// Page geometry and typography, in device pixels. The reader computes it
/// from the page element and its preferences.
#[derive(Deserialize, Serialize, Clone, PartialEq, Debug)]
#[serde(rename_all = "camelCase")]
pub struct Layout {
    pub width: u32,
    pub height: u32,
    pub font_size: u32,
    /// Line height as a percentage of the font's natural line height.
    pub interline: u32,
    /// Reader family: "Georgia, serif", "serif", "sans-serif" or
    /// "font:<family>" for an imported font.
    pub family: String,
    pub ink: String,
    pub paper: String,
    /// "original", "left", "center", "right" or "justify".
    pub align: String,
    pub columns: u32,
    pub margin_x: u32,
    pub margin_y: u32,
    /// Break words at line ends (hyphenation) when the text is justified.
    #[serde(default = "yes")]
    pub hyphenation: bool,
    /// Pages one under the other, scrolled. A PDF page then takes the width
    /// of the screen and its own height (see `pdf::fit`).
    #[serde(default)]
    pub scroll: bool,
}

fn yes() -> bool {
    true
}

fn rgb(hex: &str) -> Result<u32> {
    hex.strip_prefix('#')
        .filter(|h| h.len() == 6)
        .and_then(|h| u32::from_str_radix(h, 16).ok())
        .ok_or_else(|| "Cor inválida.".into())
}

impl Layout {
    fn check(&self) -> Result<()> {
        let fits = |v: u32, max: u32| (1..=max).contains(&v);
        if !fits(self.width, 8192) || !fits(self.height, 8192) || !fits(self.font_size, 400)
            || !(50..=300).contains(&self.interline) || !(1..=2).contains(&self.columns)
            || self.margin_x * 2 >= self.width || self.margin_y * 2 >= self.height || self.family.len() > 512
        {
            return Err("Dimensões de página inválidas.".into());
        }
        rgb(&self.ink)?;
        rgb(&self.paper)?;
        Ok(())
    }

    /// The configuration ReadEra sends for reflowable books (ba.j.L and ba.d),
    /// adapted to Códice's choices. Choosing an alignment other than the
    /// book's drops the book's own CSS, as ReadEra does, but keeps its fonts.
    fn config(&self, face: &str) -> Vec<(u32, String)> {
        let original = self.align == "original";
        let justified = original || self.align == "justify";
        // With the book's own CSS, its rules override this default alignment.
        let align = match self.align.as_str() {
            "left" => 1,
            "center" => 2,
            "right" => 3,
            _ => 0,
        };
        let flag = |b: bool| if b { "1" } else { "0" }.to_string();
        vec![
            (CRE_PAGE_WIDTH, self.width.to_string()),
            (CRE_PAGE_HEIGHT, self.height.to_string()),
            (CRE_FIRSTPAGE_THUMB, "0".into()),
            (CRE_FONT_SIZE, self.font_size.to_string()),
            (CRE_INTERLINE, self.interline.to_string()),
            (CRE_FONT_FACE_MAIN, face.to_string()),
            (CRE_TEXT_ALIGN, align.to_string()),
            (CRE_HYPHENATION, flag(justified && self.hyphenation)),
            (CRE_FLOATING_PUNCTUATION, flag(justified)),
            // The book's styles come through ReadEra's filtered classes
            // (ERA_EMBEDDED_STYLES); CoolReader's full CSS pass made opening
            // a book 5 to 9 times slower (Duna: 7 s against 1.3 s) for nearly
            // the same pages.
            (CRE_EMBEDDED_STYLES, "0".into()),
            (CRE_EMBEDDED_FONTS, "1".into()),
            // Without the book's font families (4 and 2 have them), so the font
            // the reader chose is always the one on the page (pedido do Carlos).
            (ERA_EMBEDDED_STYLES, if original { "3" } else { "1" }.into()),
            (ERA_INDENT_MARGIN_OVERRIDE, "0".into()),
            (ERA_TEXT_INDENT, "1".into()),
            (ERA_PARAGRAPH_MARGIN, "0".into()),
            (ERA_VERTICAL_MODE, "0".into()),
            (CRE_FONT_ANTIALIASING, "2".into()),
            (CRE_FONT_GAMMA, "1.0".into()),
            (CRE_PAGES_COLUMNS, self.columns.to_string()),
            (CRE_FONT_COLOR, rgb(&self.ink).unwrap_or(0).to_string()),
            (CRE_BACKGROUND_COLOR, rgb(&self.paper).unwrap_or(0xffffff).to_string()),
            (CRE_MARGIN_LEFT, self.margin_x.to_string()),
            (CRE_MARGIN_RIGHT, self.margin_x.to_string()),
            (CRE_MARGIN_TOP, self.margin_y.to_string()),
            (CRE_MARGIN_BOTTOM, self.margin_y.to_string()),
        ]
    }
}

fn pairs(entries: Vec<(u32, String)>) -> Vec<Value> {
    entries.into_iter().flat_map(|(key, value)| [Value::Int(key), Value::text(&value)]).collect()
}

struct Session {
    process: Process,
    book: String,
    layout: Layout,
    /// Screens in this layout: EPUB pages, or PDF pages (two per screen in two columns).
    pages: u32,
    /// Set for a PDF, read by EraPDF.
    pdf: Option<pdf::Pdf>,
    /// Font epoch the engine was started with; imported fonts need a restart.
    fonts: u32,
}

pub struct Era {
    program: PathBuf,
    pdf_program: PathBuf,
    scratch: PathBuf,
    data: PathBuf,
    fonts: Mutex<Option<fonts::FontSet>>,
    session: Mutex<Option<Session>>,
    /// Bumped when fonts are imported or removed.
    font_epoch: AtomicU32,
    /// A font file arriving in chunks: (transfer id, bytes so far).
    incoming: Mutex<Option<(String, Vec<u8>)>>,
}

/// Android installs the engine beside the app's own native library, in a
/// folder it is allowed to execute from. Find that folder from the address
/// of a function in this library.
#[cfg(target_os = "android")]
fn native_library_dir() -> Option<PathBuf> {
    let mut info: libc::Dl_info = unsafe { std::mem::zeroed() };
    let address = native_library_dir as *const libc::c_void;
    if unsafe { libc::dladdr(address, &mut info) } == 0 || info.dli_fname.is_null() {
        return None;
    }
    let path = unsafe { std::ffi::CStr::from_ptr(info.dli_fname) };
    Path::new(path.to_str().ok()?).parent().map(Path::to_path_buf)
}

fn locate_program(variable: &str, program: &str) -> PathBuf {
    if let Some(path) = std::env::var_os(variable) {
        return PathBuf::from(path);
    }
    #[cfg(target_os = "android")]
    if let Some(dir) = native_library_dir() {
        return dir.join(format!("lib{program}.so"));
    }
    let name = if cfg!(windows) { format!("{program}.exe") } else { program.to_string() };
    // Development builds on Windows use the engines from engine/windows
    // (engine/build-windows.ps1); the installer puts them beside the app.
    #[cfg(all(windows, debug_assertions))]
    {
        let dev = Path::new(env!("CARGO_MANIFEST_DIR")).join(format!("../engine/windows/{program}-x86_64-pc-windows-msvc.exe"));
        let beside = std::env::current_exe().ok().and_then(|exe| exe.parent().map(|dir| dir.join(&name)));
        if dev.is_file() && !beside.as_deref().is_some_and(Path::is_file) {
            return dev;
        }
    }
    std::env::current_exe()
        .ok()
        .and_then(|exe| exe.parent().map(|dir| dir.join(&name)))
        .unwrap_or_else(|| PathBuf::from(&name))
}

impl Era {
    pub fn new(app: &AppHandle) -> std::result::Result<Self, String> {
        let path = app.path();
        let scratch = path.app_cache_dir().map_err(|e| e.to_string())?.join("era");
        let data = path.app_local_data_dir().map_err(|e| e.to_string())?;
        // Remove FIFOs left by a previous run that was killed.
        let _ = std::fs::remove_dir_all(&scratch);
        let mut era = Era::with_paths(locate_program("CODICE_ERAEPUB", "eraepub"), scratch, data);
        era.pdf_program = locate_program("CODICE_ERAPDF", "erapdf");
        Ok(era)
    }

    fn with_paths(program: PathBuf, scratch: PathBuf, data: PathBuf) -> Self {
        Era { program, pdf_program: PathBuf::from("erapdf"), scratch, data, fonts: Mutex::new(None), session: Mutex::new(None),
            font_epoch: AtomicU32::new(0), incoming: Mutex::new(None) }
    }

    fn face(&self, family: &str) -> Result<(String, Vec<Value>)> {
        let mut fonts = self.fonts.lock().map_err(|_| "Fontes indisponíveis.")?;
        if fonts.is_none() {
            *fonts = Some(fonts::prepare(&self.data)?);
        }
        let set = fonts.as_ref().unwrap();
        // A removed imported font falls back to Georgia (Gelasio).
        let face = set.face(family).or_else(|| set.face("Georgia, serif")).unwrap_or("Gelasio").to_string();
        let files = set.files.iter().enumerate()
            .flat_map(|(i, path)| [Value::Int(i as u32), Value::text(&path.to_string_lossy())])
            .collect();
        Ok((face, files))
    }

    fn start(&self, book: &str, path: &Path, layout: &Layout) -> Result<Session> {
        if path.extension().is_some_and(|e| e == "pdf") {
            let mut process = Process::spawn(&self.pdf_program, &self.scratch)?;
            let mut pdf = pdf::open(&mut process, path)?;
            let layout = pdf::fit(&mut process, &mut pdf, layout)?;
            let pages = pdf::spreads(&pdf, &layout);
            let fonts = self.font_epoch.load(Ordering::SeqCst);
            return Ok(Session { process, book: book.to_string(), layout, pages, pdf: Some(pdf), fonts });
        }
        let (face, fonts) = self.face(&layout.family)?;
        let mut process = Process::spawn(&self.program, &self.scratch)?;
        process.call(protocol::CMD_REQ_SET_FONT_CONFIG, &fonts)?;
        process.call(protocol::CMD_REQ_SET_CONFIG, &pairs(layout.config(&face)))?;
        let opened = process.call(protocol::CMD_REQ_OPEN, &[
            Value::text(""),
            Value::Int(DOC_FORMAT_EPUB),
            Value::text(&path.to_string_lossy()),
            Value::Int(0),
        ]).map_err(|e| format!("O motor não conseguiu abrir o livro. {e}"))?;
        let pages = Fields::new(opened).int()?;
        if pages == 0 {
            return Err("O livro não tem páginas para exibir.".into());
        }
        let fonts = self.font_epoch.load(Ordering::SeqCst);
        Ok(Session { process, book: book.to_string(), layout: layout.clone(), pages, pdf: None, fonts })
    }

    /// Opens a book, or applies a new layout to the open one. Returns the
    /// number of pages in that layout and the height of its pages, which a
    /// scrolled PDF sets itself.
    fn open(&self, library: &Library, book: &str, layout: &Layout) -> Result<Opened> {
        layout.check()?;
        let mut guard = self.session.lock().map_err(|_| "Motor indisponível.")?;
        let epoch = self.font_epoch.load(Ordering::SeqCst);
        // A PDF has no typography: a new layout only places its pages anew.
        if let Some(session) = guard.as_mut().filter(|s| s.book == book && s.pdf.is_some()) {
            let pdf = session.pdf.as_mut().unwrap();
            session.layout = pdf::fit(&mut session.process, pdf, layout)?;
            session.pages = pdf::spreads(pdf, &session.layout);
            return Ok(Opened { pages: session.pages, height: session.layout.height });
        }
        // The engine takes a new main font face only when it loads the book, so
        // a change of family opens the book again instead of reconfiguring it.
        if let Some(session) = guard.as_mut().filter(|s| s.book == book && s.fonts == epoch && s.layout.family == layout.family) {
            // Scrolling or turning, the pages stay the same.
            if (Layout { scroll: layout.scroll, ..session.layout.clone() }) == *layout {
                session.layout = layout.clone();
                return Ok(Opened { pages: session.pages, height: layout.height });
            }
            let (face, _) = self.face(&layout.family)?;
            match session.process.call(protocol::CMD_REQ_SET_CONFIG, &pairs(layout.config(&face))) {
                Ok(reply) => {
                    session.pages = Fields::new(reply).int()?;
                    session.layout = layout.clone();
                    return Ok(Opened { pages: session.pages, height: layout.height });
                }
                Err(_) => *guard = None,
            }
        }
        *guard = None;
        let session = self.start(book, &library.book_file(book)?, layout)?;
        let opened = Opened { pages: session.pages, height: session.layout.height };
        *guard = Some(session);
        // "Mais recentes" puts the last opened book first; failing to record
        // that must not keep the book from opening.
        let _ = library.record_open(book);
        Ok(opened)
    }

    /// Runs one request on the open book. If the engine process died, it is
    /// started again with the same book and layout and the request repeated,
    /// as ReadEra does after an OreRestartException.
    fn call<T>(&self, library: &Library, book: &str, run: impl Fn(&mut Session) -> Result<T>) -> Result<T> {
        let mut guard = self.session.lock().map_err(|_| "Motor indisponível.")?;
        let session = guard.as_mut().filter(|s| s.book == book).ok_or("O livro não está aberto no motor.")?;
        match run(session) {
            Ok(value) => Ok(value),
            Err(error) if error.starts_with("O motor de leitura foi interrompido") => {
                let layout = session.layout.clone();
                *guard = None;
                let mut fresh = self.start(book, &library.book_file(book)?, &layout)?;
                let value = run(&mut fresh);
                *guard = Some(fresh);
                value
            }
            Err(error) => Err(error),
        }
    }
}

fn page_arg(session: &Session, page: u32) -> Result<Value> {
    page_arg_of(session.pages, page)
}

fn page_arg_of(pages: u32, page: u32) -> Result<Value> {
    if page >= pages {
        return Err(format!("Página {} fora do livro ({} páginas).", page + 1, pages));
    }
    Ok(Value::Int(page))
}

#[derive(Serialize)]
pub struct Chapter {
    title: String,
    level: u32,
    page: u32,
    xpath: String,
}

#[derive(Serialize)]
pub struct Opened {
    pages: u32,
    height: u32,
}

async fn blocking<T: Send + 'static>(app: AppHandle, run: impl FnOnce(&Era, &Library) -> Result<T> + Send + 'static) -> Result<T> {
    tauri::async_runtime::spawn_blocking(move || run(&app.state::<Era>(), &app.state::<Library>()))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn era_open(app: AppHandle, book_id: String, layout: Layout) -> Result<Opened> {
    blocking(app, move |era, library| era.open(library, &book_id, &layout)).await
}

impl Era {
    /// Built-in family names, so an imported font cannot shadow one.
    fn builtin_faces(&self) -> Result<Vec<String>> {
        let mut fonts = self.fonts.lock().map_err(|_| "Fontes indisponíveis.")?;
        if fonts.is_none() {
            *fonts = Some(fonts::prepare(&self.data)?);
        }
        Ok(fonts.as_ref().unwrap().builtin.clone())
    }

    /// Makes the next opening register the current font files.
    fn fonts_changed(&self) {
        if let Ok(mut fonts) = self.fonts.lock() {
            *fonts = None;
        }
        self.font_epoch.fetch_add(1, Ordering::SeqCst);
    }

    /// Receives one chunk of a font file (the Android IPC bridge cannot take
    /// a whole file at once). The last chunk installs the font and returns
    /// its family.
    fn receive_font(&self, transfer: &str, name: &str, offset: usize, total: usize, bytes: &[u8]) -> Result<Option<String>> {
        if total == 0 || total > fonts::MAX_FONT {
            return Err("A fonte passa do limite de 40 MiB.".into());
        }
        let mut incoming = self.incoming.lock().map_err(|_| "Importação indisponível.")?;
        if offset == 0 {
            *incoming = Some((transfer.to_string(), Vec::with_capacity(total)));
        }
        let buffer = match incoming.as_mut() {
            Some((id, buffer)) if id == transfer && buffer.len() == offset && offset + bytes.len() <= total => buffer,
            _ => {
                *incoming = None;
                return Err("A transferência da fonte foi interrompida.".into());
            }
        };
        buffer.extend_from_slice(bytes);
        if buffer.len() < total {
            return Ok(None);
        }
        let (_, font) = incoming.take().unwrap();
        drop(incoming);
        let family = fonts::install(&self.data, &font, name, &self.builtin_faces()?)?;
        self.fonts_changed();
        Ok(Some(family))
    }
}

#[tauri::command]
pub fn font_list(era: State<Era>) -> Vec<fonts::UserFont> {
    fonts::user_fonts(&era.data)
}

#[tauri::command]
pub async fn font_import(app: AppHandle, transfer: String, name: String, offset: usize, total: usize, bytes: Vec<u8>) -> Result<Option<String>> {
    blocking(app, move |era, _| era.receive_font(&transfer, &name, offset, total, &bytes)).await
}

#[tauri::command]
pub async fn font_delete(app: AppHandle, family: String) -> Result<()> {
    blocking(app, move |era, _| {
        fonts::remove(&era.data, &family)?;
        era.fonts_changed();
        Ok(())
    }).await
}

/// Closes a book and ends the engine process, unless another book has been
/// opened since (a reader closing can race the next one opening).
#[tauri::command]
pub fn era_close(era: State<Era>, book_id: String) -> Result<()> {
    let mut session = era.session.lock().map_err(|_| "Motor indisponível.")?;
    if session.as_ref().is_some_and(|s| s.book == book_id) {
        *session = None;
    }
    Ok(())
}

/// Paints one page. The reply is the raw RGBA bitmap of the layout's size.
#[tauri::command]
pub async fn era_render(app: AppHandle, book_id: String, page: u32) -> Result<Response> {
    blocking(app, move |era, library| era.call(library, &book_id, |s| {
        let (width, height) = (s.layout.width, s.layout.height);
        if let Some(doc) = s.pdf.as_mut() {
            page_arg_of(s.pages, page)?;
            return Ok(Response::new(pdf::render(&mut s.process, doc, &s.layout, page)?));
        }
        let page = page_arg(s, page)?;
        let reply = s.process.call(protocol::CMD_REQ_PAGE_RENDER, &[page, Value::Int(width), Value::Int(height)])?;
        let pixels = Fields::new(reply).bytes()?;
        if pixels.len() != (width * height * 4) as usize {
            return Err("O motor devolveu uma página de tamanho inesperado.".into());
        }
        Ok(Response::new(pixels))
    })).await
}

#[tauri::command]
pub async fn era_outline(app: AppHandle, book_id: String) -> Result<Vec<Chapter>> {
    blocking(app, move |era, library| era.call(library, &book_id, |s| {
        if let Some(doc) = s.pdf.as_ref() {
            return pdf::outline(&mut s.process, doc, &s.layout);
        }
        let mut fields = Fields::new(s.process.call(protocol::CMD_REQ_OUTLINE, &[])?);
        let _ = fields.int()?;
        let mut chapters = Vec::new();
        while !fields.is_empty() {
            let (_, page) = fields.words()?;
            let level = fields.int()?;
            let title = fields.text()?;
            let xpath = fields.text()?;
            chapters.push(Chapter { title, level, page: page as u32, xpath });
        }
        // Outline pages are 16-bit in the protocol. Resolve the XPointer for
        // books longer than that.
        if s.pages > u16::MAX as u32 {
            for chapter in &mut chapters {
                if let Ok(reply) = s.process.call(protocol::CMD_REQ_CRE_PAGE_BY_XPATH, &[Value::text(&chapter.xpath)]) {
                    chapter.page = Fields::new(reply).int()?;
                }
            }
        }
        Ok(chapters)
    })).await
}

/// XPointer of the first character on a page.
#[tauri::command]
pub async fn era_page_xpath(app: AppHandle, book_id: String, page: u32) -> Result<String> {
    blocking(app, move |era, library| era.call(library, &book_id, |s| {
        let page_value = page_arg(s, page)?;
        if s.pdf.is_some() {
            return Ok(pdf::page_xpath(&s.layout, page));
        }
        Fields::new(s.process.call(protocol::CMD_REQ_CRE_PAGE_XPATH, &[page_value])?).text()
    })).await
}

/// Page that shows each XPointer in the current layout, or -1 when the
/// XPointer no longer resolves.
#[tauri::command]
pub async fn era_pages_of(app: AppHandle, book_id: String, xpaths: Vec<String>) -> Result<Vec<i64>> {
    blocking(app, move |era, library| era.call(library, &book_id, |s| {
        if let Some(doc) = s.pdf.as_ref() {
            return Ok(pdf::pages_of(doc, &s.layout, &xpaths));
        }
        xpaths.iter().map(|xpath| {
            if xpath.is_empty() || xpath.len() > 8192 {
                return Ok(-1);
            }
            match s.process.call(protocol::CMD_REQ_CRE_PAGE_BY_XPATH, &[Value::text(xpath)]) {
                Ok(reply) => Ok(Fields::new(reply).int()? as i64),
                Err(error) if error.starts_with("O motor recusou") => Ok(-1),
                Err(error) => Err(error),
            }
        }).collect()
    })).await
}

/// Characters on a page with their boxes, as fractions of the page size.
#[derive(Serialize)]
pub struct PageText {
    boxes: Vec<f32>,
    text: Vec<String>,
}

#[tauri::command]
pub async fn era_page_text(app: AppHandle, book_id: String, page: u32) -> Result<PageText> {
    blocking(app, move |era, library| era.call(library, &book_id, |s| {
        let page_value = page_arg(s, page)?;
        if let Some(doc) = s.pdf.as_mut() {
            return pdf::page_text(&mut s.process, doc, &s.layout, page);
        }
        let mut fields = Fields::new(s.process.call(protocol::CMD_REQ_PAGE_TEXT, &[page_value])?);
        let mut out = PageText { boxes: Vec::new(), text: Vec::new() };
        while !fields.is_empty() {
            for _ in 0..4 {
                out.boxes.push(fields.float()?);
            }
            out.text.push(fields.text()?);
        }
        Ok(out)
    })).await
}

/// XPointer at the start (or end) of the character with this index in the
/// page's text, as returned by era_page_text.
#[tauri::command]
pub async fn era_xpath_at(app: AppHandle, book_id: String, page: u32, index: u32, end: bool) -> Result<String> {
    blocking(app, move |era, library| era.call(library, &book_id, |s| {
        page_arg(s, page)?;
        if let Some(doc) = s.pdf.as_mut() {
            return pdf::xpath_at(&mut s.process, doc, &s.layout, page, index, end);
        }
        let key = format!("{page}:{index}:{}", end as u8);
        Fields::new(s.process.call(protocol::CMD_REQ_XPATH_BY_RECT_ID, &[Value::text(&key)])?).text()
    })).await
}

/// Boxes covering the part of a range shown on a page, as fractions of the page.
#[tauri::command]
///
/// Unlike the other commands, `page` counts columns: in a two-column layout
/// the left column of spread n is 2n and the right one 2n + 1.
pub async fn era_range_boxes(app: AppHandle, book_id: String, page: u32, start: String, end: String) -> Result<Vec<f32>> {
    blocking(app, move |era, library| era.call(library, &book_id, |s| {
        if page >= s.pages * s.layout.columns {
            return Err("Coluna fora do livro.".into());
        }
        if start.contains(';') || end.contains(';') {
            return Err("Trecho inválido.".into());
        }
        if let Some(doc) = s.pdf.as_mut() {
            return pdf::range_boxes(&mut s.process, doc, &s.layout, page, &start, &end);
        }
        let key = format!("{page};{start};{end}");
        let reply = match s.process.call(protocol::CMD_REQ_RANGE_HITBOX, &[Value::text(&key)]) {
            Ok(reply) => reply,
            Err(error) if error.starts_with("O motor recusou") => return Ok(Vec::new()),
            Err(error) => return Err(error),
        };
        let mut fields = Fields::new(reply);
        let mut boxes = Vec::new();
        while !fields.is_empty() {
            for _ in 0..4 {
                boxes.push(fields.float()?);
            }
            let _ = fields.text()?;
        }
        Ok(boxes)
    })).await
}

#[derive(Serialize)]
pub struct Link {
    page: u32,
    left: f32,
    top: f32,
    right: f32,
    bottom: f32,
}

/// Links inside the book that lead to another page.
#[tauri::command]
pub async fn era_links(app: AppHandle, book_id: String, page: u32) -> Result<Vec<Link>> {
    blocking(app, move |era, library| era.call(library, &book_id, |s| {
        let page_value = page_arg(s, page)?;
        if let Some(doc) = s.pdf.as_mut() {
            return pdf::links(&mut s.process, doc, &s.layout, page);
        }
        let mut fields = Fields::new(s.process.call(protocol::CMD_REQ_LINKS, &[page_value])?);
        let mut links = Vec::new();
        while !fields.is_empty() {
            let (kind, target) = fields.words()?;
            if kind != LINK_TARGET_PAGE {
                // Web addresses and unresolved targets carry their href first.
                let _ = fields.text()?;
                for _ in 0..4 {
                    fields.float()?;
                }
                continue;
            }
            let (left, top, right, bottom) = (fields.float()?, fields.float()?, fields.float()?, fields.float()?);
            // Two reserved values follow the box of a page link.
            fields.float()?;
            fields.float()?;
            links.push(Link { page: target as u32, left, top, right, bottom });
        }
        Ok(links)
    })).await
}

#[derive(Serialize)]
pub struct SearchHit {
    page: u32,
    start: String,
    end: String,
    excerpt: String,
}

/// Finds text in pages `from..=to`. Each hit carries the XPointers of its
/// first and last character.
#[tauri::command]
pub async fn era_search(app: AppHandle, book_id: String, query: String, from: u32, to: u32) -> Result<Vec<SearchHit>> {
    blocking(app, move |era, library| era.call(library, &book_id, |s| {
        let query = query.trim();
        if query.is_empty() || query.chars().count() > 300 || from > to {
            return Ok(Vec::new());
        }
        let to = to.min(s.pages - 1);
        if let Some(doc) = s.pdf.as_ref() {
            return pdf::search(&mut s.process, doc, &s.layout, query, from, to);
        }
        let key = format!("{from}-{to}:{query}");
        let mut fields = Fields::new(s.process.call(protocol::CMD_REQ_SEARCH_PREVIEWS, &[Value::text(&key)])?);
        let mut hits = Vec::new();
        while !fields.is_empty() {
            let page = fields.int()?;
            let xpaths = fields.text()?;
            let excerpt = fields.text()?;
            let mut parts = xpaths.split(';');
            let start = parts.next().unwrap_or_default().to_string();
            let end = parts.last().map(str::to_string).unwrap_or_else(|| start.clone());
            hits.push(SearchHit { page, start, end, excerpt });
        }
        Ok(hits)
    })).await
}

/// Boxes of every match of `query` on a page, as fractions of the page.
#[tauri::command]
pub async fn era_search_boxes(app: AppHandle, book_id: String, page: u32, query: String) -> Result<Vec<f32>> {
    blocking(app, move |era, library| era.call(library, &book_id, |s| {
        page_arg(s, page)?;
        let query = query.trim();
        if query.is_empty() || query.chars().count() > 300 {
            return Ok(Vec::new());
        }
        if let Some(doc) = s.pdf.as_mut() {
            return pdf::search_boxes(&mut s.process, doc, &s.layout, page, query);
        }
        let key = format!("{page}:{query}");
        let mut fields = Fields::new(s.process.call(protocol::CMD_REQ_SEARCH_HITBOXES, &[Value::text(&key)])?);
        let mut boxes = Vec::new();
        while !fields.is_empty() {
            for _ in 0..4 {
                boxes.push(fields.float()?);
            }
            let _ = fields.text()?;
        }
        Ok(boxes)
    })).await
}

/// A PDF being imported (still in the staging folder) or in the library.
fn pdf_source(library: &Library, id: &str) -> Result<PathBuf> {
    crate::drive::valid_id(id)?;
    let staged = library.stage_dir().join(id);
    if staged.is_file() {
        return Ok(staged);
    }
    library.book_file(id)
}

#[derive(Serialize)]
pub struct PdfDetails {
    title: String,
    author: String,
}

/// Title and author written in a PDF.
#[tauri::command]
pub async fn pdf_details(app: AppHandle, id: String) -> Result<PdfDetails> {
    blocking(app, move |_, library| {
        let bytes = std::fs::read(pdf_source(library, &id)?).map_err(|e| e.to_string())?;
        let (title, author) = pdf::info(&bytes);
        Ok(PdfDetails { title, author })
    }).await
}

/// The first page of a PDF, for its cover: width and height (32-bit little
/// endian) followed by RGBA pixels. Runs its own engine process, so it does
/// not disturb the book open in the reader.
#[tauri::command]
pub async fn pdf_cover(app: AppHandle, id: String) -> Result<Response> {
    blocking(app, move |era, library| {
        let path = pdf_source(library, &id)?;
        let mut process = Process::spawn(&era.pdf_program, &era.scratch)?;
        let mut doc = pdf::open(&mut process, &path)?;
        let (width, height, pixels) = pdf::cover(&mut process, &mut doc, 480.0, 680.0)?;
        let mut out = Vec::with_capacity(8 + pixels.len());
        out.extend_from_slice(&width.to_le_bytes());
        out.extend_from_slice(&height.to_le_bytes());
        out.extend_from_slice(&pixels);
        Ok(Response::new(out))
    }).await
}

/// Reading ratio (0 to 1) of a position saved by the previous reader, which
/// stored EPUB CFIs. Used once to move old positions and notes to XPointers.
#[tauri::command]
pub async fn era_legacy_ratio(app: AppHandle, book_id: String, cfi: String) -> Result<f64> {
    blocking(app, move |_, library| legacy::ratio(&library.book_file(&book_id)?, &cfi)).await
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Runs against a real engine build: set CODICE_ERAEPUB to its path and
    /// CODICE_TEST_EPUB to a book. Skipped otherwise.
    #[test]
    fn opens_paginates_and_resolves_positions() {
        let (Some(program), Some(book)) = (std::env::var_os("CODICE_ERAEPUB"), std::env::var_os("CODICE_TEST_EPUB")) else { return };
        let root = tempfile::tempdir().unwrap();
        let era = Era::with_paths(program.into(), root.path().join("scratch"), root.path().join("data"));
        let mut layout = Layout {
            width: 720, height: 1280, font_size: 38, interline: 130, family: "Georgia, serif".into(),
            ink: "#342e26".into(), paper: "#f6f0e5".into(), align: "original".into(), columns: 1, margin_x: 0, margin_y: 0, hyphenation: true, scroll: false,
        };
        let mut session = era.start("b", Path::new(&book), &layout).unwrap();
        assert!(session.pages > 3);
        let pixels = Fields::new(session.process.call(protocol::CMD_REQ_PAGE_RENDER, &[Value::Int(2), Value::Int(720), Value::Int(1280)]).unwrap()).bytes().unwrap();
        assert_eq!(pixels.len(), 720 * 1280 * 4);
        let xpath = Fields::new(session.process.call(protocol::CMD_REQ_CRE_PAGE_XPATH, &[Value::Int(3)]).unwrap()).text().unwrap();
        assert!(xpath.starts_with("/body/DocFragment"));
        let page = Fields::new(session.process.call(protocol::CMD_REQ_CRE_PAGE_BY_XPATH, &[Value::text(&xpath)]).unwrap()).int().unwrap();
        assert_eq!(page, 3);
        // A smaller font needs fewer pages and moves the same text forward.
        layout.font_size = 24;
        let (face, _) = era.face(&layout.family).unwrap();
        let pages = Fields::new(session.process.call(protocol::CMD_REQ_SET_CONFIG, &pairs(layout.config(&face))).unwrap()).int().unwrap();
        assert!(pages < session.pages);
        let moved = Fields::new(session.process.call(protocol::CMD_REQ_CRE_PAGE_BY_XPATH, &[Value::text(&xpath)]).unwrap()).int().unwrap();
        assert!(moved <= 3);
    }
}
