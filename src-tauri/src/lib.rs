use std::collections::{HashMap, HashSet};
use std::io::{self, Read, Write};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::sync::Mutex;

#[cfg(target_os = "macos")]
use tauri::menu::AboutMetadata;
use tauri::menu::{Menu, MenuBuilder, MenuEvent, MenuItem, SubmenuBuilder, WINDOW_SUBMENU_ID};
use tauri::ipc::{InvokeBody, Request};
use tauri::{
    AppHandle, Emitter, Manager, RunEvent, State, Url, WebviewUrl, WebviewWindow,
    WebviewWindowBuilder, Window, WindowEvent, Wry,
};
use tauri_plugin_dialog::DialogExt;

mod path_colors;
mod updates;

/// Shared between all editor windows.
#[derive(Default)]
struct AppState {
    /// Files the OS asked us to open (Finder "Open With", drag onto the Dock icon, ...)
    /// that no window has picked up yet.
    pending: Mutex<HashMap<String, Vec<String>>>,
    /// Documents by window label, including windows still loading.
    documents: Mutex<HashMap<String, OpenDocument>>,
    /// Labels of windows with unsaved changes, so quitting can ask about each one.
    dirty: Mutex<HashSet<String>>,
    quit_reviewed: Mutex<HashSet<String>>,
    quitting: AtomicBool,
}

struct OpenDocument {
    path: String,
    identity: PathBuf,
    view: DocumentView,
}

#[derive(Clone, Copy, Default, serde::Deserialize, serde::Serialize)]
struct DocumentView {
    scroll_top: f64,
    source: bool,
}

#[derive(serde::Deserialize, serde::Serialize)]
struct SessionDocument {
    path: String,
    view: DocumentView,
}

impl OpenDocument {
    fn new(path: String) -> Self {
        let identity = document_identity(&path);
        Self { path, identity, view: DocumentView::default() }
    }
}

impl AppState {
    /// Returns the existing owner, or reserves the path for `label`.
    fn claim_document(&self, label: &str, path: &str) -> Option<String> {
        let mut documents = self.documents.lock().unwrap();
        let document = OpenDocument::new(path.into());
        if let Some((owner, _)) = documents.iter().find(|(_, open)| open.identity == document.identity) {
            return Some(owner.clone());
        }
        documents.insert(label.into(), document);
        None
    }
}

static WINDOW_COUNTER: AtomicUsize = AtomicUsize::new(0);

const MARKDOWN_EXTENSIONS: &[&str] = &["md", "markdown", "mdown", "mkd", "txt"];
const MAX_IMAGE_BYTES: u64 = 50 * 1024 * 1024;

fn err(e: impl std::fmt::Display) -> String {
    e.to_string()
}

// ---------------------------------------------------------------------------
// Commands called from the frontend
// ---------------------------------------------------------------------------

#[tauri::command]
fn read_file(path: String) -> Result<FileSnapshot, String> {
    read_snapshot(&path).map_err(err)
}

#[tauri::command]
fn open_linked_file(path: String, document_path: Option<String>) -> Result<(), String> {
    let path = PathBuf::from(path);
    let path = if path.is_absolute() {
        path
    } else {
        let parent = document_path.as_deref().map(Path::new).filter(|path| path.is_absolute())
            .and_then(Path::parent).ok_or("Save this document to open relative file links.")?;
        parent.join(path)
    };
    let metadata = path.metadata().map_err(err)?;
    if !metadata.is_file() && !metadata.is_dir() {
        return Err("The link must point to a file or folder.".into());
    }
    open_with_default_app(&path)
}

#[cfg(target_os = "macos")]
fn open_with_default_app(path: &Path) -> Result<(), String> {
    use objc2_app_kit::NSWorkspace;
    use objc2_foundation::{NSString, NSURL};

    let path = path.to_str().ok_or("The file path is not valid UTF-8.")?;
    let url = NSURL::fileURLWithPath(&NSString::from_str(path));
    NSWorkspace::sharedWorkspace().openURL(&url).then_some(())
        .ok_or_else(|| "macOS could not open this item with its default app.".into())
}

#[cfg(not(target_os = "macos"))]
fn open_with_default_app(path: &Path) -> Result<(), String> {
    tauri_plugin_opener::open_path(path, None::<&str>).map_err(err)
}

#[tauri::command]
fn clipboard_text() -> Option<String> {
    #[cfg(target_os = "macos")]
    {
        use objc2_app_kit::{NSPasteboard, NSPasteboardTypeString};
        NSPasteboard::generalPasteboard().stringForType(unsafe { NSPasteboardTypeString }).map(|text| text.to_string())
    }
    #[cfg(not(target_os = "macos"))]
    None
}

#[derive(serde::Serialize)]
struct FileSnapshot {
    content: String,
    revision: String,
}

#[derive(serde::Serialize)]
#[serde(tag = "status", rename_all = "snake_case")]
enum DiskChange {
    Unchanged,
    Changed { snapshot: FileSnapshot },
    Missing,
}

fn file_revision(metadata: &std::fs::Metadata) -> String {
    let mut revision = format!("{}:{:?}", metadata.len(), metadata.modified().ok());
    #[cfg(unix)]
    {
        use std::os::unix::fs::MetadataExt;
        revision.push_str(&format!(":{}:{}:{}:{}", metadata.dev(), metadata.ino(), metadata.ctime(), metadata.ctime_nsec()));
    }
    revision
}

fn read_snapshot(path: &str) -> io::Result<FileSnapshot> {
    if !std::fs::metadata(path)?.is_file() {
        return Err(io::Error::new(io::ErrorKind::InvalidInput, "The path is not a regular file."));
    }
    let mut file = std::fs::File::open(path)?;
    let revision = file_revision(&file.metadata()?);
    let mut content = String::new();
    file.read_to_string(&mut content)?;
    if file_revision(&std::fs::metadata(path)?) != revision {
        return Err(io::Error::new(io::ErrorKind::WouldBlock, "The file changed while it was being read."));
    }
    Ok(FileSnapshot { content, revision })
}

#[tauri::command]
async fn check_file(path: String, revision: String) -> Result<DiskChange, String> {
    tauri::async_runtime::spawn_blocking(move || match std::fs::metadata(&path) {
        Ok(meta) if !meta.is_file() => Ok(DiskChange::Missing),
        Ok(meta) if file_revision(&meta) == revision => Ok(DiskChange::Unchanged),
        Ok(_) => read_snapshot(&path).map(|snapshot| DiskChange::Changed { snapshot }).map_err(err),
        Err(e) if e.kind() == io::ErrorKind::NotFound => Ok(DiskChange::Missing),
        Err(e) => Err(err(e)),
    }).await.map_err(err)?
}

#[tauri::command]
fn write_file(path: String, contents: String, create: bool, expected_revision: Option<String>, copy_of: Option<String>) -> Result<Option<String>, String> {
    if copy_of.is_some_and(|original| document_identity(&original) == document_identity(&path)) {
        return Err("Choose a different location for the copy.".into());
    }
    // Open without truncating so a stale save cannot overwrite outside changes.
    let mut file = match std::fs::OpenOptions::new().write(true).create(create && expected_revision.is_none()).open(&path) {
        Ok(file) => file,
        Err(e) if expected_revision.is_some() && e.kind() == io::ErrorKind::NotFound => return Ok(None),
        Err(e) => return Err(err(e)),
    };
    let revision = file_revision(&file.metadata().map_err(err)?);
    if expected_revision.as_ref().is_some_and(|expected| *expected != revision) {
        return Ok(None);
    }
    file.set_len(0).map_err(err)?;
    file.write_all(contents.as_bytes()).map_err(err)?;
    let saved = file_revision(&file.metadata().map_err(err)?);
    let matches = std::fs::metadata(&path).is_ok_and(|meta| file_revision(&meta) == saved);
    Ok(matches.then_some(saved))
}

