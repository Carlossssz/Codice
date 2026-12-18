//! PDF books. They are read with EraPDF, ReadEra's PDF program (The OpenReadEra
//! Project, based on MuPDF, AGPL-3.0), which speaks the same protocol as
//! EraEPUB over the same two pipes.
//!
//! A PDF page has a fixed size, so the reader's typography does not apply.
//! Each page has its white margins cut off (EraPDF's smart crop, as ReadEra
//! does) and is fitted, centred, in the screen; in a two-column layout two
//! pages share the screen. The engine reports text boxes and links as
//! fractions of the whole page; they are moved here to fractions of the
//! painted bitmap, so the reader handles them as it does EPUB pages.
//!
//! Positions are XPointers too: `/page[N]` for the start of page N (from 0),
//! and EraPDF's `/page[N]/block[b]/line[l]/char[c]` inside the text.

use super::process::Process;
use super::protocol::{self, Fields, Value};
use super::{Chapter, Layout, Link, PageText, SearchHit};
use crate::library::Result;
use std::collections::{HashMap, VecDeque};
use std::path::{Path, PathBuf};

const DOC_FORMAT_PDF: u32 = 3;
const LINK_PAGE: u16 = 1;
const LINK_URI: u16 = 2;
const LINK_OUTER_PAGE: u16 = 3;
const LINK_LAUNCH: u16 = 4;
/// Outline entries: MuPDF's FZ_LINK_GOTO and FZ_LINK_URI.
const OUTLINE_GOTO: u16 = 1;
const OUTLINE_URI: u16 = 2;
/// Text layout version of EraPDF's XPointers (CURRENT_MAX_VERSION).
const TEXT_VERSION: u32 = 2;
/// Pages whose decoded content the engine keeps.
const KEEP_PAGES: usize = 8;

// Fonts for the 14 standard PDF fonts, which a PDF may use without embedding
// them (orebridge/include/openreadera.h, CONFIG_MUPDF_FONT_PDF_*). EraPDF's
// defaults name DroidSans, which recent Android versions no longer have.
const FONT_SANS: [u32; 4] = [124, 125, 126, 127];
const FONT_SERIF: [u32; 4] = [128, 129, 130, 131];
const FONT_MONO: [u32; 4] = [132, 133, 134, 135];

/// The first existing file of each style (regular, italic, bold, bold italic).
fn font_pairs(dirs: &[PathBuf], keys: [u32; 4], styles: [&[&str]; 4], out: &mut Vec<Value>) {
    for (key, names) in keys.into_iter().zip(styles) {
        if let Some(path) = names.iter().flat_map(|name| dirs.iter().map(move |dir| dir.join(name))).find(|path| path.is_file()) {
            out.push(Value::Int(key));
            out.push(Value::text(&path.to_string_lossy()));
        }
    }
}

fn font_config() -> Vec<Value> {
    // Android's fonts; on Windows, its own (Arial, Times New Roman, Courier New).
    let mut dirs = vec![PathBuf::from("/system/fonts")];
    if let Some(windows) = std::env::var_os("WINDIR") {
        dirs.push(PathBuf::from(windows).join("Fonts"));
    }
    let dir = dirs.as_slice();
    let mut out = Vec::new();
    font_pairs(dir, FONT_SANS, [
        &["Roboto-Regular.ttf", "DroidSans.ttf", "Roboto.ttf", "arial.ttf"],
        &["Roboto-Italic.ttf", "Roboto-Regular.ttf", "DroidSans.ttf", "Roboto.ttf", "ariali.ttf"],
        &["Roboto-Bold.ttf", "DroidSans-Bold.ttf", "Roboto-Regular.ttf", "Roboto.ttf", "arialbd.ttf"],
        &["Roboto-BoldItalic.ttf", "Roboto-Bold.ttf", "DroidSans-Bold.ttf", "Roboto.ttf", "arialbi.ttf"],
    ], &mut out);
    font_pairs(dir, FONT_SERIF, [
        &["NotoSerif-Regular.ttf", "DroidSerif-Regular.ttf", "times.ttf"],
        &["NotoSerif-Italic.ttf", "DroidSerif-Italic.ttf", "NotoSerif-Regular.ttf", "timesi.ttf"],
        &["NotoSerif-Bold.ttf", "DroidSerif-Bold.ttf", "NotoSerif-Regular.ttf", "timesbd.ttf"],
        &["NotoSerif-BoldItalic.ttf", "DroidSerif-BoldItalic.ttf", "NotoSerif-Bold.ttf", "timesbi.ttf"],
    ], &mut out);
    font_pairs(dir, FONT_MONO, [
        &["DroidSansMono.ttf", "CutiveMono.ttf", "cour.ttf"],
        &["DroidSansMono.ttf", "CutiveMono.ttf", "couri.ttf"],
        &["DroidSansMono.ttf", "CutiveMono.ttf", "courbd.ttf"],
        &["DroidSansMono.ttf", "CutiveMono.ttf", "courbi.ttf"],
    ], &mut out);
    out
}

