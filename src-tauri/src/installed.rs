//! Resolve launchers from verified local records, falling back to Windows registrations. Never treat the
//! downloaded package, an uninstall command, or a webview-supplied path as a launcher.
mod database;
pub mod uninstall;
pub(crate) use database::Target;
use database::{Database, Record};
use serde::Deserialize;
use std::sync::Arc;
use std::{
    collections::HashMap,
    path::{Component, Path, PathBuf, Prefix},
    sync::Mutex,
};
use winreg::{enums::*, RegKey};

#[derive(Deserialize, Clone)]
pub struct App {
    id: String,
    name: String,
}

#[derive(Clone)]
pub struct Launchers {
    file: PathBuf,
    paths: Arc<Mutex<HashMap<String, Record>>>,
}

impl Launchers {
    pub fn new(dir: &Path) -> Self {
        Self {
            file: dir.join("installations.sqlite3"),
            paths: Default::default(),
        }
    }
    pub(crate) fn installed(&self, id: &str, name: &str, version: &str, target: Option<Target>) {
        let Ok(mut paths) = self.paths.lock() else {
            return;
        };
        paths.remove(id);
        let app = App {
            id: id.into(),
            name: name.into(),
        };
        if let Err(e) = Database::open(&self.file)
            .and_then(|db| database::after_install(&db, &app, version, target, &entries()))
        {
            eprintln!("安装记录保存失败: {e}");
        }
    }
}

#[derive(Default)]
struct Entry {
    key: String,
    name: String,
    version: String,
    folder: PathBuf,
    icon: PathBuf,
    uninstall: String,
    msi: bool,
    no_remove: bool,
}

fn normalize(value: &str) -> String {
    value
        .chars()
        .filter(|c| c.is_alphanumeric())
        .flat_map(char::to_lowercase)
        .collect()
}

fn icon_path(value: &str) -> PathBuf {
    let path = value
        .rsplit_once(',')
        .filter(|(_, i)| i.trim().parse::<i32>().is_ok())
        .map(|(p, _)| p)
        .unwrap_or(value);
    PathBuf::from(path.trim().trim_matches('"'))
}

fn entries() -> Vec<Entry> {
    let mut result = Vec::new();
    for (hive, view) in [
        (HKEY_CURRENT_USER, 0),
        (HKEY_LOCAL_MACHINE, KEY_WOW64_64KEY),
        (HKEY_LOCAL_MACHINE, KEY_WOW64_32KEY),
    ] {
        let Ok(root) = RegKey::predef(hive).open_subkey_with_flags(
            r"Software\Microsoft\Windows\CurrentVersion\Uninstall",
            KEY_READ | view,
        ) else {
            continue;
        };
        for key in root.enum_keys().flatten() {
            let Ok(app) = root.open_subkey_with_flags(&key, KEY_READ | view) else {
                continue;
            };
            let get = |field: &str| app.get_value::<String, _>(field).unwrap_or_default();
            let icon = icon_path(&get("DisplayIcon"));
            let folder = PathBuf::from(get("InstallLocation").trim().trim_matches('"'));
            if icon.as_os_str().is_empty() && folder.as_os_str().is_empty() {
                continue;
            }
            result.push(Entry {
                key,
                name: get("DisplayName"),
                version: get("DisplayVersion"),
                folder,
                icon,
                uninstall: get("UninstallString"),
                msi: app.get_value::<u32, _>("WindowsInstaller").ok() == Some(1),
                no_remove: app.get_value::<u32, _>("NoRemove").ok() == Some(1),
            });
        }
    }
    result
}

fn local(path: &Path) -> bool {
    path.is_absolute()
        && matches!(path.components().next(),Some(Component::Prefix(p)) if matches!(p.kind(),Prefix::Disk(_)))
        && !path.components().any(|c| matches!(c, Component::ParentDir))
}
fn stem(path: &Path) -> String {
    normalize(
        path.file_stem()
            .and_then(|s| s.to_str())
            .unwrap_or_default(),
    )
}
fn launchable(path: &Path) -> bool {
    let name = stem(path);
    ![
        "unins",
        "uninstall",
        "卸载",
        "setup",
        "installer",
        "update",
        "crashreport",
    ]
    .iter()
    .any(|p| name.starts_with(p))
        && !name.ends_with("setup")
        && !name.ends_with("uninstaller")
        && local(path)
        && crate::executable(path)
}