#[tauri::command]
async fn new_window(app: AppHandle) -> Result<(), String> {
    open_window(&app, None).map_err(err)
}

#[tauri::command]
async fn open_document(
    window: WebviewWindow,
    app: AppHandle,
    path: String,
    reuse_window: bool,
) -> Result<Option<FileSnapshot>, String> {
    if !reuse_window {
        if !std::fs::metadata(&path).map_err(err)?.is_file() {
            return Err("The path is not a regular file.".into());
        }
        open_window(&app, Some(path)).map_err(err)?;
        return Ok(None);
    }
    let snapshot = read_snapshot(&path).map_err(err)?;
    Ok(claim_document(&app, window.label(), &path).then_some(snapshot))
}

#[tauri::command]
fn record_document(window: WebviewWindow, state: State<AppState>, path: Option<String>) -> Result<(), String> {
    let mut documents = state.documents.lock().unwrap();
    if let Some(path) = path {
        if !Path::new(&path).is_file() {
            return Err("The document is no longer at this path.".into());
        }
        let mut document = OpenDocument::new(path);
        if let Some(previous) = documents.get(window.label()) {
            document.view = previous.view;
        }
        documents.insert(window.label().into(), document);
    } else {
        documents.remove(window.label());
    }
    Ok(())
}

#[tauri::command]
fn record_view(window: WebviewWindow, app: AppHandle, path: String, scroll_top: f64, source: bool) -> Result<(), String> {
    let state = app.state::<AppState>();
    let mut documents = state.documents.lock().unwrap();
    let Some(document) = documents.get_mut(window.label()).filter(|document| document.path == path) else { return Ok(()) };
    document.view = DocumentView { scroll_top: scroll_top.max(0.0), source };
    write_session(&app, &documents)
}

#[tauri::command]
fn take_pending_files(window: WebviewWindow, state: State<AppState>) -> Vec<String> {
    state.pending.lock().unwrap().remove(window.label()).unwrap_or_default()
}

#[tauri::command]
fn set_dirty(window: Window, state: State<AppState>, dirty: bool) {
    let mut set = state.dirty.lock().unwrap();
    if dirty {
        set.insert(window.label().to_string());
    } else {
        set.remove(window.label());
    }
}

/// Marks a window as reviewed for this quit attempt while retaining its dirty state.
#[tauri::command]
fn continue_quit(window: Window, app: AppHandle) {
    app.state::<AppState>().quit_reviewed.lock().unwrap().insert(window.label().into());
    request_quit(&app);
}

#[tauri::command]
fn cancel_quit(app: AppHandle) {
    app.state::<AppState>().quit_reviewed.lock().unwrap().clear();
    updates::cancel_restart(&app);
}

// ---------------------------------------------------------------------------
// Images (see src/images.ts for the rules deciding where they go)
// ---------------------------------------------------------------------------

/// `dir/name`, or `dir/name-1.ext`, `-2` … if taken by a different file.
/// An existing file with identical content is reused instead of duplicated.
fn unique_path(dir: &Path, name: &str, content: &[u8]) -> PathBuf {
    let (stem, ext) = match name.rfind('.') {
        Some(i) if i > 0 => (&name[..i], &name[i..]),
        _ => (name, ""),
    };
    let mut n = 0;
    loop {
        let candidate = if n == 0 { dir.join(name) } else { dir.join(format!("{stem}-{n}{ext}")) };
        if !candidate.exists() || std::fs::read(&candidate).map(|d| d == content).unwrap_or(false) {
            return candidate;
        }
        n += 1;
    }
}

fn store(dir: &Path, name: &str, data: &[u8]) -> Result<String, String> {
    std::fs::create_dir_all(dir).map_err(err)?;
    let name: String = name
        .chars()
        .map(|c| if matches!(c, '/' | '\\' | ':' | '*' | '?' | '"' | '<' | '>' | '|') { '_' } else { c })
        .collect();
    let target = unique_path(dir, if name.is_empty() { "image.png" } else { &name }, data);
    if !target.exists() {
        std::fs::write(&target, data).map_err(err)?;
    }
    Ok(target.to_string_lossy().into_owned())
}

fn percent_decode(s: &str) -> String {
    let bytes = s.as_bytes();
    let hex = |b: u8| (b as char).to_digit(16);
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'%' && i + 2 < bytes.len() {
            if let (Some(h), Some(l)) = (hex(bytes[i + 1]), hex(bytes[i + 2])) {
                out.push((h * 16 + l) as u8);
                i += 3;
                continue;
            }
        }
        out.push(bytes[i]);
        i += 1;
    }
    String::from_utf8_lossy(&out).into_owned()
}

/// Copies a local image into `dir` (no-op if it already lives there).
#[tauri::command]
async fn copy_image(src: String, dir: String) -> Result<String, String> {
    let src_path = PathBuf::from(&src);
    let dir = PathBuf::from(dir);
    if src_path.parent() == Some(dir.as_path()) {
        return Ok(src);
    }
    let data = std::fs::read(&src_path).map_err(err)?;
    let name = src_path.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default();
    store(&dir, &name, &data)
}

/// Saves pasted image bytes (raw request body) as `x-dir`/`x-name`.
#[tauri::command]
async fn save_image(request: Request<'_>) -> Result<String, String> {
    let InvokeBody::Raw(data) = request.body() else {
        return Err("expected raw image bytes".into());
    };
    let header = |key: &str| {
        request
            .headers()
            .get(key)
            .and_then(|v| v.to_str().ok())
            .map(percent_decode)
            .ok_or_else(|| format!("missing {key} header"))
    };
    store(Path::new(&header("x-dir")?), &header("x-name")?, data)
}

/// Downloads an online image into `dir`.
#[tauri::command]
async fn download_image(url: String, dir: String) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || {
        // The OS's TLS stack (Security.framework on macOS) keeps the app small.
        let tls = ureq::tls::TlsConfig::builder().provider(ureq::tls::TlsProvider::NativeTls).build();
        let agent: ureq::Agent = ureq::Agent::config_builder().tls_config(tls).build().into();
        let mut response = agent.get(&url).call().map_err(err)?;
        let content_type = response
            .headers()
            .get("content-type")
            .and_then(|v| v.to_str().ok())
            .unwrap_or("")
            .to_ascii_lowercase();
        if !content_type.is_empty() && !content_type.starts_with("image/") {
            return Err(format!("{url} is not an image ({content_type})"));
        }
        let data = response
            .body_mut()
            .with_config()
            .limit(MAX_IMAGE_BYTES)
            .read_to_vec()
            .map_err(err)?;

        let mut name = Url::parse(&url)
            .ok()
            .and_then(|u| u.path_segments().and_then(|mut s| s.next_back().map(percent_decode)))
            .filter(|n| !n.is_empty())
            .unwrap_or_else(|| "image".into());
        if !name.contains('.') {
            let ext = match content_type.split(';').next().unwrap_or("") {
                "image/jpeg" => "jpg",
                "image/gif" => "gif",
                "image/webp" => "webp",
                "image/svg+xml" => "svg",
                "image/avif" => "avif",
                _ => "png",
            };
            name = format!("{name}.{ext}");
        }
        store(Path::new(&dir), &name, &data)
    })
    .await
    .map_err(err)?
}

