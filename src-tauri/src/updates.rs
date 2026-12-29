use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::Mutex;
use std::time::Duration;

use semver::Version;
use sha2::{Digest, Sha256};
use tauri::{AppHandle, Emitter, Manager, State, WebviewWindow};
use tempfile::{Builder, TempDir};

use crate::err;

const LATEST_RELEASE: &str = "https://api.github.com/repos/kkphil/md-ligth/releases/latest";
const RELEASE_DOWNLOADS: &str = "https://github.com/kkphil/md-ligth/releases/download";
const UPDATE_ASSET: &str = "md-light-macos-update.zip";
const MAX_UPDATE_BYTES: u64 = 256 * 1024 * 1024;
const SCRIPT: &str = include_str!("../../scripts/update-macos.sh");
const BUILD: Option<&str> = option_env!("MD_LIGHT_BUILD_REVISION");

#[derive(Default)]
pub struct Updates(Mutex<UpdateState>);

#[derive(Default)]
struct UpdateState {
    checked: bool,
    checking: bool,
    latest: Option<ReleaseUpdate>,
    downloading: bool,
    staged: Option<StagedUpdate>,
    restart: bool,
}

#[derive(Clone)]
struct ReleaseUpdate {
    version: Version,
    url: String,
    size: u64,
    sha256: String,
}

#[derive(serde::Deserialize)]
struct GitHubRelease {
    tag_name: String,
    assets: Vec<GitHubAsset>,
}

#[derive(serde::Deserialize)]
struct GitHubAsset {
    name: String,
    size: u64,
    digest: Option<String>,
}

struct StagedUpdate {
    stage: TempDir,
    installed: PathBuf,
    version: Version,
}

#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct UpdateStatus {
    version: String,
    installed_revision: Option<&'static str>,
    checked: bool,
    checking: bool,
    latest_version: Option<String>,
    ready_version: Option<String>,
    downloading: bool,
}

impl UpdateState {
    fn status(&self, app: &AppHandle) -> UpdateStatus {
        UpdateStatus {
            version: app.package_info().version.to_string(),
            installed_revision: BUILD,
            checked: self.checked,
            checking: self.checking,
            latest_version: self
                .latest
                .as_ref()
                .map(|update| update.version.to_string()),
            ready_version: self
                .staged
                .as_ref()
                .map(|update| update.version.to_string()),
            downloading: self.downloading,
        }
    }
}

impl GitHubRelease {
    fn into_update(self, installed: &Version) -> Result<Option<ReleaseUpdate>, String> {
        let version = Version::parse(self.tag_name.strip_prefix('v').unwrap_or(&self.tag_name))
            .map_err(|error| format!("Invalid GitHub release version: {error}"))?;
        if !version.pre.is_empty() || version.cmp_precedence(installed).is_le() {
            return Ok(None);
        }
        let asset = self
            .assets
            .into_iter()
            .find(|asset| asset.name == UPDATE_ASSET)
            .ok_or_else(|| format!("GitHub release {version} has no macOS update package."))?;
        let sha256 = asset
            .digest
            .as_deref()
            .and_then(|digest| digest.strip_prefix("sha256:"))
            .filter(|hash| hash.len() == 64 && hash.bytes().all(|byte| byte.is_ascii_hexdigit()))
            .ok_or_else(|| format!("GitHub release {version} has no valid SHA-256 checksum."))?
            .to_ascii_lowercase();
        if asset.size == 0 || asset.size > MAX_UPDATE_BYTES {
            return Err(format!(
                "GitHub release {version} has an invalid update package size."
            ));
        }
        Ok(Some(ReleaseUpdate {
            version,
            url: format!("{RELEASE_DOWNLOADS}/{}/{UPDATE_ASSET}", self.tag_name),
            size: asset.size,
            sha256,
        }))
    }
}

