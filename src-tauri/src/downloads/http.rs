//! Store requests stay on the compiled origin. Redirects and cookies are disabled.
use super::wide;
use std::{
    ffi::c_void,
    io::{self, Read},
    ptr::{null, null_mut},
};
use windows_sys::Win32::Networking::WinHttp::*;

type Raw = *mut c_void;
struct Handle(Raw);
impl Handle {
    fn new(h: Raw) -> Result<Self, String> {
        if h.is_null() {
            Err(format!("无法连接服务器：{}", io::Error::last_os_error()))
        } else {
            Ok(Self(h))
        }
    }
}
impl Drop for Handle {
    fn drop(&mut self) {
        unsafe {
            WinHttpCloseHandle(self.0);
        }
    }
}
pub(super) struct Client {
    connection: Handle,
    _session: Handle,
    flags: u32,
}
pub(super) struct Response(Handle);
fn check(ok: i32) -> Result<(), String> {
    if ok == 0 {
        Err(format!("请求失败：{}", io::Error::last_os_error()))
    } else {
        Ok(())
    }
}
impl Client {
    pub(super) fn new(origin: &str) -> Result<Self, String> {
        if origin != env!("ORBIT_API") {
            return Err("安装服务地址与客户端不匹配".into());
        }
        let (host, port, flags, proxy) = if origin == "http://127.0.0.1:8788" {
            ("127.0.0.1", 8788, 0, WINHTTP_ACCESS_TYPE_NO_PROXY)
        } else {
            let host = origin
                .strip_prefix("https://")
                .filter(|h| {
                    h.ends_with(".workers.dev")
                        && h.bytes()
                            .all(|b| b.is_ascii_alphanumeric() || b".-".contains(&b))
                })
                .ok_or("安装服务地址无效")?;
            (
                host,
                443,
                WINHTTP_FLAG_SECURE,
                WINHTTP_ACCESS_TYPE_AUTOMATIC_PROXY,
            )
        };
        Self::connect(host, port, flags, proxy)
    }
    #[cfg(test)]
    pub(super) fn isolated(port: u16) -> Result<Self, String> {
        Self::connect("127.0.0.1", port, 0, WINHTTP_ACCESS_TYPE_NO_PROXY)
    }
    fn connect(host: &str, port: u16, flags: u32, proxy: u32) -> Result<Self, String> {
        // All WinHTTP calls are synchronous on a dedicated blocking thread. The session
        // outlives the connection, and responses are consumed before dropping the client.
        unsafe {
            let session = Handle::new(WinHttpOpen(
                windows_sys::w!("Orbit/0.1"),
                proxy,
                null(),
                null(),
                0,
            ))?;
            check(WinHttpSetTimeouts(session.0, 15000, 15000, 30000, 45000))?;
            let connection = Handle::new(WinHttpConnect(session.0, wide(host).as_ptr(), port, 0))?;
            Ok(Self {
                connection,
                _session: session,
                flags,
            })
        }
    }
    pub(super) fn get(&self, path: &str, token: Option<&str>) -> Result<Response, String> {
        self.get_from(path, token, 0)
    }
    pub(super) fn get_from(
        &self,
        path: &str,
        token: Option<&str>,
        offset: u64,
    ) -> Result<Response, String> {
        let auth = match token {
            Some(t) if t.len() == 64 && t.bytes().all(|b| b.is_ascii_hexdigit()) => {
                wide(&format!("Authorization: Bearer {t}\r\n"))
            }
            Some(_) => return Err("登录信息无效".into()),
            None => vec![0],
        };
        let headers = if offset == 0 {
            auth
        } else {
            let mut headers = auth;
            headers.pop();
            headers.extend(wide(&format!("Range: bytes={offset}-\r\n")));
            headers
        };
        let (status, response) = self.request("GET", path, &headers, &[])?;
        match status {
            200 if offset == 0 => Ok(response),
            206 if offset > 0 => Ok(response),
            200 | 416 => Err("商店无法续传，请重新下载".into()),
            401 | 403 => Err("权限已变更，请重新登录".into()),
            404 | 409 => Err("应用或版本已变更，请刷新商店".into()),
            _ => Err(format!("下载请求失败（HTTP {status}）")),
        }
    }
    pub(super) fn request(
        &self,
        method: &str,
        path: &str,
        headers: &[u16],
        body: &[u8],
    ) -> Result<(u32, Response), String> {
        let len = u32::try_from(body.len()).map_err(|_| "请求过大")?;
        unsafe {
            let req = Handle::new(WinHttpOpenRequest(
                self.connection.0,
                wide(method).as_ptr(),
                wide(path).as_ptr(),
                null(),
                null(),
                null(),
                self.flags | WINHTTP_FLAG_REFRESH,
            ))?;
            let disabled: u32 = WINHTTP_DISABLE_REDIRECTS | WINHTTP_DISABLE_COOKIES;
            check(WinHttpSetOption(
                req.0,
                WINHTTP_OPTION_DISABLE_FEATURE,
                (&disabled as *const u32).cast(),
                4,
            ))?;
            check(WinHttpSendRequest(
                req.0,
                headers.as_ptr(),
                (headers.len() - 1) as u32,
                if len == 0 {
                    null()
                } else {
                    body.as_ptr().cast()
                },
                len,
                len,
                0,
            ))?;
            check(WinHttpReceiveResponse(req.0, null_mut()))?;
            let mut status = 0u32;
            let mut size = 4u32;
            check(WinHttpQueryHeaders(
                req.0,
                WINHTTP_QUERY_STATUS_CODE | WINHTTP_QUERY_FLAG_NUMBER,
                null(),
                (&mut status as *mut u32).cast(),
                &mut size,
                null_mut(),
            ))?;
            Ok((status, Response(req)))
        }
    }
}
impl Read for Response {
    fn read(&mut self, buf: &mut [u8]) -> io::Result<usize> {
        let mut count = 0;
        // WinHttpReadData writes at most the supplied length before returning.
        if unsafe {
            WinHttpReadData(
                self.0 .0,
                buf.as_mut_ptr().cast(),
                buf.len().min(u32::MAX as usize) as u32,
                &mut count,
            )
        } == 0
        {
            return Err(io::Error::last_os_error());
        }
        Ok(count as usize)
    }
}