/// Where a page lies in the bitmap, in pixels.
#[derive(Clone, Copy, Debug)]
struct Place {
    /// Crop box, as fractions of the page: left, top, right, bottom.
    crop: [f32; 4],
    /// Page size in points.
    size: (f32, f32),
    /// Pixels per point.
    scale: f32,
    /// Top left corner of the cropped page.
    x: f32,
    y: f32,
    /// The slot the page fills: left edge and width.
    slot: (u32, u32),
    /// Bitmap size.
    width: f32,
    height: f32,
}

impl Place {
    fn point(&self, fx: f32, fy: f32) -> (f32, f32) {
        (
            (self.x + (fx - self.crop[0]) * self.size.0 * self.scale) / self.width,
            (self.y + (fy - self.crop[1]) * self.size.1 * self.scale) / self.height,
        )
    }
    fn rect(&self, left: f32, top: f32, right: f32, bottom: f32) -> [f32; 4] {
        let (l, t) = self.point(left, top);
        let (r, b) = self.point(right, bottom);
        [l, t, r, b]
    }
}

pub struct Pdf {
    /// Pages in the file.
    pub count: u32,
    sizes: HashMap<u32, (f32, f32)>,
    crops: HashMap<u32, [f32; 4]>,
    /// Characters on each page, as EraPDF lists them.
    text_lengths: HashMap<u32, usize>,
    loaded: VecDeque<u32>,
}

/// Opens a PDF in a fresh EraPDF process. Returns its page count.
pub fn open(process: &mut Process, path: &Path) -> Result<Pdf> {
    let fonts = font_config();
    if !fonts.is_empty() {
        process.call(protocol::CMD_REQ_SET_FONT_CONFIG, &fonts)?;
    }
    let opened = process.call(protocol::CMD_REQ_OPEN, &[
        Value::text(""),
        Value::Int(DOC_FORMAT_PDF),
        Value::text(&path.to_string_lossy()),
        Value::Int(0),
        // The password, which EraPDF reads even when "optional".
        Value::text(""),
    ]).map_err(|e| format!("O motor não conseguiu abrir o PDF. {e}"))?;
    let count = Fields::new(opened).int()?;
    if count == 0 {
        return Err("O PDF não tem páginas para exibir.".into());
    }
    Ok(Pdf { count, sizes: HashMap::new(), crops: HashMap::new(), text_lengths: HashMap::new(), loaded: VecDeque::new() })
}

/// Screens (spreads) for a layout.
pub fn spreads(pdf: &Pdf, layout: &Layout) -> u32 {
    pdf.count.div_ceil(layout.columns.max(1))
}

