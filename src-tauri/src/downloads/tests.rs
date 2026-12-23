use super::*;
use installer::Kind;

fn scratch() -> tempfile::TempDir {
    tempfile::tempdir_in(Path::new(env!("CARGO_MANIFEST_DIR")).join("target")).unwrap()
}
fn sample() -> Release {
    Release {
        id: "test".into(),
        name: "Test".into(),
        version: "1.0.0".into(),
        extension: "exe".into(),
        bytes: 3,
        can_download: true,
        published: true,
        sha256: "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad".into(),
    }
}
#[test]
fn download_directory_supports_spaces_unicode_and_missing_folders() {
    let dir = scratch();
    let path = dir.path().join("我的 下载").join("Orbit");
    check_folder(&path).unwrap();
    assert_eq!(path.read_dir().unwrap().count(), 0);
    let file = stage(&path, &sample(), &b"abc"[..], |_| {}).unwrap();
    assert_eq!(file.parent(), Some(path.as_path()));
    assert!(check_folder(&file)
        .unwrap_err()
        .contains(file.to_str().unwrap()));
}
#[test]
fn access_denied_keeps_selected_path_in_the_message() {
    let dir = scratch();
    let reason = folder_error(dir.path(), std::io::Error::from_raw_os_error(5));
    assert!(reason.starts_with("下载目录不可用："));
    assert!(reason.contains(dir.path().to_str().unwrap()));
    assert!(reason.contains("拒绝"));
    assert_eq!(dir.path().read_dir().unwrap().count(), 0);
}
#[test]
fn resumes_at_exact_offset_and_checks_limit() {
    let dir = scratch();
    let mut offsets = Vec::new();
    let path = transfer(
        dir.path(),
        &sample(),
        |offset| {
            offsets.push(offset);
            if offsets.len() == 2 {
                return Err("模拟首次重连失败".into());
            }
            Ok(if offset == 0 { &b"ab"[..] } else { &b"c"[..] })
        },
        |_| {},
        3,
    )
    .unwrap();
    assert_eq!(offsets, [0, 2, 2]);
    assert_eq!(fs::read(path).unwrap(), b"abc");
    let mut large = sample();
    large.bytes = 2 * 1024 * 1024 * 1024;
    large.validate().unwrap();
    large.bytes += 1;
    assert!(large.validate().is_err());
}
#[test]
fn optional_install_directory() {
    let old: Settings =
        serde_json::from_str(r#"{"directory":"D:\\Downloads","autoInstall":true}"#).unwrap();
    assert!(old.install_directory.is_none());
    let package = Path::new(r"D:\download\sample.exe");
    let root = Path::new(r"D:\我的 Apps");
    let args = |kind, dir| installer::arguments(package, kind, dir, &sample()).unwrap();
    assert_eq!(args(Kind::Nsis, None), wide("/S"));
    assert_eq!(
        args(Kind::Nsis, Some(root)),
        wide(r"/S /D=D:\我的 Apps\Orbit-test")
    );
    assert_eq!(args(Kind::Msi, Some(root)), args(Kind::Msi, None));
    assert!(args(Kind::Wizard, Some(root)).is_empty());
    assert!(installer::check_root(Path::new("relative")).is_err());
    assert!(installer::check_root(Path::new(r"\\server\share")).is_err());
}
#[test]
fn keep_existing_and_clean_partial_downloads() {
    let dir = scratch();
    let save = |data: &[u8]| stage(dir.path(), &sample(), data, |_| {});
    for data in [&b"ab"[..], b"abd", b"abcd"] {
        assert!(save(data).is_err());
    }
    assert_eq!(dir.path().read_dir().unwrap().count(), 0);
    let first = save(b"abc").unwrap();
    fs::write(&first, b"old").unwrap();
    let second = save(b"abc").unwrap();
    assert_ne!(first, second);
    assert_eq!(fs::read(&first).unwrap(), b"old");
    assert!(verified_file(&first, &sample()).is_err());
    assert_eq!(fs::read(&second).unwrap(), b"abc");
}
#[test]
fn restrict_sources_and_names() {
    assert!(http::Client::new("https://example.org").is_err());
    assert!(Release {
        id: "../path".into(),
        ..sample()
    }
    .validate()
    .is_err());
    assert!(Release {
        extension: "bat".into(),
        ..sample()
    }
    .validate()
    .is_err());
    assert!(Release {
        can_download: false,
        ..sample()
    }
    .validate()
    .is_err());
}
#[test]
fn installer_modes() {
    let mut head = [0; 1024];
    head[..2].copy_from_slice(b"MZ");
    assert_eq!(installer::detect("exe", &head).unwrap(), Kind::Wizard);
    head[516..532].copy_from_slice(b"\xef\xbe\xad\xdeNullsoftInst");
    assert_eq!(installer::detect("exe", &head).unwrap(), Kind::Nsis);
    assert!(installer::detect("msi", &head).is_err());
    assert_eq!(installer::result(Kind::Msi, 3010).unwrap(), "restart");
    assert!(installer::result(Kind::Nsis, 1).is_err());
    assert_eq!(installer::result(Kind::Nsis, 0).unwrap(), "installed");
}
#[test]
#[ignore = "requires the local development Worker and its imported catalog, never executes packages"]
fn local_packages() {
    let client = http::Client::new("http://127.0.0.1:8788").unwrap();
    let catalog: Catalog =
        serde_json::from_reader(client.get("/api/store", None).unwrap()).unwrap();
    let mut count = 0;
    for r in catalog
        .apps
        .iter()
        .filter(|r| r.published && r.can_download)
    {
        let dir = scratch();
        r.validate().unwrap();
        let input = client
            .get(
                &format!("/api/apps/{}/download?version={}", r.id, r.version),
                None,
            )
            .unwrap();
        let mut phases = vec![];
        let path = stage(dir.path(), r, input, |p| phases.push(p.phase)).unwrap();
        assert_eq!(phases.last(), Some(&"verifying"));
        let (_file, kind) = verified_file(&path, r).unwrap();
        println!("{}: {kind:?}", r.id);
        count += 1;
    }
    assert!(count > 0);
}
