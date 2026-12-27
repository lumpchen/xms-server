//! Managed content storage behind a trait, so the domain service never depends on local
//! filesystem layout and can later be backed by object storage / S3.

use std::path::{Path, PathBuf};

use anyhow::{anyhow, Context, Result};

#[derive(Debug, Clone)]
pub struct SavedFile {
    pub name: String,
    pub size: u64,
}

pub trait ContentStorage: Send + Sync {
    /// Create the storage root; safe to call multiple times.
    fn ensure_ready(&self) -> Result<()>;
    /// Ensure a collection's directory exists and return its absolute path (internal use only).
    fn ensure_collection_dir(&self, collection_id: i64) -> Result<PathBuf>;
    /// Persist one uploaded file in the collection's directory (filename sanitized, collisions renamed).
    fn save_file(&self, collection_id: i64, filename: &str, bytes: &[u8]) -> Result<SavedFile>;
    /// Whether `path` lies inside the managed storage root.
    fn contains(&self, path: &Path) -> bool;
    /// Remove a stored file (no-op when it is already gone).
    fn delete_file(&self, path: &Path) -> Result<()>;
    /// Remove a collection's directory and everything in it.
    fn delete_collection_dir(&self, collection_id: i64) -> Result<()>;
}

pub struct LocalContentStorage {
    root: PathBuf,
    collections_root: PathBuf,
}

impl LocalContentStorage {
    pub fn new(root: PathBuf) -> Self {
        let collections_root = root.join("collections");
        Self { root, collections_root }
    }

    /// Canonical absolute path of the storage root (available after `ensure_ready`).
    pub fn root(&self) -> &Path {
        &self.root
    }

    fn collection_dir(&self, collection_id: i64) -> PathBuf {
        self.collections_root.join(collection_id.to_string())
    }
}

/// Keep only the base file name, rejecting empty names, `.` / `..` and NUL bytes.
pub fn sanitize_filename(raw: &str) -> Result<String> {
    let base = raw.rsplit(['/', '\\']).next().unwrap_or("").trim();
    if base.is_empty() || base == "." || base == ".." || base.contains('\0') {
        return Err(anyhow!("invalid file name: {raw}"));
    }
    if base.len() <= 240 {
        return Ok(base.to_string());
    }
    let p = Path::new(base);
    let ext = p.extension().and_then(|e| e.to_str()).unwrap_or("");
    let stem = p.file_stem().and_then(|s| s.to_str()).unwrap_or("file");
    let mut cut = 200.min(stem.len());
    while !stem.is_char_boundary(cut) {
        cut -= 1;
    }
    let stem = &stem[..cut];
    if ext.is_empty() {
        Ok(stem.to_string())
    } else {
        Ok(format!("{stem}.{ext}"))
    }
}

/// Don't overwrite existing uploads: `name.ext`, `name-1.ext`, `name-2.ext`, ...
fn unique_path(dir: &Path, name: &str) -> PathBuf {
    let first = dir.join(name);
    if !first.exists() {
        return first;
    }
    let p = Path::new(name);
    let stem = p.file_stem().and_then(|s| s.to_str()).unwrap_or(name);
    let ext = p.extension().and_then(|e| e.to_str());
    for n in 1..10_000u32 {
        let candidate = match ext {
            Some(ext) if !ext.is_empty() => dir.join(format!("{stem}-{n}.{ext}")),
            _ => dir.join(format!("{stem}-{n}")),
        };
        if !candidate.exists() {
            return candidate;
        }
    }
    dir.join(format!("{stem}-{}.{}", std::process::id(), ext.unwrap_or("bin")))
}

impl ContentStorage for LocalContentStorage {
    fn ensure_ready(&self) -> Result<()> {
        std::fs::create_dir_all(&self.collections_root)
            .with_context(|| format!("create content storage at {}", self.collections_root.display()))?;
        Ok(())
    }

    fn ensure_collection_dir(&self, collection_id: i64) -> Result<PathBuf> {
        let dir = self.collection_dir(collection_id);
        std::fs::create_dir_all(&dir).with_context(|| format!("create collection directory for #{collection_id}"))?;
        Ok(dir)
    }

    fn save_file(&self, collection_id: i64, filename: &str, bytes: &[u8]) -> Result<SavedFile> {
        let name = sanitize_filename(filename)?;
        let dir = self.ensure_collection_dir(collection_id)?;
        let path = unique_path(&dir, &name);
        std::fs::write(&path, bytes).with_context(|| format!("write uploaded file {}", path.display()))?;
        let final_name = path.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or(name);
        Ok(SavedFile { name: final_name, size: bytes.len() as u64 })
    }

    fn contains(&self, path: &Path) -> bool {
        let Ok(canon_path) = std::fs::canonicalize(path) else { return false };
        let Ok(canon_root) = std::fs::canonicalize(&self.root) else { return false };
        canon_path.starts_with(canon_root)
    }

    fn delete_file(&self, path: &Path) -> Result<()> {
        if !self.contains(path) {
            return Err(anyhow!("refusing to delete a file outside managed content storage"));
        }
        match std::fs::remove_file(path) {
            Ok(()) => Ok(()),
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(()),
            Err(e) => Err(e.into()),
        }
    }

    fn delete_collection_dir(&self, collection_id: i64) -> Result<()> {
        let dir = self.collection_dir(collection_id);
        if dir.exists() {
            std::fs::remove_dir_all(&dir).with_context(|| format!("remove collection directory for #{collection_id}"))?;
        }
        Ok(())
    }
}
