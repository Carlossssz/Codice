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
    let library = Library::open_test(root.path());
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
    let library = Library::open_test(root.path());
    let db = library.db().unwrap();
    db.execute("INSERT INTO collections(id,name) VALUES('c','Coleção')", [])
        .unwrap();
    db.execute("INSERT INTO memberships(collection_id,book_id) VALUES('c',?)", [&id])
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
    let library = Library::open_test(root.path());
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
            .filter(|item| item.as_ref().unwrap().path().extension().is_some_and(|e| e == "epub"))
            .count(),
        1
    );
    // The original details stay beside the file, for the other profiles.
    assert!(root.path().join("books").join(format!("{id}.json")).is_file());

    drop(library);
    let reopened = Library::open_test(root.path());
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
    let library = Library::open_test(root.path());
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
    library
        .import(first.clone(), metadata("Primeiro"), None)
        .unwrap();
    assert_eq!(listed_first(&library), first);
    library.record_open(&second).unwrap();
    drop(library);
    assert_eq!(listed_first(&Library::open_test(root.path())), second);
}

#[test]
fn rejects_unknown_images_ids_and_positions() {
    let root = tempfile::tempdir().unwrap();
    let library = Library::open_test(root.path());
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

#[test]
fn export_is_automatic_by_default_and_a_marked_book_is_pending() {
    let root = tempfile::tempdir().unwrap();
    let library = Library::open_test(root.path());
    let id = library.stage(&epub(&[])).unwrap();
    library.import(id.clone(), metadata("Só aqui"), None).unwrap();
    library.db().unwrap().execute("INSERT INTO cloud(singleton,account) VALUES(1,'a@gmail.com')", []).unwrap();
    assert!(crate::drive::auto_export(&library).unwrap());
    assert!(!crate::drive::pending(&library).unwrap());
    assert_eq!(serde_json::to_value(library.list().unwrap()).unwrap()[0]["exporting"], false);

    library.db().unwrap().execute("INSERT INTO drive_options(singleton,auto_export) VALUES(1,0)", []).unwrap();
    assert!(!crate::drive::auto_export(&library).unwrap());
    // Exported by hand: it waits for the next sync, which has something to send.
    library.db().unwrap().execute("UPDATE books SET drive_export=1 WHERE id=?1", [&id]).unwrap();
    assert_eq!(serde_json::to_value(library.list().unwrap()).unwrap()[0]["exporting"], true);
    assert!(crate::drive::pending(&library).unwrap());
    // Once on Drive it is no longer on its way.
    library.db().unwrap().execute("UPDATE books SET drive_account='a@gmail.com', drive_id='E1', drive_export=0 WHERE id=?1", [&id]).unwrap();
    let listed = serde_json::to_value(library.list().unwrap()).unwrap();
    assert_eq!(listed[0]["exporting"], false);
    assert_eq!(listed[0]["onDrive"], true);
}

#[test]
fn drive_previews_belong_to_their_account_and_deletions_wait_for_the_trash() {
    let root = tempfile::tempdir().unwrap();
    let library = Library::open_test(root.path());
    let id = library.stage(&epub(&[])).unwrap();
    library.import(id.clone(), metadata("Na nuvem"), None).unwrap();
    {
        let db = library.db().unwrap();
        db.execute("INSERT INTO cloud(singleton,account) VALUES(1,'a@gmail.com')", []).unwrap();
        db.execute("UPDATE books SET drive_account='a@gmail.com', drive_id='E1', drive_meta_id='M1' WHERE id=?1", [&id]).unwrap();
    }
    let listed = serde_json::to_value(library.list().unwrap()).unwrap();
    assert_eq!(listed[0]["downloaded"], true);
    assert_eq!(listed[0]["onDrive"], true);

    // Without its EPUB the book is a preview, listed only for its own account.
    std::fs::remove_file(library.book_path(&id)).unwrap();
    assert_eq!(serde_json::to_value(library.list().unwrap()).unwrap()[0]["downloaded"], false);
    library.db().unwrap().execute("UPDATE cloud SET account='b@gmail.com'", []).unwrap();
    assert!(library.list().unwrap().is_empty());
    library.db().unwrap().execute("UPDATE cloud SET account='a@gmail.com'", []).unwrap();

    // Editing marks the details for upload; deleting queues both Drive files.
    library.edit(&id, "Novo título", "Autor", None).unwrap();
    let dirty: i64 = library.db().unwrap().query_row("SELECT drive_meta_dirty FROM books", [], |r| r.get(0)).unwrap();
    assert_eq!(dirty, 1);
    library.delete(&id, true).unwrap();
    let queued: Vec<String> = {
        let db = library.db().unwrap();
        let mut query = db.prepare("SELECT drive_id FROM drive_trash WHERE account='a@gmail.com' ORDER BY drive_id").unwrap();
        let rows = query.query_map([], |r| r.get(0)).unwrap();
        rows.collect::<rusqlite::Result<Vec<_>>>().unwrap()
    };
    assert_eq!(queued, ["E1", "M1"]);
    assert!(library.list().unwrap().is_empty());
}

#[test]
fn drive_details_follow_the_newest_change() {
    use crate::drive::{apply_book_data_for_test, details_step, DetailsStep};
    // Unchanged on Drive: nothing to do. Changed elsewhere: bring it here.
    assert_eq!(details_step(false, Some("M1"), Some("3"), Some("3")), DetailsStep::Keep);
    assert_eq!(details_step(false, Some("M1"), Some("3"), Some("5")), DetailsStep::Fetch);
    assert_eq!(details_step(false, Some("M1"), None, Some("5")), DetailsStep::Fetch);
    // An edit not sent yet wins, and a missing details file is sent again.
    assert_eq!(details_step(true, Some("M1"), Some("3"), Some("5")), DetailsStep::Send);
    assert_eq!(details_step(false, None, None, None), DetailsStep::Send);

    let root = tempfile::tempdir().unwrap();
    let library = Library::open_test(root.path());
    let id = library.stage(&epub(&[])).unwrap();
    library.import(id.clone(), metadata("Antigo"), None).unwrap();

    // Details from another device replace these, with an unsafe cover dropped.
    assert!(apply_book_data_for_test(&library, &id, "Do outro aparelho").unwrap());
    let (title, author, cover): (String, String, Option<String>) = library
        .db()
        .unwrap()
        .query_row("SELECT title,author,cover FROM books", [], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)))
        .unwrap();
    assert_eq!((title.as_str(), author.as_str(), cover), ("Do outro aparelho", "Outro aparelho", None));

    // An edit made here meanwhile is kept, to be sent on the next round.
    library.edit(&id, "Editado aqui", "Eu", None).unwrap();
    assert!(!apply_book_data_for_test(&library, &id, "Do outro aparelho de novo").unwrap());
    let title: String = library.db().unwrap().query_row("SELECT title FROM books", [], |r| r.get(0)).unwrap();
    assert_eq!(title, "Editado aqui");
}

