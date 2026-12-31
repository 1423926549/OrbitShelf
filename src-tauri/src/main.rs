#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]
mod account;
mod background;
mod downloads;
mod installed;
mod scheduler;

use std::{
    fs,
    path::{Path, PathBuf},
    process::Command,
    sync::Mutex,
};
use tauri::{AppHandle, Manager};

// Store only paths explicitly chosen in a native picker. The webview cannot
// supply a command line or a new path to the launch command.
struct Library(Mutex<()>, PathBuf);

// A portable copy may not have permission to create the usual profile.
fn profile(app: &AppHandle) -> Result<PathBuf, Box<dyn std::error::Error>> {
    let portable = std::env::current_exe()?.with_file_name("OrbitData");
    if !portable.is_dir() {
        if let Ok(path) = app.path().app_local_data_dir() {
            if fs::create_dir_all(&path).is_ok() {
                return Ok(path);
            }
        }
    }
    fs::create_dir_all(&portable)?;
    Ok(portable)
}

fn file(app: &AppHandle) -> Result<PathBuf, String> {
    Ok(app.state::<Library>().1.join("library.json"))
}

fn read(file: &Path) -> Result<Vec<PathBuf>, String> {
    match fs::read(file) {
        Ok(data) => serde_json::from_slice(&data).map_err(|_| "本机应用清单格式错误".to_string()),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(vec![]),
        Err(e) => Err(e.to_string()),
    }
}

fn save(file: &Path, entries: &[PathBuf]) -> Result<(), String> {
    let tmp = file.with_extension("tmp");
    let bytes = serde_json::to_vec_pretty(entries).map_err(|e| e.to_string())?;
    fs::write(&tmp, bytes)
        .and_then(|_| fs::rename(tmp, file))
        .map_err(|e| e.to_string())
}

fn executable(p: &Path) -> bool {
    p.is_absolute() && p.extension().is_some_and(|s| s.eq_ignore_ascii_case("exe")) && p.is_file()
}

#[tauri::command]
fn local_apps(app: AppHandle) -> Result<Vec<PathBuf>, String> {
    read(&file(&app)?)
}

#[tauri::command]
async fn choose_apps(app: AppHandle) -> Result<Vec<PathBuf>, String> {
    let selection = rfd::AsyncFileDialog::new()
        .add_filter("Windows 应用", &["exe"])
        .set_title("添加本机应用 · 选择已安装的程序")
        .pick_files()
        .await;
    let state = app.state::<Library>();
    let _guard = state.0.lock().map_err(|_| "清单忙，请重试")?;
    let path = file(&app)?;
    let mut entries = read(&path)?;
    if let Some(files) = selection {
        for item in files {
            let p = item.path();
            if !executable(p) {
                return Err("请选择有效的 Windows 可执行程序".into());
            }
            if !entries
                .iter()
                .any(|v| v.as_os_str().eq_ignore_ascii_case(p.as_os_str()))
            {
                entries.push(p.to_owned());
            }
        }
        save(&path, &entries)?;
    }
    Ok(entries)
}

#[tauri::command]
fn forget_app(app: AppHandle, path: PathBuf) -> Result<Vec<PathBuf>, String> {
    let state = app.state::<Library>();
    let _guard = state.0.lock().map_err(|_| "清单忙，请重试")?;
    let file = file(&app)?;
    let mut entries = read(&file)?;
    entries.retain(|v| v != &path);
    save(&file, &entries)?;
    Ok(entries)
}

#[tauri::command]
fn open_app(app: AppHandle, path: PathBuf) -> Result<(), String> {
    let paths = read(&file(&app)?)?;
    let saved = paths
        .iter()
        .find(|p| **p == path && executable(p))
        .ok_or("没有找到程序，请检查文件位置并重新添加")?;
    launch(saved)
}

fn launch(saved: &Path) -> Result<(), String> {
    Command::new(saved)
        .current_dir(saved.parent().ok_or("无效目录")?)
        .spawn()
        .map_err(|e| e.to_string())?;
    Ok(())
}

// The work area excludes the taskbar. Keep the configured size on large
// screens, and reduce the minimum too when the display is unusually small.
fn fit_axis(available: u32, scale: f64, preferred: f64, minimum: f64) -> (u32, u32) {
    let pixels = |logical: f64| (logical * scale).round() as u32;
    let min = pixels(minimum)
        .min(available.saturating_sub(pixels(12.0)))
        .max(1);
    let limit = available.saturating_sub(2 * pixels(24.0)).max(min);
    (pixels(preferred).clamp(min, limit), min)
}

