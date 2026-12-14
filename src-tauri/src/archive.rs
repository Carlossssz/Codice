use std::collections::HashSet;
use std::io::{self, Cursor, Read};
use zip::ZipArchive;

pub const MAX_INPUT: usize = 64 << 20;
const MAX_EXPANDED: u64 = 256 << 20;
const MAX_ENTRY: u64 = 32 << 20;
type Archive<'a> = ZipArchive<Cursor<&'a [u8]>>;
/// Adobe's font obfuscation, the only "encryption" the engine undoes.
const ADOBE_FONTS: &str = "http://ns.adobe.com/pdf/enc#RC";

fn xml(archive: &mut Archive<'_>, name: &str) -> Result<String, String> {
    let file = archive
        .by_name(name)
        .map_err(|_| format!("Documento ausente: {name}"))?;
    if file.size() > 2 << 20 {
        return Err("Documento de pacote muito grande.".into());
    }
    let mut value = String::new();
    file.take((2 << 20) + 1)
        .read_to_string(&mut value)
        .map_err(|e| e.to_string())?;
    Ok(value)
}

/// A PDF is read by EraPDF (MuPDF), which repairs damaged files itself, so
/// only the size and a page tree marker are checked here.
pub fn validate_pdf(bytes: &[u8]) -> Result<(), String> {
    if bytes.len() > MAX_INPUT {
        return Err("O limite por PDF é 64 MiB.".into());
    }
    let has = |needle: &[u8]| bytes.windows(needle.len()).any(|w| w == needle);
    if !has(b"/Page") {
        return Err("O PDF não tem páginas.".into());
    }
    Ok(())
}

pub fn validate(bytes: &[u8]) -> Result<(), String> {
    if bytes.len() > MAX_INPUT {
        return Err("O limite por EPUB é 64 MiB.".into());
    }
    let mut archive = ZipArchive::new(Cursor::new(bytes)).map_err(|_| "Arquivo ZIP inválido.")?;
    if archive.len() > 8192 {
        return Err("O EPUB excede 8192 entradas.".into());
    }
    let mut names = HashSet::new();
    let mut total = 0;
    for index in 0..archive.len() {
        let mut entry = archive
            .by_index(index)
            .map_err(|_| "Entrada ZIP inválida ou cifrada.")?;
        let name = entry.name().trim_end_matches('/');
        if name.is_empty()
            || name.contains(['\\', ':', '\0'])
            || name
                .split('/')
                .any(|p| p.is_empty() || p == "." || p == "..")
            || !names.insert(name.to_owned())
        {
            return Err("O EPUB contém caminhos ambíguos ou inválidos.".into());
        }
        let size = entry.size();
        if size > MAX_ENTRY || size > MAX_EXPANDED - total {
            return Err("O conteúdo descompactado excede os limites de leitura.".into());
        }
        let actual = io::copy(&mut entry.by_ref().take(size + 1), &mut io::sink())
            .map_err(|_| "Dados ZIP corrompidos.")?;
        if actual != size {
            return Err("Comprimento de entrada ZIP inválido.".into());
        }
        total += actual;
    }
    if xml(&mut archive, "mimetype")? != "application/epub+zip" {
        return Err("Tipo de publicação inválido.".into());
    }
    if names.contains("META-INF/encryption.xml") {
        // Fonts obfuscated the Adobe way are undone by the engine
        // (EncryptedDataContainer, keyed by the book's identifier); any other
        // method (IDPF's obfuscation, DRM) makes it show a warning instead of
        // the book, so those stay refused.
        let encryption = xml(&mut archive, "META-INF/encryption.xml")?;
        let doc = roxmltree::Document::parse(&encryption).map_err(|_| "Arquivo de criptografia inválido.")?;
        let methods: Vec<_> = doc
            .descendants()
            .filter(|n| n.tag_name().name() == "EncryptedData")
            .map(|data| {
                data.descendants()
                    .find(|n| n.tag_name().name() == "EncryptionMethod")
                    .and_then(|n| n.attribute("Algorithm"))
                    .unwrap_or("")
            })
            .collect();
        if methods.iter().any(|m| *m != ADOBE_FONTS) {
            return Err("Esta versão não abre EPUBs com DRM ou com recursos cifrados.".into());
        }
    }
    let container = xml(&mut archive, "META-INF/container.xml")?;
    let doc = roxmltree::Document::parse(&container).map_err(|_| "Container EPUB inválido.")?;
    let root = doc
        .descendants()
        .find(|n| n.tag_name().name() == "rootfile")
        .and_then(|n| n.attribute("full-path"))
        .ok_or("Documento de pacote ausente.")?;
    let package = xml(&mut archive, root)?;
    let doc = roxmltree::Document::parse(&package).map_err(|_| "Pacote EPUB inválido.")?;
    if doc.root_element().tag_name().name() != "package"
        || !doc.descendants().any(|n| n.tag_name().name() == "itemref")
    {
        return Err("O EPUB não contém uma sequência de leitura.".into());
    }
    Ok(())
}