/// Where pasted images go when no folder rule applies (like Typora's temp folder).
#[tauri::command]
fn app_image_dir(app: AppHandle) -> Result<String, String> {
    let dir = app.path().app_data_dir().map_err(err)?.join("images");
    std::fs::create_dir_all(&dir).map_err(err)?;
    Ok(dir.to_string_lossy().into_owned())
}

// ---------------------------------------------------------------------------
// Settings: one JSON file shared by all windows
// ---------------------------------------------------------------------------

fn settings_path(app: &AppHandle) -> Result<PathBuf, String> {
    Ok(app.path().app_config_dir().map_err(err)?.join("settings.json"))
}

#[tauri::command]
fn load_settings(app: AppHandle) -> serde_json::Value {
    settings_path(&app)
        .ok()
        .and_then(|p| std::fs::read_to_string(p).ok())
        .and_then(|s| serde_json::from_str(&s).ok())
        .unwrap_or(serde_json::Value::Null)
}

#[tauri::command]
fn save_settings(app: AppHandle, settings: serde_json::Value) -> Result<(), String> {
    let path = settings_path(&app)?;
    if let Some(dir) = path.parent() {
        std::fs::create_dir_all(dir).map_err(err)?;
    }
    let json = serde_json::to_string_pretty(&settings).map_err(err)?;
    let temp = path.with_extension(format!("{}.tmp", std::process::id()));
    std::fs::write(&temp, json).map_err(err)?;
    std::fs::rename(temp, path).map_err(err)?;
    app.emit("settings-changed", settings).map_err(err)
}

// ---------------------------------------------------------------------------
// Workspace: folder listing for the sidebar, new files, rename/move, recent folders
// ---------------------------------------------------------------------------

#[derive(serde::Serialize)]
struct DirEntry {
    name: String,
    path: String,
    dir: bool,
}

fn is_markdown(path: &Path) -> bool {
    path.extension()
        .and_then(|e| e.to_str())
        .is_some_and(|e| MARKDOWN_EXTENSIONS.contains(&e.to_ascii_lowercase().as_str()))
}

/// Subfolders and Markdown files of `dir` (hidden entries skipped), folders first.
#[tauri::command]
async fn list_dir(dir: String) -> Result<Vec<DirEntry>, String> {
    let mut entries: Vec<DirEntry> = std::fs::read_dir(&dir)
        .map_err(err)?
        .filter_map(|e| e.ok())
        .filter_map(|e| {
            let path = e.path();
            let name = e.file_name().to_string_lossy().into_owned();
            let dir = path.is_dir();
            if name.starts_with('.') || (!dir && !is_markdown(&path)) {
                return None;
            }
            Some(DirEntry { name, path: path.to_string_lossy().into_owned(), dir })
        })
        .collect();
    entries.sort_by(|a, b| b.dir.cmp(&a.dir).then_with(|| a.name.to_lowercase().cmp(&b.name.to_lowercase())));
    Ok(entries)
}

/// Walks the pinned folders once per Quick Open session without following directory symlinks.
#[tauri::command]
async fn quick_open_files(app: AppHandle) -> Result<Vec<String>, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let mut dirs: Vec<_> = read_list(&app, PathList::Folders).into_iter().map(PathBuf::from).collect();
        let mut files = HashSet::new();
        let mut seen_dirs = HashSet::new();
        while let Some(dir) = dirs.pop() {
            if !seen_dirs.insert(dir.clone()) { continue; }
            let Ok(entries) = std::fs::read_dir(dir) else { continue };
            for entry in entries.flatten() {
                if entry.file_name().to_string_lossy().starts_with('.') { continue; }
                let path = entry.path();
                let Ok(kind) = entry.file_type() else { continue };
                if kind.is_dir() {
                    dirs.push(path);
                } else if is_markdown(&path) && (kind.is_file() || (kind.is_symlink() && path.is_file())) {
                    files.insert(path.to_string_lossy().into_owned());
                }
            }
        }
        let mut files: Vec<_> = files.into_iter().collect();
        files.sort_unstable();
        files
    }).await.map_err(err)
}

/// Creates an empty `name` (adds `.md`, never overwrites: `Untitled-1.md` …) in `dir`.
#[tauri::command]
async fn create_file(dir: String, name: String, reuse_existing: Option<bool>) -> Result<String, String> {
    let dir = PathBuf::from(dir);
    std::fs::create_dir_all(&dir).map_err(err)?;
    let name = name.trim().trim_matches(|c| c == '/' || c == '\\');
    let name = if name.is_empty() { "Untitled".to_string() } else { name.to_string() };
    let name = if is_markdown(Path::new(&name)) { name } else { format!("{name}.md") };
    let (stem, ext) = name.rsplit_once('.').map(|(s, e)| (s.to_string(), format!(".{e}"))).unwrap_or((name.clone(), String::new()));
    let mut n = 0;
    loop {
        let candidate = if n == 0 { dir.join(&name) } else { dir.join(format!("{stem}-{n}{ext}")) };
        match std::fs::OpenOptions::new().write(true).create_new(true).open(&candidate) {
            Ok(_) => return Ok(candidate.to_string_lossy().into_owned()),
            Err(error) if error.kind() == io::ErrorKind::AlreadyExists => {
                if reuse_existing == Some(true) {
                    if candidate.is_file() { return Ok(candidate.to_string_lossy().into_owned()); }
                    return Err("A folder already has the proposed file name.".into());
                }
                n += 1;
            }
            Err(error) => return Err(err(error)),
        }
    }
}

/// Renames or moves a file. Refuses to overwrite an existing one.
#[tauri::command]
async fn rename_file(from: String, to: String) -> Result<(), String> {
    let (from, to) = (PathBuf::from(from), PathBuf::from(to));
    if from == to {
        return Ok(());
    }
    // A case-only rename on a case-insensitive disk "exists" already but is fine.
    let case_only = from.to_string_lossy().to_lowercase() == to.to_string_lossy().to_lowercase();
    if to.exists() && !case_only {
        return Err(format!("“{}” already exists", to.file_name().unwrap_or_default().to_string_lossy()));
    }
    if let Some(parent) = to.parent() {
        std::fs::create_dir_all(parent).map_err(err)?;
    }
    if std::fs::rename(&from, &to).is_err() {
        // Different volume: copy, then remove the original.
        std::fs::copy(&from, &to).map_err(err)?;
        std::fs::remove_file(&from).map_err(err)?;
    }
    Ok(())
}

/// Moves a sidebar file to the system Trash and releases any windows whose path is gone.
#[tauri::command]
async fn trash_file(app: AppHandle, path: String) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || {
        let state = app.state::<AppState>();
        let identity = document_identity(&path);
        move_to_trash(&path)?;
        let mut removed_paths = vec![path.clone()];
        {
            let mut documents = state.documents.lock().unwrap();
            documents.retain(|_, open| {
                // Trashing a symlink leaves windows opened through the original file intact.
                if open.identity != identity || Path::new(&open.path).is_file() {
                    return true;
                }
                removed_paths.push(open.path.clone());
                false
            });
            let _ = write_session(&app, &documents);
        }
        let _ = app.emit("files-trashed", removed_paths);
        Ok(())
    })
    .await
    .map_err(err)?
}

