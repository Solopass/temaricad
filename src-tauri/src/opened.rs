//! Drawings opened from outside the window: a double-click on a .tcad file starts the app with its path,
//! or hands the path to the window that is already open.
//!
//! Paths wait here until the page asks for them (`take_opened_files`), because at startup the page isn't
//! loaded yet. The page decides whether the open drawing may be replaced.

use std::ffi::OsString;
use std::path::{Path, PathBuf};
use std::sync::Mutex;

use tauri::{AppHandle, Emitter, Manager, State};
use tauri_plugin_fs::FsExt;

const OPENED: &str = "tcad:opened";

#[derive(Default)]
pub struct OpenedFiles(Mutex<Vec<PathBuf>>);

/// The drawings among the arguments (program name left out), as full paths. Anything else is ignored.
fn drawings(args: impl IntoIterator<Item = OsString>, cwd: &Path) -> Vec<PathBuf> {
  args
    .into_iter()
    .map(|a| cwd.join(a))
    .filter(|p| p.extension().is_some_and(|e| e.eq_ignore_ascii_case("tcad")) && p.is_file())
    .collect()
}

/// Keep the drawings named in `args` for the page and tell it they are there.
pub fn add(app: &AppHandle, args: impl IntoIterator<Item = OsString>, cwd: &Path) {
  let files = drawings(args, cwd);
  if files.is_empty() {
    return;
  }
  // The page may only touch files the user picked. Opening one from the desktop is picking it.
  for f in &files {
    if let Err(e) = app.fs_scope().allow_file(f) {
      eprintln!("cannot open {}: {e}", f.display());
    }
  }
  app.state::<OpenedFiles>().0.lock().unwrap_or_else(|e| e.into_inner()).extend(files);
  let _ = app.emit(OPENED, ());
}

/// The files waiting to be opened. Each is handed out once.
#[tauri::command]
pub fn take_opened_files(state: State<OpenedFiles>) -> Vec<String> {
  let mut files = state.0.lock().unwrap_or_else(|e| e.into_inner());
  files.drain(..).map(|p| p.to_string_lossy().into_owned()).collect()
}

#[cfg(test)]
mod tests {
  use super::*;

  #[test]
  fn keeps_only_drawings_that_exist() {
    let dir = std::env::temp_dir().join(format!("tcad-opened-{}", std::process::id()));
    std::fs::create_dir_all(dir.join("folder.tcad")).unwrap();
    for f in ["a b.tcad", "UPPER.TCAD", "notes.txt"] {
      std::fs::write(dir.join(f), "{}").unwrap();
    }
    let full = dir.join("UPPER.TCAD");
    let args = ["a b.tcad", full.to_str().unwrap(), "notes.txt", "missing.tcad", "folder.tcad", "--flag"].map(OsString::from);
    let got = drawings(args, &dir);
    std::fs::remove_dir_all(&dir).unwrap();
    assert_eq!(got, [dir.join("a b.tcad"), full]);
  }
}
