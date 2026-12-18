use windows_sys::Win32::Security::Credentials::*;

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn session_is_scoped_to_origin() {
        let origin = format!("https://test-{}.invalid", std::process::id());
        let token = "a".repeat(64);
        write_session(origin.clone(), Some(token.clone())).unwrap();
        let read = read_session(origin.clone());
        write_session(origin.clone(), None).unwrap();
        assert_eq!(read.unwrap(), Some(token));
        assert_eq!(read_session(origin).unwrap(), None);
    }
}

fn target(origin: &str) -> Result<Vec<u16>, String> {
    if origin.len() > 255 || origin.contains('\0') {
        return Err("无效的商店地址".into());
    }
    Ok(format!("OrbitShelf/session/{}\0", origin)
        .encode_utf16()
        .collect())
}

#[tauri::command]
pub fn read_session(origin: String) -> Result<Option<String>, String> {
    let key = target(&origin)?;
    let mut ptr = std::ptr::null_mut();
    // CredReadW owns the returned allocation until CredFree. Copy the
    // fixed-length Orbit token before releasing the credential.
    unsafe {
        if CredReadW(key.as_ptr(), CRED_TYPE_GENERIC, 0, &mut ptr) == 0 {
            return Ok(None);
        }
        let token = if (*ptr).CredentialBlobSize == 64 && !(*ptr).CredentialBlob.is_null() {
            String::from_utf8(std::slice::from_raw_parts((*ptr).CredentialBlob, 64).to_vec()).ok()
        } else {
            None
        };
        CredFree(ptr.cast());
        Ok(token)
    }
}

#[tauri::command]
pub fn write_session(origin: String, token: Option<String>) -> Result<(), String> {
    let mut key = target(&origin)?;
    let result = if let Some(token) = token {
        if token.len() != 64 || !token.bytes().all(|c| c.is_ascii_hexdigit()) {
            return Err("无效的登录会话".into());
        }
        let mut bytes = token.into_bytes();
        let record = CREDENTIALW {
            Type: CRED_TYPE_GENERIC,
            TargetName: key.as_mut_ptr(),
            CredentialBlobSize: bytes.len() as u32,
            CredentialBlob: bytes.as_mut_ptr(),
            Persist: CRED_PERSIST_LOCAL_MACHINE,
            ..Default::default()
        };
        // Both buffers are alive for the synchronous Windows call.
        unsafe { CredWriteW(&record, 0) }
    } else {
        unsafe { CredDeleteW(key.as_ptr(), CRED_TYPE_GENERIC, 0) }
    };
    if result == 0 {
        let error = std::io::Error::last_os_error();
        if error.raw_os_error() != Some(1168) {
            return Err(error.to_string());
        }
    }
    Ok(())
}