#[cfg(target_os = "macos")]
fn move_to_trash(path: &str) -> Result<(), String> {
    use objc2_foundation::{NSFileManager, NSString, NSURL};

    let entry = Path::new(path);
    if !entry.is_absolute() {
        return Err("Expected an absolute file path.".into());
    }
    let kind = std::fs::symlink_metadata(entry).map_err(err)?.file_type();
    if !kind.is_file() && !kind.is_symlink() {
        return Err("Only files can be moved to Trash from the sidebar.".into());
    }
    let url = NSURL::fileURLWithPath(&NSString::from_str(path));
    NSFileManager::defaultManager()
        .trashItemAtURL_resultingItemURL_error(&url, None)
        .map_err(err)
}

#[cfg(not(target_os = "macos"))]
fn move_to_trash(_: &str) -> Result<(), String> {
    Err("Moving files to Trash is supported on macOS.".into())
}

/// The two path lists behind the sidebar: folders pinned by the user (kept until
/// removed) and recently opened files.
#[derive(Clone, Copy)]
enum PathList {
    Folders,
    Files,
}

impl PathList {
    fn parse(kind: &str) -> Result<Self, String> {
        match kind {
            "folders" => Ok(Self::Folders),
            "files" => Ok(Self::Files),
            _ => Err(format!("unknown list {kind}")),
        }
    }
    fn file_name(self) -> &'static str {
        match self {
            Self::Folders => "pinned-folders.json",
            Self::Files => "recent-files.json",
        }
    }
    fn event(self) -> &'static str {
        match self {
            Self::Folders => "folders-changed",
            Self::Files => "recent-files-changed",
        }
    }
    fn exists(self, path: &str) -> bool {
        match self {
            Self::Folders => Path::new(path).is_dir(),
            Self::Files => Path::new(path).is_file(),
        }
    }
}

const MAX_RECENT_FILES: usize = 20;

fn list_file(app: &AppHandle, list: PathList) -> Result<PathBuf, String> {
    Ok(app.path().app_config_dir().map_err(err)?.join(list.file_name()))
}

fn read_list(app: &AppHandle, list: PathList) -> Vec<String> {
    let read = |path: PathBuf| {
        std::fs::read_to_string(path).ok().and_then(|s| serde_json::from_str::<Vec<String>>(&s).ok())
    };
    let Ok(path) = list_file(app, list) else { return Vec::new() };
    let stored = read(path.clone()).or_else(|| match list {
        // Earlier versions added every folder a file was opened in; keep those as pinned.
        PathList::Folders => read(path.with_file_name("recent-folders.json")),
        PathList::Files => None,
    });
    stored.unwrap_or_default().into_iter().filter(|p| list.exists(p)).collect()
}

fn write_list(app: &AppHandle, list: PathList, paths: Vec<String>) -> Result<Vec<String>, String> {
    let path = list_file(app, list)?;
    if let Some(dir) = path.parent() {
        std::fs::create_dir_all(dir).map_err(err)?;
    }
    std::fs::write(&path, serde_json::to_string_pretty(&paths).map_err(err)?).map_err(err)?;
    app.emit(list.event(), &paths).map_err(err)?;
    Ok(paths)
}

/// `kind` is "folders" (pinned folders) or "files" (recently opened files, newest first).
#[tauri::command]
fn list_paths(app: AppHandle, kind: String) -> Result<Vec<String>, String> {
    Ok(read_list(&app, PathList::parse(&kind)?))
}

/// Pins a folder (appended, order kept) or records an opened file (moved to the front).
#[tauri::command]
fn add_path(app: AppHandle, kind: String, path: String) -> Result<Vec<String>, String> {
    let list = PathList::parse(&kind)?;
    let mut paths = read_list(&app, list);
    match list {
        PathList::Folders => {
            if paths.contains(&path) {
                return Ok(paths);
            }
            paths.push(path);
        }
        PathList::Files => {
            if paths.first() == Some(&path) {
                return Ok(paths);
            }
            paths.retain(|p| p != &path);
            paths.insert(0, path);
            paths.truncate(MAX_RECENT_FILES);
        }
    }
    write_list(&app, list, paths)
}

#[tauri::command]
fn remove_path(app: AppHandle, kind: String, path: String) -> Result<Vec<String>, String> {
    let list = PathList::parse(&kind)?;
    let mut paths = read_list(&app, list);
    paths.retain(|p| p != &path);
    write_list(&app, list, paths)
}

/// Replaces `from` by `to` after a rename/move, keeping its place in the list.
#[tauri::command]
fn rename_path(app: AppHandle, kind: String, from: String, to: String) -> Result<Vec<String>, String> {
    let list = PathList::parse(&kind)?;
    let paths: Vec<String> = read_list(&app, list).into_iter().map(|p| if p == from { to.clone() } else { p }).collect();
    write_list(&app, list, paths)
}

// ---------------------------------------------------------------------------
// PDF export
// ---------------------------------------------------------------------------

/// The system's paper size in points, if it has one for the whole system.
#[tauri::command]
fn default_paper() -> Option<(f64, f64)> {
    #[cfg(target_os = "macos")]
    {
        let size = objc2_app_kit::NSPrintInfo::sharedPrintInfo().paperSize();
        Some((size.width, size.height))
    }
    #[cfg(not(target_os = "macos"))]
    None
}

/// Writes the pages laid out by src/pdf to `path`, on paper of the given size in
/// points. On macOS this runs without a print dialog and returns once the file is
/// written; elsewhere the system print dialog opens instead.
#[tauri::command]
async fn export_pdf(window: WebviewWindow, path: String, width: f64, height: f64) -> Result<(), String> {
    #[cfg(target_os = "macos")]
    {
        // AppKit reports success even if it could not write to `path`, so print to
        // a temporary file first and copy that.
        let dir = tempfile::tempdir().map_err(err)?;
        let printed = dir.path().join("export.pdf");
        let target = printed.to_string_lossy().into_owned();
        let title = Path::new(&path).file_stem().unwrap_or_default().to_string_lossy().into_owned();
        let (done, mut finished) = tauri::async_runtime::channel(1);
        window
            .with_webview(move |webview| unsafe { mac_pdf::export(webview.inner(), &target, &title, (width, height), done) })
            .map_err(err)?;
        if finished.recv().await != Some(true) {
            return Err("Printing failed.".into());
        }
        std::fs::copy(&printed, &path).map(drop).map_err(err)
    }
    #[cfg(not(target_os = "macos"))]
    {
        let _ = (path, width, height);
        window.print().map_err(err)
    }
}

#[cfg(target_os = "macos")]
mod mac_pdf {
    use objc2::rc::Retained;
    use objc2::runtime::{Bool, NSObject, ProtocolObject};
    use objc2::{define_class, msg_send, sel, AnyThread, DefinedClass};
    use objc2_app_kit::{
        NSPaperOrientation, NSPrintInfo, NSPrintJobSavingURL, NSPrintOperation, NSPrintSaveJob, NSPrintingPaginationMode,
    };
    use objc2_foundation::{NSCopying, NSSize, NSString, NSURL};
    use objc2_web_kit::WKWebView;
    use tauri::async_runtime::Sender;

