use super::{download_settings, http, show_folder, transfer, Progress, Release, Transfers};
use serde::Deserialize;
use std::{
    io::Read,
    path::{Path, PathBuf},
    sync::Mutex,
};
use tauri::{ipc::Channel, AppHandle, Manager};

#[derive(Default)]
pub struct SavedUpdate(Mutex<Option<PathBuf>>);

#[derive(Deserialize)]
struct GithubRelease {
    tag_name: String,
    prerelease: bool,
    draft: bool,
    assets: Vec<Asset>,
}

#[derive(Deserialize)]
struct Asset {
    name: String,
    state: String,
    size: u64,
    digest: Option<String>,
}

fn numbers(version: &str) -> Result<[u32; 3], String> {
    let invalid = "星轨版本号无效";
    if version.len() > 18 || !version.bytes().all(|b| b.is_ascii_digit() || b == b'.') {
        return Err(invalid.into());
    }
    let mut parts = version.split('.');
    let mut result = [0; 3];
    for n in &mut result {
        *n = parts.next().ok_or(invalid)?.parse().map_err(|_| invalid)?;
    }
    if parts.next().is_some() {
        return Err(invalid.into());
    }
    Ok(result)
}

// Re-read the official release in native code. Neither a file URL nor a
// checksum nor a destination can be selected by the webview.
fn metadata(json: impl Read, current: &str, version: &str) -> Result<Release, String> {
    if numbers(version)? <= numbers(current)? {
        return Err("此版本不高于当前版本，请重新检查更新".into());
    }
    let latest: GithubRelease =
        serde_json::from_reader(json).map_err(|_| "无法读取 GitHub 版本信息，请稍后再试")?;
    if latest.draft || latest.prerelease || latest.tag_name != format!("v{version}") {
        return Err("最新版本已变化，请重新检查更新".into());
    }
    let filename = format!("Orbit_{version}_x64-setup.exe");
    let asset = latest
        .assets
        .into_iter()
        .find(|a| a.name == filename && a.state == "uploaded")
        .ok_or("未找到正式版 Windows x64 安装包")?;
    let digest = asset
        .digest
        .as_deref()
        .and_then(|d| d.strip_prefix("sha256:"))
        .ok_or("GitHub 未提供安装包校验值，请稍后再试")?;
    let release = Release {
        id: "orbit-shelf".into(),
        name: "Orbit 星轨".into(),
        version: version.into(),
        bytes: asset.size,
        extension: "exe".into(),
        sha256: digest.into(),
        published: true,
        can_download: true,
    };
    release.validate()?;
    Ok(release)
}

fn fetch(
    folder: &Path,
    current: &str,
    version: &str,
    notify: impl FnMut(Progress),
) -> Result<PathBuf, String> {
    let release = metadata(http::github_latest()?, current, version)?;
    transfer(
        folder,
        &release,
        |offset| http::github_installer(version, offset),
        notify,
        3,
    )
}

#[tauri::command]
pub async fn download_orbit_update(
    app: AppHandle,
    version: String,
    progress: Channel<Progress>,
) -> Result<PathBuf, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let state = app.state::<Transfers>();
        let _guard = state
            .0
            .try_lock()
            .map_err(|_| "已有应用任务正在进行，请稍后再试")?;
        let folder = download_settings(app.clone())?.directory;
        let path = fetch(&folder, env!("CARGO_PKG_VERSION"), &version, |p| {
            let _ = progress.send(p);
        })?;
        *app.state::<SavedUpdate>()
            .0
            .lock()
            .map_err(|_| "无法记录下载位置")? = Some(folder);
        Ok(path)
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub fn open_orbit_update_folder(app: AppHandle) -> Result<(), String> {
    let saved = app.state::<SavedUpdate>();
    let target = saved.0.lock().map_err(|_| "无法读取下载位置")?;
    let folder = target
        .as_deref()
        .filter(|p| p.is_dir())
        .ok_or("下载目录不存在，请重新下载")?;
    show_folder(folder)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn only_exact_newer_stable_package_with_sha256() {
        let mut data = json!({
            "tag_name":"v0.2.0", "draft":false, "prerelease":false,
            "assets":[{"name":"Orbit_0.2.0_x64-setup.exe", "state":"uploaded",
                "size":3072107, "digest":format!("sha256:{}", "a".repeat(64))}]
        });
        let parse = |v: &serde_json::Value, current, version| {
            metadata(v.to_string().as_bytes(), current, version)
        };
        let release = parse(&data, "0.1.9", "0.2.0").unwrap();
        assert_eq!(release.bytes, 3072107);
        assert_eq!(release.sha256, "a".repeat(64));
        for invalid in ["0.2", "0.2.0.0", "../0.2.0", "0.2.0?", "0.2.1", "0.1.9"] {
            assert!(parse(&data, "0.1.8", invalid).is_err());
        }
        for current in ["0.2.0", "1.0.0", "0.3.0"] {
            assert!(parse(&data, current, "0.2.0").is_err());
        }
        for key in ["draft", "prerelease"] {
            data[key] = json!(true);
            assert!(parse(&data, "0.1.9", "0.2.0").is_err());
            data[key] = json!(false);
        }
        for (key, value) in [
            ("digest", json!(null)),
            ("digest", json!("sha256:bad")),
            ("size", json!(0)),
            ("state", json!("pending")),
            ("name", json!("other.exe")),
        ] {
            let mut changed = data.clone();
            changed["assets"][0][key] = value;
            assert!(parse(&changed, "0.1.9", "0.2.0").is_err());
        }
    }

    #[test]
    #[ignore = "Explicit live GitHub download into a temporary test directory; never runs the installer"]
    fn live_github_download() {
        let dir =
            tempfile::tempdir_in(Path::new(env!("CARGO_MANIFEST_DIR")).join("target")).unwrap();
        let latest: GithubRelease =
            serde_json::from_reader(http::github_latest().unwrap()).unwrap();
        let version = latest.tag_name.strip_prefix('v').unwrap();
        let mut steps = Vec::new();
        let path = fetch(dir.path(), "0.0.0", version, |p| steps.push(p)).unwrap();
        assert_eq!(
            path,
            dir.path().join(format!("Orbit_{version}_x64-setup.exe"))
        );
        assert!(steps
            .iter()
            .any(|p| p.phase == "downloading" && p.percent > 0));
        assert_eq!(steps.last().unwrap().phase, "verifying");
        let bytes = std::fs::read(&path).unwrap();
        assert!(bytes.starts_with(b"MZ"));
        use sha2::Digest;
        println!(
            "Verified {version}: {} bytes, SHA-256 {}",
            bytes.len(),
            sha2::Sha256::digest(&bytes)
                .iter()
                .map(|b| format!("{b:02x}"))
                .collect::<String>()
        );
    }
}
