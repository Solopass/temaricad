//! Reads the picture files a DXF names. The page may only read files the person picked, and a DXF's pictures lie
//! beside it, so this looks for them: pictures only, and never on another computer unless the drawing is there too.

use std::io::Read;
use std::path::{Component, Path, PathBuf, Prefix};

const MAX_BYTES: u64 = 60_000_000;

fn is_picture(start: &[u8]) -> bool {
  start.starts_with(b"\x89PNG\r\n\x1a\n")
    || start.starts_with(b"\xff\xd8\xff")
    || start.starts_with(b"GIF8")
    || start.starts_with(b"BM")
    || (start.starts_with(b"RIFF") && start.get(8..12) == Some(b"WEBP".as_slice()))
}

/// Just asking for a file on another computer sends this person's sign-in there.
fn is_remote(path: &Path) -> bool {
  let text = path.to_string_lossy();
  text.starts_with("\\\\")
    || text.starts_with("//")
    || matches!(path.components().next(), Some(Component::Prefix(p)) if !matches!(p.kind(), Prefix::Disk(_)))
}

fn find(drawing: &Path, places: &[PathBuf]) -> Option<Vec<u8>> {
  let folder = drawing.parent()?;
  places.iter().find_map(|place| {
    if is_remote(place) && place.parent() != Some(folder) {
      return None;
    }
    let mut file = std::fs::File::open(place).ok()?;
    let about = file.metadata().ok()?;
    if !about.is_file() || about.len() > MAX_BYTES {
      return None;
    }
    let mut bytes = Vec::new();
    file.read_to_end(&mut bytes).ok()?;
    is_picture(&bytes).then_some(bytes)
  })
}

/// The first of `places` that is a picture.
#[tauri::command(async)]
pub fn read_picture(drawing: PathBuf, places: Vec<PathBuf>) -> Result<tauri::ipc::Response, String> {
  find(&drawing, &places).map(tauri::ipc::Response::new).ok_or_else(|| "not found".into())
}

#[cfg(test)]
mod tests {
  use super::*;

  #[test]
  fn finds_only_pictures_and_only_here() {
    let dir = std::env::temp_dir().join(format!("tcad-pictures-{}", std::process::id()));
    std::fs::create_dir_all(&dir).unwrap();
    std::fs::write(dir.join("logo.png"), b"\x89PNG\r\n\x1a\nrest").unwrap();
    std::fs::write(dir.join("notes.png"), b"not a picture").unwrap();
    let drawing = dir.join("a.dxf");
    assert!(find(&drawing, &[dir.join("gone.png"), dir.join("logo.png")]).is_some());
    assert!(find(&drawing, &[dir.join("notes.png")]).is_none());
    assert!(find(&drawing, &[dir.clone()]).is_none());
    assert!(is_remote(Path::new("\\\\server\\share\\logo.png")));
    assert!(is_remote(Path::new("//server/share/logo.png")));
    assert!(!is_remote(&dir.join("logo.png")));
    std::fs::remove_dir_all(&dir).unwrap();
  }
}