    define_class!(
        /// Hears when a print operation has finished.
        #[unsafe(super(NSObject))]
        #[ivars = Sender<bool>]
        struct PrintDelegate;

        impl PrintDelegate {
            #[unsafe(method(printOperationDidRun:success:contextInfo:))]
            fn did_run(&self, _operation: &NSPrintOperation, success: Bool, _context: *mut std::ffi::c_void) {
                let _ = self.ivars().try_send(success.as_bool());
                // Ends the ownership that `export` gave up; AppKit may still use `self` in this call.
                if let Some(this) = unsafe { Retained::from_raw(std::ptr::from_ref(self).cast_mut()) } {
                    let _ = Retained::autorelease_ptr(this);
                }
            }
        }
    );

    /// Must run on the main thread (Tauri's `with_webview` does).
    pub unsafe fn export(
        webview: *mut std::ffi::c_void,
        path: &str,
        title: &str,
        (width, height): (f64, f64),
        done: Sender<bool>,
    ) {
        let webview: &WKWebView = &*webview.cast::<WKWebView>();
        let Some(window) = webview.window() else { return };

        let info = NSPrintInfo::sharedPrintInfo().copy();
        info.setJobDisposition(NSPrintSaveJob);
        let url = NSURL::fileURLWithPath(&NSString::from_str(path));
        info.dictionary().setObject_forKey(&url, ProtocolObject::from_ref(NSPrintJobSavingURL));
        info.setOrientation(if width > height { NSPaperOrientation::Landscape } else { NSPaperOrientation::Portrait });
        info.setPaperSize(NSSize::new(width, height));
        info.setScalingFactor(1.0);
        // The pages contain their own margins.
        for set in [NSPrintInfo::setTopMargin, NSPrintInfo::setBottomMargin, NSPrintInfo::setLeftMargin, NSPrintInfo::setRightMargin] {
            set(&info, 0.0);
        }
        info.setHorizontalPagination(NSPrintingPaginationMode::Fit);
        info.setVerticalPagination(NSPrintingPaginationMode::Automatic);
        info.setHorizontallyCentered(false);
        info.setVerticallyCentered(false);

        let operation = webview.printOperationWithPrintInfo(&info);
        operation.setJobTitle(Some(&NSString::from_str(title)));
        operation.setShowsPrintPanel(false);
        operation.setShowsProgressPanel(false);
        // Without a frame, WebKit's print view renders blank pages.
        if let Some(view) = operation.view() {
            view.setFrame(webview.bounds());
        }
        let delegate = PrintDelegate::alloc().set_ivars(done);
        let delegate: Retained<PrintDelegate> = msg_send![super(delegate), init];
        // Print operations don't keep their delegate alive; `did_run` releases it.
        let delegate = &*Retained::into_raw(delegate);
        operation.runOperationModalForWindow_delegate_didRunSelector_contextInfo(
            &window,
            Some(delegate),
            Some(sel!(printOperationDidRun:success:contextInfo:)),
            std::ptr::null_mut(),
        );
    }
}

/// Default place for new documents (~/Documents).
#[tauri::command]
fn documents_dir(app: AppHandle) -> Result<String, String> {
    let dir = app.path().document_dir().or_else(|_| app.path().home_dir()).map_err(err)?;
    Ok(dir.to_string_lossy().into_owned())
}

// ---------------------------------------------------------------------------
// Windows
// ---------------------------------------------------------------------------

fn focused_window(app: &AppHandle) -> Option<WebviewWindow> {
    app.webview_windows()
        .into_values()
        .find(|w| w.is_focused().unwrap_or(false))
}

fn document_identity(path: &str) -> PathBuf {
    std::fs::canonicalize(path).unwrap_or_else(|_| PathBuf::from(absolute(path)))
}

fn session_path(app: &AppHandle) -> tauri::Result<PathBuf> {
    Ok(app.path().app_config_dir()?.join("open-documents.json"))
}

fn read_session(app: &AppHandle) -> Vec<SessionDocument> {
    session_path(app).ok()
        .and_then(|path| std::fs::read(path).ok())
        .and_then(|bytes| serde_json::from_slice(&bytes).ok())
        .unwrap_or_default()
}

fn write_session(app: &AppHandle, documents: &HashMap<String, OpenDocument>) -> Result<(), String> {
    let path = session_path(app).map_err(err)?;
    let mut ordered: Vec<_> = documents.iter().collect();
    ordered.sort_by_key(|(label, _)| label.strip_prefix("doc-").and_then(|n| n.parse::<usize>().ok()));
    let files: Vec<_> = ordered.into_iter().map(|(_, document)| SessionDocument {
        path: document.path.clone(),
        view: document.view,
    }).collect();
    let temp = path.with_extension(format!("{}.tmp", std::process::id()));
    if let Some(parent) = path.parent() { std::fs::create_dir_all(parent).map_err(err)?; }
    std::fs::write(&temp, serde_json::to_vec(&files).map_err(err)?).map_err(err)?;
    std::fs::rename(temp, path).map_err(err)
}

/// Reserves a document before loading or building a window. If there is already
/// a window for it, bring that window forward instead.
fn claim_document(app: &AppHandle, label: &str, path: &str) -> bool {
    let Some(existing) = app.state::<AppState>().claim_document(label, path) else {
        return true;
    };
    if let Some(window) = app.get_webview_window(&existing) {
        activate_window(&window);
    }
    false
}

fn activate_window(window: &WebviewWindow) {
    if window.is_minimized().unwrap_or(false) {
        let _ = window.unminimize();
    }
    let _ = window.set_focus();
}

fn open_window(app: &AppHandle, path: Option<String>) -> tauri::Result<()> {
    open_window_at(app, path, None)
}

fn open_window_at(app: &AppHandle, path: Option<String>, restored_view: Option<DocumentView>) -> tauri::Result<()> {
    let label = format!("doc-{}", WINDOW_COUNTER.fetch_add(1, Ordering::SeqCst));
    if path.as_deref().is_some_and(|path| !claim_document(app, &label, path)) {
        return Ok(());
    }
    if let Some(view) = restored_view {
        if let Some(document) = app.state::<AppState>().documents.lock().unwrap().get_mut(&label) {
            document.view = view;
        }
    }
    let native_titlebar = cfg!(target_os = "macos")
        && load_settings(app.clone()).get("documentOpen").and_then(serde_json::Value::as_str) == Some("tab");
    let init = format!(
        "window.__MDL_INITIAL_FILE__ = {}; window.__MDL_RESTORED_VIEW__ = {}; window.__MDL_NATIVE_TITLEBAR__ = {native_titlebar};",
        serde_json::to_string(&path).unwrap_or_else(|_| "null".into()),
        serde_json::to_string(&restored_view).unwrap_or_else(|_| "null".into())
    );

    let mut builder = WebviewWindowBuilder::new(app, &label, WebviewUrl::App("index.html".into()))
        .title("md-light")
        .inner_size(900.0, 780.0)
        .min_inner_size(420.0, 320.0)
        .initialization_script(&init);

    let focused = focused_window(app);
    #[cfg(target_os = "macos")]
    let tab_parent = if native_titlebar {
        // During startup the first restored window may not be focused yet.
        focused.clone().or_else(|| app.webview_windows().into_values().min_by_key(|window| {
            window.label().strip_prefix("doc-").and_then(|n| n.parse::<usize>().ok())
        }))
    } else {
        None
    };
    // Cascade separate windows like a regular document-based Mac app.
    let anchor = focused.and_then(|w| {
        let scale = w.scale_factor().ok()?;
        Some(w.outer_position().ok()?.to_logical::<f64>(scale))
    });
    // Tabs occupy native chrome above the editor controls; standalone windows use the overlay.
    #[cfg(target_os = "macos")]
    {
        builder = builder
            .visible(tab_parent.is_none())
            .title_bar_style(if native_titlebar { tauri::TitleBarStyle::Transparent } else { tauri::TitleBarStyle::Overlay })
            .hidden_title(true);
        if !native_titlebar {
            builder = builder.traffic_light_position(tauri::LogicalPosition::new(16.0, 19.0));
        }
    }
    builder = match anchor {
        Some(pos) => builder.position(pos.x + 26.0, pos.y + 26.0),
        None => builder.center(),
    };

    let window = builder.build().inspect_err(|_| {
        app.state::<AppState>().documents.lock().unwrap().remove(&label);
    })?;
    #[cfg(target_os = "macos")]
    if let Some(parent) = tab_parent {
        let child = window.clone();
        if window.run_on_main_thread(move || attach_tab(&parent, &child)).is_err() {
            window.show()?;
        }
    }
    #[cfg(not(target_os = "macos"))]
    let _ = window;
    Ok(())
}