/// The layout the PDF is shown in. Scrolled, the page height follows the
/// pages: the width of a column times the usual height-to-width ratio of the
/// first pages, without their white margins. Pages of that shape then fill
/// their bitmap, with no band of paper between one page and the next.
pub fn fit(process: &mut Process, pdf: &mut Pdf, layout: &Layout) -> Result<Layout> {
    let mut fitted = layout.clone();
    if !layout.scroll {
        return Ok(fitted);
    }
    let cols = columns(layout);
    let margin = if cols > 1 { layout.margin_x.min(layout.width / cols / 4) } else { 0 };
    let inner = (layout.width / cols).saturating_sub(2 * margin).max(1) as f32;
    let mut ratios = Vec::new();
    for page in 0..pdf.count.min(7) {
        let size = pdf.size(process, page)?;
        let crop = pdf.crop(process, page)?;
        let (w, h) = (size.0 * (crop[2] - crop[0]), size.1 * (crop[3] - crop[1]));
        if w > 0.0 && h > 0.0 {
            ratios.push(h / w);
        }
    }
    ratios.sort_by(|a, b| a.total_cmp(b));
    let ratio = ratios.get(ratios.len() / 2).copied().unwrap_or(1.414);
    fitted.height = ((inner * ratio).round() as u32).clamp(64, 8192);
    Ok(fitted)
}

fn columns(layout: &Layout) -> u32 {
    layout.columns.clamp(1, 2)
}

/// The file pages shown on a screen, with their column.
fn pages_of_spread(pdf: &Pdf, layout: &Layout, spread: u32) -> Vec<(u32, u32)> {
    let cols = columns(layout);
    (0..cols).map(|k| (k, spread * cols + k)).filter(|(_, page)| *page < pdf.count).collect()
}

impl Pdf {
    fn size(&mut self, process: &mut Process, page: u32) -> Result<(f32, f32)> {
        if let Some(size) = self.sizes.get(&page) {
            return Ok(*size);
        }
        let values = Fields::new(process.call(protocol::CMD_REQ_PAGE_INFO, &[Value::Int(page)])?).floats()?;
        let size = match values[..] {
            [w, h, ..] if w > 1.0 && h > 1.0 && w.is_finite() && h.is_finite() => (w, h),
            _ => (595.0, 842.0),
        };
        self.sizes.insert(page, size);
        Ok(size)
    }

    /// The page without its white margins. A blank or nearly blank page
    /// keeps its whole area.
    fn crop(&mut self, process: &mut Process, page: u32) -> Result<[f32; 4]> {
        if let Some(crop) = self.crops.get(&page) {
            return Ok(*crop);
        }
        let (w, h) = self.size(process, page)?;
        let found = process
            .call(protocol::CMD_REQ_SMART_CROP, &[
                Value::Int(page), Value::Float(w), Value::Float(h),
                Value::Float(0.0), Value::Float(0.0), Value::Float(1.0), Value::Float(1.0),
            ])
            .and_then(|reply| Fields::new(reply).floats());
        let crop = match found.as_deref() {
            Ok(&[l, t, r, b, ..]) if [l, t, r, b].iter().all(|v| v.is_finite())
                && r - l > 0.25 && b - t > 0.25 && l >= 0.0 && t >= 0.0 && r <= 1.0 && b <= 1.0 =>
            {
                // A little air around the text.
                let pad = 0.015;
                [(l - pad).max(0.0), (t - pad).max(0.0), (r + pad).min(1.0), (b + pad).min(1.0)]
            }
            Ok(_) => [0.0, 0.0, 1.0, 1.0],
            Err(error) if error.starts_with("O motor de leitura foi interrompido") => return Err(error.clone()),
            Err(_) => [0.0, 0.0, 1.0, 1.0],
        };
        self.crops.insert(page, crop);
        Ok(crop)
    }

