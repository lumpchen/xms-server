//! CMS content use cases. Depends only on abstractions: `CollectionRepository`,
//! `ContentStorage`, and the shared `xms-core` `Library` for document indexing.

use std::collections::{HashMap, HashSet};
use std::path::PathBuf;
use std::sync::Arc;
use std::time::{SystemTime, UNIX_EPOCH};

use anyhow::{anyhow, Context, Result};
use xms_core::{Library, DEFAULT_EXTENSIONS};

use crate::config::Config;
use crate::jobs::Scanner;

use super::model::{
    Collection, CollectionView, ConflictCheckItem, ConflictItem, ConflictPolicy, DeleteResult, UploadInput, UploadResult,
    UploadedFile, VersionView,
};
use super::repository::CollectionRepository;
use super::storage::{ContentStorage, SavedFile};
use super::version_repository::VersionRepository;

const DEFAULT_COLLECTION_NAME: &str = "Library";
const DEFAULT_COLLECTION_DESC: &str = "Default collection";

pub struct ContentService {
    config: Arc<Config>,
    repo: Arc<dyn CollectionRepository>,
    versions: Arc<dyn VersionRepository>,
    storage: Arc<dyn ContentStorage>,
    scanner: Arc<Scanner>,
}

fn now_secs() -> i64 {
    SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_secs() as i64).unwrap_or(0)
}

impl ContentService {
    /// Initialize CMS metadata storage and ensure a default collection exists.
    pub fn new(
        config: Arc<Config>,
        repo: Arc<dyn CollectionRepository>,
        versions: Arc<dyn VersionRepository>,
        storage: Arc<dyn ContentStorage>,
        scanner: Arc<Scanner>,
    ) -> Result<Arc<Self>> {
        repo.init()?;
        versions.init()?;
        storage.ensure_ready()?;
        let svc = Arc::new(Self { config, repo, versions, storage, scanner });
        svc.ensure_default_collection()?;
        Ok(svc)
    }

    fn ensure_default_collection(&self) -> Result<()> {
        if self.repo.list()?.is_empty() {
            self.create_collection(DEFAULT_COLLECTION_NAME, DEFAULT_COLLECTION_DESC)?;
        }
        Ok(())
    }

    fn open_library(&self) -> Result<Library> {
        Library::open(&self.config.library_db)
    }

    fn normalize_name(name: &str) -> Result<String> {
        let n = name.trim();
        if n.is_empty() {
            return Err(anyhow!("collection name is required"));
        }
        if n.chars().count() > 120 {
            return Err(anyhow!("collection name is too long (max 120 characters)"));
        }
        if n.chars().any(|c| c.is_control()) {
            return Err(anyhow!("collection name contains control characters"));
        }
        Ok(n.to_string())
    }

    /// Register (or refresh) the xms-core source that backs this collection's directory.
    fn register_source(&self, collection: &Collection) -> Result<i64> {
        let dir = self.storage.ensure_collection_dir(collection.id)?;
        let path = dir.to_string_lossy().into_owned();
        let exts: Vec<String> = DEFAULT_EXTENSIONS.iter().map(|s| s.to_string()).collect();
        let lib = self.open_library()?;
        let sid = lib.add_source(&path, &exts)?;
        self.repo.set_source_id(collection.id, sid)?;
        Ok(sid)
    }

    fn view_of(&self, c: Collection) -> Result<CollectionView> {
        let count = match c.source_id {
            Some(sid) => self.open_library().ok().and_then(|l| l.count_documents_in_source(sid).ok()).unwrap_or(0),
            None => 0,
        };
        Ok(CollectionView {
            id: c.id,
            name: c.name,
            description: c.description,
            document_count: count,
            created_at: c.created_at,
            updated_at: c.updated_at,
        })
    }

    // ---- collections ----

    pub fn list_collections(&self) -> Result<Vec<CollectionView>> {
        let collections = self.repo.list()?;
        let lib = self.open_library().ok();
        Ok(collections
            .into_iter()
            .map(|c| {
                let count = c
                    .source_id
                    .and_then(|sid| lib.as_ref().and_then(|l| l.count_documents_in_source(sid).ok()))
                    .unwrap_or(0);
                CollectionView {
                    id: c.id,
                    name: c.name,
                    description: c.description,
                    document_count: count,
                    created_at: c.created_at,
                    updated_at: c.updated_at,
                }
            })
            .collect())
    }

    pub fn get_collection(&self, id: i64) -> Result<Option<CollectionView>> {
        match self.repo.get(id)? {
            Some(c) => Ok(Some(self.view_of(c)?)),
            None => Ok(None),
        }
    }

