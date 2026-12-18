fn main() {
    println!("cargo:rerun-if-env-changed=VITE_ORBIT_API");
    println!("cargo:rerun-if-changed=../.env.production.local");
    let origin = std::env::var("VITE_ORBIT_API")
        .ok()
        .or_else(|| {
            std::fs::read_to_string("../.env.production.local")
                .ok()?
                .lines()
                .find_map(|line| {
                    line.trim()
                        .strip_prefix("VITE_ORBIT_API=")
                        .map(|s| s.trim().trim_matches(['\'', '"']).to_owned())
                })
        })
        .unwrap_or_else(|| "http://127.0.0.1:8788".into());
    println!("cargo:rustc-env=ORBIT_API={}", origin.trim_end_matches('/'));
    tauri_build::build()
}