fn github(timeout: Duration) -> ureq::Agent {
    let tls = ureq::tls::TlsConfig::builder()
        .provider(ureq::tls::TlsProvider::NativeTls)
        .build();
    ureq::Agent::config_builder()
        .tls_config(tls)
        .https_only(true)
        .timeout_global(Some(timeout))
        .timeout_connect(Some(Duration::from_secs(15)))
        .build()
        .into()
}

fn check_error(error: ureq::Error) -> String {
    match error {
        ureq::Error::StatusCode(404) => "GitHub has no published md-light release.".into(),
        ureq::Error::StatusCode(code @ 500..=599) => {
            format!("GitHub is currently unavailable (HTTP {code}). Try again later.")
        }
        error => format!("Could not check GitHub for updates: {error}"),
    }
}

fn latest_update(installed: &Version) -> Result<Option<ReleaseUpdate>, String> {
    let mut response = match github(Duration::from_secs(30))
        .get(LATEST_RELEASE)
        .header("Accept", "application/vnd.github+json")
        .header("User-Agent", "md-light-updater")
        .call()
    {
        Ok(response) => response,
        Err(error) => return Err(check_error(error)),
    };
    let bytes = response
        .body_mut()
        .with_config()
        .limit(1024 * 1024)
        .read_to_vec()
        .map_err(err)?;
    let release: GitHubRelease = serde_json::from_slice(&bytes).map_err(err)?;
    release.into_update(installed)
}

fn download(update: &ReleaseUpdate, path: &Path) -> Result<(), String> {
    let mut response = github(Duration::from_secs(600))
        .get(&update.url)
        .header("User-Agent", "md-light-updater")
        .call()
        .map_err(|error| format!("Could not download version {}: {error}", update.version))?;
    let mut file = std::fs::File::create(path).map_err(err)?;
    verify_download(update, response.body_mut().as_reader(), &mut file)
}

fn verify_download(
    update: &ReleaseUpdate,
    input: impl Read,
    mut file: impl Write,
) -> Result<(), String> {
    let mut reader = input.take(update.size + 1);
    let mut hash = Sha256::new();
    let mut size = 0;
    let mut buffer = [0; 64 * 1024];
    loop {
        let count = reader.read(&mut buffer).map_err(err)?;
        if count == 0 {
            break;
        }
        size += count as u64;
        hash.update(&buffer[..count]);
        file.write_all(&buffer[..count]).map_err(err)?;
    }
    if size != update.size || format!("{:x}", hash.finalize()) != update.sha256 {
        return Err(
            "The downloaded update does not match GitHub's size or SHA-256 checksum.".into(),
        );
    }
    Ok(())
}

fn installed_bundle() -> Result<PathBuf, String> {
    let executable = std::env::current_exe()
        .and_then(|path| path.canonicalize())
        .map_err(err)?;
    let bundle = executable.ancestors().nth(3).filter(|path| {
        cfg!(target_os = "macos")
            && path.extension().is_some_and(|ext| ext == "app")
            && path.join("Contents/Info.plist").is_file()
            && path.join("Contents/MacOS/md-light") == executable
            && !path
                .components()
                .any(|part| part.as_os_str() == "AppTranslocation")
    });
    bundle.map(PathBuf::from).ok_or_else(|| {
        "Move md-light to Applications or ~/Applications and open the installed copy to use updates.".into()
    })
}

fn prepare(update: ReleaseUpdate) -> Result<StagedUpdate, String> {
    let installed = installed_bundle()?;
    // Staging beside the installation lets the helper replace the bundle using a rename.
    let stage = Builder::new()
        .prefix(".md-light-update-")
        .tempdir_in(installed.parent().ok_or("Cannot find the application folder.")?)
        .map_err(|error| format!("Cannot stage an update beside md-light. Move the app to a writable Applications folder and reopen it. {error}"))?;
    let archive = stage.path().join(UPDATE_ASSET);
    download(&update, &archive)?;
    let output = Command::new("/bin/bash")
        .args(["-c", SCRIPT, "md-light-updater", "prepare"])
        .arg(&archive)
        .arg(stage.path())
        .arg(update.version.to_string())
        .output()
        .map_err(err)?;
    if !output.status.success() {
        let log = String::from_utf8_lossy(&output.stderr);
        return Err(format!(
            "Could not prepare the macOS update ({}). {}",
            output.status,
            log.trim()
        ));
    }
    std::fs::remove_file(archive).map_err(err)?;
    Ok(StagedUpdate {
        stage,
        installed,
        version: update.version,
    })
}