    fn place(&mut self, process: &mut Process, layout: &Layout, column: u32, page: u32) -> Result<Place> {
        let (width, height) = (layout.width, layout.height);
        let cols = columns(layout);
        let slot_x = column * width / cols;
        let slot_w = (column + 1) * width / cols - slot_x;
        let margin = if cols > 1 { layout.margin_x.min(slot_w / 4) } else { 0 };
        let size = self.size(process, page)?;
        let crop = self.crop(process, page)?;
        let (cw, ch) = (size.0 * (crop[2] - crop[0]), size.1 * (crop[3] - crop[1]));
        let (aw, ah) = ((slot_w - 2 * margin) as f32, height as f32);
        let scale = (aw / cw).min(ah / ch);
        Ok(Place {
            crop, size, scale,
            x: slot_x as f32 + margin as f32 + (aw - cw * scale) / 2.0,
            y: (ah - ch * scale) / 2.0,
            slot: (slot_x, slot_w),
            width: width as f32,
            height: height as f32,
        })
    }

    /// Keeps the engine's decoded pages few: a PDF page can hold large images.
    fn touch(&mut self, process: &mut Process, page: u32) {
        self.loaded.retain(|p| *p != page);
        self.loaded.push_back(page);
        while self.loaded.len() > KEEP_PAGES {
            if let Some(old) = self.loaded.pop_front() {
                let _ = process.call(protocol::CMD_REQ_PAGE_FREE, &[Value::Int(old)]);
            }
        }
    }

    fn text(&mut self, process: &mut Process, page: u32) -> Result<Vec<([f32; 4], String)>> {
        let mut fields = Fields::new(process.call(protocol::CMD_REQ_PAGE_TEXT, &[Value::Int(page)])?);
        let mut out = Vec::new();
        while !fields.is_empty() {
            let rect = [fields.float()?, fields.float()?, fields.float()?, fields.float()?];
            out.push((rect, fields.text()?));
        }
        self.text_lengths.insert(page, out.len());
        Ok(out)
    }
}

/// Paints a screen: one page, or two side by side, on the paper color. The
/// page keeps its own colors mapped between the appearance's ink (black) and
/// paper (white), as a light page becomes a dark one in night appearances.
pub fn render(process: &mut Process, pdf: &mut Pdf, layout: &Layout, spread: u32) -> Result<Vec<u8>> {
    let (width, height) = (layout.width as usize, layout.height as usize);
    let ink = super::rgb(&layout.ink).unwrap_or(0);
    let paper = super::rgb(&layout.paper).unwrap_or(0xffffff);
    let channels = |c: u32| [(c >> 16) as u8, (c >> 8) as u8, c as u8];
    let (ink, paper) = (channels(ink), channels(paper));
    let mut tint = [[0u8; 256]; 3];
    for (ch, table) in tint.iter_mut().enumerate() {
        for (v, out) in table.iter_mut().enumerate() {
            let (i, p) = (ink[ch] as f32, paper[ch] as f32);
            *out = (i + (p - i) * v as f32 / 255.0).round() as u8;
        }
    }
    let mut screen = Vec::with_capacity(width * height * 4);
    for _ in 0..width * height {
        screen.extend_from_slice(&[paper[0], paper[1], paper[2], 255]);
    }
    for (column, page) in pages_of_spread(pdf, layout, spread) {
        let place = pdf.place(process, layout, column, page)?;
        let (slot_x, slot_w) = (place.slot.0 as usize, place.slot.1 as usize);
        let matrix: Vec<u8> = [
            place.scale, 0.0, 0.0, place.scale,
            place.x - slot_x as f32 - place.crop[0] * place.size.0 * place.scale,
            place.y - place.crop[1] * place.size.1 * place.scale,
        ].iter().flat_map(|v| v.to_le_bytes()).collect();
        let reply = process.call(protocol::CMD_REQ_PAGE_RENDER, &[
            Value::Int(page), Value::Int(slot_w as u32), Value::Int(height as u32), Value::Bytes(matrix), Value::Int(0),
        ])?;
        pdf.touch(process, page);
        let pixels = Fields::new(reply).bytes()?;
        if pixels.len() != slot_w * height * 4 {
            return Err("O motor devolveu uma página de tamanho inesperado.".into());
        }
        for row in 0..height {
            let from = &pixels[row * slot_w * 4..(row + 1) * slot_w * 4];
            let to = &mut screen[(row * width + slot_x) * 4..(row * width + slot_x + slot_w) * 4];
            for (dst, src) in to.chunks_exact_mut(4).zip(from.chunks_exact(4)) {
                dst[0] = tint[0][src[0] as usize];
                dst[1] = tint[1][src[1] as usize];
                dst[2] = tint[2][src[2] as usize];
                dst[3] = 255;
            }
        }
    }
    Ok(screen)
}

