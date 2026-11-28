use std::path::{Path, PathBuf};
use std::process::Command;

fn git(root: &Path, args: &[&str]) -> Option<String> {
    let output = Command::new("git")
        .current_dir(root)
        .args(args)
        .output()
        .ok()?;
    if !output.status.success() {
        return None;
    }
    Some(String::from_utf8(output.stdout).ok()?.trim().to_owned())
}

fn main() {
    let manifest = PathBuf::from(std::env::var_os("CARGO_MANIFEST_DIR").unwrap());
    let root = manifest.parent().unwrap();
    if let Some(revision) = git(root, &["rev-parse", "--verify", "HEAD"]) {
        println!("cargo:rustc-env=MD_LIGHT_BUILD_REVISION={revision}");
        let mut paths = vec!["HEAD".into(), "packed-refs".into()];
        if let Some(reference) = git(root, &["symbolic-ref", "HEAD"]) {
            paths.push(reference);
        }
        for name in &paths {
            if let Some(path) = git(root, &["rev-parse", "--git-path", name]) {
                let absolute = root.join(path);
                if absolute.is_file() {
                    println!("cargo:rerun-if-changed={}", absolute.display());
                }
            }
        }
    }
    tauri_build::build();
}
