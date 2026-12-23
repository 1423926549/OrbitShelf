//! Account-scoped publishing. No shell, arbitrary URL or token inputs.
use super::{http::Client, wide};
use serde::Deserialize;
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::{
    collections::BTreeMap,
    ffi::OsString,
    fs::{self, File},
    io::{Read, Seek},
    os::windows::fs::OpenOptionsExt,
    path::{Path, PathBuf},
    time::{Duration, SystemTime, UNIX_EPOCH},
};

type Result<T> = std::result::Result<T, String>;
const PART: usize = 8 * 1024 * 1024;
const ORIGIN: &str = env!("ORBIT_API");

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Manifest {
    name: String,
    package: PathBuf,
    version: String,
    changes: String,
    id: Option<String>,
    icon: Option<PathBuf>,
    banner: Option<PathBuf>,
    summary: Option<String>,
    description: Option<String>,
    category: Option<String>,
    visibility: Option<String>,
}
#[derive(Deserialize)]
struct Item {
    id: String,
    name: String,
    version: String,
    category: String,
    summary: String,
    description: String,
    visibility: String,
    #[serde(default)]
    allowed: Vec<String>,
    banner: bool,
    bytes: u64,
    published: bool,
    sha256: String,
}
struct Store<'a> {
    client: &'a Client,
    token: &'a str,
}
impl Store<'_> {
    fn send(&self, method: &str, path: &str, mime: &str, data: &[u8]) -> Result<Value> {
        let headers = wide(&format!(
            "Authorization: Bearer {}\r\nContent-Type: {mime}\r\n",
            self.token
        ));
        let mut error = String::new();
        for attempt in 0..=3 {
            if attempt > 0 {
                std::thread::sleep(Duration::from_millis(500 << (attempt - 1)));
            }
            match self.client.request(method, path, &headers, data) {
                Ok((status, r)) => {
                    let parsed = serde_json::from_reader::<_, Value>(r.take(8 * 1024 * 1024));
                    if (200..300).contains(&status) {
                        if let Ok(value) = parsed {
                            return Ok(value);
                        }
                        error = "星轨响应不完整".into();
                    } else {
                        if status == 401 {
                            return Err("星轨登录已失效，请在星轨重新登录".into());
                        }
                        error = format!(
                            "HTTP {status} {}",
                            parsed
                                .as_ref()
                                .ok()
                                .and_then(|x| x["error"].as_str())
                                .unwrap_or("发布失败")
                        );
                        if status < 500 && status != 408 && status != 429 {
                            return Err(error);
                        }
                    }
                }
                Err(e) => error = e,
            }
        }
        Err(error)
    }
    fn catalog(&self) -> Result<Vec<Item>> {
        let mut data = self.send("GET", "/api/publish/apps", "application/json", &[])?;
        serde_json::from_value(data["apps"].take()).map_err(|_| "无法读取应用目录".into())
    }
}
fn version(s: &str) -> Result<[u32; 3]> {
    let mut result = [0; 3];
    let mut pieces = s.split('.');
    for n in &mut result {
        let part = pieces.next().unwrap_or("");
        if part.is_empty()
            || part.len() > 5
            || part.len() > 1 && part.starts_with('0')
            || !part.bytes().all(|b| b.is_ascii_digit())
        {
            return Err("版本号请使用 1.2.3 格式".into());
        }
        *n = part.parse().map_err(|_| "无效版本号")?;
    }
    if pieces.next().is_some() {
        return Err("版本号请使用 1.2.3 格式".into());
    }
    Ok(result)
}
fn local_file(root: &Path, path: &Path, limit: u64) -> Result<File> {
    let path = root.join(path);
    if path.to_string_lossy().starts_with(r"\\") {
        return Err("仅支持本地文件".into());
    }
    let file = File::options()
        .read(true)
        .share_mode(1)
        .open(&path)
        .map_err(|e| format!("{} {e}", path.display()))?;
    let m = file.metadata().map_err(|e| e.to_string())?;
    if !m.is_file() || m.len() == 0 || m.len() > limit {
        return Err(format!("文件为空或超过大小限制 {}", path.display()));
    }
    Ok(file)
}
fn digest(data: &[u8]) -> String {
    Sha256::digest(data)
        .iter()
        .map(|b| format!("{b:02x}"))
        .collect()
}
fn execute(store: &Store, mode: &str, path: Option<&Path>) -> Result<Value> {
    let apps = store.catalog()?;
    let Some(path) = path else {
        return Ok(
            json!({"origin":ORIGIN,"apps":apps.iter().map(|a|json!({"id":a.id,"name":a.name,"version":a.version,"visibility":a.visibility,"published":a.published})).collect::<Vec<_>>()}),
        );
    };
    let root = path.parent().unwrap_or(Path::new("."));
    let raw = fs::read_to_string(path).map_err(|e| e.to_string())?;
    let m: Manifest = serde_json::from_str(raw.trim_start_matches('\u{feff}'))
        .map_err(|e| format!("发布清单无效 {e}"))?;
    let next = version(&m.version)?;
    let name = m.name.trim();
    let old = if let Some(id) = &m.id {
        let a = apps
            .iter()
            .find(|a| &a.id == id)
            .ok_or("未找到升级目标，已停止")?;
        if a.name != name {
            return Err("应用名称与 ID 不一致".into());
        }
        if !a.published {
            return Err("应用已下架，请先检查上架状态".into());
        }
        if next <= version(&a.version)? {
            return Err(format!("新版本必须高于 {}", a.version));
        }
        if m.visibility.as_ref().is_some_and(|v| v != &a.visibility) {
            return Err("升级时不能变更访问权限".into());
        }
        Some(a)
    } else {
        if apps
            .iter()
            .any(|a| a.name.trim().to_lowercase() == name.to_lowercase())
        {
            return Err("已存在同名应用，升级请指定原应用 id".into());
        }
        None
    };
    let id = m.id.as_deref().unwrap_or("");
    let visibility = old
        .map(|a| a.visibility.as_str())
        .or(m.visibility.as_deref())
        .unwrap_or("public");
    if !matches!(visibility, "public" | "owner" | "members")
        && !(old.is_some() && visibility == "selected")
    {
        return Err("访问权限无效".into());
    }
    let category = m
        .category
        .as_deref()
        .or(old.map(|a| a.category.as_str()))
        .unwrap_or("");
    if !matches!(
        category,
        "工具" | "效率" | "摄影" | "音乐" | "游戏" | "其他"
    ) {
        return Err("请提供有效分类".into());
    }
    let summary = m
        .summary
        .as_deref()
        .or(old.map(|a| a.summary.as_str()))
        .unwrap_or("");
    let description = m
        .description
        .as_deref()
        .or(old.map(|a| a.description.as_str()))
        .unwrap_or(summary);
    let mut fields = BTreeMap::new();
    for (k, v, max) in [
        ("name", name, 48),
        ("summary", summary, 80),
        ("description", description, 2500),
        ("changes", &m.changes, 2000),
    ] {
        if v.trim().is_empty() || v.encode_utf16().count() > max {
            return Err(format!("{k} 为空或超过 {max} 字符"));
        }
        fields.insert(k, v.trim().to_owned());
    }
    for (k, v) in [
        ("id", id),
        ("category", category),
        ("version", &m.version),
        ("visibility", visibility),
    ] {
        fields.insert(k, v.to_owned());
    }
    if let Some(a) = old {
        if visibility == "selected" {
            fields.insert("allowed", a.allowed.join(","));
        }
    }
    let icon = if let Some(path) = m.icon {
        let mut data = Vec::new();
        local_file(root, &path, 524288)?
            .read_to_end(&mut data)
            .map_err(|e| e.to_string())?;
        if !data.starts_with(b"\x89PNG\r\n\x1a\n") {
            return Err("图标必须是 PNG".into());
        }
        Some(data)
    } else {
        None
    };
    let banner = if let Some(path) = m.banner {
        let mut data = Vec::new();
        local_file(root, &path, 4194304)?
            .read_to_end(&mut data)
            .map_err(|e| e.to_string())?;
        if !(data.starts_with(b"\x89PNG\r\n\x1a\n")
            || data.starts_with(&[255, 216, 255])
            || (data.starts_with(b"RIFF") && data.get(8..12) == Some(b"WEBP")))
        {
            return Err("横幅必须为 PNG、JPG 或 WebP".into());
        }
        Some(data)
    } else {
        None
    };
    let has_banner = banner.is_some() || old.is_some_and(|a| a.banner);
    let mut file = local_file(root, &m.package, 2147483648)?;
    let size = file.metadata().map_err(|e| e.to_string())?.len();
    let ext = m
        .package
        .extension()
        .and_then(|s| s.to_str())
        .unwrap_or("")
        .to_ascii_lowercase();
    let mut buffer = vec![0u8; PART];
    let mut hasher = Sha256::new();
    let mut remaining = size;
    while remaining > 0 {
        let n = (remaining as usize).min(PART);
        file.read_exact(&mut buffer[..n])
            .map_err(|e| e.to_string())?;
        if remaining == size {
            super::installer::detect(&ext, &buffer[..n])?;
        }
        hasher.update(&buffer[..n]);
        remaining -= n as u64;
    }
    let sha: String = hasher
        .finalize()
        .iter()
        .map(|b| format!("{b:02x}"))
        .collect();
    let plan = json!({"origin":ORIGIN,"operation":if old.is_some(){"update"}else{"create"},"id":id,"name":name,"version":m.version,"banner":has_banner,"previous":old.map(|a|&a.version),"visibility":visibility,"bytes":size,"sha256":sha});
    if mode == "--orbit-plan" {
        return Ok(plan);
    }
    file.rewind().map_err(|e| e.to_string())?;
    // Stable within a day so retrying a stopped command skips acknowledged parts.
    let day = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_err(|e| e.to_string())?
        .as_secs()
        / 86400;
    let key = digest(format!("{day}:{id}:{name}:{}:{ext}:{sha}", m.version).as_bytes());
    let upload = &key[..36];
    let begin = json!({"id":upload,"appId":id,"bytes":size,"version":m.version,"extension":ext,"sha256":sha});
    let session = store.send(
        "POST",
        "/api/publish/uploads",
        "application/json",
        begin.to_string().as_bytes(),
    )?;
    let mut published = session["publishedId"].as_str().map(str::to_owned);
    if published.is_none() {
        let parts = session["parts"].as_array().ok_or("分片会话无效")?;
        let count = size.div_ceil(PART as u64);
        for i in 1..=count {
            let n = (size - (i - 1) * PART as u64).min(PART as u64) as usize;
            let chunk = &mut buffer[..n];
            file.read_exact(chunk).map_err(|e| e.to_string())?;
            if parts.iter().any(|v| *v == i) {
                continue;
            }
            let url = format!("/api/publish/uploads/{upload}/{i}?sha256={}", digest(chunk));
            let response = store.send("PUT", &url, "application/octet-stream", chunk)?;
            if response["ok"] != true {
                return Err("上传未确认".into());
            }
        }
        fields.insert("uploadId", upload.to_string());
        fields.insert("sha256", sha.clone());
        let boundary = format!("orbit-{upload}");
        let mut body = Vec::new();
        for (key, value) in fields {
            if value.contains(&boundary) {
                return Err("表单内容无效".into());
            }
            body.extend(format!("--{boundary}\r\nContent-Disposition: form-data; name=\"{key}\"\r\n\r\n{value}\r\n").as_bytes());
        }
        if let Some(data) = icon {
            body.extend(format!("--{boundary}\r\nContent-Disposition: form-data; name=\"icon\"; filename=\"icon.png\"\r\nContent-Type: image/png\r\n\r\n").as_bytes());
            body.extend(data);
            body.extend(b"\r\n");
        }
        if let Some(data) = banner {
            body.extend(format!("--{boundary}\r\nContent-Disposition: form-data; name=\"banner\"; filename=\"banner\"\r\nContent-Type: application/octet-stream\r\n\r\n").as_bytes());
            body.extend(data);
            body.extend(b"\r\n");
        }
        body.extend(format!("--{boundary}--\r\n").as_bytes());
        let response = store.send(
            "POST",
            "/api/publish/apps",
            &format!("multipart/form-data; boundary={boundary}"),
            &body,
        )?;
        published = response["id"].as_str().map(str::to_owned);
    }
    let published = published.ok_or("服务端未返回应用 ID，请核对商店")?;
    if !store.catalog()?.iter().any(|a| {
        a.id == published
            && (id.is_empty() || id == a.id)
            && a.published
            && a.version == m.version
            && a.name == name
            && a.bytes == size
            && a.banner == has_banner
            && a.sha256 == sha
            && a.visibility == visibility
    }) {
        return Err("已提交，但商店回读不一致，请先核对商店再重试".into());
    }
    let mut result = plan;
    result["id"] = json!(published);
    result["verified"] = json!(true);
    Ok(result)
}
pub(crate) fn run(mode: &str, args: Vec<OsString>) -> Result<Value> {
    let path =
        match (mode, args.as_slice()) {
            ("--orbit-list", []) => None,
            ("--orbit-plan" | "--orbit-publish", [path]) => Some(Path::new(path)),
            _ => return Err(
                "用法：Orbit.exe --orbit-list | --orbit-plan 清单.json | --orbit-publish 清单.json"
                    .into(),
            ),
        };
    let client = Client::new(ORIGIN)?;
    let token = crate::account::read_session(ORIGIN.to_string())?
        .ok_or("请先在星轨客户端登录开发者或管理员账号")?;
    if token.len() != 64 || !token.bytes().all(|b| b.is_ascii_hexdigit()) {
        return Err("会话无效，请重新登录".into());
    }
    execute(
        &Store {
            client: &client,
            token: &token,
        },
        mode,
        path,
    )
}