/// Characters on a screen with their boxes, as fractions of the bitmap. In
/// two columns, the left page's characters come first.
pub fn page_text(process: &mut Process, pdf: &mut Pdf, layout: &Layout, spread: u32) -> Result<PageText> {
    let mut out = PageText { boxes: Vec::new(), text: Vec::new() };
    for (column, page) in pages_of_spread(pdf, layout, spread) {
        let place = pdf.place(process, layout, column, page)?;
        for (rect, text) in pdf.text(process, page)? {
            out.boxes.extend(place.rect(rect[0], rect[1], rect[2], rect[3]));
            out.text.push(text);
        }
    }
    Ok(out)
}

/// XPointer at a character of `page_text`.
pub fn xpath_at(process: &mut Process, pdf: &mut Pdf, layout: &Layout, spread: u32, mut index: u32, end: bool) -> Result<String> {
    for (_, page) in pages_of_spread(pdf, layout, spread) {
        let length = match pdf.text_lengths.get(&page) {
            Some(length) => *length,
            None => pdf.text(process, page)?.len(),
        } as u32;
        if index < length {
            let key = format!("{page}:{index}:{}", end as u8);
            let xpath = Fields::new(process.call(protocol::CMD_REQ_XPATH_BY_RECT_ID, &[Value::text(&key)])?).text()?;
            return Ok(plain(&xpath).to_string());
        }
        index -= length;
    }
    Err("Caractere fora da página.".into())
}

/// EraPDF appends the character's position ("@0.1234:0.5678") to the
/// XPointers it gives out, but compares ranges without it.
fn plain(xpath: &str) -> &str {
    xpath.split('@').next().unwrap_or(xpath)
}

/// The file page an XPointer points into.
fn file_page(xpath: &str) -> Option<u32> {
    let rest = xpath.strip_prefix("/page[")?;
    rest[..rest.find(']')?].parse().ok()
}

pub fn page_xpath(layout: &Layout, spread: u32) -> String {
    format!("/page[{}]", spread * columns(layout))
}

/// Screen that shows each XPointer, or -1.
pub fn pages_of(pdf: &Pdf, layout: &Layout, xpaths: &[String]) -> Vec<i64> {
    xpaths.iter().map(|xpath| match file_page(xpath) {
        Some(page) if page < pdf.count => (page / columns(layout)) as i64,
        _ => -1,
    }).collect()
}

/// Boxes of a range on one page. `column` is the file page.
pub fn range_boxes(process: &mut Process, pdf: &mut Pdf, layout: &Layout, page: u32, start: &str, end: &str) -> Result<Vec<f32>> {
    if page >= pdf.count {
        return Err("Coluna fora do livro.".into());
    }
    let (Some(first), Some(last)) = (file_page(start), file_page(end)) else { return Ok(Vec::new()) };
    if page < first || page > last {
        return Ok(Vec::new());
    }
    let place = pdf.place(process, layout, page % columns(layout), page)?;
    let key = format!("{page};{};{};{TEXT_VERSION}", plain(start), plain(end));
    let reply = match process.call(protocol::CMD_REQ_RANGE_HITBOX, &[Value::text(&key)]) {
        Ok(reply) => reply,
        Err(error) if error.starts_with("O motor recusou") => return Ok(Vec::new()),
        Err(error) => return Err(error),
    };
    let mut fields = Fields::new(reply);
    let mut boxes = Vec::new();
    while !fields.is_empty() {
        let rect = [fields.float()?, fields.float()?, fields.float()?, fields.float()?];
        let _ = fields.text()?;
        boxes.extend(place.rect(rect[0], rect[1], rect[2], rect[3]));
    }
    Ok(boxes)
}