#[cfg(target_os = "macos")]
fn attach_tab(host: &WebviewWindow, child: &WebviewWindow) {
    use objc2_app_kit::{NSWindow, NSWindowOrderingMode, NSWindowStyleMask, NSWindowTabbingMode};
    use objc2_foundation::NSString;

    let (Ok(parent), Ok(window)) = (host.ns_window(), child.ns_window()) else {
        let _ = child.show();
        return;
    };
    // The two native pointers belong to the retained webview windows on the main thread.
    let (parent, window) = unsafe { (&*parent.cast::<NSWindow>(), &*window.cast::<NSWindow>()) };
    let identifier = NSString::from_str("dev.mdlight.app.documents");
    if parent.styleMask().contains(NSWindowStyleMask::FullSizeContentView) {
        parent.setStyleMask(parent.styleMask() - NSWindowStyleMask::FullSizeContentView);
        let _ = host.eval("window.__MDL_NATIVE_TITLEBAR__ = true; document.body?.classList.add('native-tab-titlebar');");
    }
    for native in [parent, window] {
        native.setTabbingIdentifier(&identifier);
        native.setTabbingMode(NSWindowTabbingMode::Preferred);
    }
    if parent.isMiniaturized() { parent.deminiaturize(None); }
    parent.addTabbedWindow_ordered(window, NSWindowOrderingMode::Above);
    window.makeKeyAndOrderFront(None);
}

/// Hands files to an existing window (it loads them in place if it is still empty,
/// otherwise opens new windows), or opens a window per file if there is none.
fn open_files(app: &AppHandle, paths: Vec<String>) {
    if paths.is_empty() {
        return;
    }
    let target = focused_window(app).or_else(|| app.webview_windows().into_values().next());
    match target {
        Some(window) => {
            app.state::<AppState>().pending.lock().unwrap()
                .entry(window.label().into()).or_default().extend(paths);
            activate_window(&window);
            let _ = app.emit_to(window.label(), "files-pending", ());
        }
        None => {
            for path in paths {
                let _ = open_window(app, Some(path));
            }
        }
    }
}

/// Quits, first asking each window with unsaved changes (one at a time) what to do.
fn request_quit(app: &AppHandle) {
    let state = app.state::<AppState>();
    let next = {
        let dirty = state.dirty.lock().unwrap();
        let reviewed = state.quit_reviewed.lock().unwrap();
        dirty.iter().filter(|label| !reviewed.contains(*label)).find_map(|label| app.get_webview_window(label))
    };
    match next {
        Some(window) => {
            let _ = window.set_focus();
            let _ = app.emit_to(window.label(), "menu", "quit");
        }
        None => {
            if state.quitting.swap(true, Ordering::SeqCst) {
                return;
            }
            if let Err(error) = updates::install_on_exit(app) {
                state.quitting.store(false, Ordering::SeqCst);
                cancel_quit(app.clone());
                let _ = app.emit("update-failed", error);
                return;
            }
            let _ = write_session(app, &state.documents.lock().unwrap());
            app.exit(0);
        }
    }
}

fn absolute(path: &str) -> String {
    let p = Path::new(path);
    let abs: PathBuf = if p.is_absolute() {
        p.to_path_buf()
    } else {
        std::env::current_dir().map(|d| d.join(p)).unwrap_or_else(|_| p.to_path_buf())
    };
    abs.to_string_lossy().into_owned()
}

// ---------------------------------------------------------------------------
// Menu
// ---------------------------------------------------------------------------

const VIEW_MENU: &str = "View";
const ZOOM_IN: &str = "Zoom In";

