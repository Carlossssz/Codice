// The texts of the interface, for the tables in src/i18n/<language>.json.
//
//   node scripts/i18n-extract.mjs            # every text, as a JSON list
//   node scripts/i18n-extract.mjs en         # only those missing from en.json
//   node scripts/i18n-extract.mjs --loose    # Portuguese-looking texts outside t()
//
// A text is the first argument of a t("…") call, or a string in a statement
// marked "i18n-keys" (lists of ids that are shown through t(name)).
import ts from "typescript";
import { readdirSync, readFileSync, existsSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const files = [];
(function walk(dir) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) { if (entry.name !== "i18n") walk(path); }
    else if (/\.tsx?$/.test(entry.name)) files.push(path);
  }
})(join(root, "src"));

const loose = process.argv.includes("--loose");
const keys = new Set(), outside = [];
const literal = n => ts.isStringLiteral(n) || ts.isNoSubstitutionTemplateLiteral(n);
const portuguese = s => /[A-Za-zÀ-ÿ]{2}/.test(s) && (/[À-ÿ“”…]/.test(s) || /\b(de|da|do|para|com|não|um|uma|os|as|livros?|dias?|min)\b/.test(s));

for (const file of files) {
  const text = readFileSync(file, "utf8");
  const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, file.endsWith("x") ? ts.ScriptKind.TSX : ts.ScriptKind.TS);
  const rel = file.slice(root.length + 1).replace(/\\/g, "/");
  const visit = (node, marked) => {
    if (ts.isImportDeclaration(node)) return;
    if (ts.isVariableStatement(node) && /i18n-keys/.test(text.slice(node.getStart(source), text.indexOf("\n", node.getStart(source)))))
      marked = true;
    if (ts.isCallExpression(node) && node.expression.getText(source) === "t" && node.arguments[0] && literal(node.arguments[0])) {
      keys.add(node.arguments[0].text);
      node.arguments.slice(1).forEach(a => visit(a, marked));
      return;
    }
    if (marked && literal(node) && !/^(#|[a-z]+$)/.test(node.text)) keys.add(node.text);
    if (loose) {
      if (ts.isJsxText(node) && node.text.trim() && portuguese(node.text)) outside.push(`${rel}:${source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1}  ${node.text.trim()}`);
      if ((literal(node) || ts.isTemplateHead(node) || ts.isTemplateMiddle(node) || ts.isTemplateTail(node)) && portuguese(node.text) && !marked)
        outside.push(`${rel}:${source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1}  ${node.text}`);
    }
    ts.forEachChild(node, n => visit(n, marked));
  };
  visit(source, false);
}

// Messages of the Rust side that reach the screen (errors, mostly), which tm()
// translates when shown. Their {e}, {name:?}… become {0}, {1}… in order.
function native(dir) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) native(path);
    else if ((entry.name.endsWith(".rs") || entry.name.endsWith(".kt")) && entry.name !== "tests.rs") {
      const code = readFileSync(path, "utf8").split(/#\[cfg\(test\)\]/)[0];
      // A list marked "i18n-keys" (names shown through t()), up to its "];".
      for (const [, list] of code.matchAll(/i18n-keys[^\n]*\n([\s\S]*?)\];/g))
        for (const [, name] of list.matchAll(/"([^"]+)"/g)) keys.add(name);
      for (const [, raw] of code.matchAll(/"((?:[^"\\]|\\.)*)"/g)) {
        if (!/^[A-ZÀ-Ú]/.test(raw) || !/[a-zà-ú]{2}/.test(raw) || /^(INSERT|SELECT|UPDATE|DELETE|CREATE|PRAGMA|ALTER|DROP|WITH)\b/.test(raw)) continue;
        if (!(/[À-ÿ]/.test(raw) || /\b(o|a|de|do|da|não|para|um|uma|os|as|no|na|em|com)\b/.test(raw))) continue;
        if (/^(Códice|PK)/.test(raw) || /\\x/.test(raw) || /instância|^Unable/.test(raw)) continue;
        let n = 0;
        keys.add(raw.replace(/\\n/g, "\n").replace(/\\"/g, '"').replace(/\{[a-z_]*(:\?)?\}|\$\{[^}]*\}|\$[a-zA-Z_]+/g, () => `{${n++}}`));
      }
    }
  }
}
native(join(root, "src-tauri/src"));
// …and of the Android side (Kotlin), which reach the screen through the FolioWidget channel.
native(join(root, "src-tauri/gen/android/app/src/main/java"));

if (loose) { console.log(outside.join("\n")); process.exit(0); }
const language = process.argv[2];
let known = {};
if (language) {
  const path = join(root, "src/i18n", `${language}.json`);
  if (existsSync(path)) known = JSON.parse(readFileSync(path, "utf8"));
}
const list = [...keys].filter(k => !(k in known)).sort((a, b) => a.localeCompare(b, "pt"));
console.log(JSON.stringify(list, null, 1));
console.error(`${list.length} textos`);