pub fn links(process: &mut Process, pdf: &mut Pdf, layout: &Layout, spread: u32) -> Result<Vec<Link>> {
    let mut links = Vec::new();
    for (column, page) in pages_of_spread(pdf, layout, spread) {
        let place = pdf.place(process, layout, column, page)?;
        let mut fields = Fields::new(process.call(protocol::CMD_REQ_LINKS, &[Value::Int(page)])?);
        while !fields.is_empty() {
            let (kind, target) = fields.words()?;
            match kind {
                LINK_URI | LINK_LAUNCH => {
                    let _ = fields.text()?;
                    for _ in 0..4 {
                        fields.float()?;
                    }
                }
                LINK_PAGE | LINK_OUTER_PAGE => {
                    let rect = [fields.float()?, fields.float()?, fields.float()?, fields.float()?];
                    fields.float()?;
                    fields.float()?;
                    if kind == LINK_OUTER_PAGE {
                        let _ = fields.text()?;
                        continue;
                    }
                    if (target as u32) < pdf.count {
                        let [left, top, right, bottom] = place.rect(rect[0], rect[1], rect[2], rect[3]);
                        links.push(Link { page: target as u32 / columns(layout), left, top, right, bottom });
                    }
                }
                _ => break,
            }
        }
    }
    Ok(links)
}

pub fn outline(process: &mut Process, pdf: &Pdf, layout: &Layout) -> Result<Vec<Chapter>> {
    let mut fields = Fields::new(process.call(protocol::CMD_REQ_OUTLINE, &[])?);
    let _ = fields.int()?;
    let mut chapters = Vec::new();
    while !fields.is_empty() {
        let (kind, page) = fields.words()?;
        let level = fields.int()?;
        let title = fields.text()?;
        match kind {
            OUTLINE_URI => {
                let _ = fields.text()?;
            }
            OUTLINE_GOTO => {
                fields.float()?;
                fields.float()?;
            }
            _ => {}
        }
        let page = page as u32;
        if kind == OUTLINE_GOTO && page < pdf.count {
            chapters.push(Chapter { title, level, page: page / columns(layout), xpath: format!("/page[{page}]") });
        }
    }
    Ok(chapters)
}

/// Finds text on screens `from..=to`.
pub fn search(process: &mut Process, pdf: &Pdf, layout: &Layout, query: &str, from: u32, to: u32) -> Result<Vec<SearchHit>> {
    let cols = columns(layout);
    let first = from * cols;
    let last = (to * cols + cols - 1).min(pdf.count - 1);
    if first > last {
        return Ok(Vec::new());
    }
    let key = format!("{first}-{last}:{query}");
    let mut fields = Fields::new(process.call(protocol::CMD_REQ_SEARCH_PREVIEWS, &[Value::text(&key)])?);
    let mut hits = Vec::new();
    while !fields.is_empty() {
        let page = fields.int()?;
        let xpaths = fields.text()?;
        let excerpt = fields.text()?;
        let mut parts = xpaths.split(';');
        let start = plain(parts.next().unwrap_or_default()).to_string();
        let end = parts.last().map(|end| plain(end).to_string()).unwrap_or_else(|| start.clone());
        hits.push(SearchHit { page: page / cols, start, end, excerpt });
    }
    Ok(hits)
}

