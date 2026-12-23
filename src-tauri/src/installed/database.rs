use super::{launchable, resolve, App, Entry};
use rusqlite::{params, Connection, OptionalExtension};
use std::{
    os::windows::fs::MetadataExt,
    path::{Path, PathBuf},
    time::Duration,
};

const ORIGIN: &str = env!("ORBIT_API");

#[derive(Clone, Debug, PartialEq)]
pub(super) struct Record {
    pub path: PathBuf,
    pub version: String,
    size: i64,
    modified: i64,
}

impl Record {
    pub fn read(path: PathBuf, version: String) -> Option<Self> {
        if !launchable(&path) {
            return None;
        }
        let meta = path.metadata().ok()?;
        Some(Self {
            path,
            version,
            size: meta.file_size() as i64,
            modified: meta.last_write_time() as i64,
        })
    }
    pub fn current(&self) -> bool {
        Self::read(self.path.clone(), self.version.clone()).as_ref() == Some(self)
    }
}

pub(super) struct Database(Connection);
impl Database {
    pub fn open(path: &Path) -> rusqlite::Result<Self> {
        let db = Connection::open(path)?;
        db.busy_timeout(Duration::from_secs(2))?;
        db.execute_batch(
            "CREATE TABLE IF NOT EXISTS installations (
            origin TEXT NOT NULL, app_id TEXT NOT NULL, executable TEXT NOT NULL,
            version TEXT NOT NULL, size INTEGER NOT NULL, modified INTEGER NOT NULL,
            PRIMARY KEY(origin,app_id)
        )",
        )?;
        Ok(Self(db))
    }
    fn get(&self, id: &str) -> rusqlite::Result<Option<Record>> {
        self.0.query_row(
            "SELECT executable,version,size,modified FROM installations WHERE origin=? AND app_id=?",
            params![ORIGIN,id],
            |row| Ok(Record{
                path: PathBuf::from(row.get::<_,String>(0)?),
                version: row.get(1)?,
                size: row.get(2)?,
                modified: row.get(3)?,
            }),
        ).optional()
    }
    pub fn save(&self, id: &str, r: &Record) -> rusqlite::Result<()> {
        self.0.execute(
            "INSERT OR REPLACE INTO installations(origin,app_id,executable,version,size,modified)
             VALUES (?,?,?,?,?,?)",
            params![
                ORIGIN,
                id,
                r.path.to_string_lossy(),
                r.version,
                r.size,
                r.modified
            ],
        )?;
        Ok(())
    }
}

pub(super) fn find(
    db: Option<&Database>,
    app: &App,
    registry: impl FnOnce() -> Option<(PathBuf, String)>,
) -> Option<Record> {
    let old = db.and_then(|db| {
        db.get(&app.id).unwrap_or_else(|e| {
            eprintln!("读取安装记录失败: {e}");
            None
        })
    });
    if let Some(r) = &old {
        if r.current() {
            return old;
        }
    }
    let found = registry().and_then(|(path, version)| Record::read(path, version));
    if let Some(db) = db {
        let result = match &found {
            Some(r) => db.save(&app.id, r),
            None if old.is_some() => {
                db.0.execute(
                    "DELETE FROM installations WHERE origin=? AND app_id=?",
                    params![ORIGIN, app.id],
                )
                .map(|_| ())
            }
            None => Ok(()),
        };
        if let Err(e) = result {
            eprintln!("更新安装记录失败: {e}")
        }
    }
    found
}

// Accept an unregistered launcher only inside the dedicated NSIS directory,
// and only when the installer created or replaced exactly one viable program.
pub(crate) struct Target {
    directory: PathBuf,
    before: Vec<Record>,
}
impl Target {
    fn files(dir: &Path) -> Option<Vec<Record>> {
        let mut files = Vec::new();
        for entry in dir.read_dir().ok()? {
            let path = entry.ok()?.path();
            if let Some(r) = Record::read(path, String::new()) {
                files.push(r)
            }
        }
        Some(files)
    }
    pub fn before(root: &Path, id: &str) -> Option<Self> {
        let directory = root.join(format!("Orbit-{id}"));
        let before = if directory.try_exists().ok()? {
            Self::files(&directory)?
        } else {
            Vec::new()
        };
        Some(Self { directory, before })
    }
    fn created(&self, version: &str) -> Option<Record> {
        let files = Self::files(&self.directory)?;
        let [r] = files.as_slice() else { return None };
        if self.before.contains(r) {
            return None;
        }
        Some(Record {
            version: version.into(),
            ..r.clone()
        })
    }
}

