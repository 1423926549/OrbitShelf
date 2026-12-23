use crate::scheduler;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::{
    fs,
    io::Write,
    path::PathBuf,
    sync::{
        atomic::{AtomicBool, Ordering},
        Mutex,
    },
    time::Duration,
};
use tauri::{
    menu::{Menu, MenuItem},
    tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent},
    AppHandle, Emitter, Manager, WebviewWindow,
};
use winreg::{enums::HKEY_CURRENT_USER, RegKey};

const RUN: &str = r"Software\Microsoft\Windows\CurrentVersion\Run";
// Match the Tauri NSIS uninstaller’s per-user startup entry.
const ENTRY: &str = "Orbit";

#[derive(Clone, Copy, Serialize, Deserialize)]
pub struct Options {
    boot: bool,
    background: bool,
    #[serde(rename = "afterExit", default = "default_after_exit")]
    after_exit: bool,
    updates: bool,
    listings: bool,
}

fn default_after_exit() -> bool {
    true
}

struct Background {
    once: AtomicBool,
    updating: AtomicBool,
    task_error: Mutex<Option<String>>,
    dir: PathBuf,
    options: Mutex<Options>,
    card: Mutex<Option<Value>>,
}

fn startup() -> std::io::Result<String> {
    Ok(format!(
        "\"{}\" --background",
        std::env::current_exe()?.display()
    ))
}

fn registered() -> Option<String> {
    RegKey::predef(HKEY_CURRENT_USER)
        .open_subkey(RUN)
        .ok()?
        .get_value(ENTRY)
        .ok()
}

fn register(enabled: bool) -> std::io::Result<()> {
    let command = startup()?;
    let (key, _) = RegKey::predef(HKEY_CURRENT_USER).create_subkey(RUN)?;
    if enabled {
        key.set_value(ENTRY, &command)
    } else if registered().as_ref() == Some(&command) {
        key.delete_value(ENTRY)
    } else {
        Ok(())
    }
}

fn save(dir: &std::path::Path, options: Options) -> std::io::Result<()> {
    let mut file = tempfile::NamedTempFile::new_in(dir)?;
    file.write_all(&serde_json::to_vec(&options)?)?;
    file.persist(dir.join("background.json"))?;
    Ok(())
}

#[tauri::command]
pub async fn background_settings(
    app: AppHandle,
    options: Option<Options>,
) -> Result<Value, String> {
    tauri::async_runtime::spawn_blocking(move || apply_options(&app, options))
        .await
        .map_err(|e| e.to_string())?
}

fn apply_options(app: &AppHandle, options: Option<Options>) -> Result<Value, String> {
    let state = app.state::<Background>();
    let mut current = state.options.lock().unwrap();
    current.boot = registered().as_ref() == Some(&startup().map_err(|e| e.to_string())?);
    if let Some(next) = options {
        let boot_changed = next.boot != current.boot;
        let task_changed = next.after_exit != current.after_exit;
        if task_changed {
            let result = scheduler::configure(next.after_exit);
            if next.after_exit {
                result?;
                *state.task_error.lock().unwrap() = None;
            } else {
                // The saved opt-out also prevents checks if Windows refuses task deletion.
                *state.task_error.lock().unwrap() = result.err();
            }
        }
        let result = (|| {
            if boot_changed {
                register(next.boot).map_err(|e| format!("无法设置开机启动，{e}"))?;
            }
            save(&state.dir, next).map_err(|e| format!("无法保存通知设置，{e}"))
        })();
        if let Err(e) = result {
            if boot_changed {
                let _ = register(current.boot);
            }
            if task_changed {
                let _ = scheduler::configure(current.after_exit);
            }
            return Err(e);
        }
        *current = next;
    } else if !state.once.load(Ordering::Acquire)
        && (current.after_exit || state.task_error.lock().unwrap().is_some())
    {
        // Never schedule a development server or a transient test executable automatically.
        if tauri::is_dev() || cfg!(debug_assertions) {
            *state.task_error.lock().unwrap() =
                Some("开发模式不会自动注册计划任务，请使用安装版。".into());
        } else {
            *state.task_error.lock().unwrap() = scheduler::configure(current.after_exit).err();
        }
    }
    let mut response = json!(*current);
    response["scheduleError"] = json!(*state.task_error.lock().unwrap());
    Ok(response)
}