pub fn search_boxes(process: &mut Process, pdf: &mut Pdf, layout: &Layout, spread: u32, query: &str) -> Result<Vec<f32>> {
    let mut boxes = Vec::new();
    for (column, page) in pages_of_spread(pdf, layout, spread) {
        let place = pdf.place(process, layout, column, page)?;
        let key = format!("{page}:{query}");
        let mut fields = Fields::new(process.call(protocol::CMD_REQ_SEARCH_HITBOXES, &[Value::text(&key)])?);
        while !fields.is_empty() {
            let rect = [fields.float()?, fields.float()?, fields.float()?, fields.float()?];
            let _ = fields.text()?;
            boxes.extend(place.rect(rect[0], rect[1], rect[2], rect[3]));
        }
    }
    Ok(boxes)
}

/// The first page, whole, at most `max_w` × `max_h` pixels, for the cover.
pub fn cover(process: &mut Process, pdf: &mut Pdf, max_w: f32, max_h: f32) -> Result<(u32, u32, Vec<u8>)> {
    let (w, h) = pdf.size(process, 0)?;
    let scale = (max_w / w).min(max_h / h);
    let (width, height) = (((w * scale).round() as u32).max(1), ((h * scale).round() as u32).max(1));
    let matrix: Vec<u8> = [scale, 0.0, 0.0, scale, 0.0, 0.0].iter().flat_map(|v| v.to_le_bytes()).collect();
    let reply = process.call(protocol::CMD_REQ_PAGE_RENDER, &[
        Value::Int(0), Value::Int(width), Value::Int(height), Value::Bytes(matrix), Value::Int(0),
    ])?;
    let mut pixels = Fields::new(reply).bytes()?;
    if pixels.len() != (width * height * 4) as usize {
        return Err("O motor devolveu uma capa de tamanho inesperado.".into());
    }
    for alpha in pixels.iter_mut().skip(3).step_by(4) {
        *alpha = 255;
    }
    Ok((width, height, pixels))
}

/// Title and author from the document information dictionary, when the file
/// keeps it uncompressed (most do). Empty when not found.
pub fn info(bytes: &[u8]) -> (String, String) {
    let empty = (String::new(), String::new());
    let Some(dict) = info_dict(bytes) else { return empty };
    (info_text(dict, b"/Title").unwrap_or_default(), info_text(dict, b"/Author").unwrap_or_default())
}

fn rfind(haystack: &[u8], needle: &[u8]) -> Option<usize> {
    haystack.windows(needle.len()).rposition(|w| w == needle)
}

fn find(haystack: &[u8], needle: &[u8]) -> Option<usize> {
    haystack.windows(needle.len()).position(|w| w == needle)
}

/// The body of the object the trailer's /Info points to.
fn info_dict(bytes: &[u8]) -> Option<&[u8]> {
    let at = rfind(bytes, b"/Info")? + 5;
    let rest = std::str::from_utf8(&bytes[at..(at + 32).min(bytes.len())]).ok()
        .or_else(|| std::str::from_utf8(&bytes[at..(at + 24).min(bytes.len())]).ok())?;
    let mut parts = rest.split_whitespace();
    let number: u32 = parts.next()?.parse().ok()?;
    let generation: u32 = parts.next()?.parse().ok()?;
    if parts.next()?.chars().next()? != 'R' {
        return None;
    }
    let head = format!("{number} {generation} obj");
    let mut start = None;
    let mut from = 0;
    while let Some(found) = find(&bytes[from..], head.as_bytes()) {
        let index = from + found;
        // "11 0 obj" must not match inside "111 0 obj".
        if index == 0 || !bytes[index - 1].is_ascii_digit() {
            start = Some(index + head.len());
        }
        from = index + head.len();
    }
    let start = start?;
    let end = find(&bytes[start..], b"endobj").map(|e| start + e).unwrap_or(bytes.len()).min(start + 64 * 1024);
    Some(&bytes[start..end])
}