#[test]
fn reading_state_quotes_and_colors_join_across_devices() {
    use crate::drive_data::*;
    let root = tempfile::tempdir().unwrap();
    let library = Library::open_test(root.path());
    let id = library.stage(&epub(&[])).unwrap();
    library.import(id.clone(), metadata("Livro"), None).unwrap();

    // Which way each file goes.
    assert_eq!(step(true, true, None, None), Step::Send);
    assert_eq!(step(false, false, None, None), Step::Keep);
    assert_eq!(step(true, false, Some(Some("4")), Some("4")), Step::Keep);
    assert_eq!(step(true, true, Some(Some("4")), Some("4")), Step::Send);
    assert_eq!(step(true, true, Some(Some("5")), Some("4")), Step::Fetch);

    // State: reading here marks it for Drive; an older one from elsewhere loses.
    library.set_state(&id, Some("Em leitura"), Some(40)).unwrap();
    library.save_position(&id, r#"{"xPath":"/body/p[3]","page":10}"#).unwrap();
    let (mine, dirty) = local_state(&library, &id).unwrap().unwrap();
    assert!(dirty);
    assert_eq!((mine.status.as_deref(), mine.progress, mine.position.as_deref()), (Some("Em leitura"), Some(40), Some(r#"{"xPath":"/body/p[3]","page":10}"#)));
    let older = StateData { version: 1, id: id.clone(), updated_at: mine.updated_at - 1, status: Some("Lidos".into()), progress: Some(100), position: None, finished_at: Some(5) };
    assert!(!apply_state(&library, &older).unwrap());
    // A newer one wins, position included, and nothing is left to send.
    let newer = StateData { updated_at: mine.updated_at + 1, position: Some(r#"{"xPath":"/body/p[9]","page":80}"#.into()), ..older };
    assert!(apply_state(&library, &newer).unwrap());
    let (now, dirty) = local_state(&library, &id).unwrap().unwrap();
    assert!(!dirty);
    assert_eq!((now.status.as_deref(), now.progress, now.position.as_deref()), (Some("Lidos"), Some(100), Some(r#"{"xPath":"/body/p[9]","page":80}"#)));
    assert!(library.states().unwrap().contains(&crate::library::BookState { id: id.clone(), status: Some("Lidos".into()), progress: Some(100), finished_at: Some(5) }));
    // Marked as read here: the date is taken once and kept while it stays read.
    library.set_state(&id, Some("Lidos"), None).unwrap();
    assert_eq!(local_state(&library, &id).unwrap().unwrap().0.finished_at, Some(5));
    library.set_state(&id, Some("Em leitura"), None).unwrap();
    assert_eq!(local_state(&library, &id).unwrap().unwrap().0.finished_at, None);
    library.set_state(&id, Some("Lidos"), None).unwrap();
    let (again, _) = local_state(&library, &id).unwrap().unwrap();
    assert!(again.finished_at.unwrap() > 5);
    let now = StateData { status: Some("Lidos".into()), progress: Some(100), finished_at: Some(5), updated_at: again.updated_at + 1, ..again };
    assert!(apply_state(&library, &StateData { status: Some("Talvez".into()), updated_at: now.updated_at + 1, ..now.clone() }).is_err());

    // Quotes: a quote made elsewhere arrives, one deleted elsewhere goes,
    // and one deleted here is not brought back.
    let db = || library.db().unwrap();
    db().execute("INSERT INTO reading_items(book_id,cfi,label,excerpt,color,updated_at) VALUES(?1,?2,?3,?4,?5,100),(?1,?6,?3,?7,?5,100)",
        rusqlite::params![id, r#"{"xPath":"/a"}"#, "Cap. 1", "fica", "#f4cc55", r#"{"xPath":"/b"}"#, "sai"]).unwrap();
    db().execute("INSERT INTO reading_item_deletions(book_id,cfi,excerpt,deleted_at) VALUES(?1,?2,?3,500)", rusqlite::params![id, r#"{"xPath":"/c"}"#, "apagada aqui"]).unwrap();
    let theirs = ItemsData {
        version: 1,
        id: id.clone(),
        items: vec![
            Item { cfi: r#"{"xPath":"/d"}"#.into(), excerpt: "nova".into(), label: "Cap. 2".into(), color: Some("#88c0d0".into()), updated_at: 300 },
            Item { cfi: r#"{"xPath":"/c"}"#.into(), excerpt: "apagada aqui".into(), label: "Cap. 3".into(), color: Some("#88c0d0".into()), updated_at: 200 },
            Item { cfi: r#"{"xPath":"/e"}"#.into(), excerpt: "".into(), label: "Marcador".into(), color: None, updated_at: 300 },
            Item { cfi: "lixo".into(), excerpt: "inválida".into(), label: "X".into(), color: None, updated_at: 300 },
        ],
        deleted: vec![Deletion { cfi: r#"{"xPath":"/b"}"#.into(), excerpt: "sai".into(), deleted_at: 400 }],
    };
    assert!(apply_items(&library, &theirs).unwrap());
    let (joined, _) = local_items(&library, &id).unwrap();
    let excerpts: Vec<&str> = joined.items.iter().map(|item| item.excerpt.as_str()).collect();
    assert_eq!(excerpts, ["fica", "nova", ""]);
    assert_eq!(joined.deleted.len(), 2);
    // Once sent, nothing is pending; a new quote here makes it pending again.
    items_sent(&library, &joined).unwrap();
    assert!(!local_items(&library, &id).unwrap().1);
    db().execute("UPDATE books SET items_dirty=1", []).unwrap();
    assert!(local_items(&library, &id).unwrap().1);

    // Colors: only a change of colors marks them, and the newest wins.
    assert!(local_colors(&library).unwrap().is_none());
    library.set_preferences(r##"{"size":20,"ink":"#111111","paper":"#eeeeee"}"##).unwrap();
    let (colors, dirty) = local_colors(&library).unwrap().unwrap();
    assert!(dirty);
    colors_sent(&library, &colors).unwrap();
    library.set_preferences(r##"{"size":24,"ink":"#111111","paper":"#eeeeee"}"##).unwrap();
    assert!(!local_colors(&library).unwrap().unwrap().1);
    let incoming = ColorsData { version: 1, updated_at: colors.updated_at + 1, ink: "#222222".into(), paper: "#000000".into(),
        presets: serde_json::json!([{ "name": "Noite", "ink": "#222222", "paper": "#000000" }]) };
    assert!(apply_colors(&library, &incoming).unwrap());
    let json: serde_json::Value = serde_json::from_str(&library.get_preferences().unwrap().unwrap()).unwrap();
    assert_eq!((json["size"].as_i64(), json["ink"].as_str(), json["colorPresets"][0]["name"].as_str()), (Some(24), Some("#222222"), Some("Noite")));
    assert!(!apply_colors(&library, &ColorsData { updated_at: colors.updated_at, ..incoming.clone() }).unwrap());
    assert!(apply_colors(&library, &ColorsData { ink: "red".into(), updated_at: incoming.updated_at + 1, ..incoming }).is_err());

    // Deleting the book queues its hidden files for deletion on Drive.
    db().execute("INSERT INTO cloud(singleton,account) VALUES(1,?1)", ["a@gmail.com"]).unwrap();
    db().execute("INSERT INTO drive_files(name,account,file_id,version) VALUES(?1||'.state','a@gmail.com','H1','1'),('colors','a@gmail.com','H2','1')", [&id]).unwrap();
    library.delete(&id, true).unwrap();
    let queued: Vec<(String, i64)> = {
        let db = db();
        let mut query = db.prepare("SELECT drive_id, hidden FROM drive_trash").unwrap();
        let rows = query.query_map([], |r| Ok((r.get(0)?, r.get(1)?))).unwrap();
        rows.collect::<rusqlite::Result<Vec<_>>>().unwrap()
    };
    assert_eq!(queued, [("H1".to_string(), 1)]);
    let left: i64 = db().query_row("SELECT COUNT(*) FROM drive_files", [], |r| r.get(0)).unwrap();
    assert_eq!(left, 1);
}

#[test]
fn collections_join_across_devices() {
    use crate::drive_data::*;
    let root = tempfile::tempdir().unwrap();
    let library = Library::open_test(root.path());
    let a = library.stage(&epub(&[])).unwrap();
    library.import(a.clone(), metadata("Livro A"), None).unwrap();
    let b = library.stage(&epub(&[("OPS/b.xhtml", b"<p>B</p>")])).unwrap();
    library.import(b.clone(), metadata("Livro B"), None).unwrap();
    let db = || library.db().unwrap();
    // Here: "Aventura" with A, renamed at 100; "Velha", deleted at 300; B taken
    // out of "Aventura" at 300.
    db().execute("INSERT INTO collections(id,name,updated_at) VALUES('c1','Aventura',100)", []).unwrap();
    db().execute("INSERT INTO memberships(collection_id,book_id,updated_at) VALUES('c1',?1,100)", [&a]).unwrap();
    db().execute("INSERT INTO collection_deletions(id,deleted_at) VALUES('c3',300)", []).unwrap();
    db().execute("INSERT INTO membership_removals(collection_id,book_id,removed_at) VALUES('c1',?1,300)", [&b]).unwrap();
    // Nothing was ever sent before: the migration marks existing collections.
    let (mine, _) = local_collections(&library).unwrap();
    assert_eq!(mine.collections.len(), 1);

    let theirs = CollectionsData {
        version: 1,
        collections: vec![
            CollectionEntry { id: "c1".into(), name: "Aventuras".into(), updated_at: 200 },
            CollectionEntry { id: "c2".into(), name: "Clássicos".into(), updated_at: 150 },
            CollectionEntry { id: "c3".into(), name: "Velha".into(), updated_at: 200 },
            CollectionEntry { id: "c4".into(), name: " ".into(), updated_at: 200 },
        ],
        deleted: vec![],
        members: vec![
            Member { collection: "c1".into(), book: b.clone(), updated_at: 250 },
            Member { collection: "c2".into(), book: a.clone(), updated_at: 150 },
            Member { collection: "c2".into(), book: "f".repeat(64), updated_at: 150 },
        ],
        removed: vec![MemberRemoval { collection: "c1".into(), book: a.clone(), removed_at: 50 }],
    };
    assert!(apply_collections(&library, &theirs).unwrap());
    let (joined, _) = local_collections(&library).unwrap();
    // The newer name wins; the collection deleted here stays deleted; an
    // empty name is refused.
    let names: Vec<(&str, &str)> = joined.collections.iter().map(|c| (c.id.as_str(), c.name.as_str())).collect();
    assert_eq!(names, [("c1", "Aventuras"), ("c2", "Clássicos")]);
    // A stays in "Aventura" (taken out earlier elsewhere, added later here);
    // B stays out (taken out here after it was added there); A joins "Clássicos".
    let members: Vec<(&str, &str)> = joined.members.iter().map(|m| (m.collection.as_str(), m.book.as_str())).collect();
    assert_eq!(members, [("c1", a.as_str()), ("c2", a.as_str())]);
    // Sent back: what is here, keeping the book this device does not have.
    let out = outgoing_collections(&joined, &theirs);
    assert!(out.members.iter().any(|m| m.book == "f".repeat(64)));
    assert!(out.deleted.iter().any(|d| d.id == "c3"));
    // Applying the same copy again changes nothing; once sent, nothing is pending.
    assert!(!apply_collections(&library, &theirs).unwrap());
    collections_sent(&library, &joined).unwrap();
    assert!(!local_collections(&library).unwrap().1);
    // A deletion from elsewhere newer than the collection removes it and its books.
    let gone = CollectionsData { version: 1, collections: vec![], deleted: vec![CollectionDeletion { id: "c2".into(), deleted_at: 400 }], members: vec![], removed: vec![] };
    assert!(apply_collections(&library, &gone).unwrap());
    let (after, _) = local_collections(&library).unwrap();
    assert!(after.collections.iter().all(|c| c.id != "c2") && after.members.iter().all(|m| m.collection != "c2"));
}

#[test]
fn accepts_adobe_font_obfuscation_only() {
    let encryption = |algorithm: &str| {
        format!(
            r#"<encryption xmlns="urn:oasis:names:tc:opendocument:xmlns:container" xmlns:enc="http://www.w3.org/2001/04/xmlenc#">
<enc:EncryptedData><enc:EncryptionMethod Algorithm="{algorithm}"/>
<enc:CipherData><enc:CipherReference URI="fonts/a.ttf"/></enc:CipherData></enc:EncryptedData></encryption>"#
        )
    };
    let adobe = encryption("http://ns.adobe.com/pdf/enc#RC");
    archive::validate(&epub(&[("META-INF/encryption.xml", adobe.as_bytes())])).unwrap();
    for other in ["http://www.idpf.org/2008/embedding", "http://www.w3.org/2001/04/xmlenc#aes128-cbc"] {
        let file = encryption(other);
        assert!(archive::validate(&epub(&[("META-INF/encryption.xml", file.as_bytes())])).is_err(), "{other}");
    }
}

#[test]
#[ignore = "precisa do EPUB em CODICE_EPUB"]
fn validates_a_real_epub() {
    let path = std::env::var("CODICE_EPUB").unwrap();
    archive::validate(&std::fs::read(path).unwrap()).unwrap();
}

#[test]
fn reading_sessions_grow_and_join_across_devices() {
    use crate::reading_sessions::*;
    let root = tempfile::tempdir().unwrap();
    let library = Library::open_test(root.path());
    let id = library.stage(&epub(&[])).unwrap();
    library.import(id.clone(), metadata("Livro"), None).unwrap();
    let session = |id: &str, seconds: i64, pages: i64| Session {
        id: id.into(), started_at: 1_000_000, ended_at: 1_000_000 + seconds * 1000, seconds, pages, fraction: pages as f64 / 500.0,
    };

    // The session in progress grows; an older copy of it does not shrink it.
    library.record_session(&id, &session("a1", 60, 2)).unwrap();
    library.record_session(&id, &session("a1", 300, 9)).unwrap();
    library.record_session(&id, &session("a1", 120, 4)).unwrap();
    let (mine, dirty) = local_sessions(&library, &id).unwrap();
    assert!(dirty);
    assert_eq!(mine.sessions, [session("a1", 300, 9)]);
    // Nonsense is refused: more time than the clock allows, a strange id.
    assert!(library.record_session(&id, &Session { seconds: 400, ..session("a2", 300, 1) }).is_err());
    assert!(library.record_session(&id, &session("a/2", 30, 1)).is_err());
    assert!(library.record_session("nao-existe", &session("a3", 30, 1)).is_ok());
    assert!(library.sessions(Some("nao-existe")).unwrap().is_empty());

    // From another device: its sessions join these, the longest copy wins.
    sessions_sent(&library, &mine).unwrap();
    assert!(!local_sessions(&library, &id).unwrap().1);
    let theirs = SessionsData { version: 1, id: id.clone(), sessions: vec![session("a1", 200, 5), session("b1", 900, 30), session("b/2", 9, 1)] };
    assert!(apply_sessions(&library, &theirs).unwrap());
    let (joined, _) = local_sessions(&library, &id).unwrap();
    assert_eq!(joined.sessions, [session("a1", 300, 9), session("b1", 900, 30)]);
    assert!(!apply_sessions(&library, &theirs).unwrap());
    // They leave the book with it, but stay in the time of all books.
    library.delete(&id, false).unwrap();
    assert!(library.sessions(Some(&id)).unwrap().is_empty());
    let kept: Vec<_> = library.sessions(None).unwrap().into_iter().map(|s| (s.book_id, s.session)).collect();
    assert_eq!(kept, [(id.clone(), session("a1", 300, 9)), (id.clone(), session("b1", 900, 30))]);
    // The book back, with its sessions from Drive: they are not counted twice.
    let again = library.stage(&epub(&[])).unwrap();
    library.import(again.clone(), metadata("Livro"), None).unwrap();
    assert_eq!(again, id);
    assert!(apply_sessions(&library, &theirs).unwrap());
    assert_eq!(library.sessions(None).unwrap().len(), 2);

    // Zerar: every session goes, and older ones from Drive stay out; the
    // emptied list is to be sent again. A newer session counts as usual.
    sessions_sent(&library, &local_sessions(&library, &id).unwrap().0).unwrap();
    library.reset_sessions(2_000_000).unwrap();
    assert!(library.sessions(None).unwrap().is_empty());
    let (empty, dirty) = local_sessions(&library, &id).unwrap();
    assert!(dirty && empty.sessions.is_empty());
    assert!(!apply_sessions(&library, &theirs).unwrap());
    let later = Session { started_at: 3_000_000, ended_at: 3_060_000, ..session("c1", 60, 2) };
    library.record_session(&id, &later).unwrap();
    assert_eq!(library.sessions(None).unwrap().len(), 1);
}

#[test]
fn profiles_share_the_books_and_keep_everything_else_apart() {
    let root = tempfile::tempdir().unwrap();
    let bytes = epub(&[]);
    let library = Library::open_test(root.path());
    let id = library.stage(&bytes).unwrap();
    library.import(id.clone(), metadata("Original"), None).unwrap();
    library.edit(&id, "Da Ana", "Ana", None).unwrap();
    library.save_position(&id, "epubcfi(/6/2!/4/2:0)").unwrap();
    library.set_preferences(r#"{"fontSize":18}"#).unwrap();
    // A second profile lists the book with its original details and nothing else of the first.
    let other = crate::profiles::create(&library, "Bia").unwrap();
    assert!(crate::profiles::create(&library, "bia").is_err());
    crate::profiles::activate(&library, &other.id).unwrap();
    let books = serde_json::to_value(library.list().unwrap()).unwrap();
    assert_eq!(books[0]["title"], "Original");
    assert!(books[0]["cfi"].is_null());
    assert_eq!(library.get_preferences().unwrap(), None);
    library.edit(&id, "Da Bia", "Bia", None).unwrap();
    // Back to the first profile, as it was left.
    drop(library);
    let reopened = Library::open_test(root.path());
    let first = reopened.profiles().unwrap().profiles[0].id.clone();
    crate::profiles::activate(&reopened, &first).unwrap();
    let books = serde_json::to_value(reopened.list().unwrap()).unwrap();
    assert_eq!(books[0]["title"], "Da Ana");
    assert_eq!(reopened.get_preferences().unwrap().as_deref(), Some(r#"{"fontSize":18}"#));
    // The profile in use cannot be deleted; another one can, with its data.
    assert!(crate::profiles::delete(&reopened, &first).is_err());
    crate::profiles::delete(&reopened, &other.id).unwrap();
    assert!(!crate::profiles::folder_of(root.path(), &other.id).exists());
    assert_eq!(reopened.profiles().unwrap().visible().len(), 1);
}

#[test]
fn the_same_position_or_state_again_is_not_a_change() {
    let root = tempfile::tempdir().unwrap();
    let library = Library::open_test(root.path());
    let id = library.stage(&epub(&[])).unwrap();
    library.import(id.clone(), metadata("Livro"), None).unwrap();
    library.save_position(&id, "epubcfi(/6/2!/4/2:0)").unwrap();
    library.set_state(&id, Some("Em leitura"), Some(10)).unwrap();
    let state = |library: &Library| {
        library.db().unwrap().query_row("SELECT updated_at, dirty FROM book_state WHERE book_id=?1", [&id], |r| Ok((r.get::<_, i64>(0)?, r.get::<_, i64>(1)?))).unwrap()
    };
    // As if sent to Drive, with an older date than now.
    library.db().unwrap().execute("UPDATE book_state SET dirty=0, updated_at=5 WHERE book_id=?1", [&id]).unwrap();
    // The book opened where it was, and the same percentage reported again.
    library.save_position(&id, "epubcfi(/6/2!/4/2:0)").unwrap();
    library.set_state(&id, None, Some(10)).unwrap();
    library.set_state(&id, Some("Em leitura"), None).unwrap();
    assert_eq!(state(&library), (5, 0));
    // A real change is newer and goes to Drive.
    library.save_position(&id, "epubcfi(/6/4!/4/2:0)").unwrap();
    assert_eq!(state(&library).1, 1);
    library.db().unwrap().execute("UPDATE book_state SET dirty=0, updated_at=5 WHERE book_id=?1", [&id]).unwrap();
    library.set_state(&id, None, Some(11)).unwrap();
    assert!(state(&library).0 > 5 && state(&library).1 == 1);
}

fn ranking_first(library: &Library) -> String {

    crate::profiles::ranking(library).unwrap()[0].name.clone()
}

#[test]
fn a_book_shows_how_far_the_other_profiles_are() {

    let root = tempfile::tempdir().unwrap();
    let library = Library::open_test(root.path());
    let id = library.stage(&epub(&[])).unwrap();
    library.import(id.clone(), metadata("Livro"), None).unwrap();
    library.set_state(&id, None, Some(42)).unwrap();
    let ana = library.profiles().unwrap().active.clone().unwrap();
    let session = |id: &str, seconds: i64, at: i64| crate::reading_sessions::Session { id: id.into(), started_at: at - seconds * 1000, ended_at: at, seconds, pages: 3, fraction: 0.01 };
    library.record_session(&id, &session("s1", 600, 1_000_000)).unwrap();
    // One profile never opened here and one that has not started the book are left out.
    let bia = crate::profiles::create(&library, "Bia").unwrap();
    crate::profiles::create(&library, "Caio").unwrap();
    crate::profiles::activate(&library, &bia.id).unwrap();
    let others = crate::profiles::others_reading(&library, &id).unwrap();
    assert_eq!(others.len(), 1);
    assert_eq!((others[0].id.as_str(), others[0].progress), (ana.as_str(), Some(42)));
    assert_eq!(others[0].seconds, 600);
    // The ranking, the most first, with the profile in use among them.
    let ranking = crate::profiles::ranking(&library).unwrap();
    let names: Vec<(&str, i64, bool)> = ranking.iter().map(|p| (p.name.as_str(), p.seconds, p.current)).collect();
    assert_eq!(names[..2], [("Teste", 600, false), ("Bia", 0, true)]);
    assert_eq!(ranking.len(), 3);
    library.record_session(&id, &session("s2", 900, 2_000_000)).unwrap();
    assert_eq!(ranking_first(&library), "Bia");
    // Read from Drive, newer than any copy here: the total of Caio.
    let caio = library.profiles().unwrap().visible().into_iter().find(|p| p.name == "Caio").unwrap();
    library.db().unwrap().execute("INSERT INTO other_totals(profile,file_id,version,seconds,last_at) VALUES(?1,'t','m',5000,9)", [&caio.id]).unwrap();
    assert_eq!(ranking_first(&library), "Caio");
    // The profile in use is not among the others.
    library.set_state(&id, Some("Lidos"), Some(100)).unwrap();
    crate::profiles::activate(&library, &ana).unwrap();
    let others = crate::profiles::others_reading(&library, &id).unwrap();
    assert_eq!(others.len(), 1);
    assert_eq!((others[0].name.as_str(), others[0].status.as_deref()), ("Bia", Some("Lidos")));
    // Read from Drive on another device: the newest wins, and the legacy
    // profile is the one whose files have no mark.
    let caio = library.profiles().unwrap().visible().into_iter().find(|p| p.name == "Caio").unwrap();
    library.db().unwrap().execute(
        "INSERT INTO other_states(profile,book_id,file_id,version,status,progress,updated_at) VALUES(?1,?2,'f1','m1',NULL,70,1),(?3,?2,'f2','m2',NULL,10,1)",
        rusqlite::params![caio.id, id, bia.id],
    ).unwrap();
    let others = crate::profiles::others_reading(&library, &id).unwrap();
    let progress = |name: &str| others.iter().find(|o| o.name == name).map(|o| (o.status.clone(), o.progress));
    assert_eq!(progress("Caio"), Some((None, Some(70))));
    // Bia read it to the end on this device, later than the copy from Drive.
    assert_eq!(progress("Bia"), Some((Some("Lidos".into()), Some(100))));
    crate::profiles::activate(&library, &bia.id).unwrap();
    library.db().unwrap().execute(
        "INSERT INTO other_states(profile,book_id,file_id,version,status,progress,updated_at) VALUES('',?1,'f3','m3',NULL,88,?2)",
        rusqlite::params![id, i64::MAX],
    ).unwrap();
    let others = crate::profiles::others_reading(&library, &id).unwrap();
    assert_eq!(others.iter().find(|o| o.id == ana).map(|o| o.progress), Some(Some(88)));
    assert!(crate::profiles::others_reading(&library, "../x").is_err());
}

#[test]
fn the_first_profile_takes_the_library_from_before_profiles() {
    let root = tempfile::tempdir().unwrap();
    let library = Library::open_test(root.path());
    let bytes = epub(&[]);
    let id = library.stage(&bytes).unwrap();
    library.import(id.clone(), metadata("Antigo"), None).unwrap();
    // As the app was before profiles: one database at the root, no profiles.json.
    let first = library.profiles().unwrap().active.clone().unwrap();
    drop(library);
    let folder = crate::profiles::folder_of(root.path(), &first);
    std::fs::rename(folder.join("library.sqlite3"), root.path().join("library.sqlite3")).unwrap();
    std::fs::remove_dir_all(root.path().join("profiles")).unwrap();
    std::fs::remove_file(root.path().join("profiles.json")).unwrap();
    std::fs::remove_file(root.path().join("books").join(format!("{id}.json"))).unwrap();
    let library = Library::open(root.path()).unwrap();
    assert!(library.db().is_err());
    let profile = crate::profiles::create(&library, "Carlos").unwrap();
    assert!(crate::profiles::activate(&library, &profile.id).unwrap());
    assert!(!root.path().join("library.sqlite3").exists());
    assert_eq!(serde_json::to_value(library.list().unwrap()).unwrap()[0]["title"], "Antigo");
    assert!(library.profiles().unwrap().find(&profile.id).unwrap().legacy);
    // Its books are shared with the profiles made after it.
    assert!(root.path().join("books").join(format!("{id}.json")).is_file());
}

#[test]
fn a_book_from_another_profile_makes_the_next_sync_a_full_one() {
    let root = tempfile::tempdir().unwrap();
    let library = Library::open_test(root.path());
    let ana = library.profiles().unwrap().active.clone().unwrap();
    let bia = crate::profiles::create(&library, "Bia").unwrap();
    crate::profiles::activate(&library, &bia.id).unwrap();
    // Bia synced a moment ago and nothing changed on Drive since then.
    library.db().unwrap().execute(
        "INSERT INTO drive_feed(account,token,stale,synced_at) VALUES('a@gmail.com','t',0,?1)", [crate::feed::now_ms()],
    ).unwrap();
    assert_eq!(crate::feed::stale(&library, "a@gmail.com").unwrap(), (0, false));
    // Ana imports a book; opening Bia again brings it from the shared folder,
    // not yet linked to Drive: the shortcut must give way to a full sync.
    crate::profiles::activate(&library, &ana).unwrap();
    let id = library.stage(&epub(&[])).unwrap();
    library.import(id.clone(), metadata("Do outro perfil"), None).unwrap();
    crate::profiles::activate(&library, &bia.id).unwrap();
    assert_eq!(serde_json::to_value(library.list().unwrap()).unwrap()[0]["id"], id.as_str());
    assert_eq!(crate::feed::stale(&library, "a@gmail.com").unwrap().0, 1);
}