#[tauri::command]
pub fn update_status(app: AppHandle, updates: State<Updates>) -> UpdateStatus {
    updates.0.lock().unwrap().status(&app)
}

#[tauri::command]
pub async fn check_update(app: AppHandle) -> Result<UpdateStatus, String> {
    let updates = app.state::<Updates>();
    {
        let mut state = updates.0.lock().unwrap();
        if state.checking || state.downloading || state.restart {
            return Ok(state.status(&app));
        }
        state.checking = true;
    }
    let version = app.package_info().version.clone();
    let latest = tauri::async_runtime::spawn_blocking(move || latest_update(&version))
        .await
        .map_err(err)
        .and_then(|result| result);
    let mut state = updates.0.lock().unwrap();
    state.checking = false;
    // A failed check must not leave an earlier "up to date" result standing.
    state.checked = false;
    let latest = latest?;
    if !state.downloading && !state.restart {
        if state.staged.as_ref().is_some_and(|staged| {
            latest
                .as_ref()
                .is_none_or(|latest| staged.version != latest.version)
        }) {
            state.staged = None;
        }
        state.checked = true;
        state.latest = latest;
    }
    Ok(state.status(&app))
}

fn automatic_updates_enabled(app: &AppHandle) -> bool {
    crate::load_settings(app.clone())
        .get("autoUpdate")
        .and_then(serde_json::Value::as_bool)
        .unwrap_or(true)
}

#[cfg(target_os = "macos")]
pub fn start_automatic_updates(app: &AppHandle) {
    if !automatic_updates_enabled(app) || installed_bundle().is_err() {
        return;
    }
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        if let Ok(status) = check_update(app.clone()).await {
            if status.latest_version.is_some() && automatic_updates_enabled(&app) {
                let _ = prepare_update(app.clone()).await;
            }
        }
        let _ = app.emit("update-status-changed", ());
    });
}

#[tauri::command]
pub async fn prepare_update(app: AppHandle) -> Result<UpdateStatus, String> {
    let update = {
        let updates = app.state::<Updates>();
        let mut state = updates.0.lock().unwrap();
        if state.downloading || state.restart || state.staged.is_some() {
            return Ok(state.status(&app));
        }
        let latest = state
            .latest
            .clone()
            .ok_or("Check GitHub for updates first.")?;
        state.downloading = true;
        latest
    };
    let prepared = tauri::async_runtime::spawn_blocking(move || prepare(update))
        .await
        .map_err(err)
        .and_then(|result| result);
    let updates = app.state::<Updates>();
    let mut state = updates.0.lock().unwrap();
    state.downloading = false;
    state.staged = Some(prepared?);
    Ok(state.status(&app))
}

#[tauri::command]
pub fn install_update(app: AppHandle, window: WebviewWindow) -> Result<(), String> {
    let updates = app.state::<Updates>();
    {
        let mut state = updates.0.lock().unwrap();
        if state.restart {
            return Ok(());
        }
        if state.staged.is_none() {
            return Err("No downloaded update is ready to install.".into());
        }
        state.restart = true;
    }
    if let Err(error) = app.emit_to(window.label(), "menu", "quit") {
        cancel_restart(&app);
        return Err(err(error));
    }
    Ok(())
}

pub fn cancel_restart(app: &AppHandle) {
    app.state::<Updates>().0.lock().unwrap().restart = false;
}