    pub fn create_collection(&self, name: &str, description: &str) -> Result<CollectionView> {
        let name = Self::normalize_name(name)?;
        let collection = self.repo.create(&name, description)?;
        match self.register_source(&collection) {
            Ok(_) => {
                self.scanner.rewatch();
                let fresh = self.repo.get(collection.id)?.ok_or_else(|| anyhow!("collection vanished after creation"))?;
                self.view_of(fresh)
            }
            Err(e) => {
                // roll back metadata/storage if xms-core source registration fails
                let _ = self.storage.delete_collection_dir(collection.id);
                let _ = self.repo.delete(collection.id);
                Err(e)
            }
        }
    }

    pub fn update_collection(&self, id: i64, name: Option<&str>, description: Option<&str>) -> Result<Option<CollectionView>> {
        let name = match name {
            Some(n) => Some(Self::normalize_name(n)?),
            None => None,
        };
        let updated = self.repo.update(id, name.as_deref(), description)?;
        match updated {
            Some(c) => Ok(Some(self.view_of(c)?)),
            None => Ok(None),
        }
    }

    pub fn delete_collection(&self, id: i64) -> Result<bool> {
        let Some(collection) = self.repo.get(id)? else { return Ok(false) };
        if let Some(sid) = collection.source_id {
            let lib = self.open_library()?;
            // Remove the internal source and all indexed documents it owns.
            if lib.list_sources()?.iter().any(|s| s.id == sid) {
                lib.remove_source(sid)?;
            }
        }
        let version_rows = self.versions.list_for_collection(id).unwrap_or_default();
        self.storage.delete_collection_dir(id)?;
        for doc_id in version_rows.into_iter().map(|v| v.document_id).collect::<HashSet<_>>() {
            let _ = self.storage.delete_version_dir(doc_id);
        }
        let _ = self.versions.delete_for_collection(id);
        let removed = self.repo.delete(id)?;
        self.scanner.rewatch();
        Ok(removed)
    }

    // ---- lookups used by the library/search module ----

    /// Internal xms-core source id for a collection, or `None` when the collection does not exist.
    pub fn source_for_collection(&self, id: i64) -> Result<Option<i64>> {
        let Some(mut collection) = self.repo.get(id)? else { return Ok(None) };
        if collection.source_id.is_none() {
            self.register_source(&collection)?;
            collection = self.repo.get(id)?.ok_or_else(|| anyhow!("collection {id} not found"))?;
        }
        Ok(collection.source_id)
    }

    /// Mapping from internal xms-core source id to public collection id.
    pub fn source_to_collection_map(&self) -> Result<HashMap<i64, i64>> {
        Ok(self.repo.list()?.into_iter().filter_map(|c| c.source_id.map(|sid| (sid, c.id))).collect())
    }

    // ---- uploads ----

    /// Detect uploads that would collide with an existing file in the same collection folder.
    pub fn check_conflicts(&self, collection_id: i64, items: Vec<ConflictCheckItem>) -> Result<Vec<ConflictItem>> {
        if self.repo.get(collection_id)?.is_none() {
            return Err(anyhow!("collection {collection_id} not found"));
        }
        let mut conflicts = Vec::new();
        for item in items {
            let rel = if item.path.trim().is_empty() { None } else { Some(item.path.as_str()) };
            let target = self.storage.resolve_path(collection_id, rel, &item.name)?;
            if target.is_file() {
                conflicts.push(ConflictItem { name: item.name, path: item.path });
            }
        }
        Ok(conflicts)
    }

    pub fn upload_files(&self, collection_id: i64, policy: ConflictPolicy, files: Vec<UploadInput>) -> Result<UploadResult> {
        let Some(collection) = self.repo.get(collection_id)? else {
            return Err(anyhow!("collection {collection_id} not found"));
        };
        if files.is_empty() {
            return Err(anyhow!("no files were uploaded"));
        }
        self.register_source(&collection)?;
        let mut saved: Vec<UploadedFile> = Vec::with_capacity(files.len());
        for input in files {
            let SavedFile { name, size } = match policy {
                ConflictPolicy::Rename => self
                    .storage
                    .save_file(collection.id, input.relative_dir.as_deref(), &input.filename, &input.bytes)?,
                ConflictPolicy::Overwrite => self.upload_overwrite(&collection, &input)?,
                ConflictPolicy::Version => self.upload_new_version(&collection, &input)?,
            };
            saved.push(UploadedFile { name, size });
        }
        self.scanner.rewatch();
        self.scanner.trigger_scan();
        Ok(UploadResult { saved, collection_id: collection.id })
    }