fn resolve(app: &App, list: &[Entry]) -> Option<(PathBuf, String)> {
    let folder_name = format!("Orbit-{}", app.id);
    let name = normalize(&app.name);
    let slug = normalize(app.id.strip_prefix("devstore-").unwrap_or(&app.id));
    if slug.is_empty() || name.is_empty() {
        return None;
    }
    let matches = |s: &str| s == slug || s == name;
    // A bilingual store title may append a Chinese subtitle to the Windows brand.
    let brand = app
        .name
        .trim()
        .split_once(char::is_whitespace)
        .filter(|(prefix, suffix)| {
            prefix.is_ascii()
                && suffix
                    .trim_start()
                    .starts_with(|ch: char| ('\u{3400}'..='\u{9fff}').contains(&ch))
        })
        .map(|(prefix, _)| normalize(prefix))
        .filter(|s| s.len() >= 4);
    let mut candidates = Vec::new();
    for entry in list {
        let folder = if local(&entry.folder) {
            &entry.folder as &Path
        } else if local(&entry.icon) {
            let Some(p) = entry.icon.parent() else {
                continue;
            };
            p
        } else {
            continue;
        };
        let dedicated = folder
            .file_name()
            .is_some_and(|s| s.eq_ignore_ascii_case(std::ffi::OsStr::new(&folder_name)));
        let icon_matches = matches(&stem(&entry.icon));
        let bilingual = brand.as_ref().is_some_and(|b| {
            *b == normalize(&entry.name) && (*b == normalize(&entry.key) || *b == stem(&entry.icon))
        });
        let rank = if dedicated {
            3
        } else if icon_matches {
            2
        } else if matches(&normalize(&entry.name)) || matches(&normalize(&entry.key)) {
            1
        } else if bilingual {
            0
        } else {
            continue;
        };
        let path = if entry
            .icon
            .parent()
            .is_some_and(|p| p.as_os_str().eq_ignore_ascii_case(folder.as_os_str()))
            && launchable(&entry.icon)
        {
            entry.icon.clone()
        } else {
            // Some installers register an .ico file. Only accept an unambiguous
            // executable with the expected product name in that install folder.
            let Ok(files) = folder.read_dir() else {
                continue;
            };
            let mut found = files.flatten().map(|f| f.path()).filter(|p| {
                (matches(&stem(p)) || (bilingual && brand.as_ref() == Some(&stem(p))))
                    && launchable(p)
            });
            let Some(exe) = found.next() else { continue };
            if found.next().is_some() {
                continue;
            }
            exe
        };
        candidates.push((rank, path, entry.version.clone()));
    }
    let best = candidates.iter().map(|c| c.0).max()?;
    let mut top = candidates.into_iter().filter(|c| c.0 == best);
    let (_, path, version) = top.next()?;
    if top.any(|(_, p, _)| !p.as_os_str().eq_ignore_ascii_case(path.as_os_str())) {
        return None;
    }
    Some((path, version))
}

