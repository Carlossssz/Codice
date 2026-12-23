import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { chromium } from "playwright";
import { createServer } from "vite";
import JSZip from "jszip";
import { makeEpub } from "./fixture.mjs";

let browser, server, page;
before(async () => {
  server = await createServer({ cacheDir: 'node_modules/.vite-metadata', optimizeDeps: { entries: ['index.html'] },
    server: { port: 0, strictPort: false },
    logLevel: "error",
  });
  await server.listen();
  browser = await chromium.launch({
    channel: process.env.PLAYWRIGHT_CHANNEL || "msedge",
  });
  page = await browser.newPage({ locale: "pt-BR" });
  await page.goto(server.resolvedUrls.local[0]);
});
after(async () => {
  await browser?.close();
  await server?.close();
});

async function extract(buffer) {
  return page.evaluate(async (encoded) => {
    const { readMetadata } = await import("/src/library/metadata.ts");
    const bytes = Uint8Array.from(atob(encoded), (c) => c.charCodeAt(0));
    return readMetadata(bytes.buffer, "meu-livro.epub");
  }, buffer.toString("base64"));
}

for (const version of [2, 3]) {
  test("Metadados e capa no EPUB " + version, async () => {
    const zip = await JSZip.loadAsync(await makeEpub(version));
    const packageFile = "OPS/book.opf";
    const xml = await zip.file(packageFile).async("string");
    zip.file(
      packageFile,
      xml
        .replace(
          "</metadata>",
          "<dc:publisher>Editora da Mata</dc:publisher><dc:description>Viagem ilustrada</dc:description>" +
            (version === 2 ? '<meta name="cover" content="capa"/>' : "") +
            "</metadata>",
        )
        .replace(
          "</manifest>",
          '<item id="capa" media-type="image/png" href="imagens/capa%20azul.png" ' +
            (version === 3 ? 'properties="cover-image"' : "") +
            "/></manifest>",
        ),
    );
    zip.file(
      "OPS/imagens/capa azul.png",
      Buffer.from(
        "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aSXkAAAAASUVORK5CYII=",
        "base64",
      ),
    );
    const result = await extract(
      await zip.generateAsync({ type: "nodebuffer" }),
    );
    assert.equal(result.title, "Travessias " + version);
    assert.equal(result.author, "Equipe de teste");
    assert.equal(result.language, "pt-BR");
    assert.equal(result.publisher, "Editora da Mata");
    assert.equal(result.description, "Viagem ilustrada");
    assert.match(result.cover, /^data:image\/jpeg;base64,/);
  });
}
test("Arquivo sem container é recusado pelo importador", async () => {
  const zip = new JSZip();
  zip.file("outro.txt", "livro ausente");
  const buffer = await zip.generateAsync({ type: "nodebuffer" });
  await assert.rejects(extract(buffer), /Arquivo ausente no EPUB/);
});