pub(super) fn after_install(
    db: &Database,
    app: &App,
    version: &str,
    target: Option<Target>,
    list: &[Entry],
) -> rusqlite::Result<()> {
    let record = target.and_then(|t| t.created(version)).or_else(|| {
        let (path, registered) = resolve(app, list)?;
        Record::read(
            path,
            if registered.is_empty() {
                version.into()
            } else {
                registered
            },
        )
    });
    if let Some(record) = record {
        db.save(&app.id, &record)?
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;

    fn scratch() -> tempfile::TempDir {
        tempfile::tempdir_in(Path::new(env!("CARGO_MANIFEST_DIR")).join("target")).unwrap()
    }
    fn app() -> App {
        App {
            id: "stable-id".into(),
            name: "DeskBuddies 桌面小人".into(),
        }
    }

    #[test]
    fn import_survives_restart_and_rename_without_registry() {
        let dir = scratch();
        let dbfile = dir.path().join("记录.sqlite3");
        let exe = dir.path().join("desk-buddies.exe");
        fs::write(&exe, b"fixture").unwrap();
        let mut item = app();
        {
            let db = Database::open(&dbfile).unwrap();
            let list = [Entry {
                name: "DeskBuddies".into(),
                icon: exe.clone(),
                version: "0.2.0".into(),
                ..Default::default()
            }];
            assert_eq!(
                find(Some(&db), &item, || resolve(&item, &list))
                    .unwrap()
                    .path,
                exe
            );
        }
        item.name = "全新名称".into();
        let db = Database::open(&dbfile).unwrap();
        let record = find(Some(&db), &item, || {
            panic!("cache hit should not consult Windows")
        })
        .unwrap();
        assert_eq!(record.version, "0.2.0");
        assert_eq!(record.path, exe);
        item.id = "different-id".into();
        assert!(find(Some(&db), &item, || None).is_none());
    }

    #[test]
    fn repair_move_upgrade_and_uninstall() {
        let dir = scratch();
        let db = Database::open(&dir.path().join("db")).unwrap();
        let exe = dir.path().join("app.exe");
        let moved = dir.path().join("new.exe");
        fs::write(&exe, b"one").unwrap();
        let old = find(Some(&db), &app(), || Some((exe.clone(), "1".into()))).unwrap();
        fs::rename(&exe, &moved).unwrap();
        assert!(!old.current());
        let new = find(Some(&db), &app(), || Some((moved.clone(), "2".into()))).unwrap();
        assert_eq!(db.get(&app().id).unwrap().unwrap().path, moved);
        fs::write(&moved, b"replacement").unwrap();
        assert!(!new.current());
        assert_eq!(
            find(Some(&db), &app(), || Some((moved.clone(), "3".into())))
                .unwrap()
                .version,
            "3"
        );
        fs::remove_file(moved).unwrap();
        assert!(find(Some(&db), &app(), || None).is_none());
        assert!(db.get(&app().id).unwrap().is_none());
    }

    #[test]
    fn dedicated_install_requires_one_new_launcher() {
        let dir = scratch();
        let db = Database::open(&dir.path().join("db")).unwrap();
        let root = dir.path();
        let target = Target::before(root, &app().id);
        let folder = root.join("Orbit-stable-id");
        fs::create_dir(&folder).unwrap();
        fs::write(folder.join("uninstall.exe"), b"ignored").unwrap();
        fs::write(folder.join("main.exe"), b"app").unwrap();
        after_install(&db, &app(), "1.2.0", target, &[]).unwrap();
        let cached = find(Some(&db), &app(), || panic!("no registry")).unwrap();
        assert_eq!(cached.path, folder.join("main.exe"));
        assert_eq!(cached.version, "1.2.0");
        let unchanged = Target::before(root, &app().id).unwrap();
        assert!(unchanged.created("2").is_none());
        fs::write(folder.join("helper.exe"), b"other").unwrap();
        assert!(unchanged.created("2").is_none());
    }
}
