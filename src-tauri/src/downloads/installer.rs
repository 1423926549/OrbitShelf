use super::wide;
use std::{io, mem::size_of, path::Path, ptr::null};
use windows_sys::Win32::{
    Foundation::{CloseHandle, WAIT_OBJECT_0},
    System::{
        Com::{CoInitializeEx, CoUninitialize, COINIT_APARTMENTTHREADED},
        Threading::{GetExitCodeProcess, WaitForSingleObject, INFINITE},
    },
    UI::{Shell::*, WindowsAndMessaging::SW_SHOWNORMAL},
};

#[derive(PartialEq, Debug, Clone, Copy)]
pub(super) enum Kind {
    Nsis,
    Msi,
    Wizard,
}

pub(super) fn detect(ext: &str, head: &[u8]) -> Result<Kind, String> {
    match ext {
        "msi" if head.starts_with(&[0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]) => {
            Ok(Kind::Msi)
        }
        "exe" if head.starts_with(b"MZ") => {
            let signature = b"\xef\xbe\xad\xdeNullsoftInst";
            if head
                .chunks_exact(512)
                .any(|block| &block[4..20] == signature)
            {
                Ok(Kind::Nsis)
            } else {
                Ok(Kind::Wizard)
            }
        }
        _ => Err("安装包格式无效，已取消安装".into()),
    }
}
pub(super) fn result(kind: Kind, code: u32) -> Result<&'static str, String> {
    match (kind, code) {
        (Kind::Msi, 3010 | 1641) => Ok("restart"),
        (Kind::Wizard, 0) => Ok("wizard"),
        (_, 0) => Ok("installed"),
        (_, 1602 | 1223) => Err("已取消安装".into()),
        (Kind::Msi, 1618) => Err("系统正在执行其他安装，请稍后重试".into()),
        _ => Err(format!(
            "安装未完成（退出码 {code}），请检查下载目录中的安装包"
        )),
    }
}
pub(super) fn check_root(path: &Path) -> Result<(), String> {
    use std::path::{Component, Prefix};
    if !path.is_absolute()
        || !matches!(path.components().next(),Some(Component::Prefix(p)) if matches!(p.kind(),Prefix::Disk(_)))
        || path
            .to_str()
            .is_none_or(|s| s.contains(['"', '\0', '\n', '\r']))
    {
        return Err("请选择本机磁盘上的文件夹作为安装目录".into());
    }
    Ok(())
}
pub(super) fn arguments(
    path: &Path,
    kind: Kind,
    root: Option<&Path>,
    release: &super::Release,
) -> Result<Vec<u16>, String> {
    Ok(match (kind, root) {
        (Kind::Nsis, Some(folder)) => {
            check_root(folder)?;
            release.validate()?;
            let target = folder.join(format!("Orbit-{}", release.id));
            // NSIS requires /D to be the final argument, without quotes even for spaces.
            wide(&format!("/S /D={}", target.display()))
        }
        (Kind::Nsis, None) => wide("/S"),
        (Kind::Msi, _) => wide(&format!(r#"/i "{}" /passive /norestart"#, path.display())),
        (Kind::Wizard, _) => vec![],
    })
}
pub(super) fn install(
    path: &Path,
    kind: Kind,
    root: Option<&Path>,
    release: &super::Release,
) -> Result<&'static str, String> {
    use std::os::windows::ffi::OsStrExt;
    // Launch only the verified local package. No shell command line, elevation
    // verb, or installer arguments are accepted from the webview or the server.
    let executable = if kind == Kind::Msi {
        std::path::PathBuf::from(
            std::env::var_os("SystemRoot").ok_or("无法定位 Windows Installer")?,
        )
        .join("System32")
        .join("msiexec.exe")
    } else {
        path.to_owned()
    };
    let file: Vec<u16> = executable.as_os_str().encode_wide().chain([0]).collect();
    let args = arguments(path, kind, root, release)?;
    if let (Kind::Nsis, Some(folder)) = (kind, root) {
        super::ensure_dir(folder)?;
    }
    let mut info = SHELLEXECUTEINFOW {
        cbSize: size_of::<SHELLEXECUTEINFOW>() as u32,
        fMask: SEE_MASK_NOCLOSEPROCESS | SEE_MASK_NOASYNC,
        lpVerb: windows_sys::w!("open"),
        lpFile: file.as_ptr(),
        lpParameters: if args.is_empty() {
            null()
        } else {
            args.as_ptr()
        },
        nShow: SW_SHOWNORMAL,
        ..Default::default()
    };
    // Keep normal Windows security and UAC prompts. The thread owns the process
    // handle returned by ShellExecuteExW until the installer exits.
    unsafe {
        let com = CoInitializeEx(null(), COINIT_APARTMENTTHREADED as u32);
        let ok = ShellExecuteExW(&mut info);
        let err = io::Error::last_os_error();
        if com >= 0 {
            CoUninitialize()
        }
        if ok == 0 {
            return if err.raw_os_error() == Some(1223) {
                Err("已取消安装".into())
            } else {
                Err(format!("安装包已保存，无法启动安装：{err}"))
            };
        }
        let process = info.hProcess;
        if process.is_null() {
            return Ok("wizard");
        }
        let mut code = 0;
        let completed = WaitForSingleObject(process, INFINITE) == WAIT_OBJECT_0
            && GetExitCodeProcess(process, &mut code) != 0;
        CloseHandle(process);
        if !completed {
            return Err("无法确认安装结果，请检查系统中的应用".into());
        }
        result(kind, code)
    }
}
