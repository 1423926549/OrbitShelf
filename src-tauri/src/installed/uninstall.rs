//! Only use the machine's registration tied to the current launcher.
//! Never evaluate an uninstall command line or delete an application's files.
use super::{entries, Entry, Launchers};
use serde::{Deserialize, Serialize};
use std::{
    path::{Path, PathBuf},
    process::Command,
};
use tauri::Manager;

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Plan {
    name: String,
    path: PathBuf,
    version: String,
    direct: bool,
}

#[derive(Debug, PartialEq)]
enum Method {
    Msi(String),
    Exe(PathBuf),
    Settings,
}

fn same(a: &Path, b: &Path) -> bool {
    a.as_os_str().eq_ignore_ascii_case(b.as_os_str())
}

fn product_code(key: &str) -> bool {
    key.len() == 38
        && key.bytes().enumerate().all(|(i, b)| match i {
            0 => b == b'{',
            37 => b == b'}',
            9 | 14 | 19 | 24 => b == b'-',
            _ => b.is_ascii_hexdigit(),
        })
}

fn choose(path: &Path, list: &[Entry]) -> (String, Method) {
    let fallback = || (String::new(), Method::Settings);
    let Some(dir) = path.parent().filter(|p| p.parent().is_some()) else {
        return fallback();
    };
    let mut matching = list.iter().filter(|e| {
        same(&e.icon, path)
            || (same(&e.folder, dir)
                && !e
                    .icon
                    .extension()
                    .is_some_and(|s| s.eq_ignore_ascii_case("exe")))
    });
    let Some(entry) = matching.next() else {
        return fallback();
    };
    if matching.next().is_some() || entry.no_remove || entry.name.trim().is_empty() {
        return fallback();
    }
    let name = entry.name.clone();
    if entry.msi && product_code(&entry.key) {
        return (name, Method::Msi(entry.key.clone()));
    }
    let raw = entry.uninstall.trim();
    let candidate = PathBuf::from(
        raw.strip_prefix('"')
            .and_then(|s| s.strip_suffix('"'))
            .unwrap_or(raw),
    );
    let file = candidate
        .file_name()
        .unwrap_or_default()
        .to_string_lossy()
        .to_ascii_lowercase();
    let standard = matches!(file.as_str(), "uninstall.exe" | "uninst.exe")
        || file
            .strip_prefix("unins")
            .and_then(|s| s.strip_suffix(".exe"))
            .is_some_and(|n| n.len() == 3 && n.bytes().all(|b| b.is_ascii_digit()));
    if standard
        && !same(&candidate, path)
        && candidate.parent().is_some_and(|p| same(p, dir))
        && candidate
            .symlink_metadata()
            .is_ok_and(|meta| meta.file_type().is_file())
    {
        return (name, Method::Exe(candidate));
    }
    (name, Method::Settings)
}

fn resolve(state: &Launchers, id: &str) -> Result<(Plan, Method), String> {
    let record = state
        .paths
        .lock()
        .map_err(|_| "无法读取安装记录")?
        .get(id)
        .filter(|r| r.current())
        .cloned()
        .ok_or("应用安装状态已变化，请刷新后重试")?;
    let is_store =
        id == "orbit-shelf" || std::env::current_exe().is_ok_and(|p| same(&p, &record.path));
    let (name, method) = if is_store {
        ("Orbit 星轨".into(), Method::Settings)
    } else {
        choose(&record.path, &entries())
    };
    Ok((
        Plan {
            name,
            path: record.path,
            version: record.version,
            direct: method != Method::Settings,
        },
        method,
    ))
}

#[tauri::command]
pub async fn uninstall_plan(
    id: String,
    state: tauri::State<'_, Launchers>,
) -> Result<Plan, String> {
    let state = state.inner().clone();
    tauri::async_runtime::spawn_blocking(move || resolve(&state, &id).map(|pair| pair.0))
        .await
        .map_err(|e| e.to_string())?
}