fn build_menu(app: &AppHandle) -> tauri::Result<Menu<Wry>> {
    let item = |id: &str, text: &str, accel: Option<&str>| MenuItem::with_id(app, id, text, true, accel);

    let file = SubmenuBuilder::new(app, "File")
        .item(&item("new", "New", Some("CmdOrCtrl+N"))?)
        .item(&item("open", "Open…", Some("CmdOrCtrl+O"))?)
        .item(&item("quick_open", "Quick Open…", Some("CmdOrCtrl+Alt+P"))?)
        .item(&item("add_folder", "Open Folder…", Some("CmdOrCtrl+Shift+O"))?)
        .item(&item("today", "Today’s Lecture", Some("CmdOrCtrl+T"))?)
        .separator()
        .item(&item("save", "Save", Some("CmdOrCtrl+S"))?)
        .item(&item("save_as", "Save As…", Some("CmdOrCtrl+Shift+S"))?)
        .item(&item("export_pdf", "Export as PDF…", Some("CmdOrCtrl+Shift+E"))?)
        .separator()
        .item(&item("close", "Close Window", Some("CmdOrCtrl+W"))?);
    #[cfg(not(target_os = "macos"))]
    let file = file.separator().item(&item("quit", "Quit", Some("CmdOrCtrl+Q"))?);
    let file = file.build()?;

    // Undo/redo go through the editor's own history instead of the native undo stack.
    let edit = SubmenuBuilder::new(app, "Edit")
        .item(&item("undo", "Undo", Some("CmdOrCtrl+Z"))?)
        .item(&item("redo", "Redo", Some("CmdOrCtrl+Shift+Z"))?)
        .separator()
        .cut()
        .copy()
        .paste();
    #[cfg(target_os = "macos")]
    let edit = edit.item(&item("paste_raw", "Paste Unchanged", Some("CmdOrCtrl+Alt+V"))?);
    let edit = edit.select_all();
    let edit = edit.separator().item(&item("find", "Find…", Some("CmdOrCtrl+F"))?);
    #[cfg(not(target_os = "macos"))]
    let edit = edit.separator().item(&item("settings", "Settings…", Some("CmdOrCtrl+,"))?);
    let edit = edit.build()?;

    let paragraph = SubmenuBuilder::new(app, "Paragraph")
        .item(&item("h1", "Heading 1", Some("CmdOrCtrl+1"))?)
        .item(&item("h2", "Heading 2", Some("CmdOrCtrl+2"))?)
        .item(&item("h3", "Heading 3", Some("CmdOrCtrl+3"))?)
        .item(&item("h4", "Heading 4", Some("CmdOrCtrl+4"))?)
        .item(&item("h5", "Heading 5", Some("CmdOrCtrl+5"))?)
        .item(&item("h6", "Heading 6", Some("CmdOrCtrl+6"))?)
        .item(&item("paragraph", "Paragraph", Some("CmdOrCtrl+0"))?)
        .separator()
        .item(&item("quote", "Quote", Some("CmdOrCtrl+Alt+Q"))?)
        .item(&item("ordered_list", "Ordered List", Some("CmdOrCtrl+Alt+O"))?)
        .item(&item("bullet_list", "Unordered List", Some("CmdOrCtrl+Alt+U"))?)
        .item(&item("code_block", "Code Block", Some("CmdOrCtrl+Alt+C"))?)
        .item(&item("table", "Table", Some("CmdOrCtrl+Alt+T"))?)
        .item(&item("math_block", "Math Block", Some("CmdOrCtrl+Alt+B"))?)
        .item(&item("task_list", "Task List", Some("CmdOrCtrl+Alt+X"))?)
        .item(&item("callout", "Callout", None)?)
        .item(&item("mermaid", "Diagram (Mermaid)", None)?)
        .separator()
        .item(&item("hr", "Horizontal Line", None)?)
        .item(&item("toc", "Table of Contents", None)?)
        .item(&item("front_matter", "YAML Front Matter", None)?)
        .build()?;

    let format = SubmenuBuilder::new(app, "Format")
        .item(&item("bold", "Bold", Some("CmdOrCtrl+B"))?)
        .item(&item("italic", "Italic", Some("CmdOrCtrl+I"))?)
        .item(&item("code", "Code", Some("CmdOrCtrl+E"))?)
        .item(&item("strike", "Strikethrough", Some("CmdOrCtrl+Shift+X"))?)
        .item(&item("highlight", "Highlight", Some("CmdOrCtrl+Shift+H"))?)
        .item(&item("math_inline", "Inline Math", Some("Ctrl+M"))?)
        .separator()
        .item(&item("link", "Link", Some("CmdOrCtrl+K"))?)
        .item(&item("image", "Image…", Some("CmdOrCtrl+Shift+I"))?)
        .build()?;

    let zoom_shortcut = if cfg!(target_os = "macos") { None } else { Some("CmdOrCtrl+=") };
    let view = SubmenuBuilder::new(app, VIEW_MENU)
        .item(&item("palette", "Command Palette…", Some("CmdOrCtrl+Shift+P"))?)
        .separator()
        .item(&item("toggle_sidebar", "Sidebar", Some("CmdOrCtrl+Shift+L"))?)
        .item(&item("outline", "Outline", Some("CmdOrCtrl+Shift+1"))?)
        .separator()
        .item(&item("toggle_source", "Source Code Mode", Some("CmdOrCtrl+/"))?)
        .separator()
        .item(&item("fold", "Fold Section", Some("CmdOrCtrl+Alt+Left"))?)
        .item(&item("unfold", "Unfold Section", Some("CmdOrCtrl+Alt+Right"))?)
        .item(&item("fold_all", "Fold All", None)?)
        .item(&item("unfold_all", "Unfold All", None)?)
        .separator()
        .item(&item("zoom_in", ZOOM_IN, zoom_shortcut)?)
        .item(&item("zoom_out", "Zoom Out", Some("CmdOrCtrl+-"))?)
        .item(&item("zoom_reset", "Actual Size", Some("CmdOrCtrl+Shift+0"))?)
        .separator()
        .fullscreen()
        .build()?;

    // The id makes Tauri register this as the app's Window menu. macOS then adds
    // its window tiling commands to it (Fill, Center, Move & Resize, Full Screen
    // Tile) with their keyboard shortcuts, plus the list of open windows.
    let window = SubmenuBuilder::with_id(app, WINDOW_SUBMENU_ID, "Window")
        .minimize()
        .maximize()
        .separator()
        .bring_all_to_front()
        .build()?;

    let menu = MenuBuilder::new(app);
    #[cfg(target_os = "macos")]
    let menu = menu.item(
        &SubmenuBuilder::new(app, "md-light")
            .about(Some(AboutMetadata::default()))
            .separator()
            .item(&item("settings", "Settings…", Some("CmdOrCtrl+,"))?)
            .separator()
            .services()
            .separator()
            .hide()
            .hide_others()
            .show_all()
            .separator()
            .item(&item("quit", "Quit md-light", Some("CmdOrCtrl+Q"))?)
            .build()?,
    );
    menu.items(&[&file, &edit, &paragraph, &format, &view, &window]).build()
}

#[cfg(target_os = "macos")]
fn set_zoom_shortcut() {
    use objc2::MainThreadMarker;
    use objc2_app_kit::{NSApplication, NSEventModifierFlags};
    use objc2_foundation::NSString;

    // Tauri's menu accelerator takes a physical key code. AppKit lets us bind
    // the actual '+' character regardless of where it is on the keyboard.
    let Some(mtm) = MainThreadMarker::new() else { return };
    let app = NSApplication::sharedApplication(mtm);
    let item = app.mainMenu()
        .and_then(|menu| menu.itemWithTitle(&NSString::from_str(VIEW_MENU)))
        .and_then(|item| item.submenu())
        .and_then(|menu| menu.itemWithTitle(&NSString::from_str(ZOOM_IN)));
    if let Some(item) = item {
        item.setKeyEquivalent(&NSString::from_str("+"));
        item.setKeyEquivalentModifierMask(NSEventModifierFlags::Command);
    }
}

fn handle_menu(app: &AppHandle, event: MenuEvent) {
    let id = event.id().as_ref();
    if id == "quit" {
        app.state::<AppState>().quit_reviewed.lock().unwrap().clear();
        if let Some(window) = focused_window(app) {
            let _ = app.emit_to(window.label(), "menu", "quit");
            return;
        }
        return request_quit(app);
    }
    if let Some(window) = focused_window(app) {
        let _ = app.emit_to(window.label(), "menu", id);
        return;
    }
    // No window (macOS keeps running after the last one closes).
    match id {
        "new" => {
            let _ = open_window(app, None);
        }
        "open" => {
            let handle = app.clone();
            app.dialog()
                .file()
                .add_filter("Markdown", MARKDOWN_EXTENSIONS)
                .pick_file(move |picked| {
                    if let Some(path) = picked.and_then(|p| p.into_path().ok()) {
                        let _ = open_window(&handle, Some(path.to_string_lossy().into_owned()));
                    }
                });
        }
        _ => {}
    }
}

// ---------------------------------------------------------------------------

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let app = tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_opener::init())
        .manage(AppState::default())
        .manage(path_colors::ColorStore::default())
        .manage(updates::Updates::default())
        .menu(build_menu)
        .on_menu_event(handle_menu)
        .invoke_handler(tauri::generate_handler![
            read_file,
            open_linked_file,
            clipboard_text,
            check_file,
            write_file,
            new_window,
            open_document,
            record_document,
            record_view,
            take_pending_files,
            set_dirty,
            continue_quit,
            cancel_quit,
            updates::update_status,
            updates::check_update,
            updates::prepare_update,
            updates::install_update,
            copy_image,
            save_image,
            download_image,
            app_image_dir,
            load_settings,
            save_settings,
            path_colors::load_path_colors,
            path_colors::set_path_color,
            path_colors::move_file_color,
            list_dir,
            quick_open_files,
            create_file,
            rename_file,
            trash_file,
            list_paths,
            add_path,
            remove_path,
            rename_path,
            default_paper,
            export_pdf,
            documents_dir
        ])
        .setup(|app| {
            if load_settings(app.handle().clone()).get("restoreSession").and_then(serde_json::Value::as_bool).unwrap_or(true) {
                for document in read_session(app.handle()) {
                    if Path::new(&document.path).is_file() {
                        let _ = open_window_at(app.handle(), Some(document.path), Some(document.view));
                    }
                }
            }
            // `md-light notes.md` (on macOS files arrive through RunEvent::Opened instead).
            let files: Vec<String> = std::env::args()
                .skip(1)
                .filter(|a| !a.starts_with('-'))
                .map(|a| absolute(&a))
                .collect();
            if files.is_empty() {
                #[cfg(not(target_os = "macos"))]
                if app.webview_windows().is_empty() { open_window(app.handle(), None)?; }
            } else {
                for file in files {
                    open_window(app.handle(), Some(file))?;
                }
            }
            Ok(())
        })
        .build(tauri::generate_context!())
        .expect("error while building md-light");

    app.run(handle_run_event);
}