// Scheduled checks have no tray. A user opening Orbit takes over the running instance.
pub fn promote(app: &AppHandle) {
    if let Some(state) = app.try_state::<Background>() {
        if state.once.swap(false, Ordering::AcqRel) {
            if tray(app).is_err() {
                state.options.lock().unwrap().background = false;
            }
        }
    }
}

#[tauri::command]
pub fn check_idle(app: AppHandle, updating: bool) {
    let state = app.state::<Background>();
    state.updating.store(updating, Ordering::Release);
    if !updating && state.once.load(Ordering::Acquire) && state.card.lock().unwrap().is_none() {
        app.exit(0);
    }
}

pub fn open(app: &AppHandle) {
    promote(app);
    if let Some(w) = app.get_webview_window("main") {
        let _ = w.unminimize();
        let _ = w.show();
        let _ = w.set_focus();
    }
}

fn send(app: &AppHandle, action: &str) {
    let _ = app.emit_to("main", "orbit-action", json!({"action":action}));
}

pub fn setup(app: &AppHandle, dir: PathBuf, once: bool) -> tauri::Result<bool> {
    let options = fs::read(dir.join("background.json"))
        .ok()
        .and_then(|bytes| serde_json::from_slice(&bytes).ok())
        .unwrap_or_else(|| {
            // Only opt installed builds into startup. Never register development or preview binaries.
            let installed = !cfg!(debug_assertions)
                && !dir.ends_with("OrbitData")
                && std::env::current_exe()
                    .is_ok_and(|p| p.with_file_name("uninstall.exe").is_file());
            let options = Options {
                after_exit: default_after_exit(),
                boot: !once && installed && registered().is_none() && register(true).is_ok(),
                background: true,
                updates: true,
                listings: true,
            };
            if !once {
                let _ = save(&dir, options);
            }
            options
        });
    if once && (!options.after_exit || !(options.updates || options.listings)) {
        return Ok(false);
    }
    app.manage(Background {
        once: AtomicBool::new(once),
        updating: AtomicBool::new(false),
        task_error: Mutex::new(None),
        dir,
        options: Mutex::new(options),
        card: Mutex::new(None),
    });
    if !once {
        tray(app)?;
    }
    let handle = app.clone();
    std::thread::spawn(move || loop {
        // A hidden WebView's JavaScript timers may be throttled.
        std::thread::sleep(Duration::from_secs(60));
        // Also bound a failed startup or an offline check if the webview never responds.
        let state = handle.state::<Background>();
        if state.once.load(Ordering::Acquire)
            && !state.updating.load(Ordering::Acquire)
            && state.card.lock().unwrap().is_none()
        {
            handle.exit(0);
            return;
        }
        let foreground = handle
            .get_webview_window("main")
            .is_some_and(|w| w.is_visible().unwrap_or(false) && !w.is_minimized().unwrap_or(false));
        send(&handle, if foreground { "foreground" } else { "tick" });
    });
    Ok(true)
}

fn tray(app: &AppHandle) -> tauri::Result<()> {
    let menu = Menu::new(app)?;
    for (id, title) in [
        ("open", "打开星轨"),
        ("center", "通知中心"),
        ("check", "立即检查"),
        ("settings", "后台与通知"),
        ("quit", "退出星轨"),
    ] {
        menu.append(&MenuItem::with_id(app, id, title, true, None::<&str>)?)?;
    }
    TrayIconBuilder::with_id("orbit")
        .icon(app.default_window_icon().unwrap().clone())
        .tooltip("Orbit 星轨 · 点击查看通知")
        .menu(&menu)
        .show_menu_on_left_click(false)
        .on_menu_event(|app, event| match event.id.as_ref() {
            "open" => open(app),
            "quit" => app.exit(0),
            "settings" => {
                open(app);
                send(app, "settings");
            }
            id => send(app, id),
        })
        .on_tray_icon_event(|tray, event| {
            if matches!(
                event,
                TrayIconEvent::Click {
                    button: MouseButton::Left,
                    button_state: MouseButtonState::Up,
                    ..
                }
            ) {
                send(tray.app_handle(), "center");
            }
        })
        .build(app)?;
    Ok(())
}

pub fn window_event(window: &tauri::Window, event: &tauri::WindowEvent) {
    if let tauri::WindowEvent::CloseRequested { api, .. } = event {
        let state = window.state::<Background>();
        if window.label() == "alerts" {
            api.prevent_close();
            if let Some(card) = state.card.lock().unwrap().clone() {
                let _ = window.emit_to(
                    "main",
                    "orbit-action",
                    json!({"action":"dismiss","key":card["key"]}),
                );
            }
            if let Some(w) = window.get_webview_window("alerts") {
                let _ = display(&w, false);
            }
        } else if state.options.lock().unwrap().background {
            api.prevent_close();
            let _ = window.hide();
        } else {
            window.app_handle().exit(0);
        }
    }
}

