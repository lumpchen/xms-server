//! Document editing sessions (PDF pages/text/images, Word text, PowerPoint slides & slide shows).
//!
//! Editing works on a server-side working copy kept in memory; every change returns the new
//! session state (never a server path). Saving writes the working copy over the document's current
//! file and archives the previous file as a new version, re-queuing the document for indexing.
//! Clients only exchange opaque ids: document ids, session ids and temporary upload ids.

use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex};

use axum::extract::{DefaultBodyLimit, Multipart, State};
use axum::routing::post;
use axum::{Json, Router};
use serde::Serialize;

use crate::config::Config;
use crate::context::AppContext;
use crate::error::{run_blocking, ApiError, ApiResult};
use crate::modules::content::storage::sanitize_filename;
use crate::modules::content::model::VersionView;
use crate::modules::content::ContentService;

#[cfg(feature = "pdf-edit")]
pub mod pdf;
#[cfg(feature = "word-preview")]
pub mod docx;
#[cfg(feature = "pptx-preview")]
pub mod pptx;
#[cfg(feature = "pptx-preview")]
pub mod show;

/// One file staged by the browser for an editing operation (insert image/PDF, replace picture).
#[derive(Debug)]
pub struct EditUpload {
    pub id: String,
    pub name: String,
    pub path: PathBuf,
    pub size: u64,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct EditUploadView {
    pub id: String,
    pub name: String,
    pub size: u64,
}

pub struct EditingService {
    pub config: Arc<Config>,
    pub content: Arc<ContentService>,
    next_id: AtomicU64,
    upload_seq: AtomicU64,
    upload_dir: PathBuf,
    uploads: Mutex<HashMap<String, EditUpload>>,
    #[cfg(feature = "pdf-edit")]
    pub(crate) pdf_sessions: Mutex<HashMap<u64, Arc<Mutex<pdf::PdfEntry>>>>,
    #[cfg(feature = "word-preview")]
    pub(crate) docx_sessions: Mutex<HashMap<u64, Arc<Mutex<docx::DocxEntry>>>>,
    #[cfg(feature = "pptx-preview")]
    pub(crate) pptx_sessions: Mutex<HashMap<u64, Arc<Mutex<pptx::PptxEntry>>>>,
    #[cfg(feature = "pptx-preview")]
    pub(crate) shows: Mutex<HashMap<u64, Arc<xms_core::pptx_show::ShowWorker>>>,
    #[cfg(feature = "pdf-edit")]
    pub(crate) forensic_batches: Mutex<HashMap<String, Vec<(String, PathBuf)>>>,
}

impl EditingService {
    pub fn new(config: Arc<Config>, content: Arc<ContentService>) -> Arc<Self> {
        let upload_dir = config.tmp_dir().join("edit-uploads");
        // drop files staged by a previous run (they are only valid for the session that uploaded them)
        let _ = std::fs::remove_dir_all(&upload_dir);
        let _ = std::fs::create_dir_all(&upload_dir);
        Arc::new(Self {
            config,
            content,
            next_id: AtomicU64::new(1),
            upload_seq: AtomicU64::new(1),
            upload_dir,
            uploads: Mutex::new(HashMap::new()),
            #[cfg(feature = "pdf-edit")]
            pdf_sessions: Mutex::new(HashMap::new()),
            #[cfg(feature = "word-preview")]
            docx_sessions: Mutex::new(HashMap::new()),
            #[cfg(feature = "pptx-preview")]
            pptx_sessions: Mutex::new(HashMap::new()),
            #[cfg(feature = "pptx-preview")]
            shows: Mutex::new(HashMap::new()),
            #[cfg(feature = "pdf-edit")]
            forensic_batches: Mutex::new(HashMap::new()),
        })
    }

    pub fn allocate_id(&self) -> u64 {
        self.next_id.fetch_add(1, Ordering::SeqCst)
    }

    pub fn stage_upload(&self, filename: &str, bytes: &[u8]) -> anyhow::Result<EditUploadView> {
        let name = sanitize_filename(filename)?;
        let seq = self.upload_seq.fetch_add(1, Ordering::SeqCst);
        let id = format!("u{seq}");
        let path = self.upload_dir.join(format!("{id}-{name}"));
        std::fs::write(&path, bytes)?;
        let upload = EditUpload { id: id.clone(), name: name.clone(), path, size: bytes.len() as u64 };
        let view = EditUploadView { id: id.clone(), name, size: upload.size };
        self.uploads.lock().map_err(|e| anyhow::anyhow!("{e}"))?.insert(id, upload);
        Ok(view)
    }

