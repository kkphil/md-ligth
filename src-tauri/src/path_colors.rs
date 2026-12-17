use std::collections::BTreeMap;
use std::io::{self, Write};
use std::path::{Path, PathBuf};
use std::sync::Mutex;

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Emitter, Manager, State};

use crate::err;

#[derive(Clone, Copy, Deserialize, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Color {
    Red,
    Orange,
    Yellow,
    Green,
    Blue,
    Purple,
    Gray,
    Pink,
}

#[derive(Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Kind {
    File,
    Folder,
}

#[derive(Default, Deserialize, Serialize)]
#[serde(default)]
pub struct PathColors {
    files: BTreeMap<String, Color>,
    folders: BTreeMap<String, Color>,
}

#[derive(Default)]
pub struct ColorStore(Mutex<()>);

fn config_path(app: &AppHandle) -> Result<PathBuf, String> {
    Ok(app
        .path()
        .app_config_dir()
        .map_err(err)?
        .join("path-colors.json"))
}

fn read(path: &Path) -> Result<PathColors, String> {
    match std::fs::read(path) {
        Ok(bytes) => serde_json::from_slice(&bytes).map_err(err),
        Err(error) if error.kind() == io::ErrorKind::NotFound => Ok(PathColors::default()),
        Err(error) => Err(err(error)),
    }
}

fn write(path: &Path, colors: &PathColors) -> Result<(), String> {
    let dir = path.parent().ok_or("Missing color settings directory.")?;
    std::fs::create_dir_all(dir).map_err(err)?;
    let mut temp = tempfile::NamedTempFile::new_in(dir).map_err(err)?;
    serde_json::to_writer_pretty(&mut temp, colors).map_err(err)?;
    temp.flush().map_err(err)?;
    temp.persist(path).map_err(err)?;
    Ok(())
}

#[tauri::command]
pub fn load_path_colors(app: AppHandle) -> Result<PathColors, String> {
    read(&config_path(&app)?)
}

fn update(
    app: &AppHandle,
    store: &ColorStore,
    change: impl FnOnce(&mut PathColors),
) -> Result<(), String> {
    let _guard = store.0.lock().unwrap();
    let path = config_path(app)?;
    let mut colors = read(&path)?;
    change(&mut colors);
    write(&path, &colors)?;
    app.emit("path-colors-changed", &colors).map_err(err)
}

#[tauri::command]
pub fn set_path_color(
    app: AppHandle,
    store: State<ColorStore>,
    kind: Kind,
    path: String,
    color: Option<Color>,
) -> Result<(), String> {
    update(&app, &store, |colors| {
        let entries = match kind {
            Kind::File => &mut colors.files,
            Kind::Folder => &mut colors.folders,
        };
        if let Some(color) = color {
            entries.insert(path, color);
        } else {
            entries.remove(&path);
        }
    })
}

#[tauri::command]
pub fn move_file_color(
    app: AppHandle,
    store: State<ColorStore>,
    from: String,
    to: String,
) -> Result<(), String> {
    update(&app, &store, |colors| {
        if let Some(color) = colors.files.remove(&from) {
            colors.files.insert(to, color);
        } else {
            colors.files.remove(&to);
        }
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn saves_and_replaces_colors_in_a_fresh_config_directory() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("config/path-colors.json");
        let mut colors = read(&path).unwrap();
        colors.files.insert("/Notes/Plan.md".into(), Color::Orange);
        colors.folders.insert("/Notes".into(), Color::Blue);
        write(&path, &colors).unwrap();

        let mut reloaded = read(&path).unwrap();
        assert!(matches!(
            reloaded.files.remove("/Notes/Plan.md"),
            Some(Color::Orange)
        ));
        assert!(matches!(reloaded.folders.get("/Notes"), Some(Color::Blue)));
        write(&path, &reloaded).unwrap();
        let reloaded = read(&path).unwrap();
        assert!(reloaded.files.is_empty());
        assert!(matches!(reloaded.folders.get("/Notes"), Some(Color::Blue)));
    }
}
