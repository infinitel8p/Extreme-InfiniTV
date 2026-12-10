// Channel-specific update check/install bridge (desktop only).
//
// The JS `@tauri-apps/plugin-updater` API always hits the endpoint baked
// into `tauri.conf.json`; it has no way to point at a different release
// channel at runtime. These commands rebuild an `Updater` per-call against
// a caller-supplied endpoint, restricted to our own GitHub releases host.

use std::fs::OpenOptions;
use std::path::Path;
use std::sync::Mutex;
use std::time::Duration;

use serde_json::{json, Value};
use tauri::Emitter;
use tauri_plugin_updater::{Update, UpdaterExt};

const ALLOWED_HOST: &str = "github.com";
const ALLOWED_PATH_PREFIX: &str = "/infinitel8p/Extreme-InfiniTV/releases/download/";

// Builder timeout covers the manifest fetch only - `check()` hands the Update a fresh `timeout: None`.
const CHECK_TIMEOUT: Duration = Duration::from_secs(20);

pub const PROGRESS_EVENT: &str = "xt:updater-progress";

#[derive(Default)]
pub struct PendingUpdateState {
    pending: Mutex<Option<Update>>,
}

fn blocker_for_exe_path(exe_path: &str) -> Option<&'static str> {
    if exe_path.contains("/AppTranslocation/") {
        return Some("translocated");
    }
    if exe_path.starts_with("/Volumes/") {
        return Some("disk-image");
    }
    if !exe_path.contains(".app/Contents/MacOS/") {
        return Some("not-bundled");
    }
    None
}

fn bundle_parent_dir(exe_path: &Path) -> Option<&Path> {
    exe_path.ancestors().nth(4)
}

fn dir_is_writable(dir: &Path) -> bool {
    let probe = dir.join(format!(".xt-update-probe-{}", std::process::id()));
    match OpenOptions::new().write(true).create_new(true).open(&probe) {
        Ok(_) => {
            let _ = std::fs::remove_file(&probe);
            true
        }
        Err(_) => false,
    }
}

#[tauri::command(async)]
pub fn updater_self_update_blocker() -> Result<Option<String>, String> {
    if !cfg!(target_os = "macos") {
        return Ok(None);
    }
    let exe = std::env::current_exe().map_err(|e| format!("OTHER:{e}"))?;
    if let Some(blocker) = blocker_for_exe_path(&exe.to_string_lossy()) {
        return Ok(Some(blocker.to_string()));
    }
    let Some(parent) = bundle_parent_dir(&exe) else {
        return Ok(Some("not-bundled".to_string()));
    };
    if !dir_is_writable(parent) {
        return Ok(Some("needs-admin".to_string()));
    }
    Ok(None)
}

#[tauri::command]
pub async fn updater_check_from(
    app: tauri::AppHandle,
    state: tauri::State<'_, PendingUpdateState>,
    url: String,
) -> Result<Option<Value>, String> {
    let endpoint = tauri::Url::parse(&url).map_err(|e| format!("OTHER:{e}"))?;
    let is_allowed = endpoint.scheme() == "https"
        && endpoint.host_str() == Some(ALLOWED_HOST)
        && endpoint.path().starts_with(ALLOWED_PATH_PREFIX);
    if !is_allowed {
        return Err(format!("OTHER:endpoint not allowed: {url}"));
    }
    let update = app
        .updater_builder()
        .endpoints(vec![endpoint])
        .map_err(|e| format!("OTHER:{e}"))?
        .timeout(CHECK_TIMEOUT)
        .build()
        .map_err(|e| format!("OTHER:{e}"))?
        .check()
        .await
        .map_err(|e| format!("OTHER:{e}"))?;

    let payload = update.as_ref().map(|update| {
        json!({
            "version": update.version,
            "notes": update.body,
            "pubDate": update.raw_json.get("pub_date").cloned().unwrap_or(Value::Null),
        })
    });

    let mut pending = state.pending.lock().unwrap_or_else(|poison| poison.into_inner());
    *pending = update;

    Ok(payload)
}