#[tauri::command]
pub async fn installed_apps(
    apps: Vec<App>,
    state: tauri::State<'_, Launchers>,
) -> Result<HashMap<String, String>, String> {
    let state = state.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        let mut paths = state.paths.lock().map_err(|_| "无法更新应用列表")?;
        let db = Database::open(&state.file)
            .map_err(|e| eprintln!("安装数据库暂不可用: {e}"))
            .ok();
        let mut list = None;
        let mut versions = HashMap::new();
        paths.clear();
        for app in apps {
            if let Some(record) = database::find(db.as_ref(), &app, || {
                resolve(&app, list.get_or_insert_with(entries))
            }) {
                versions.insert(app.id.clone(), record.version.clone());
                paths.insert(app.id, record);
            }
        }
        Ok(versions)
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn open_installed(id: String, state: tauri::State<'_, Launchers>) -> Result<(), String> {
    let state = state.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        let missing = "未找到已安装的程序，请刷新应用列表";
        let paths = state.paths.lock().map_err(|_| missing)?;
        let record = paths.get(&id).filter(|r| r.current()).ok_or(missing)?;
        crate::launch(&record.path)
    })
    .await
    .map_err(|e| e.to_string())?
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;

    fn sample() -> App {
        App {
            id: "devstore-lulu-meter".into(),
            name: "噜噜能量屋".into(),
        }
    }

    #[test]
    #[ignore = "optional read-only check against an installed Windows application"]
    fn registered_app() {
        let Ok(id) = std::env::var("ORBIT_TEST_APP_ID") else {
            return;
        };
        let app = App {
            id,
            name: std::env::var("ORBIT_TEST_APP_NAME").unwrap(),
        };
        let dir =
            tempfile::tempdir_in(Path::new(env!("CARGO_MANIFEST_DIR")).join("target")).unwrap();
        let file = dir.path().join("installations.sqlite3");
        let db = Database::open(&file).unwrap();
        database::find(Some(&db), &app, || resolve(&app, &entries()))
            .expect("Windows launcher not found");
        drop(db);
        let db = Database::open(&file).unwrap();
        let Record { path, version, .. } =
            database::find(Some(&db), &app, || panic!("registry not required")).unwrap();
        assert_eq!(
            path,
            PathBuf::from(std::env::var_os("ORBIT_TEST_APP_EXE").unwrap())
        );
        assert_eq!(version, std::env::var("ORBIT_TEST_APP_VERSION").unwrap());
    }

    #[test]
    fn bilingual_title_checks_registration() {
        let base =
            tempfile::tempdir_in(Path::new(env!("CARGO_MANIFEST_DIR")).join("target")).unwrap();
        let exe = base.path().join("desk-buddies.exe");
        fs::write(&exe, b"fixture").unwrap();
        let app = App {
            id: "unique-id".into(),
            name: "DeskBuddies 桌面小人".into(),
        };
        let mut entry = Entry {
            name: "DeskBuddies".into(),
            icon: exe.clone(),
            ..Entry::default()
        };
        assert_eq!(resolve(&app, std::slice::from_ref(&entry)).unwrap().0, exe);
        entry.name = "DeskBuddies Pro".into();
        assert!(resolve(&app, &[entry]).is_none());
    }

    #[test]
    fn existing_installation_and_removal() {
        let base =
            tempfile::tempdir_in(Path::new(env!("CARGO_MANIFEST_DIR")).join("target")).unwrap();
        let folder = base.path().join("Orbit-devstore-lulu-meter");
        fs::create_dir(&folder).unwrap();
        let exe = folder.join("lulu-meter.exe");
        fs::write(&exe, b"fixture").unwrap();
        let entry = Entry {
            name: "噜噜能量屋 LuluMeter".into(),
            version: "0.1.0".into(),
            icon: icon_path(&format!(r#""{}",0"#, exe.display())),
            folder,
            ..Entry::default()
        };
        let entries = [entry];
        assert_eq!(
            resolve(&sample(), &entries),
            Some((exe.clone(), "0.1.0".into()))
        );
        fs::remove_file(&exe).unwrap();
        assert!(resolve(&sample(), &entries).is_none());
    }

    #[test]
    fn excludes_uninstallers_and_ambiguous_entries() {
        let base =
            tempfile::tempdir_in(Path::new(env!("CARGO_MANIFEST_DIR")).join("target")).unwrap();
        let entry = |name: &str| {
            let icon = base.path().join(name);
            fs::write(&icon, b"fixture").unwrap();
            Entry {
                icon,
                name: sample().name,
                ..Entry::default()
            }
        };
        assert!(resolve(&sample(), &[entry("uninstall.exe"), entry("setup.exe")]).is_none());
        assert!(resolve(&sample(), &[entry("one.exe"), entry("two.exe")]).is_none());
        assert!(resolve(&sample(), &[entry("one.exe")]).is_some());
    }
}