#[cfg(test)]
#[test]
#[ignore = "run with node tests/worker.mjs --publisher against isolated local data"]
fn publish_isolated() {
    let port = std::env::var("ORBIT_TEST_PORT").unwrap().parse().unwrap();
    let client = Client::isolated(port).unwrap();
    let store = Store {
        client: &client,
        token: &std::env::var("ORBIT_TEST_OWNER").unwrap(),
    };
    let member = Store {
        client: &client,
        token: &std::env::var("ORBIT_TEST_MEMBER").unwrap(),
    };
    let dir = tempfile::tempdir_in(Path::new(env!("CARGO_MANIFEST_DIR")).join("target")).unwrap();
    let path = dir.path().join("清单.json");
    let run = |mode, data: &Value| {
        fs::write(&path, data.to_string()).unwrap();
        execute(&store, mode, Some(&path))
    };
    let mut bytes = vec![1u8; PART + 25];
    bytes[..2].copy_from_slice(b"MZ");
    fs::write(dir.path().join("应用.exe"), bytes).unwrap();
    fs::write(
        dir.path().join("升级.msi"),
        b"\xd0\xcf\x11\xe0\xa1\xb1\x1a\xe1sample",
    )
    .unwrap();
    fs::write(
        dir.path().join("图标.png"),
        include_bytes!("../../icons/icon.png"),
    )
    .unwrap();
    assert!(member.catalog().is_err());
    for visibility in ["public", "owner"] {
        let name = format!("星轨测试 {visibility}");
        let mut m = json!({"name":name,"summary":"测试","category":"工具","icon":"图标.png","package":"应用.exe","version":"0.1.0","changes":"首发"});
        if visibility != "public" {
            m["visibility"] = json!(visibility);
        }
        let before = store.catalog().unwrap().len();
        assert_eq!(run("--orbit-plan", &m).unwrap()["visibility"], visibility);
        assert_eq!(store.catalog().unwrap().len(), before);
        let created = run("--orbit-publish", &m).unwrap();
        assert!(run("--orbit-publish", &m).is_err());
        let mut update = json!({"name":name,"id":created["id"],"version":"0.2.0","package":"升级.msi","changes":"升级\n保留权限"});
        let result = run("--orbit-publish", &update).unwrap();
        assert_eq!(result["visibility"], visibility);
        assert_eq!(result["id"], created["id"]);
        assert!(run("--orbit-publish", &update).is_err());
        update["id"] = json!("missing");
        assert!(run("--orbit-publish", &update).is_err());
    }
}