fn handle_run_event(app: &AppHandle, event: RunEvent) {
    if let RunEvent::WindowEvent { label, event: WindowEvent::Destroyed, .. } = &event {
        let state = app.state::<AppState>();
        state.dirty.lock().unwrap().remove(label);
        state.quit_reviewed.lock().unwrap().remove(label);
        {
            let mut documents = state.documents.lock().unwrap();
            if documents.remove(label).is_some() && !state.quitting.load(Ordering::SeqCst) {
                let _ = write_session(app, &documents);
            }
        }
        let pending = state.pending.lock().unwrap().remove(label);
        if let Some(paths) = pending {
            open_files(app, paths);
        }
    }
    #[cfg(target_os = "macos")]
    match event {
        RunEvent::Ready => {
            set_zoom_shortcut();
            updates::start_automatic_updates(app);
        }
        // macOS delivers queued Finder opens before the first MainEventsCleared.
        RunEvent::MainEventsCleared if WINDOW_COUNTER.load(Ordering::SeqCst) == 0 => {
            let _ = open_window(app, None);
        }
        RunEvent::Opened { urls } => {
            let paths = urls
                .into_iter()
                .filter_map(|url| url.to_file_path().ok())
                .map(|p| p.to_string_lossy().into_owned())
                .collect();
            open_files(app, paths);
        }
        RunEvent::Reopen { has_visible_windows: false, .. } => {
            if let Some(window) = app.webview_windows().into_values().next() {
                activate_window(&window);
            } else if WINDOW_COUNTER.load(Ordering::SeqCst) != 0 {
                let _ = open_window(app, None);
            }
        }
        // Like other Mac document apps, keep running when the last window closes.
        RunEvent::ExitRequested { code: None, api, .. } => api.prevent_exit(),
        _ => {}
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn regular_save_does_not_recreate_a_missing_document() {
        let dir = std::env::temp_dir().join(format!("mdl-save-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let path = dir.join("Note.md").to_str().unwrap().to_owned();
        assert!(write_file(path.clone(), "autosave".into(), false, None, None).is_err());
        assert!(!Path::new(&path).exists());
        write_file(path.clone(), "save as".into(), true, None, None).unwrap();
        write_file(path.clone(), "edited".into(), false, None, None).unwrap();
        assert_eq!(std::fs::read_to_string(path).unwrap(), "edited");
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn stale_save_leaves_external_edits_on_disk() {
        let dir = std::env::temp_dir().join(format!("mdl-external-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let path = dir.join("Note.md").to_str().unwrap().to_owned();
        std::fs::write(&path, "original").unwrap();
        let revision = read_snapshot(&path).unwrap().revision;
        let replacement = dir.join("replacement.md");
        std::fs::write(&replacement, "outside edit").unwrap();
        std::fs::rename(replacement, &path).unwrap();
        assert!(write_file(path.clone(), "local edit".into(), false, Some(revision), None).unwrap().is_none());
        assert_eq!(std::fs::read_to_string(&path).unwrap(), "outside edit");
        assert!(write_file(path.clone(), "local edit".into(), true, None, Some(path)).is_err());
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn reuses_the_window_for_an_alternate_path_to_the_same_document() {
        let path = std::fs::canonicalize(file!()).unwrap();
        let alternate_path = path.parent().unwrap().join("..").join("src").join("lib.rs");
        let state = AppState::default();
        assert_eq!(state.claim_document("first", path.to_str().unwrap()), None);
        assert_eq!(
            state.claim_document("second", alternate_path.to_str().unwrap()),
            Some("first".into()),
        );
        assert_eq!(state.documents.lock().unwrap().len(), 1);
    }

    #[test]
    fn decodes_percent_escapes() {
        assert_eq!(percent_decode("Lecture%201%2F%C3%BC.png"), "Lecture 1/ü.png");
        assert_eq!(percent_decode("100%"), "100%");
    }

    #[test]
    fn stores_without_clobbering() {
        let dir = std::env::temp_dir().join(format!("mdl-test-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        let a = store(&dir, "image.png", b"one").unwrap();
        let same = store(&dir, "image.png", b"one").unwrap();
        let b = store(&dir, "image.png", b"two").unwrap();
        let weird = store(&dir, "a/b:c.png", b"x").unwrap();
        assert_eq!(a, same, "identical content is reused");
        assert!(b.ends_with("image-1.png"), "{b}");
        assert!(weird.ends_with("a_b_c.png"), "{weird}");
        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn creates_lists_and_renames_files() {
        let dir = std::env::temp_dir().join(format!("mdl-ws-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        let d = dir.to_string_lossy().to_string();
        use tauri::async_runtime::block_on as block;
        let a = block(create_file(d.clone(), "Notes".into(), None)).unwrap();
        assert_eq!(block(create_file(d.clone(), "Notes".into(), Some(true))).unwrap(), a);
        let b = block(create_file(d.clone(), "Notes".into(), None)).unwrap();
        assert!(a.ends_with("Notes.md") && b.ends_with("Notes-1.md"), "{a} {b}");
        std::fs::create_dir_all(dir.join("Sub")).unwrap();
        std::fs::create_dir_all(dir.join(".hidden")).unwrap();
        std::fs::write(dir.join("image.png"), b"x").unwrap();
        let names: Vec<String> = block(list_dir(d.clone())).unwrap().into_iter().map(|e| e.name).collect();
        assert_eq!(names, ["Sub", "Notes-1.md", "Notes.md"]);
        assert!(block(rename_file(b.clone(), a.clone())).is_err(), "never overwrites");
        let moved = dir.join("Sub/Renamed.md").to_string_lossy().to_string();
        block(rename_file(b, moved.clone())).unwrap();
        assert!(Path::new(&moved).exists());
        std::fs::remove_dir_all(&dir).unwrap();
    }

    /// Needs network: `cargo test -- --ignored`
    #[test]
    #[ignore]
    fn downloads_online_image() {
        let dir = std::env::temp_dir().join(format!("mdl-dl-{}", std::process::id()));
        let url = "https://raw.githubusercontent.com/tauri-apps/tauri/dev/.github/splash.png".to_string();
        let path = tauri::async_runtime::block_on(download_image(url, dir.to_string_lossy().into())).unwrap();
        assert!(path.ends_with("splash.png"), "{path}");
        assert!(std::fs::metadata(&path).unwrap().len() > 100);
        std::fs::remove_dir_all(&dir).unwrap();
    }
}
