mod http;
mod installer;
pub(crate) mod publish;
pub(crate) mod self_update;
#[cfg(test)]
mod tests;
use crate::Library;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::{
    fs::{self, File},
    io::{Read, Write},
    os::windows::fs::OpenOptionsExt,
    path::{Path, PathBuf},
    sync::Mutex,
};
use tauri::{ipc::Channel, AppHandle, Manager};

fn wide(s: &str) -> Vec<u16> {
    s.encode_utf16().chain([0]).collect()
}
#[derive(Default)]
pub struct Transfers(pub(crate) Mutex<()>);

#[derive(Serialize, Deserialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct Settings {
    directory: PathBuf,
    #[serde(default)]
    install_directory: Option<PathBuf>,
    auto_install: bool,
}

fn default_folder(app: &AppHandle) -> Result<PathBuf, String> {
    app.path()
        .download_dir()
        .map(|p| p.join("Orbit"))
        .map_err(|e| e.to_string())
}
fn settings_path(app: &AppHandle) -> PathBuf {
    app.state::<Library>().1.join("downloads.json")
}
#[tauri::command]
pub fn download_settings(app: AppHandle) -> Result<Settings, String> {
    match fs::read(settings_path(&app)) {
        Ok(bytes) => serde_json::from_slice(&bytes).map_err(|_| "无法读取下载设置".into()),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(Settings {
            directory: default_folder(&app)?,
            install_directory: None,
            auto_install: true,
        }),
        Err(e) => Err(e.to_string()),
    }
}
fn update(app: AppHandle, edit: impl FnOnce(&mut Settings)) -> Result<Settings, String> {
    let state = app.state::<Library>();
    let _guard = state.0.lock().map_err(|_| "设置忙，请重试")?;
    let mut config = download_settings(app.clone())?;
    edit(&mut config);
    let path = settings_path(&app);
    let save_error = |e| format!("无法保存设置到 {}：{e}", path.display());
    let mut tmp = tempfile::NamedTempFile::new_in(&state.1).map_err(save_error)?;
    serde_json::to_writer_pretty(&mut tmp, &config).map_err(|e| e.to_string())?;
    tmp.persist(&path).map_err(|e| save_error(e.error))?;
    Ok(config)
}
#[tauri::command]
pub fn change_auto_install(app: AppHandle, enabled: bool) -> Result<Settings, String> {
    update(app, |s| s.auto_install = enabled)
}
fn partial(folder: &Path) -> std::io::Result<tempfile::NamedTempFile> {
    tempfile::Builder::new()
        .prefix("Orbit-")
        .suffix(".part")
        .make_in(folder, |path| {
            File::options().create_new(true).write(true).open(path)
        })
}
fn check_download(folder: &Path) -> std::io::Result<()> {
    let mut file = partial(folder)?;
    file.write_all(b"Orbit")?;
    file.close()
}
fn folder_error(folder: &Path, error: std::io::Error) -> String {
    let reason = match error.kind() {
        std::io::ErrorKind::PermissionDenied => "Windows 拒绝了星轨的写入请求。".to_string(),
        _ => format!("无法写入（{error}）。"),
    };
    format!("下载目录不可用：{}。{reason}", folder.display())
}

fn check_folder(path: &Path) -> Result<(), String> {
    ensure_dir(path).map_err(|e| format!("下载目录不可用：{e}"))?;
    check_download(path).map_err(|e| folder_error(path, e))
}

#[derive(Serialize)]
pub struct FolderIssue {
    message: String,
    alternative: Option<PathBuf>,
}

fn local_folder(app: &AppHandle) -> PathBuf {
    app.state::<Library>().1.join("Downloads")
}

#[tauri::command]
pub async fn check_download_dir(app: AppHandle) -> Result<Option<FolderIssue>, String> {
    let folder = download_settings(app.clone())?.directory;
    let alternative = local_folder(&app);
    tauri::async_runtime::spawn_blocking(move || {
        check_folder(&folder).err().map(|message| FolderIssue {
            message,
            alternative: (folder != alternative).then_some(alternative),
        })
    })
    .await
    .map_err(|e| e.to_string())
}