    /// Take a staged upload out of the map; the caller uses the file and removes it afterwards.
    pub fn resolve_upload(&self, id: &str) -> ApiResult<EditUpload> {
        self.uploads
            .lock()
            .map_err(|e| ApiError::internal(e.to_string()))?
            .remove(id)
            .ok_or_else(|| ApiError::bad_request("the uploaded file has expired; choose it again"))
    }

    pub fn take_upload_bytes(&self, id: &str) -> ApiResult<(String, Vec<u8>)> {
        let up = self.resolve_upload(id)?;
        let res = std::fs::read(&up.path).map_err(|e| ApiError::internal(format!("read staged upload: {e}")));
        let _ = std::fs::remove_file(&up.path);
        let bytes = res?;
        Ok((up.name, bytes))
    }
}

pub fn remove_upload_file(up: &EditUpload) {
    let _ = std::fs::remove_file(&up.path);
}

/// Map an editing error to a 400 with a readable message, without leaking server storage paths.
pub fn edit_error(ctx: &AppContext, e: anyhow::Error) -> ApiError {
    let mut msg = format!("{e:#}");
    let raw = ctx.config.data_dir.to_string_lossy().into_owned();
    if !raw.is_empty() {
        msg = msg.replace(&raw, "<data>");
    }
    if let Ok(canon) = std::fs::canonicalize(&ctx.config.data_dir) {
        let c = canon.to_string_lossy().into_owned();
        if !c.is_empty() {
            msg = msg.replace(&c, "<data>");
        }
    }
    let tmp = ctx.config.tmp_dir().to_string_lossy().into_owned();
    if !tmp.is_empty() {
        msg = msg.replace(&tmp, "<tmp>");
    }
    ApiError::bad_request(msg)
}

/// Resolve the managed file of a document (name, extension, path); never returned to clients.
pub async fn document_target(ctx: &Arc<AppContext>, id: i64) -> ApiResult<(String, String, PathBuf)> {
    let content = ctx.content.clone();
    run_blocking(move || content.document_target(id))
        .await?
        .ok_or_else(|| ApiError::not_found("document not found"))
}

pub async fn save_version(ctx: &Arc<AppContext>, document_id: i64, bytes: Vec<u8>) -> ApiResult<VersionView> {
    let content = ctx.content.clone();
    run_blocking(move || content.save_edited_version(document_id, &bytes)).await
}

pub fn router(max_upload: usize) -> Router<Arc<AppContext>> {
    #[allow(unused_mut)]
    let mut r = Router::new()
        .route("/edit-uploads", post(upload_edit_file).layer(DefaultBodyLimit::max(max_upload)));
    #[cfg(feature = "pdf-edit")]
    {
        r = r.merge(pdf::router(max_upload));
    }
    #[cfg(feature = "word-preview")]
    {
        r = r.merge(docx::router());
    }
    #[cfg(feature = "pptx-preview")]
    {
        r = r.merge(pptx::router());
        r = r.merge(show::router());
    }
    r
}

/// `POST /api/edit-uploads` (multipart field `file`) — stage a picture/PDF uploaded by the browser.
async fn upload_edit_file(State(ctx): State<Arc<AppContext>>, mut multipart: Multipart) -> ApiResult<Json<EditUploadView>> {
    let mut filename: Option<String> = None;
    let mut bytes: Option<Vec<u8>> = None;
    while let Some(field) = multipart
        .next_field()
        .await
        .map_err(|e| ApiError::bad_request(format!("invalid upload data: {e}")))?
    {
        if field.name() == Some("file") {
            filename = Some(field.file_name().unwrap_or("").to_string());
            bytes = Some(
                field
                    .bytes()
                    .await
                    .map_err(|e| ApiError::bad_request(format!("failed to read uploaded file: {e}")))?
                    .to_vec(),
            );
            break;
        }
    }
    let Some(filename) = filename.filter(|n| !n.trim().is_empty()) else {
        return Err(ApiError::bad_request("uploaded file is missing a file name"));
    };
    let Some(bytes) = bytes else {
        return Err(ApiError::bad_request("no file was uploaded (multipart field name must be `file`)"));
    };
    let editing = ctx.editing.clone();
    let view = run_blocking(move || editing.stage_upload(&filename, &bytes)).await?;
    Ok(Json(view))
}