#[tauri::command]
pub async fn set_alert(app: AppHandle, card: Option<Value>) -> Result<(), String> {
    let state = app.state::<Background>();
    *state.card.lock().unwrap() = card.clone();
    if let Some(w) = app.get_webview_window("alerts") {
        if card.is_none() {
            display(&w, false)?;
        }
        w.emit_to("alerts", "orbit-card", &card)
            .map_err(|e| e.to_string())?;
    } else if card.is_some() {
        tauri::WebviewWindowBuilder::new(&app, "alerts", tauri::WebviewUrl::default())
            .title("星轨通知")
            .data_directory(state.dir.clone())
            .visible(false)
            .focused(false)
            .decorations(false)
            .transparent(true)
            .shadow(false)
            .always_on_top(true)
            .skip_taskbar(true)
            .resizable(false)
            .inner_size(388., 250.)
            .build()
            .map_err(|e| e.to_string())?;
    }
    if card.is_none() && !state.updating.load(Ordering::Acquire) {
        check_idle(app.clone(), false);
    }
    Ok(())
}

#[tauri::command]
pub fn read_alert(app: AppHandle) -> Option<Value> {
    app.state::<Background>().card.lock().unwrap().clone()
}

fn position(w: &WebviewWindow, height: f64) -> tauri::Result<()> {
    let Some(m) = w.primary_monitor()? else {
        return Ok(());
    };
    let area = m.work_area();
    let scale = m.scale_factor();
    let margin = (16. * scale).round() as u32;
    let width = ((388. * scale).round() as u32).min(area.size.width.saturating_sub(2 * margin));
    let height = ((height.clamp(80., 600.) * scale).ceil() as u32)
        .min(area.size.height.saturating_sub(2 * margin));
    w.set_position(tauri::PhysicalPosition::new(
        area.position.x + area.size.width.saturating_sub(width + margin) as i32,
        area.position.y + area.size.height.saturating_sub(height + margin) as i32,
    ))?;
    w.set_size(tauri::PhysicalSize::new(width, height))
}

// Pair both calls through Win32. A hidden Tao window otherwise caches visibility
// and can skip hiding a notification shown without activating the foreground app.
fn display(w: &WebviewWindow, visible: bool) -> Result<(), String> {
    use windows_sys::Win32::UI::WindowsAndMessaging::{ShowWindow, SW_HIDE, SW_SHOWNOACTIVATE};
    let hwnd = w.hwnd().map_err(|e| e.to_string())?;
    unsafe {
        ShowWindow(hwnd.0, if visible { SW_SHOWNOACTIVATE } else { SW_HIDE });
    }
    Ok(())
}

#[tauri::command]
pub async fn present_alert(window: WebviewWindow, height: f64, key: String) -> Result<(), String> {
    if window.label() != "alerts" {
        return Err("窗口错误".into());
    }
    position(&window, height).map_err(|e| e.to_string())?;
    if read_alert(window.app_handle().clone()).is_some_and(|v| v["key"] == key) {
        display(&window, true)?;
    }
    Ok(())
}

#[tauri::command]
pub fn alert_action(
    app: AppHandle,
    action: String,
    key: String,
    id: Option<String>,
) -> Result<(), String> {
    if !matches!(
        action.as_str(),
        "settings" | "detail" | "update" | "all" | "later" | "dismiss"
    ) {
        return Err("无效的通知操作".into());
    }
    if read_alert(app.clone()).is_some_and(|v| v["key"] == key) {
        if matches!(action.as_str(), "settings" | "detail") {
            open(&app);
        }
        app.emit_to(
            "main",
            "orbit-action",
            json!({"action":action,"key":key,"id":id}),
        )
        .map_err(|e| e.to_string())?;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    #[test]
    fn migrate_scheduled_checks() {
        let mut options: super::Options = serde_json::from_str(
            r#"{"boot":false,"background":false,"listings":true,"updates":true}"#,
        )
        .unwrap();
        assert!(options.after_exit);
        options.after_exit = false;
        let saved = serde_json::to_value(options).unwrap();
        assert_eq!(saved["afterExit"], false);
        assert!(
            !serde_json::from_value::<super::Options>(saved)
                .unwrap()
                .after_exit
        );
    }
}