pub fn install_on_exit(app: &AppHandle) -> Result<(), String> {
    let updates = app.state::<Updates>();
    let mut state = updates.0.lock().unwrap();
    let restart = state.restart;
    let Some(update) = state.staged.as_ref() else {
        return if restart {
            Err("The downloaded update is missing.".into())
        } else {
            Ok(())
        };
    };
    if !restart && !automatic_updates_enabled(app) {
        return Ok(());
    }
    if let Err(error) = spawn_installer(app, update, restart) {
        if restart {
            return Err(error);
        }
        eprintln!("Could not install the staged md-light update: {error}");
        return Ok(());
    }
    let _ = state.staged.take().unwrap().stage.keep();
    Ok(())
}

fn spawn_installer(app: &AppHandle, update: &StagedUpdate, restart: bool) -> Result<(), String> {
    let log_path = app.path().app_log_dir().map_err(err)?.join("update.log");
    if let Some(parent) = log_path.parent() {
        std::fs::create_dir_all(parent).map_err(err)?;
    }
    let log = std::fs::File::create(log_path).map_err(err)?;
    Command::new("/bin/bash")
        .args([
            "-c",
            SCRIPT,
            "md-light-updater",
            "install",
            &std::process::id().to_string(),
        ])
        .arg(update.stage.path().join("md-light.app"))
        .arg(&update.installed)
        .arg(app.package_info().version.to_string())
        .arg(if restart { "restart" } else { "deferred" })
        .stdin(Stdio::null())
        .stdout(log.try_clone().map_err(err)?)
        .stderr(log)
        .spawn()
        .map_err(err)?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    const CONTENTS: &[u8] = b"update package";

    fn release(tag: &str) -> GitHubRelease {
        serde_json::from_value(serde_json::json!({
            "tag_name": tag,
            "assets": [{
                "name": UPDATE_ASSET,
                "size": CONTENTS.len(),
                "digest": format!("sha256:{:x}", Sha256::digest(CONTENTS))
            }]
        }))
        .unwrap()
    }

    #[test]
    fn offers_only_newer_stable_releases() {
        let installed = Version::parse("0.1.2").unwrap();
        for tag in ["v0.1.1", "v0.1.2", "v0.1.2+other", "v0.1.10-beta.1"] {
            let mut older = release(tag);
            older.assets.clear();
            assert!(older.into_update(&installed).unwrap().is_none());
        }
        let update = release("v0.1.10").into_update(&installed).unwrap().unwrap();
        assert_eq!(update.version, Version::parse("0.1.10").unwrap());
        assert_eq!(
            update.url,
            format!("{RELEASE_DOWNLOADS}/v0.1.10/{UPDATE_ASSET}")
        );
    }

    #[test]
    fn explains_failed_checks() {
        let message = |code| check_error(ureq::Error::StatusCode(code));
        for code in [500, 502, 504] {
            assert_eq!(
                message(code),
                format!("GitHub is currently unavailable (HTTP {code}). Try again later.")
            );
        }
        assert_eq!(message(404), "GitHub has no published md-light release.");
        assert!(message(403).starts_with("Could not check GitHub for updates:"));
    }

    #[test]
    fn requires_a_release_asset_with_a_checksum() {
        let installed = Version::parse("0.1.2").unwrap();
        let mut missing = release("v0.1.3");
        missing.assets[0].name = "md-light.dmg".into();
        assert!(missing.into_update(&installed).is_err());
        let mut unsigned = release("v0.1.3");
        unsigned.assets[0].digest = None;
        assert!(unsigned.into_update(&installed).is_err());
    }

    #[test]
    fn verifies_the_download_before_unpacking() {
        let installed = Version::parse("0.1.2").unwrap();
        let update = release("v0.1.3").into_update(&installed).unwrap().unwrap();
        let mut output = Vec::new();
        assert!(verify_download(&update, CONTENTS, &mut output).is_ok());
        assert_eq!(&output, CONTENTS);
        for bad in [
            &b"update packag"[..],
            &b"update packag!"[..],
            &b"update packages"[..],
        ] {
            assert!(verify_download(&update, bad, std::io::sink()).is_err());
        }
    }
}
