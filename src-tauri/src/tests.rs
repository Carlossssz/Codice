use crate::{
    archive,
    library::{Library, Metadata},
};
use std::io::{Cursor, Write};
use zip::{write::SimpleFileOptions, ZipWriter};

fn epub(extra: &[(&str, &[u8])]) -> Vec<u8> {
    let mut zip = ZipWriter::new(Cursor::new(Vec::new()));
    for (name, data) in [
        ("mimetype", b"application/epub+zip".as_slice()),
        ("META-INF/container.xml", b"<container><rootfiles><rootfile full-path='OPS/book.opf'/></rootfiles></container>"),
        ("OPS/book.opf", b"<package><manifest><item id='text' href='ch.xhtml' media-type='application/xhtml+xml'/></manifest><spine><itemref idref='text'/></spine></package>"),
        ("OPS/ch.xhtml", b"<html><body><p>Teste</p></body></html>"),
    ].iter().chain(extra) {
        zip.start_file(*name, SimpleFileOptions::default()).unwrap();
        zip.write_all(data).unwrap();
    }
    zip.finish().unwrap().into_inner()
}

fn metadata(title: &str) -> Metadata {
    Metadata {
        title: title.into(),
        author: "Autor".into(),
        publisher: String::new(),
        language: "pt".into(),
        description: String::new(),
        cover: None,
    }
}

#[test]
fn valid_reflowable_container() {
    archive::validate(&epub(&[])).unwrap();
}

#[test]
fn mobile_transfer_requires_contiguous_chunks_and_validates_on_completion() {
    let root = tempfile::tempdir().unwrap();
    let library = Library::open(root.path()).unwrap();
    let bytes = epub(&[]);
    let token = "10112233445566778899aabbccddeeff";
    assert!(library
        .receive_chunk(token, 0, bytes.len(), &bytes[..64])
        .unwrap()
        .is_empty());
    assert!(library
        .receive_chunk(token, 32, bytes.len(), &bytes[..64])
        .is_err());
    let id = library
        .receive_chunk(token, 64, bytes.len(), &bytes[64..])
        .unwrap();
    library
        .import(id.clone(), metadata("Importado"), None)
        .unwrap();
    assert_eq!(library.read(&id).unwrap(), bytes);
}

#[test]
fn upgrade_from_v1_keeps_existing_rows_and_installs_foreign_keys() {
    let root = tempfile::tempdir().unwrap();
    let db = rusqlite::Connection::open(root.path().join("library.sqlite3")).unwrap();
    db.execute_batch(include_str!("../migrations/001_library.sql"))
        .unwrap();
    let id = "a".repeat(64);
    db.execute("INSERT INTO books(id,title,author,publisher,language,description) VALUES(?,'Título','','','','')",[&id]).unwrap();
    drop(db);
    let library = Library::open(root.path()).unwrap();
    let db = library.db().unwrap();
    db.execute("INSERT INTO collections VALUES('c','Coleção')", [])
        .unwrap();
    db.execute("INSERT INTO memberships VALUES('c',?)", [&id])
        .unwrap();
    db.execute("DELETE FROM collections WHERE id='c'", [])
        .unwrap();
    assert_eq!(
        db.query_row("SELECT COUNT(*) FROM memberships", [], |r| r
            .get::<_, i64>(0))
            .unwrap(),
        0
    );
    assert_eq!(
        db.query_row("SELECT title FROM books", [], |r| r.get::<_, String>(0))
            .unwrap(),
        "Título"
    );
}

#[test]
fn rejects_unsafe_paths_encryption_and_corrupt_input() {
    for name in ["../fora", "META-INF/encryption.xml", "a\\b", "C:/fora"] {
        assert!(
            archive::validate(&epub(&[(name, b"data")])).is_err(),
            "{name}"
        );
    }
    assert!(archive::validate(b"invalid").is_err());
}

#[test]
fn enforces_expanded_resource_limit() {
    let large = vec![0; (32 << 20) + 1];
    let zipped = epub(&[("OPS/resource.bin", &large)]);
    assert!(archive::validate(&zipped)
        .unwrap_err()
        .contains("descompactado"));
}

#[test]
fn import_duplicate_edit_resume_and_reopen() {
    let root = tempfile::tempdir().unwrap();
    let bytes = epub(&[]);
    let library = Library::open(root.path()).unwrap();
    let id = library.stage(&bytes).unwrap();
    library
        .import(id.clone(), metadata("Inicial"), None)
        .unwrap();
    library.edit(&id, "Editado", "Autora", None).unwrap();
    library.save_position(&id, "epubcfi(/6/2!/4/2:0)").unwrap();
    library.set_preferences(r#"{"fontSize":18}"#).unwrap();
    assert_eq!(library.stage(&bytes).unwrap(), id);
    library
        .import(id.clone(), metadata("Duplicado"), None)
        .unwrap();
    assert_eq!(
        std::fs::read_dir(root.path().join("books"))
            .unwrap()
            .count(),
        1
    );
    drop(library);
    let reopened = Library::open(root.path()).unwrap();
    assert_eq!(reopened.read(&id).unwrap(), bytes);
    assert_eq!(
        reopened.get_preferences().unwrap().as_deref(),
        Some(r#"{"fontSize":18}"#)
    );
    let books = serde_json::to_value(reopened.list().unwrap()).unwrap();
    assert_eq!(books.as_array().unwrap().len(), 1);
    assert_eq!(books[0]["title"], "Editado");
    assert_eq!(books[0]["cfi"], "epubcfi(/6/2!/4/2:0)");
}

#[test]
fn latest_activity_orders_imports_and_reopened_books() {
    let root = tempfile::tempdir().unwrap();
    let library = Library::open(root.path()).unwrap();
    let first = library.stage(&epub(&[])).unwrap();
    let second = library
        .stage(&epub(&[("OPS/second.txt", b"second")]))
        .unwrap();
    library
        .import(first.clone(), metadata("Primeiro"), None)
        .unwrap();
    library
        .import(second.clone(), metadata("Segundo"), None)
        .unwrap();
    let listed_first =
        |library: &Library| serde_json::to_value(library.list().unwrap()).unwrap()[0]["id"].clone();
    assert_eq!(listed_first(&library), second);
    library.read(&first).unwrap();
    assert_eq!(listed_first(&library), first);
    let third = library
        .stage(&epub(&[("OPS/third.txt", b"third")]))
        .unwrap();
    library
        .import(third.clone(), metadata("Terceiro"), None)
        .unwrap();
    assert_eq!(listed_first(&library), third);
    library.record_open(&second).unwrap();
    drop(library);
    assert_eq!(listed_first(&Library::open(root.path()).unwrap()), second);
}

#[test]
fn rejects_unknown_images_ids_and_positions() {
    let root = tempfile::tempdir().unwrap();
    let library = Library::open(root.path()).unwrap();
    assert!(library
        .import("../x".into(), metadata("Teste"), None)
        .is_err());
    let id = library.stage(&epub(&[])).unwrap();
    assert!(library.read(&id).is_err());
    assert!(library.save_position(&id, "epubcfi(/6/2)").is_err());
    library.import(id.clone(), metadata("Teste"), None).unwrap();
    assert!(library.save_position(&id, "2").is_err());
    assert!(library
        .edit(&id, "Título", "", Some("data:text/html,abc"))
        .is_err());
    assert!(library.set_preferences("[]").is_err());
}
