import JSZip from 'jszip'

// Generate our own copyright-free, reflowable publications in memory.
export async function makeEpub(version, direction = 'ltr') {
  const epub3 = version === 3
  const zip = new JSZip()
  zip.file('mimetype', 'application/epub+zip', { compression: 'STORE' })
  zip.file('META-INF/container.xml', `<?xml version="1.0"?>
    <container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container">
      <rootfiles><rootfile full-path="OPS/book.opf" media-type="application/oebps-package+xml"/></rootfiles>
    </container>`)
  const names = ['Primeira travessia', 'Depois da ponte', 'A chegada']
  const chapters = names.map((name, index) => {
    const paragraphs = Array.from({ length: 60 }, (_, n) =>
      `<p>Trecho ${n + 1} do capítulo ${index + 1}. As árvores acompanhavam o caminho ao longo do rio. Em cada curva os viajantes encontravam uma nova paisagem.</p>`
    ).join('')
    zip.file(`OPS/ch${index}.xhtml`, `<html xmlns="http://www.w3.org/1999/xhtml" dir="${direction}"><head><title>${name}</title></head><body><h1>${name}</h1>${paragraphs}</body></html>`)
    return `<item id="ch${index}" href="ch${index}.xhtml" media-type="application/xhtml+xml"/>`
  }).join('')
  const nav = epub3
    ? '<item id="nav" properties="nav" href="nav/toc.xhtml" media-type="application/xhtml+xml"/>'
    : '<item id="ncx" href="toc.ncx" media-type="application/x-dtbncx+xml"/>'
  zip.file('OPS/book.opf', `<package xmlns="http://www.idpf.org/2007/opf" version="${version}.0" unique-identifier="uid">
    <metadata xmlns:dc="http://purl.org/dc/elements/1.1/">
      <dc:identifier id="uid">urn:uuid:893aa997-8cca-4cb3-afbd-ed0326f8f0e${version}</dc:identifier>
      <dc:title>Travessias ${version}</dc:title><dc:creator>Equipe de teste</dc:creator><dc:language>pt-BR</dc:language>
      ${epub3 ? '<meta property="dcterms:modified">2026-01-01T00:00:00Z</meta>' : ''}
    </metadata>
    <manifest>${chapters}${nav}</manifest>
    <spine ${epub3 ? `page-progression-direction="${direction}"` : 'toc="ncx"'}>${names.map((_, i) => `<itemref idref="ch${i}"/>`).join('')}</spine>
  </package>`)
  if (epub3) {
    zip.file('OPS/nav/toc.xhtml', `<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops"><head><title>Sumário</title></head><body><nav epub:type="toc"><ol>${names.map((name, i) => `<li><a href="../ch${i}.xhtml">${name}</a></li>`).join('')}</ol></nav></body></html>`)
  } else {
    zip.file('OPS/toc.ncx', `<ncx xmlns="http://www.daisy.org/z3986/2005/ncx/" version="2005-1"><head><meta name="dtb:uid" content="urn:uuid:893aa997-8cca-4cb3-afbd-ed0326f8f0e2"/></head><docTitle><text>Travessias 2</text></docTitle><navMap>${names.map((name, i) => `<navPoint id="p${i}" playOrder="${i + 1}"><navLabel><text>${name}</text></navLabel><content src="ch${i}.xhtml"/></navPoint>`).join('')}</navMap></ncx>`)
  }
  return zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' })
}