#[tauri::command]
pub fn use_local_downloads(app: AppHandle) -> Result<Settings, String> {
    let folder = local_folder(&app);
    check_folder(&folder)?;
    update(app, |s| s.directory = folder)
}
#[tauri::command]
pub async fn choose_directory(
    app: AppHandle,
    install: bool,
    reset: bool,
) -> Result<Settings, String> {
    if reset {
        if install {
            return update(app, |s| s.install_directory = None);
        }
        let default = default_folder(&app)?;
        return update(app, |s| s.directory = default);
    }
    let current = download_settings(app.clone())?;
    let mut picker = rfd::AsyncFileDialog::new().set_title(if install {
        "选择应用安装目录"
    } else {
        "选择安装包下载目录"
    });
    let previous = if install {
        current.install_directory.as_deref()
    } else {
        Some(current.directory.as_path())
    };
    if let Some(folder) = previous.filter(|p| p.is_dir()) {
        picker = picker.set_directory(folder);
    }
    let Some(dir) = picker.pick_folder().await else {
        return Ok(current);
    };
    let path = dir.path().to_owned();
    if install {
        installer::check_root(&path)?;
        // Every application needs its own directory, not write access to the root itself.
        tempfile::Builder::new()
            .prefix("Orbit-")
            .tempdir_in(&path)
            .map_err(|e| format!("无法在 {} 创建应用子目录：{e}", path.display()))?;
        update(app, |s| s.install_directory = Some(path))
    } else {
        // Keep the user's selection even if access is temporarily denied.
        // Only an explicit choice may replace it with a different directory.
        if !path.is_absolute() || !path.is_dir() {
            return Err("请选择有效的文件夹".into());
        }
        update(app, |s| s.directory = path)
    }
}
#[tauri::command]
pub fn open_directory(app: AppHandle, install: bool) -> Result<(), String> {
    let settings = download_settings(app)?;
    let folder = if install {
        settings.install_directory.ok_or("未指定安装目录")?
    } else {
        settings.directory
    };
    ensure_dir(&folder)?;
    show_folder(&folder)
}
fn show_folder(folder: &Path) -> Result<(), String> {
    std::process::Command::new(
        std::env::var_os("SystemRoot")
            .map(PathBuf::from)
            .ok_or("无法定位资源管理器")?
            .join("explorer.exe"),
    )
    .arg(folder)
    .spawn()
    .map(|_| ())
    .map_err(|e| e.to_string())
}
fn ensure_dir(folder: &Path) -> Result<(), String> {
    if !folder.is_absolute() {
        return Err("请选择完整的文件夹路径".into());
    }
    fs::create_dir_all(folder).map_err(|e| format!("无法访问 {}：{e}", folder.display()))
}

#[derive(Deserialize)]
struct Catalog {
    apps: Vec<Release>,
}
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Release {
    name: String,
    id: String,
    version: String,
    extension: String,
    sha256: String,
    bytes: u64,
    can_download: bool,
    published: bool,
}
impl Release {
    fn validate(&self) -> Result<(), String> {
        if !self.can_download
            || !self.published
            || !(1..=2 * 1024 * 1024 * 1024).contains(&self.bytes)
            || self.id.is_empty()
            || self.id.len() > 64
            || !self
                .id
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || b == b'-')
            || self.version.len() > 18
            || self.version.is_empty()
            || !self
                .version
                .bytes()
                .all(|b| b.is_ascii_digit() || b == b'.')
            || !matches!(self.extension.as_str(), "exe" | "msi")
            || self.sha256.len() != 64
            || !self.sha256.bytes().all(|b| b.is_ascii_hexdigit())
        {
            return Err("此安装包不可用，请刷新商店".into());
        }
        Ok(())
    }
}

#[derive(Serialize, Clone)]
pub struct Progress {
    phase: &'static str,
    percent: u32,
}
#[derive(Serialize)]
pub struct Outcome {
    status: &'static str,
    path: PathBuf,
}
fn matches_hash(sha: Sha256, expected: &str) -> bool {
    sha.finalize()
        .iter()
        .map(|b| format!("{b:02x}"))
        .collect::<String>()
        .eq_ignore_ascii_case(expected)
}
#[cfg(test)]
fn stage(
    folder: &Path,
    release: &Release,
    input: impl Read,
    notify: impl FnMut(Progress),
) -> Result<PathBuf, String> {
    let mut source = Some(input);
    transfer(
        folder,
        release,
        |_| source.take().ok_or("流已关闭".into()),
        notify,
        0,
    )
}

