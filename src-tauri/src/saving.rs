//! Saving without the file window. The page asks for a new file by name; this makes an empty one that nothing
//! else had and lets the page write to it. It goes beside the open drawing, or else in Documents/TemariCAD.

use std::fs::OpenOptions;
use std::io::ErrorKind;
use std::path::{Component, Path, PathBuf};

use tauri::{AppHandle, Manager};
use tauri_plugin_fs::FsExt;

/// What the app writes. Nothing else may be made here, least of all a program.
const KINDS: [&str; 8] = ["tcad", "dxf", "svg", "png", "pdf", "xlsx", "zip", "tcsym"];

/// `name` in two parts, stem and ending, if it is a plain file name of a kind the app writes.
fn parts(name: &str) -> Option<(&str, &str)> {
  let (stem, ending) = name.rsplit_once('.')?;
  let plain = !name.chars().any(|c| c.is_control() || "\\/:*?\"<>|".contains(c));
  let known = KINDS.iter().any(|k| k.eq_ignore_ascii_case(ending));
  (plain && known && !stem.trim_matches([' ', '.']).is_empty()).then_some((stem, ending))
}

/// Makes "plan.pdf" in `dir`, or "plan (2).pdf" and so on when that is taken. Never touches a file that exists.
fn make(dir: &Path, name: &str) -> Result<PathBuf, String> {
  let (stem, ending) = parts(name).ok_or("not a file name this app saves under")?;
  for n in 1..1000 {
    let path = dir.join(if n == 1 { name.to_string() } else { format!("{stem} ({n}).{ending}") });
    match OpenOptions::new().write(true).create_new(true).open(&path) {
      Ok(_) => return Ok(path),
      Err(e) if e.kind() == ErrorKind::AlreadyExists => {}
      // Windows says "access denied" for a folder with that name.
      Err(_) if path.exists() => {}
      Err(e) => return Err(e.to_string()),
    }
  }
  Err("too many files with that name".into())
}

#[tauri::command(async)]
pub fn new_file(app: AppHandle, name: String, beside: Option<PathBuf>) -> Result<String, String> {
  let home = app.path().document_dir().map_err(|e| e.to_string())?.join("TemariCAD");
  // Only beside a drawing the page may use already: the user picked it, or it is in our own folder.
  let near = beside
    .filter(|p| p.is_absolute() && !p.components().any(|c| c == Component::ParentDir))
    .filter(|p| p.starts_with(&home) || app.fs_scope().is_allowed(p));
  // A folder that can't be written to, such as one on a CD or a share, gives way to our own.
  let made = near.as_deref().and_then(Path::parent).and_then(|dir| make(dir, &name).ok());
  let path = match made {
    Some(p) => p,
    None => {
      std::fs::create_dir_all(&home).map_err(|e| e.to_string())?;
      make(&home, &name)?
    }
  };
  app.fs_scope().allow_file(&path).map_err(|e| e.to_string())?;
  Ok(path.to_string_lossy().into_owned())
}

#[cfg(test)]
mod tests {
  use super::*;

  #[test]
  fn numbers_a_taken_name_and_leaves_that_file_alone() {
    let dir = std::env::temp_dir().join(format!("tcad-saving-{}", std::process::id()));
    std::fs::create_dir_all(dir.join("plan (2).pdf")).unwrap();
    std::fs::write(dir.join("plan.pdf"), "mine").unwrap();
    let got = make(&dir, "plan.pdf");
    let kept = std::fs::read_to_string(dir.join("plan.pdf")).unwrap();
    let first = make(&dir, "new.v2.tcad");
    std::fs::remove_dir_all(&dir).unwrap();
    assert_eq!(got.unwrap(), dir.join("plan (3).pdf"));
    assert_eq!(kept, "mine");
    assert_eq!(first.unwrap(), dir.join("new.v2.tcad"));
  }

  #[test]
  fn only_plain_names_of_our_own_kinds() {
    for bad in ["../a.pdf", "a\\b.pdf", "C:a.pdf", "a.exe", "a.pdf:x.pdf", ".pdf", " .pdf", "pdf", "a\n.pdf"] {
      assert!(parts(bad).is_none(), "{bad}");
    }
    assert_eq!(parts("My plan.v2.PDF"), Some(("My plan.v2", "PDF")));
  }
}