/// A text string after a key: (literal) or <hex>, in PDFDocEncoding or UTF-16BE.
fn info_text(dict: &[u8], key: &[u8]) -> Option<String> {
    let mut at = find(dict, key)? + key.len();
    while dict.get(at)?.is_ascii_whitespace() {
        at += 1;
    }
    let raw: Vec<u8> = match dict[at] {
        b'(' => {
            let mut out = Vec::new();
            let mut depth = 0;
            let mut i = at + 1;
            while let Some(&c) = dict.get(i) {
                i += 1;
                match c {
                    b'\\' => {
                        let Some(&next) = dict.get(i) else { break };
                        i += 1;
                        match next {
                            b'n' => out.push(b'\n'),
                            b'r' => out.push(b'\r'),
                            b't' => out.push(b'\t'),
                            b'b' => out.push(8),
                            b'f' => out.push(12),
                            b'0'..=b'7' => {
                                let mut value = (next - b'0') as u32;
                                for _ in 0..2 {
                                    match dict.get(i) {
                                        Some(&d @ b'0'..=b'7') => {
                                            value = value * 8 + (d - b'0') as u32;
                                            i += 1;
                                        }
                                        _ => break,
                                    }
                                }
                                out.push(value as u8);
                            }
                            b'\r' | b'\n' => {}
                            other => out.push(other),
                        }
                    }
                    b'(' => {
                        depth += 1;
                        out.push(c);
                    }
                    b')' if depth == 0 => break,
                    b')' => {
                        depth -= 1;
                        out.push(c);
                    }
                    _ => out.push(c),
                }
            }
            out
        }
        b'<' => {
            let end = find(&dict[at..], b">")? + at;
            let digits: Vec<u8> = dict[at + 1..end].iter().copied().filter(|c| c.is_ascii_hexdigit()).collect();
            digits.chunks(2).map(|pair| {
                let text = std::str::from_utf8(pair).unwrap_or("0");
                u8::from_str_radix(&format!("{text:0<2}"), 16).unwrap_or(0)
            }).collect()
        }
        _ => return None,
    };
    let text = if raw.starts_with(&[0xfe, 0xff]) {
        let units: Vec<u16> = raw[2..].chunks_exact(2).map(|c| u16::from_be_bytes([c[0], c[1]])).collect();
        String::from_utf16_lossy(&units)
    } else if raw.starts_with(&[0xef, 0xbb, 0xbf]) {
        String::from_utf8_lossy(&raw[3..]).into_owned()
    } else {
        raw.iter().map(|&b| b as char).collect()
    };
    let text = text.split_whitespace().collect::<Vec<_>>().join(" ");
    (!text.is_empty()).then_some(text)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_the_information_dictionary() {
        let file = b"%PDF-1.4\n1 0 obj << /Type /Catalog >> endobj\n11 0 obj << /Title (Foo) >> endobj\n\
            1 0 obj << /Title (Dom Casmurro \\(1899\\)) /Author <FEFF004D00610063006800610064006F> >> endobj\n\
            trailer << /Root 1 0 R /Info 1 0 R >>";
        assert_eq!(info(file), ("Dom Casmurro (1899)".to_string(), "Machado".to_string()));
        assert_eq!(info(b"%PDF-1.4 trailer << /Root 1 0 R >>"), (String::new(), String::new()));
    }

    #[test]
    fn reads_file_pages_from_xpointers() {
        assert_eq!(file_page("/page[12]/block[0]/line[3]/char[4]@0.1:0.2"), Some(12));
        assert_eq!(file_page("/page[0]"), Some(0));
        assert_eq!(file_page("/body/DocFragment[2]"), None);
    }

    #[test]
    fn maps_page_fractions_into_the_bitmap() {
        let place = Place { crop: [0.1, 0.1, 0.9, 0.9], size: (100.0, 200.0), scale: 2.0, x: 10.0, y: 20.0,
            slot: (0, 200), width: 200.0, height: 400.0 };
        let [l, t, r, b] = place.rect(0.1, 0.1, 0.9, 0.9);
        assert!((l - 0.05).abs() < 1e-6 && (t - 0.05).abs() < 1e-6);
        assert!((r - 0.85).abs() < 1e-6 && (b - 0.85).abs() < 1e-6);
    }
}