    /// Overwrite an existing file in place (no extra version); forces re-index of the document.
    fn upload_overwrite(&self, collection: &Collection, input: &UploadInput) -> Result<SavedFile> {
        let target = self.storage.resolve_path(collection.id, input.relative_dir.as_deref(), &input.filename)?;
        if !target.is_file() {
            return self.storage.save_file(collection.id, input.relative_dir.as_deref(), &input.filename, &input.bytes);
        }
        let saved = self.storage.overwrite_file(collection.id, input.relative_dir.as_deref(), &input.filename, &input.bytes)?;
        let target_str = target.to_string_lossy().into_owned();
        if let Ok(lib) = self.open_library() {
            if let Ok(Some(doc)) = lib.get_document_by_path(&target_str) {
                if let Ok(Some(latest)) = self.versions.latest_for_document(doc.id) {
                    if latest.current {
                        let _ = self.versions.update_meta(latest.id, saved.size as i64, now_secs());
                    }
                }
                let _ = lib.requeue_document(doc.id);
            }
        }
        Ok(saved)
    }

    /// Keep the current file as a historical version, then replace the current file with the upload.
    fn upload_new_version(&self, collection: &Collection, input: &UploadInput) -> Result<SavedFile> {
        let target = self.storage.resolve_path(collection.id, input.relative_dir.as_deref(), &input.filename)?;
        if !target.is_file() {
            return self.storage.save_file(collection.id, input.relative_dir.as_deref(), &input.filename, &input.bytes);
        }
        let target_str = target.to_string_lossy().into_owned();
        let lib = self.open_library()?;
        let Some(doc) = lib.get_document_by_path(&target_str)? else {
            // File not indexed yet: overwrite in place; the next scan indexes it.
            return self.storage.overwrite_file(collection.id, input.relative_dir.as_deref(), &input.filename, &input.bytes);
        };
        let current_file = PathBuf::from(&doc.path);
        let latest = self.versions.latest_for_document(doc.id)?;
        let old_version = latest.as_ref().map(|v| v.version).unwrap_or(1);

        // 1. copy the old current file into the version archive
        let archived_rel = self.storage.archive_file(doc.id, &current_file, old_version)?;
        // 2. the old current row (if any) now points at the archive; create implicit v1 if none
        match latest {
            Some(v) => self.versions.set_file_path(v.id, &archived_rel, false)?,
            None => {
                let old_size = std::fs::metadata(&current_file).map(|m| m.len() as i64).unwrap_or(doc.size);
                self.versions.insert_version(doc.id, collection.id, old_version, &doc.name, &archived_rel, old_size, doc.mtime, false)?;
            }
        }
        // 3. replace the current file
        let saved = self.storage.overwrite_file(collection.id, input.relative_dir.as_deref(), &input.filename, &input.bytes)?;
        // 4. record the new current version
        let current_rel = self.storage.relative_to_root(&target)?;
        let new_version = old_version + 1;
        self.versions.insert_version(
            doc.id,
            collection.id,
            new_version,
            &saved.name,
            &current_rel,
            saved.size as i64,
            now_secs(),
            true,
        )?;
        // 5. re-extract even if size + mtime (seconds) happen to be unchanged
        let lib2 = self.open_library()?;
        lib2.requeue_document(doc.id)?;
        Ok(saved)
    }

    // ---- editing (editing sessions save their working copy as a new version) ----

    /// Name, extension and managed path of a document (for opening a server-side editing session).
    pub fn document_target(&self, document_id: i64) -> Result<Option<(String, String, PathBuf)>> {
        let lib = self.open_library()?;
        let Some(doc) = lib.get_document(document_id)? else { return Ok(None) };
        let path = PathBuf::from(&doc.path);
        if !self.storage.contains(&path) {
            return Err(anyhow!("document is outside managed content storage"));
        }
        Ok(Some((doc.name, doc.ext, path)))
    }

