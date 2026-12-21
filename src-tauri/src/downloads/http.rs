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
            Err(format!("无法连接商店：{}", io::Error::last_os_error()))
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
        Err(format!("请求商店失败：{}", io::Error::last_os_error()))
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
