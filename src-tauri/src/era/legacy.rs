//! Positions saved by the previous reader were EPUB CFIs, which name a spine
//! item, a path of elements and a character offset. The engine addresses text
//! with XPointers instead. This module turns a CFI into the share of the book's
//! text that comes before it, so the reader can open the nearest page once and
//! save an XPointer from then on.

use std::io::Read;
use std::path::Path;

fn read_entry(zip: &mut zip::ZipArchive<std::fs::File>, name: &str) -> Option<String> {
    let mut file = zip.by_name(name).ok()?;
    let mut text = String::new();
    file.by_ref().take(64 << 20).read_to_string(&mut text).ok()?;
    Some(text)
}

fn resolve(base: &str, href: &str) -> String {
    let href = href.split('#').next().unwrap_or_default();
    let decoded = percent_decode(&href);
    let mut parts: Vec<&str> = base.split('/').filter(|p| !p.is_empty()).collect();
    parts.pop();
    for part in decoded.split('/') {
        match part {
            "" | "." => {}
            ".." => { parts.pop(); }
            other => parts.push(other),
        }
    }
    parts.join("/")
}

fn percent_decode(text: &str) -> String {
    let bytes = text.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'%' && i + 2 < bytes.len() {
            if let Ok(v) = u8::from_str_radix(&text[i + 1..i + 3], 16) {
                out.push(v);
                i += 3;
                continue;
            }
        }
        out.push(bytes[i]);
        i += 1;
    }
    String::from_utf8_lossy(&out).into_owned()
}

/// Spine documents of the publication, in reading order.
fn spine(zip: &mut zip::ZipArchive<std::fs::File>) -> Result<Vec<String>, String> {
    let container = read_entry(zip, "META-INF/container.xml").ok_or("EPUB sem container.")?;
    let doc = roxmltree::Document::parse(&container).map_err(|e| e.to_string())?;
    let opf_path = doc.descendants().find(|n| n.has_tag_name("rootfile"))
        .and_then(|n| n.attribute("full-path")).ok_or("EPUB sem pacote OPF.")?.to_string();
    let opf = read_entry(zip, &opf_path).ok_or("Pacote OPF ilegível.")?;
    let doc = roxmltree::Document::parse(&opf).map_err(|e| e.to_string())?;
    let manifest: std::collections::HashMap<&str, &str> = doc.descendants()
        .filter(|n| n.tag_name().name() == "item")
        .filter_map(|n| Some((n.attribute("id")?, n.attribute("href")?)))
        .collect();
    Ok(doc.descendants()
        .filter(|n| n.tag_name().name() == "itemref")
        .filter_map(|n| manifest.get(n.attribute("idref")?).map(|href| resolve(&opf_path, href)))
        .collect())
}

/// Number of characters in the text nodes under `node`.
fn text_len(node: roxmltree::Node) -> usize {
    node.descendants().filter(|n| n.is_text()).map(|n| n.text().unwrap_or_default().chars().count()).sum()
}

/// Characters of text that come before the point a CFI path names.
fn offset_in(doc: &roxmltree::Document, steps: &[(usize, Option<usize>)]) -> usize {
    let mut node = doc.root_element();
    let mut before = 0;
    // The first step names the document element's child; the root itself is /.
    for &(step, chars) in steps {
        let elements: Vec<_> = node.children().filter(|c| c.is_element()).collect();
        if step % 2 == 0 && step / 2 >= 1 && step / 2 <= elements.len() {
            let target = elements[step / 2 - 1];
            for child in node.children().take_while(|c| *c != target) {
                before += text_len(child);
            }
            node = target;
            if let Some(chars) = chars {
                return before + chars.min(text_len(node));
            }
        } else {
            // Odd steps address the text between element children.
            let next = (step + 1) / 2;
            let stop = elements.get(next.saturating_sub(1)).copied();
            for child in node.children() {
                if Some(child) == stop {
                    break;
                }
                if child.is_element() {
                    before += text_len(child);
                }
            }
            let chunk: usize = node.children()
                .skip_while(|c| elements.get(next.saturating_sub(2)).is_some_and(|e| c != e))
                .filter(|c| c.is_text())
                .take(1)
                .map(text_len)
                .sum();
            return before + chars.unwrap_or(0).min(chunk);
        }
    }
    before
}

fn parse_steps(path: &str) -> Vec<(usize, Option<usize>)> {
    path.split('/').filter(|s| !s.is_empty()).filter_map(|step| {
        let step = step.split('[').next().unwrap_or(step);
        let (index, chars) = match step.split_once(':') {
            Some((i, c)) => (i, c.split(|ch: char| !ch.is_ascii_digit()).next().and_then(|c| c.parse().ok())),
            None => (step, None),
        };
        Some((index.parse().ok()?, chars))
    }).collect()
}

pub fn ratio(book: &Path, cfi: &str) -> Result<f64, String> {
    let inner = cfi.strip_prefix("epubcfi(").and_then(|c| c.strip_suffix(')')).ok_or("Posição antiga inválida.")?;
    // For a range, keep its common path and the start subpath.
    let mut parts = inner.split(',');
    let point = parts.next().unwrap_or_default().to_string() + parts.next().unwrap_or_default();
    let (package, content) = point.split_once('!').unwrap_or((&point, ""));
    let spine_step = parse_steps(package).get(1).map(|s| s.0).ok_or("Posição antiga sem capítulo.")?;
    let index = (spine_step / 2).checked_sub(1).ok_or("Posição antiga sem capítulo.")?;
    let file = std::fs::File::open(book).map_err(|e| e.to_string())?;
    let mut zip = zip::ZipArchive::new(file).map_err(|e| e.to_string())?;
    let items = spine(&mut zip)?;
    let mut total = 0usize;
    let mut before = 0usize;
    for (i, name) in items.iter().enumerate() {
        let Some(text) = read_entry(&mut zip, name) else { continue };
        let Ok(doc) = roxmltree::Document::parse_with_options(&text, roxmltree::ParsingOptions { allow_dtd: true, ..Default::default() }) else { continue };
        let length = text_len(doc.root());
        if i < index {
            before += length;
        } else if i == index {
            before += offset_in(&doc, &parse_steps(content)).min(length);
        }
        total += length;
    }
    Ok(if total == 0 { 0.0 } else { (before as f64 / total as f64).clamp(0.0, 1.0) })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn walks_element_and_text_steps() {
        let doc = roxmltree::Document::parse(
            "<html><head><title>T</title></head><body><p>abc</p><p>defgh</p></body></html>").unwrap();
        // /4 = body, /4 = second p, /1:2 = third character of its text.
        assert_eq!(offset_in(&doc, &parse_steps("/4/4/1:2")), 1 + 3 + 2);
        assert_eq!(offset_in(&doc, &parse_steps("/4/2")), 1);
    }

    #[test]
    fn resolves_relative_hrefs() {
        assert_eq!(resolve("OEBPS/content.opf", "text/c%201.xhtml#x"), "OEBPS/text/c 1.xhtml");
        assert_eq!(resolve("OEBPS/content.opf", "../c.xhtml"), "c.xhtml");
    }
}