fn fit_startup_window(window: &tauri::WebviewWindow) -> tauri::Result<()> {
    let Some(monitor) = window.current_monitor()? else {
        return window.center();
    };
    let work = monitor.work_area();
    let scale = monitor.scale_factor();
    let config = &window.config().app.windows[0];
    let outer = window.outer_size()?;
    let inner = window.inner_size()?;
    let frame_w = outer.width.saturating_sub(inner.width);
    let frame_h = outer.height.saturating_sub(inner.height);
    let (width, min_w) = fit_axis(
        work.size.width.saturating_sub(frame_w),
        scale,
        config.width,
        config.min_width.unwrap_or(1.0),
    );
    let (height, min_h) = fit_axis(
        work.size.height.saturating_sub(frame_h),
        scale,
        config.height,
        config.min_height.unwrap_or(1.0),
    );
    window.set_min_size(Some(tauri::PhysicalSize::new(min_w, min_h)))?;
    window.set_size(tauri::PhysicalSize::new(width, height))?;
    window.set_position(tauri::PhysicalPosition::new(
        work.position.x + (work.size.width.saturating_sub(width + frame_w) / 2) as i32,
        work.position.y + (work.size.height.saturating_sub(height + frame_h) / 2) as i32,
    ))
}

fn main() {
    let mut args = std::env::args_os().skip(1);
    if let Some(cmd) = args.next().and_then(|s| s.into_string().ok()) {
        if cmd == "--remove-check-task" {
            if scheduler::configure(false).is_err() {
                std::process::exit(1);
            }
            return;
        }
        if cmd.starts_with("--orbit-") {
            let result = downloads::publish::run(&cmd, args.collect());
            match result {
                Ok(output) => println!("{output}"),
                Err(error) => {
                    eprintln!("{}", serde_json::json!({"error":error}));
                    std::process::exit(1);
                }
            }
            return;
        }
    }
    tauri::Builder::default()
        .plugin(tauri_plugin_single_instance::init(|app, args, _| {
            if args.iter().any(|s| s == scheduler::CHECK) {
                return;
            }
            if args.iter().any(|s| s == "--background") {
                background::promote(app);
            } else {
                background::open(app);
            }
        }))
        .on_window_event(background::window_event)
        .setup(|app| {
            let dir = profile(app.handle())?;
            let once = std::env::args_os().any(|s| s == scheduler::CHECK);
            if !background::setup(app.handle(), dir.clone(), once)? {
                app.handle().exit(0);
                return Ok(());
            }
            app.manage(Library(Mutex::new(()), dir.clone()));
            app.manage(downloads::Transfers::default());
            app.manage(downloads::self_update::SavedUpdate::default());
            app.manage(installed::Launchers::new(&dir));
            let window =
                tauri::WebviewWindowBuilder::from_config(app, &app.config().app.windows[0])?
                    .visible(false)
                    .data_directory(dir)
                    .build()?;
            fit_startup_window(&window)?;
            if !once && !std::env::args_os().any(|s| s == "--background") {
                window.show()?;
            }
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            background::background_settings,
            background::check_idle,
            background::set_alert,
            background::read_alert,
            background::present_alert,
            background::alert_action,
            account::read_session,
            account::write_session,
            downloads::download_settings,
            downloads::check_download_dir,
            downloads::use_local_downloads,
            downloads::choose_directory,
            downloads::change_auto_install,
            downloads::fetch_package,
            downloads::self_update::download_orbit_update,
            downloads::self_update::open_orbit_update_folder,
            downloads::open_directory,
            installed::installed_apps,
            installed::open_installed,
            installed::uninstall::uninstall_plan,
            installed::uninstall::uninstall_app,
            local_apps,
            choose_apps,
            forget_app,
            open_app
        ])
        .run(tauri::generate_context!())
        .expect("Orbit startup");
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn window_fits_work_area_at_startup() {
        assert_eq!(fit_axis(1020, 1.25, 824.0, 610.0).0, 960);
        assert_eq!(fit_axis(1400, 1.0, 824.0, 610.0).0, 824);
        for height in [540, 680, 720, 900, 1020, 1400] {
            for scale in [1.0, 1.25, 1.5, 1.75, 2.0] {
                let (size, min) = fit_axis(height, scale, 824.0, 610.0);
                assert!(0 < min && min <= size && size < height);
            }
        }
    }
    #[test]
    fn library_roundtrip() {
        let dir = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("target/test-data");
        fs::create_dir_all(&dir).unwrap();
        let file = dir.join("本机.json");
        let apps = vec![PathBuf::from("D:/测试 目录/星轨.exe")];
        save(&file, &apps).unwrap();
        assert_eq!(read(&file).unwrap(), apps);
        save(&file, &[]).unwrap();
        assert!(read(&file).unwrap().is_empty());
        assert!(!executable(Path::new("missing.exe")));
        assert!(executable(&std::env::current_exe().unwrap()));
    }
}