    /// Save the working copy of an editing session over the current file and record it as a new
    /// version: the previous current file is archived first, the document keeps its id/tags and is
    /// re-queued for indexing.
    pub fn save_edited_version(&self, document_id: i64, bytes: &[u8]) -> Result<VersionView> {
        let lib = self.open_library()?;
        let Some(doc) = lib.get_document(document_id)? else {
            return Err(anyhow!("document not found"));
        };
        let target = PathBuf::from(&doc.path);
        if !self.storage.contains(&target) {
            return Err(anyhow!("document is outside managed content storage"));
        }
        let collection_id = self
            .repo
            .list()?
            .into_iter()
            .find(|c| c.source_id == Some(doc.source_id))
            .map(|c| c.id)
            .ok_or_else(|| anyhow!("document does not belong to a workspace"))?;

        let latest = self.versions.latest_for_document(doc.id)?;
        let old_version = latest.as_ref().map(|v| v.version).unwrap_or(1);

        // 1. keep the previous current file as a version
        let archived_rel = self.storage.archive_file(doc.id, &target, old_version)?;
        if let Some(v) = &latest {
            self.versions.set_file_path(v.id, &archived_rel, false)?;
        } else {
            let old_size = std::fs::metadata(&target).map(|m| m.len() as i64).unwrap_or(doc.size);
            self.versions.insert_version(doc.id, collection_id, old_version, &doc.name, &archived_rel, old_size, doc.mtime, false)?;
        }

        // 2. replace the current file atomically with the edited bytes
        let dir = target.parent().filter(|p| !p.as_os_str().is_empty()).unwrap_or_else(|| std::path::Path::new("."));
        let tmp = dir.join(format!(".xms-edit-{}-{}.tmp", doc.id, std::process::id()));
        std::fs::write(&tmp, bytes).with_context(|| format!("write edited document {}", tmp.display()))?;
        if let Err(e) = std::fs::rename(&tmp, &target) {
            let _ = std::fs::remove_file(&tmp);
            return Err(anyhow!("cannot save edited document: {e}"));
        }
        let size = bytes.len() as i64;
        let now = now_secs();

        // 3. record the new current version
        let new_version = old_version + 1;
        let current_rel = self.storage.relative_to_root(&target)?;
        let row = self.versions.insert_version(
            doc.id,
            collection_id,
            new_version,
            &doc.name,
            &current_rel,
            size,
            now,
            true,
        )?;

        // 4. drop parsed previews and re-index the edited file
        lib.requeue_document(doc.id)?;
        drop(lib);
        xms_core::preview::clear_parsed();
        self.scanner.trigger_scan();
        Ok(VersionView {
            id: Some(row.id),
            version: row.version,
            name: row.name,
            size: row.size,
            created_at: row.created_at,
            current: true,
        })
    }

    // ---- document versions ----

    /// Version history of a document, newest first. A document without stored versions has an
    /// implicit version 1 (the current file).
    pub fn list_versions(&self, document_id: i64) -> Result<Option<Vec<VersionView>>> {
        let lib = self.open_library()?;
        let Some(doc) = lib.get_document(document_id)? else { return Ok(None) };
        let rows = self.versions.list_for_document(document_id)?;
        if rows.is_empty() {
            return Ok(Some(vec![VersionView {
                id: None,
                version: 1,
                name: doc.name,
                size: doc.size,
                created_at: doc.indexed_at,
                current: true,
            }]));
        }
        Ok(Some(
            rows.into_iter()
                .map(|v| VersionView {
                    id: Some(v.id),
                    version: v.version,
                    name: v.name,
                    size: v.size,
                    created_at: v.created_at,
                    current: v.current,
                })
                .collect(),
        ))
    }

    /// Bytes + filename of a stored version (or of the current file for an implicit version 1).
    pub fn version_download(&self, document_id: i64, version: i64) -> Result<Option<(String, Vec<u8>)>> {
        let lib = self.open_library()?;
        let Some(doc) = lib.get_document(document_id)? else { return Ok(None) };
        let rows = self.versions.list_for_document(document_id)?;
        if rows.is_empty() {
            if version == 1 {
                let bytes = std::fs::read(PathBuf::from(&doc.path))?;
                return Ok(Some((doc.name, bytes)));
            }
            return Ok(None);
        }
        let Some(row) = rows.into_iter().find(|v| v.version == version) else { return Ok(None) };
        let path = self.storage.resolve_relative(&row.file_path)?;
        let bytes = std::fs::read(&path)?;
        Ok(Some((row.name, bytes)))
    }

    // ---- document deletion (managed storage + index) ----

    pub fn delete_documents(&self, ids: Vec<i64>) -> DeleteResult {
        let mut deleted = Vec::new();
        let mut failed = Vec::new();
        for id in ids {
            match self.delete_one_document(id) {
                Ok(()) => deleted.push(id),
                Err(e) => failed.push(format!("{id}: {e:#}")),
            }
        }
        DeleteResult { deleted, failed }
    }

    fn delete_one_document(&self, id: i64) -> Result<()> {
        let lib = self.open_library()?;
        let Some(doc) = lib.get_document(id)? else {
            return Err(anyhow!("document not found"));
        };
        let path = PathBuf::from(&doc.path);
        if !self.storage.contains(&path) {
            return Err(anyhow!("document is outside managed content storage"));
        }
        self.storage.delete_file(&path)?;
        let _ = self.storage.delete_version_dir(id);
        let _ = self.versions.delete_for_document(id);
        lib.delete_document(id)?;
        Ok(())
    }
}
