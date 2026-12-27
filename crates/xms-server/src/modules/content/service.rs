//! CMS content use cases. Depends only on abstractions: `CollectionRepository`,
//! `ContentStorage`, and the shared `xms-core` `Library` for document indexing.

use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::Arc;

use anyhow::{anyhow, Result};
use xms_core::{Library, DEFAULT_EXTENSIONS};

use crate::config::Config;
use crate::jobs::Scanner;

use super::model::{Collection, CollectionView, DeleteResult, UploadInput, UploadResult, UploadedFile};
use super::repository::CollectionRepository;
use super::storage::{ContentStorage, SavedFile};

const DEFAULT_COLLECTION_NAME: &str = "Library";
const DEFAULT_COLLECTION_DESC: &str = "Default collection";

pub struct ContentService {
    config: Arc<Config>,
    repo: Arc<dyn CollectionRepository>,
    storage: Arc<dyn ContentStorage>,
    scanner: Arc<Scanner>,
}

impl ContentService {
    /// Initialize CMS metadata storage and ensure a default collection exists.
    pub fn new(config: Arc<Config>, repo: Arc<dyn CollectionRepository>, storage: Arc<dyn ContentStorage>, scanner: Arc<Scanner>) -> Result<Arc<Self>> {
        repo.init()?;
        storage.ensure_ready()?;
        let svc = Arc::new(Self { config, repo, storage, scanner });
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
        self.storage.delete_collection_dir(id)?;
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

    pub fn upload_files(&self, collection_id: i64, files: Vec<UploadInput>) -> Result<UploadResult> {
        let Some(collection) = self.repo.get(collection_id)? else {
            return Err(anyhow!("collection {collection_id} not found"));
        };
        if files.is_empty() {
            return Err(anyhow!("no files were uploaded"));
        }
        self.register_source(&collection)?;
        let mut saved: Vec<UploadedFile> = Vec::with_capacity(files.len());
        for UploadInput { filename, bytes } in files {
            let SavedFile { name, size } = self.storage.save_file(collection.id, &filename, &bytes)?;
            saved.push(UploadedFile { name, size });
        }
        self.scanner.rewatch();
        self.scanner.trigger_scan();
        Ok(UploadResult { saved, collection_id: collection.id })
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
        lib.delete_document(id)?;
        Ok(())
    }
}