// GitHub requests never receive the user's store credentials. Keep the connection
// and session alive while the final response is streamed into the temporary file.
struct PublicStream {
    body: Response,
    _client: Client,
}
impl Read for PublicStream {
    fn read(&mut self, buf: &mut [u8]) -> io::Result<usize> {
        self.body.read(buf)
    }
}
fn public_get(host: &str, path: &str, offset: u64) -> Result<(u32, PublicStream), String> {
    let client = Client::connect(
        host,
        443,
        WINHTTP_FLAG_SECURE,
        WINHTTP_ACCESS_TYPE_AUTOMATIC_PROXY,
    )?;
    let headers = if offset > 0 {
        wide(&format!("Range: bytes={offset}-\r\n"))
    } else {
        vec![0]
    };
    let (status, body) = client.request("GET", path, &headers, &[])?;
    Ok((
        status,
        PublicStream {
            body,
            _client: client,
        },
    ))
}

pub(super) fn github_latest() -> Result<impl Read, String> {
    let (code, stream) = public_get(
        "api.github.com",
        "/repos/1423926549/OrbitShelf/releases/latest",
        0,
    )?;
    if code != 200 {
        return Err(format!("无法获取星轨版本信息（GitHub HTTP {code}）"));
    }
    Ok(stream.take(1024 * 1024))
}

fn redirect_location(response: &Response) -> Result<String, String> {
    let mut buffer = vec![0u16; 8192];
    let mut bytes = (buffer.len() * 2) as u32;
    // WinHTTP returns the number of bytes excluding the terminating NUL.
    unsafe {
        check(WinHttpQueryHeaders(
            response.0 .0,
            WINHTTP_QUERY_LOCATION,
            null(),
            buffer.as_mut_ptr().cast(),
            &mut bytes,
            null_mut(),
        ))?;
    }
    String::from_utf16(&buffer[..bytes as usize / 2]).map_err(|_| "GitHub 下载地址无效".into())
}

fn asset_path(location: &str) -> Result<&str, String> {
    location
        .strip_prefix("https://release-assets.githubusercontent.com")
        .filter(|s| {
            s.starts_with("/github-production-release-asset/")
                && s.is_ascii()
                && !s.contains(['\\', '#'])
                && !s.bytes().any(|b| b.is_ascii_control())
        })
        .ok_or_else(|| "GitHub 返回了非预期的下载地址，已停止下载".into())
}

pub(super) fn github_installer(version: &str, offset: u64) -> Result<impl Read, String> {
    let path = format!(
        "/1423926549/OrbitShelf/releases/download/v{version}/Orbit_{version}_x64-setup.exe"
    );
    let (mut code, mut stream) = public_get("github.com", &path, offset)?;
    if matches!(code, 301 | 302 | 303 | 307 | 308) {
        let url = redirect_location(&stream.body)?;
        (code, stream) = public_get(
            "release-assets.githubusercontent.com",
            asset_path(&url)?,
            offset,
        )?;
    }
    if (offset == 0 && code == 200) || (offset > 0 && code == 206) {
        Ok(stream)
    } else {
        Err(format!("GitHub 安装包下载失败（HTTP {code}）"))
    }
}

#[test]
fn restrict_release_redirect() {
    let path = "/github-production-release-asset/123/abc?sig=test";
    assert_eq!(
        asset_path(&format!(
            "https://release-assets.githubusercontent.com{path}"
        ))
        .unwrap(),
        path
    );
    for prefix in [
        "http://release-assets.githubusercontent.com",
        "https://release-assets.githubusercontent.com.evil.example",
        "https://release-assets.githubusercontent.com@other.example",
    ] {
        assert!(asset_path(&format!("{prefix}{path}")).is_err());
    }
}