fn settings() -> Result<&'static str, String> {
    use windows_sys::Win32::UI::{Shell::ShellExecuteW, WindowsAndMessaging::SW_SHOWNORMAL};
    let result = unsafe {
        ShellExecuteW(
            std::ptr::null_mut(),
            windows_sys::w!("open"),
            windows_sys::w!("ms-settings:appsfeatures"),
            std::ptr::null(),
            std::ptr::null(),
            SW_SHOWNORMAL,
        )
    };
    if result as isize <= 32 {
        return Err("请在 Windows 设置 → 应用 → 已安装的应用中卸载".into());
    }
    Ok("settings")
}

#[tauri::command]
pub async fn uninstall_app(
    app: tauri::AppHandle,
    id: String,
    confirmed: Plan,
) -> Result<&'static str, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let transfers = app.state::<crate::downloads::Transfers>();
        let _guard = transfers.0.try_lock().map_err(|_| "已有应用任务正在进行")?;
        let (plan, method) = resolve(&app.state::<Launchers>(), &id)?;
        if confirmed != plan {
            return Err("卸载信息已变化，请重新确认".into());
        }
        let mut command = match method {
            Method::Settings => return settings(),
            Method::Exe(path) => Command::new(path),
            Method::Msi(code) => {
                let root = std::env::var_os("SystemRoot").ok_or("无法定位 Windows Installer")?;
                let mut cmd = Command::new(PathBuf::from(root).join(r"System32\msiexec.exe"));
                cmd.args(["/x", &code, "/norestart"]);
                cmd
            }
        };
        // Keep the manufacturer's uninstall UI. Some uninstallers restart from a
        // temporary copy, so even exit code zero means only that the wizard ran.
        match command.status() {
            Ok(status) => match status.code() {
                Some(0) => Ok("started"),
                Some(1602) => Ok("cancelled"),
                Some(3010 | 1641) => Ok("restart"),
                _ => Err(format!("卸载程序未正常完成（{status}）")),
            },
            Err(e) if e.raw_os_error() == Some(740) => settings(),
            Err(e) if e.raw_os_error() == Some(1223) => Ok("cancelled"),
            Err(e) => Err(format!("无法启动卸载程序，{e}")),
        }
    })
    .await
    .map_err(|e| e.to_string())?
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn safe_exe_or_system_settings() {
        let dir = tempfile::tempdir().unwrap();
        let app = dir.path().join("DeskBuddies.exe");
        let uninstaller = dir.path().join("uninstall.exe");
        std::fs::write(&uninstaller, b"test only").unwrap();
        let entry = |cmd: String| Entry {
            name: "DeskBuddies".into(),
            icon: app.clone(),
            uninstall: cmd,
            ..Default::default()
        };
        let cmd = format!("\"{}\"", uninstaller.display());
        assert_eq!(
            choose(&app, &[entry(cmd.clone())]).1,
            Method::Exe(uninstaller.clone())
        );
        assert_eq!(
            choose(&app, &[entry(cmd.clone()), entry(cmd.clone())]).1,
            Method::Settings
        );
        for invalid in [
            format!("{cmd} /S"),
            "cmd.exe /c anything".into(),
            r"C:\other\uninstall.exe".into(),
        ] {
            assert_eq!(choose(&app, &[entry(invalid)]).1, Method::Settings);
        }
        assert_eq!(
            choose(
                &app,
                &[Entry {
                    no_remove: true,
                    ..entry(cmd.clone())
                }]
            )
            .1,
            Method::Settings
        );
        std::fs::remove_file(uninstaller).unwrap();
        assert_eq!(choose(&app, &[entry(cmd)]).1, Method::Settings);
    }
    #[test]
    fn msi_requires_exact_registration_and_product_code() {
        let app = Path::new(r"C:\Apps\Test\app.exe");
        let code = "{01234567-89ab-cdef-0123-456789ABCDEF}";
        let entry = |key: &str| Entry {
            name: "Test".into(),
            icon: app.into(),
            msi: true,
            key: key.into(),
            ..Default::default()
        };
        assert_eq!(choose(app, &[entry(code)]).1, Method::Msi(code.into()));
        assert_eq!(
            choose(app, &[entry("not a product code")]).1,
            Method::Settings
        );
        assert_eq!(
            choose(Path::new(r"C:\Apps\Test\other.exe"), &[entry(code)]).1,
            Method::Settings
        );
    }
}
