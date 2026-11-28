use std::path::PathBuf;
use std::process::{Command, Output, Stdio};
use std::sync::Mutex;
use tauri::{AppHandle, Emitter, Manager, State, WebviewWindow};
use tempfile::{Builder, TempDir};

use crate::err;

const REMOTE: &str = "https://github.com/kkphil/md-ligth.git";
const BRANCH: &str = "refs/heads/main";
const SCRIPT: &str = include_str!("../../scripts/update-macos.sh");
const BUILD: Option<&str> = option_env!("MD_LIGHT_BUILD_REVISION");

#[derive(Default)]
pub struct Updates(Mutex<UpdateState>);

#[derive(Default)]
struct UpdateState {
    latest: Option<String>,
    building: bool,
    staged: Option<StagedUpdate>,
    restart: bool,
}

struct StagedUpdate {
    stage: TempDir,
    installed: PathBuf,
    revision: String,
}

#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct UpdateStatus {
    version: String,
    installed_revision: Option<&'static str>,
    latest_revision: Option<String>,
    ready_revision: Option<String>,
    building: bool,
}

impl UpdateState {
    fn status(&self, app: &AppHandle) -> UpdateStatus {
        UpdateStatus {
            version: app.package_info().version.to_string(),
            installed_revision: BUILD,
            latest_revision: self.latest.clone(),
            ready_revision: self.staged.as_ref().map(|update| update.revision.clone()),
            building: self.building,
        }
    }
}

fn checked_output(output: Output) -> Result<Vec<u8>, String> {
    if output.status.success() {
        return Ok(output.stdout);
    }
    let stderr = String::from_utf8_lossy(&output.stderr);
    let stdout = String::from_utf8_lossy(&output.stdout);
    let log = if stderr.trim().is_empty() {
        &stdout
    } else {
        &stderr
    };
    let mut tail: Vec<_> = log.lines().rev().take(10).collect();
    tail.reverse();
    if tail.is_empty() {
        Err(format!("Update command exited with {}.", output.status))
    } else {
        Err(tail.join("\n"))
    }
}

fn remote_revision() -> Result<String, String> {
    let output = Command::new("/usr/bin/git")
        .args([
            "-c",
            "http.lowSpeedLimit=1",
            "-c",
            "http.lowSpeedTime=15",
            "ls-remote",
            "--exit-code",
            REMOTE,
            BRANCH,
        ])
        .env("GIT_TERMINAL_PROMPT", "0")
        .output()
        .map_err(err)?;
    let data = checked_output(output)?;
    let rows = std::str::from_utf8(&data).map_err(err)?;
    rows.lines()
        .find_map(|row| {
            let (revision, reference) = row.split_once('\t')?;
            (reference == BRANCH
                && revision.len() == 40
                && revision.bytes().all(|byte| byte.is_ascii_hexdigit()))
            .then(|| revision.to_owned())
        })
        .ok_or_else(|| "GitHub did not return a valid build revision.".into())
}

fn installed_bundle() -> Result<PathBuf, String> {
    let executable = std::env::current_exe()
        .map_err(err)?
        .canonicalize()
        .map_err(err)?;
    let bundle = executable.ancestors().nth(3).filter(|path| {
        path.extension().is_some_and(|ext| ext == "app")
            && path.join("Contents/Info.plist").is_file()
            && path.join("Contents/MacOS/md-light") == executable
    });
    bundle
        .map(PathBuf::from)
        .ok_or_else(|| "Install md-light as a macOS app before using in-app updates.".into())
}

fn prepare(revision: String) -> Result<StagedUpdate, String> {
    let installed = installed_bundle()?;
    // Keep the prepared bundle beside the installation so replacing it uses a rename.
    let stage = Builder::new()
        .prefix(".md-light-update-")
        .tempdir_in(
            installed
                .parent()
                .ok_or("Cannot find the application folder.")?,
        )
        .map_err(err)?;
    let work = Builder::new()
        .prefix("md-light-build-")
        .tempdir()
        .map_err(err)?;
    let output = Command::new("/bin/bash")
        .args(["-c", SCRIPT, "md-light-updater", "prepare"])
        .arg(work.path())
        .arg(stage.path().join("md-light.app"))
        .arg(&installed)
        .args([REMOTE, &revision])
        .output()
        .map_err(err)?;
    checked_output(output)?;
    Ok(StagedUpdate {
        stage,
        installed,
        revision,
    })
}

#[tauri::command]
pub fn update_status(app: AppHandle, updates: State<Updates>) -> UpdateStatus {
    updates.0.lock().unwrap().status(&app)
}

#[tauri::command]
pub async fn check_update(app: AppHandle) -> Result<UpdateStatus, String> {
    let latest = tauri::async_runtime::spawn_blocking(remote_revision)
        .await
        .map_err(err)??;
    let updates = app.state::<Updates>();
    let mut state = updates.0.lock().unwrap();
    state.latest = Some(latest);
    Ok(state.status(&app))
}

#[tauri::command]
pub async fn prepare_update(app: AppHandle) -> Result<UpdateStatus, String> {
    let revision = {
        let updates = app.state::<Updates>();
        let mut state = updates.0.lock().unwrap();
        if state.building || state.restart {
            return Ok(state.status(&app));
        }
        let latest = state
            .latest
            .clone()
            .ok_or("Check GitHub for updates first.")?;
        if Some(latest.as_str()) == BUILD
            || state
                .staged
                .as_ref()
                .is_some_and(|other| other.revision == latest)
        {
            return Ok(state.status(&app));
        }
        state.building = true;
        latest
    };
    let prepared = tauri::async_runtime::spawn_blocking(move || prepare(revision))
        .await
        .map_err(err)
        .and_then(|result| result);
    let updates = app.state::<Updates>();
    let mut state = updates.0.lock().unwrap();
    state.building = false;
    state.staged = Some(prepared?);
    Ok(state.status(&app))
}

#[tauri::command]
pub fn install_update(app: AppHandle, window: WebviewWindow) -> Result<(), String> {
    let updates = app.state::<Updates>();
    {
        let mut state = updates.0.lock().unwrap();
        if state.staged.is_none() || state.building {
            return Err("No prepared update is ready to install.".into());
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
    if !state.restart {
        return Ok(());
    }
    let update = state
        .staged
        .as_ref()
        .ok_or("The prepared update is missing.")?;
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
        .stdin(Stdio::null())
        .stdout(log.try_clone().map_err(err)?)
        .stderr(log)
        .spawn()
        .map_err(err)?;
    let _ = state.staged.take().unwrap().stage.keep();
    Ok(())
}