fn transfer<R: Read>(
    folder: &Path,
    release: &Release,
    mut connect: impl FnMut(u64) -> Result<R, String>,
    mut notify: impl FnMut(Progress),
    retries: u32,
) -> Result<PathBuf, String> {
    release.validate()?;
    ensure_dir(folder).map_err(|e| format!("下载目录不可用：{e}"))?;
    let mut tmp = partial(folder).map_err(|e| folder_error(folder, e))?;
    let mut sha = Sha256::new();
    let mut buf = vec![0; 128 * 1024];
    let (mut count, mut percent) = (0u64, 0);
    let mut input = None;
    let mut attempts = 0;
    while count < release.bytes {
        if input.is_none() {
            match connect(count) {
                Ok(stream) => input = Some(stream),
                Err(e) if attempts >= retries || count == 0 => return Err(e),
                Err(_) => {}
            }
        }
        let n = match input.as_mut().map_or(Ok(0), |stream| stream.read(&mut buf)) {
            Ok(n) if n > 0 => n,
            _ if attempts < retries => {
                input = None;
                attempts += 1;
                notify(Progress {
                    phase: "retrying",
                    percent,
                });
                std::thread::sleep(std::time::Duration::from_millis(500 * attempts as u64));
                continue;
            }
            _ => return Err("下载中断，请检查连接并重试".into()),
        };
        count += n as u64;
        if count > release.bytes {
            return Err("安装包大小不符".into());
        }
        tmp.write_all(&buf[..n])
            .map_err(|e| folder_error(folder, e))?;
        sha.update(&buf[..n]);
        let next = (100 * count / release.bytes) as u32;
        if next != percent {
            percent = next;
            notify(Progress {
                phase: "downloading",
                percent,
            })
        }
    }
    notify(Progress {
        phase: "verifying",
        percent: 100,
    });
    if count != release.bytes || !matches_hash(sha, &release.sha256) {
        return Err("安装包校验失败，已取消保存和安装".into());
    }
    tmp.as_file().sync_all().map_err(|e| e.to_string())?;
    let stem = if release.id == "orbit-shelf" {
        format!("Orbit_{}_x64-setup", release.version)
    } else {
        format!("orbit-{}-{}", release.id, release.version)
    };
    for i in 0..1000 {
        let suffix = if i == 0 {
            String::new()
        } else {
            format!(" ({i})")
        };
        let dest = folder.join(format!("{stem}{suffix}.{}", release.extension));
        match tmp.persist_noclobber(&dest) {
            Ok(_) => return Ok(dest),
            Err(e) if e.error.kind() == std::io::ErrorKind::AlreadyExists => tmp = e.file,
            Err(e) => return Err(folder_error(folder, e.error)),
        }
    }
    Err("同名文件过多，请清理下载目录".into())
}

fn verified_file(path: &Path, r: &Release) -> Result<(File, installer::Kind), String> {
    // Allow other readers (including the installer) but no changes or replacement during launch.
    let mut file = File::options()
        .read(true)
        .share_mode(1)
        .open(path)
        .map_err(|e| e.to_string())?;
    let mut head = vec![0; r.bytes.min(1024 * 1024) as usize];
    file.read_exact(&mut head).map_err(|e| e.to_string())?;
    let mut sha = Sha256::new();
    sha.update(&head);
    let mut buf = vec![0; 128 * 1024];
    loop {
        let n = file.read(&mut buf).map_err(|e| e.to_string())?;
        if n == 0 {
            break;
        }
        sha.update(&buf[..n])
    }
    if !matches_hash(sha, &r.sha256) {
        return Err("文件已改变，已阻止安装".into());
    }
    Ok((file, installer::detect(&r.extension, &head)?))
}

#[tauri::command]
pub async fn fetch_package(
    app: AppHandle,
    origin: String,
    id: String,
    version: String,
    sha256: String,
    token: Option<String>,
    progress: Channel<Progress>,
) -> Result<Outcome, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let state = app.state::<Transfers>();
        let _guard = state.0.try_lock().map_err(|_| "已有应用任务正在进行")?;
        let settings = download_settings(app.clone())?;
        let client = http::Client::new(&origin)?;
        let catalog: Catalog = serde_json::from_reader(
            client
                .get("/api/store", token.as_deref())?
                .take(4 * 1024 * 1024),
        )
        .map_err(|_| "无法读取商店清单")?;
        let release = catalog
            .apps
            .iter()
            .find(|r| r.id == id && r.version == version && r.sha256 == sha256)
            .ok_or("安装包信息已更新，请刷新商店")?;
        release.validate()?;
        let url = format!("/api/apps/{id}/download?version={version}");
        let path = transfer(
            &settings.directory,
            release,
            |offset| client.get_from(&url, token.as_deref(), offset),
            |p| {
                let _ = progress.send(p);
            },
            3,
        )?;
        let status = if settings.auto_install {
            let (_guard, kind) = verified_file(&path, release)?;
            let _ = progress.send(Progress {
                phase: "installing",
                percent: 100,
            });
            let root = settings.install_directory.as_deref();
            let target = if kind == installer::Kind::Nsis {
                root.and_then(|dir| crate::installed::Target::before(dir, &id))
            } else {
                None
            };
            let status = installer::install(&path, kind, root, release)?;
            if status == "installed" {
                app.state::<crate::installed::Launchers>().installed(
                    &id,
                    &release.name,
                    &version,
                    target,
                );
            }
            status
        } else {
            "saved"
        };
        Ok(Outcome { status, path })
    })
    .await
    .map_err(|e| e.to_string())?
}