#[tauri::command]
pub async fn updater_install(
    app: tauri::AppHandle,
    state: tauri::State<'_, PendingUpdateState>,
) -> Result<(), String> {
    let update = {
        let pending = state.pending.lock().unwrap_or_else(|poison| poison.into_inner());
        pending.clone()
    };
    let Some(update) = update else {
        return Err("OTHER:no pending update; call updater_check_from first".to_string());
    };

    let mut started = false;
    let mut pending_bytes: usize = 0;
    const EMIT_THRESHOLD: usize = 256 * 1024;
    let progress_app = app.clone();
    let finish_app = app.clone();
    update
        .download_and_install(
            // Per-chunk emits flood the WebView eval queue; batch to ~4 events per MB.
            move |chunk_length, content_length| {
                if !started {
                    started = true;
                    let _ = progress_app.emit(
                        PROGRESS_EVENT,
                        json!({ "event": "Started", "data": { "contentLength": content_length } }),
                    );
                }
                pending_bytes += chunk_length;
                if pending_bytes < EMIT_THRESHOLD {
                    return;
                }
                let _ = progress_app.emit(
                    PROGRESS_EVENT,
                    json!({ "event": "Progress", "data": { "chunkLength": pending_bytes } }),
                );
                pending_bytes = 0;
            },
            move || {
                // Only chance to emit on Windows - the installer path exits the process next.
                let _ = finish_app.emit(PROGRESS_EVENT, json!({ "event": "Finished" }));
            },
        )
        .await
        .map_err(|e| format!("OTHER:{e}"))?;

    let mut pending = state.pending.lock().unwrap_or_else(|poison| poison.into_inner());
    *pending = None;
    Ok(())
}

#[cfg(test)]
mod tests {
    use std::path::Path;

    use super::{blocker_for_exe_path, bundle_parent_dir, dir_is_writable};

    #[test]
    fn translocated_path_is_blocked() {
        let path = "/private/var/folders/ab/xyz/AppTranslocation/1234-ABCD/d/Extreme InfiniTV.app/Contents/MacOS/app";
        assert_eq!(blocker_for_exe_path(path), Some("translocated"));
    }

    #[test]
    fn mounted_disk_image_is_blocked() {
        let path = "/Volumes/Extreme InfiniTV/Extreme InfiniTV.app/Contents/MacOS/app";
        assert_eq!(blocker_for_exe_path(path), Some("disk-image"));
    }

    #[test]
    fn applications_folder_is_allowed() {
        let path = "/Applications/Extreme InfiniTV.app/Contents/MacOS/app";
        assert_eq!(blocker_for_exe_path(path), None);
    }

    #[test]
    fn volumes_substring_elsewhere_is_allowed() {
        let path = "/Users/me/Volumes/Extreme InfiniTV.app/Contents/MacOS/app";
        assert_eq!(blocker_for_exe_path(path), None);
    }

    #[test]
    fn unbundled_binary_is_blocked() {
        let path = "/Users/me/repo/src-tauri/target/debug/app";
        assert_eq!(blocker_for_exe_path(path), Some("not-bundled"));
    }

    #[test]
    fn bundle_parent_is_directory_containing_app() {
        let exe = Path::new("/Applications/Extreme InfiniTV.app/Contents/MacOS/app");
        assert_eq!(bundle_parent_dir(exe), Some(Path::new("/Applications")));
    }

    #[test]
    fn fresh_temp_dir_is_writable() {
        let dir = std::env::temp_dir().join(format!("xt-updater-test-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let writable = dir_is_writable(&dir);
        let _ = std::fs::remove_dir_all(&dir);
        assert!(writable);
    }

    #[test]
    fn missing_dir_is_not_writable() {
        let dir = std::env::temp_dir().join(format!("xt-updater-missing-{}", std::process::id()));
        assert!(!dir_is_writable(&dir));
    }
}
