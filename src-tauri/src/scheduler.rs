use std::{
    os::windows::process::CommandExt,
    path::{Path, PathBuf},
    process::Command,
};
use windows_sys::Win32::System::Threading::CREATE_NO_WINDOW;

pub const CHECK: &str = "--check-once";

pub fn configure(enable: bool) -> Result<(), String> {
    let exe = std::env::current_exe().map_err(|e| e.to_string())?;
    sync(&exe, enable).map_err(|e| {
        format!(
            "无法{} Windows 计划任务，{e}",
            if enable { "创建" } else { "删除" }
        )
    })
}

fn sync(exe: &Path, enable: bool) -> Result<(), String> {
    let system = PathBuf::from(std::env::var_os("SystemRoot").ok_or("找不到 Windows 系统目录")?);
    // Keep paths out of the script. No credentials, elevation or script policy changes.
    let result = Command::new(system.join(r"System32\WindowsPowerShell\v1.0\powershell.exe"))
        .args([
            "-NoLogo",
            "-NoProfile",
            "-NonInteractive",
            "-Command",
            include_str!("schedule.ps1"),
        ])
        .env("ORBIT_TASK_EXE", exe)
        .env("ORBIT_TASK_ENABLE", if enable { "1" } else { "0" })
        .creation_flags(CREATE_NO_WINDOW)
        .output()
        .map_err(|e| e.to_string())?;
    if result.status.success() {
        Ok(())
    } else {
        Err(String::from_utf8_lossy(&result.stderr)
            .trim()
            .chars()
            .take(240)
            .collect())
    }
}

#[cfg(test)]
mod tests {
    #[test]
    #[ignore = "creates and removes a temporary current-user Windows task"]
    fn scheduler_round_trip() {
        let temp = tempfile::Builder::new()
            .prefix("Orbit 测试 ")
            .tempdir()
            .unwrap();
        let path = temp.path().join("Orbit task test.exe");
        super::sync(&path, true).unwrap();
        let again = super::sync(&path, true);
        super::sync(&path, false).unwrap();
        again.unwrap();
        super::sync(&path, false).unwrap();
    }
}
