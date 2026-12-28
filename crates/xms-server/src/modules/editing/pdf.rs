//! PDF editing sessions over `xms_core::pdf_edit::EditSession`.
//! Every operation returns the new editing state; saving writes a new document version.

use std::sync::Arc;

use axum::body::Body;
use axum::extract::{Path, Query, State};
use axum::http::{header, StatusCode};
use axum::response::{IntoResponse, Response};
use axum::routing::{delete, get, post};
use axum::{Json, Router};
use serde::{Deserialize, Serialize};
use xms_core::pdf_edit::{AddSpec, EditSession, PageItems, TextFormat};

use crate::context::AppContext;
use crate::error::{ApiError, ApiResult};
use crate::modules::content::model::VersionView;

use super::{document_target, edit_error, save_version, EditingService};

pub struct PdfEntry {
    pub doc_id: i64,
    pub session: EditSession,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct EditState {
    pub session: u64,
    pub pages: usize,
    pub rotations: Vec<i64>,
    pub can_undo: bool,
    pub can_redo: bool,
    pub revision: u64,
}

fn state_of(session: u64, s: &EditSession) -> anyhow::Result<EditState> {
    Ok(EditState {
        session,
        pages: s.page_count()?,
        rotations: s.rotations()?,
        can_undo: s.can_undo(),
        can_redo: s.can_redo(),
        revision: s.revision(),
    })
}

fn session_entry(editing: &EditingService, session: u64) -> ApiResult<Arc<std::sync::Mutex<PdfEntry>>> {
    editing
        .pdf_sessions
        .lock()
        .map_err(|e| ApiError::internal(e.to_string()))?
        .get(&session)
        .cloned()
        .ok_or_else(|| ApiError::not_found("the editing session has ended"))
}

async fn with_pdf<T, F>(ctx: &Arc<AppContext>, session: u64, f: F) -> ApiResult<T>
where
    T: Send + 'static,
    F: FnOnce(&mut EditSession) -> anyhow::Result<T> + Send + 'static,
{
    let entry = session_entry(&ctx.editing, session)?;
    let res = tokio::task::spawn_blocking(move || {
        let mut e = entry.lock().map_err(|e| anyhow::anyhow!("{e}"))?;
        f(&mut e.session)
    })
    .await
    .map_err(|e| ApiError::internal(e.to_string()))?;
    res.map_err(|e| edit_error(ctx, e))
}

pub fn router(max_upload: usize) -> Router<Arc<AppContext>> {
    use axum::extract::DefaultBodyLimit;
    Router::new()
        .route("/pdf-edit/open", post(open))
        .route("/pdf-edit/{session}", delete(close))
        .route("/pdf-edit/{session}/rotate", post(rotate))
        .route("/pdf-edit/{session}/delete", post(delete_pages))
        .route("/pdf-edit/{session}/move", post(move_pages))
        .route("/pdf-edit/{session}/insert-blank", post(insert_blank))
        .route("/pdf-edit/{session}/insert-pdf", post(insert_pdf).layer(DefaultBodyLimit::max(max_upload)))
        .route("/pdf-edit/{session}/add-content", post(add_content))
        .route("/pdf-edit/{session}/page-items", get(page_items))
        .route("/pdf-edit/{session}/item/text", post(item_text))
        .route("/pdf-edit/{session}/item/delete", post(item_delete))
        .route("/pdf-edit/{session}/item/place", post(item_place))
        .route("/pdf-edit/{session}/item/replace-image", post(image_replace))
        .route("/pdf-edit/{session}/add-text", post(add_text))
        .route("/pdf-edit/{session}/add-image", post(add_image))
        .route("/pdf-edit/{session}/protect", post(protect))
        .route("/pdf-edit/{session}/forensic", post(forensic))
        .route("/pdf-edit/{session}/forensic-batch", post(forensic_batch).layer(DefaultBodyLimit::max(max_upload)))
        .route("/pdf-edit/{session}/forensic-batch/{batch}/download", get(download_forensic_batch))
        .route("/pdf-edit/{session}/undo", post(undo))
        .route("/pdf-edit/{session}/redo", post(redo))
        .route("/pdf-edit/{session}/render", get(render))
        .route("/pdf-edit/{session}/save", post(save))
        .route("/pdf-edit/{session}/extract", post(extract))
}

#[derive(Deserialize)]
pub struct OpenBody {
    pub id: i64,
}

async fn open(State(ctx): State<Arc<AppContext>>, Json(body): Json<OpenBody>) -> ApiResult<Json<EditState>> {
    let (_, ext, path) = document_target(&ctx, body.id).await?;
    if !ext.eq_ignore_ascii_case("pdf") {
        return Err(ApiError::bad_request("only PDF files can be edited"));
    }
    let sid = ctx.editing.allocate_id();
    let path_str = path.to_string_lossy().into_owned();
    let (session, state) = tokio::task::spawn_blocking(move || -> anyhow::Result<(EditSession, EditState)> {
        let s = EditSession::open(sid, &path_str)?;
        let state = state_of(sid, &s)?;
        Ok((s, state))
    })
    .await
    .map_err(|e| ApiError::internal(e.to_string()))?
    .map_err(|e| edit_error(&ctx, e))?;
    ctx.editing
        .pdf_sessions
        .lock()
        .map_err(|e| ApiError::internal(e.to_string()))?
        .insert(sid, Arc::new(std::sync::Mutex::new(PdfEntry { doc_id: body.id, session })));
    Ok(Json(state))
}

async fn close(State(ctx): State<Arc<AppContext>>, Path(session): Path<u64>) -> ApiResult<StatusCode> {
    ctx.editing
        .pdf_sessions
        .lock()
        .map_err(|e| ApiError::internal(e.to_string()))?
        .remove(&session);
    Ok(StatusCode::NO_CONTENT)
}

#[derive(Deserialize)]
pub struct PagesBody {
    pub pages: Vec<usize>,
}

#[derive(Deserialize)]
pub struct RotateBody {
    pub pages: Vec<usize>,
    pub degrees: i64,
}

async fn rotate(State(ctx): State<Arc<AppContext>>, Path(session): Path<u64>, Json(body): Json<RotateBody>) -> ApiResult<Json<EditState>> {
    with_pdf(&ctx, session, move |s| {
        s.rotate(&body.pages, body.degrees)?;
        state_of(session, s)
    })
    .await
    .map(Json)
}

async fn delete_pages(State(ctx): State<Arc<AppContext>>, Path(session): Path<u64>, Json(body): Json<PagesBody>) -> ApiResult<Json<EditState>> {
    with_pdf(&ctx, session, move |s| {
        s.delete(&body.pages)?;
        state_of(session, s)
    })
    .await
    .map(Json)
}

#[derive(Deserialize)]
pub struct MoveBody {
    pub pages: Vec<usize>,
    pub to: usize,
}

async fn move_pages(State(ctx): State<Arc<AppContext>>, Path(session): Path<u64>, Json(body): Json<MoveBody>) -> ApiResult<Json<EditState>> {
    with_pdf(&ctx, session, move |s| {
        s.move_pages(&body.pages, body.to)?;
        state_of(session, s)
    })
    .await
    .map(Json)
}

#[derive(Deserialize)]
pub struct AtBody {
    pub at: usize,
}

async fn insert_blank(State(ctx): State<Arc<AppContext>>, Path(session): Path<u64>, Json(body): Json<AtBody>) -> ApiResult<Json<EditState>> {
    with_pdf(&ctx, session, move |s| {
        s.insert_blank(body.at)?;
        state_of(session, s)
    })
    .await
    .map(Json)
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UploadBody {
    pub at: usize,
    #[serde(default)]
    pub upload_id: Option<String>,
}

async fn insert_pdf(State(ctx): State<Arc<AppContext>>, Path(session): Path<u64>, Json(body): Json<UploadBody>) -> ApiResult<Json<EditState>> {
    let Some(upload_id) = body.upload_id else {
        return Err(ApiError::bad_request("choose a PDF file first"));
    };
    let (name, bytes) = ctx.editing.take_upload_bytes(&upload_id)?;
    let title = std::path::Path::new(&name).file_stem().and_then(|s| s.to_str()).unwrap_or("document").to_string();
    with_pdf(&ctx, session, move |s| {
        s.insert_pdf(body.at, &title, bytes, None)?;
        state_of(session, s)
    })
    .await
    .map(Json)
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AddContentBody {
    pub pages: Vec<usize>,
    pub spec: AddSpec,
    #[serde(default)]
    pub upload_id: Option<String>,
}

async fn add_content(State(ctx): State<Arc<AppContext>>, Path(session): Path<u64>, Json(body): Json<AddContentBody>) -> ApiResult<Json<EditState>> {
    let image = match &body.spec {
        AddSpec::Image { .. } => {
            let Some(upload_id) = body.upload_id else {
                return Err(ApiError::bad_request("choose a picture file first"));
            };
            Some(ctx.editing.take_upload_bytes(&upload_id)?)
        }
        _ => None,
    };
    with_pdf(&ctx, session, move |s| {
        s.add_content(&body.pages, &body.spec, image)?;
        state_of(session, s)
    })
    .await
    .map(Json)
}

#[derive(Deserialize)]
pub struct PageItemsQuery {
    #[serde(default)]
    pub page: usize,
    #[serde(default)]
    pub all: bool,
}

async fn page_items(State(ctx): State<Arc<AppContext>>, Path(session): Path<u64>, Query(q): Query<PageItemsQuery>) -> ApiResult<Json<PageItems>> {
    with_pdf(&ctx, session, move |s| s.page_items(q.page, q.all)).await.map(Json)
}

#[derive(Deserialize)]
pub struct ItemTextBody {
    pub page: usize,
    pub kind: String,
    pub index: usize,
    pub text: String,
    #[serde(default)]
    pub format: TextFormat,
}

async fn item_text(State(ctx): State<Arc<AppContext>>, Path(session): Path<u64>, Json(body): Json<ItemTextBody>) -> ApiResult<Json<EditState>> {
    with_pdf(&ctx, session, move |s| {
        s.item_set_text(body.page, &body.kind, body.index, &body.text, &body.format)?;
        state_of(session, s)
    })
    .await
    .map(Json)
}

#[derive(Deserialize)]
pub struct ItemRefBody {
    pub page: usize,
    pub kind: String,
    pub index: usize,
}

async fn item_delete(State(ctx): State<Arc<AppContext>>, Path(session): Path<u64>, Json(body): Json<ItemRefBody>) -> ApiResult<Json<EditState>> {
    with_pdf(&ctx, session, move |s| {
        s.item_delete(body.page, &body.kind, body.index)?;
        state_of(session, s)
    })
    .await
    .map(Json)
}

#[derive(Deserialize)]
pub struct ItemPlaceBody {
    pub page: usize,
    pub kind: String,
    pub index: usize,
    pub rect: [f64; 4],
}

async fn item_place(State(ctx): State<Arc<AppContext>>, Path(session): Path<u64>, Json(body): Json<ItemPlaceBody>) -> ApiResult<Json<EditState>> {
    with_pdf(&ctx, session, move |s| {
        s.item_place(body.page, &body.kind, body.index, body.rect)?;
        state_of(session, s)
    })
    .await
    .map(Json)
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ReplaceImageBody {
    pub page: usize,
    pub kind: String,
    pub index: usize,
    #[serde(default)]
    pub upload_id: Option<String>,
}

async fn image_replace(State(ctx): State<Arc<AppContext>>, Path(session): Path<u64>, Json(body): Json<ReplaceImageBody>) -> ApiResult<Json<EditState>> {
    let Some(upload_id) = body.upload_id else {
        return Err(ApiError::bad_request("choose a picture file first"));
    };
    let (name, bytes) = ctx.editing.take_upload_bytes(&upload_id)?;
    with_pdf(&ctx, session, move |s| {
        s.image_replace(body.page, &body.kind, body.index, &name, &bytes)?;
        state_of(session, s)
    })
    .await
    .map(Json)
}

#[derive(Deserialize)]
pub struct AddTextBody {
    pub page: usize,
    pub rect: [f64; 4],
    pub text: String,
    #[serde(default)]
    pub format: TextFormat,
}

async fn add_text(State(ctx): State<Arc<AppContext>>, Path(session): Path<u64>, Json(body): Json<AddTextBody>) -> ApiResult<Json<EditState>> {
    with_pdf(&ctx, session, move |s| {
        s.add_text_at(body.page, body.rect, &body.text, &body.format)?;
        state_of(session, s)
    })
    .await
    .map(Json)
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AddImageBody {
    pub page: usize,
    pub rect: [f64; 4],
    #[serde(default)]
    pub upload_id: Option<String>,
}

async fn add_image(State(ctx): State<Arc<AppContext>>, Path(session): Path<u64>, Json(body): Json<AddImageBody>) -> ApiResult<Json<EditState>> {
    let Some(upload_id) = body.upload_id else {
        return Err(ApiError::bad_request("choose a picture file first"));
    };
    let (name, bytes) = ctx.editing.take_upload_bytes(&upload_id)?;
    with_pdf(&ctx, session, move |s| {
        s.add_image_at(body.page, body.rect, &name, &bytes)?;
        state_of(session, s)
    })
    .await
    .map(Json)
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProtectBody {
    #[serde(default)]
    pub open_password: Option<String>,
    #[serde(default)]
    pub owner_password: Option<String>,
    pub allow_print: bool,
    pub allow_copy: bool,
    pub allow_edit: bool,
}

async fn protect(State(ctx): State<Arc<AppContext>>, Path(session): Path<u64>, Json(body): Json<ProtectBody>) -> ApiResult<Json<EditState>> {
    with_pdf(&ctx, session, move |s| {
        s.protect(body.open_password, body.owner_password, body.allow_print, body.allow_copy, body.allow_edit)?;
        state_of(session, s)
    })
    .await
    .map(Json)
}

#[derive(Deserialize)]
pub struct ForensicBody {
    pub recipient: String,
    #[serde(default)]
    pub note: String,
    #[serde(default = "default_strength")]
    pub strength: f32,
}

fn default_strength() -> f32 {
    1.4
}

#[derive(Serialize)]
pub struct DeliveryView {
    pub id: u32,
    pub recipient: String,
}

#[derive(Serialize)]
pub struct ForensicResult {
    pub state: EditState,
    pub delivery: DeliveryView,
}

async fn forensic(State(ctx): State<Arc<AppContext>>, Path(session): Path<u64>, Json(body): Json<ForensicBody>) -> ApiResult<Json<ForensicResult>> {
    let entry = session_entry(&ctx.editing, session)?;
    let db = ctx.config.library_db.clone();
    let recipient = body.recipient.trim().to_string();
    if recipient.is_empty() {
        return Err(ApiError::bad_request("enter a recipient"));
    }
    let res = tokio::task::spawn_blocking(move || -> anyhow::Result<ForensicResult> {
        let mut e = entry.lock().map_err(|e| anyhow::anyhow!("{e}"))?;
        let lib = xms_core::Library::open(&db)?;
        let key = lib.forensic_key()?;
        let delivery = lib.add_delivery(e.session.source(), &recipient, body.note.trim(), body.strength)?;
        if let Err(err) = xms_core::pdf_edit::forensic_apply(&mut e.session, delivery.id, &key, body.strength.clamp(0.8, 6.0)) {
            let _ = lib.remove_delivery(delivery.id);
            return Err(err);
        }
        let state = state_of(session, &e.session)?;
        Ok(ForensicResult { state, delivery: DeliveryView { id: delivery.id, recipient: delivery.recipient } })
    })
    .await
    .map_err(|e| ApiError::internal(e.to_string()))?;
    res.map(Json).map_err(|e| edit_error(&ctx, e))
}

#[derive(Deserialize)]
pub struct ForensicBatchBody {
    pub recipients: Vec<String>,
    #[serde(default)]
    pub note: String,
    #[serde(default = "default_strength")]
    pub strength: f32,
}

#[derive(Serialize)]
pub struct BatchMade {
    pub id: u32,
    pub recipient: String,
    pub name: String,
}

#[derive(Serialize)]
pub struct BatchResult {
    pub folder: Option<String>,
    pub batch: Option<String>,
    pub made: Vec<BatchMade>,
    pub failed: Vec<(String, String)>,
}

/// Batch forensic copies: returns a JSON description of what was made; each copy can be downloaded via
/// `GET /api/pdf-edit/{session}/forensic-batch/{id}/download` while the session lives.
async fn forensic_batch(State(ctx): State<Arc<AppContext>>, Path(session): Path<u64>, Json(body): Json<ForensicBatchBody>) -> ApiResult<Json<BatchResult>> {
    let _ = session_entry(&ctx.editing, session)?;
    let names: Vec<String> = body.recipients.iter().map(|r| r.trim().to_string()).filter(|r| !r.is_empty()).collect();
    if names.is_empty() {
        return Err(ApiError::bad_request("no recipients"));
    }
    let out_dir = ctx.config.tmp_dir().join(format!("forensic-{session}-{}", std::process::id()));
    std::fs::create_dir_all(&out_dir)?;
    let entry = session_entry(&ctx.editing, session)?;
    let db = ctx.config.library_db.clone();
    let note = body.note.trim().to_string();
    let strength = body.strength.clamp(0.8, 6.0);
    let out_for_task = out_dir.clone();
    let res = tokio::task::spawn_blocking(move || -> anyhow::Result<(BatchResult, Vec<(String, std::path::PathBuf)>)> {
        let mut e = entry.lock().map_err(|e| anyhow::anyhow!("{e}"))?;
        let lib = xms_core::Library::open(&db)?;
        let todo: Vec<(String, String)> = names.iter().map(|n| (n.clone(), note.clone())).collect();
        let results = lib.deliver_batch(&mut e.session, &todo, &out_for_task, strength)?;
        let (mut made, mut failed, mut files) = (Vec::new(), Vec::new(), Vec::new());
        for (name, r) in names.into_iter().zip(results.into_iter()) {
            match r {
                Ok(d) => {
                    let path = std::path::PathBuf::from(&d.output);
                    let file = path.file_name().and_then(|n| n.to_str()).unwrap_or("copy.pdf").to_string();
                    made.push(BatchMade { id: d.id, recipient: d.recipient, name: file.clone() });
                    files.push((file, path));
                }
                Err(e) => failed.push((name, e.to_string())),
            }
        }
        Ok((BatchResult { folder: None, batch: None, made, failed }, files))
    })
    .await
    .map_err(|e| ApiError::internal(e.to_string()))?;
    let (mut result, files) = res.map_err(|e| edit_error(&ctx, e))?;
    if !files.is_empty() {
        let token = format!("b{}", ctx.editing.allocate_id());
        ctx.editing
            .forensic_batches
            .lock()
            .map_err(|e| ApiError::internal(e.to_string()))?
            .insert(token.clone(), files);
        result.batch = Some(token);
    }
    Ok(Json(result))
}

async fn download_forensic_batch(State(ctx): State<Arc<AppContext>>, Path((session, batch)): Path<(u64, String)>) -> ApiResult<Response> {
    let _ = session_entry(&ctx.editing, session)?;
    let files = ctx
        .editing
        .forensic_batches
        .lock()
        .map_err(|e| ApiError::internal(e.to_string()))?
        .remove(&batch)
        .ok_or_else(|| ApiError::not_found("the watermarked copies have expired; generate them again"))?;
    let zip_bytes = tokio::task::spawn_blocking(move || -> anyhow::Result<(Vec<u8>, Vec<std::path::PathBuf>)> {
        use std::io::{Cursor, Write};
        let mut zw = zip::ZipWriter::new(Cursor::new(Vec::new()));
        let opts = zip::write::SimpleFileOptions::default().compression_method(zip::CompressionMethod::Deflated);
        let mut paths = Vec::new();
        for (name, path) in files {
            let bytes = std::fs::read(&path)?;
            zw.start_file(name, opts)?;
            zw.write_all(&bytes)?;
            paths.push(path);
        }
        let cursor = zw.finish()?;
        Ok((cursor.into_inner(), paths))
    })
    .await
    .map_err(|e| ApiError::internal(e.to_string()))?
    .map_err(|e| edit_error(&ctx, e))?;
    for path in &zip_bytes.1 {
        let _ = std::fs::remove_file(path);
    }
    let disposition = format!("attachment; filename*=UTF-8''{}", urlencoding::encode("forensic-copies.zip"));
    Response::builder()
        .status(StatusCode::OK)
        .header(header::CONTENT_TYPE, "application/zip")
        .header(header::CONTENT_DISPOSITION, disposition)
        .body(Body::from(zip_bytes.0))
        .map_err(|e| ApiError::internal(e.to_string()))
}

async fn undo(State(ctx): State<Arc<AppContext>>, Path(session): Path<u64>) -> ApiResult<Json<EditState>> {
    with_pdf(&ctx, session, move |s| {
        s.undo();
        state_of(session, s)
    })
    .await
    .map(Json)
}

async fn redo(State(ctx): State<Arc<AppContext>>, Path(session): Path<u64>) -> ApiResult<Json<EditState>> {
    with_pdf(&ctx, session, move |s| {
        s.redo();
        state_of(session, s)
    })
    .await
    .map(Json)
}

#[derive(Deserialize)]
pub struct RenderQuery {
    #[serde(default)]
    pub page: usize,
    #[serde(default = "default_scale")]
    pub scale: f64,
}

fn default_scale() -> f64 {
    1.0
}

fn png_response(bytes: Vec<u8>) -> Response {
    Response::builder()
        .status(StatusCode::OK)
        .header(header::CONTENT_TYPE, "image/png")
        .body(Body::from(bytes))
        .unwrap_or_else(|_| StatusCode::INTERNAL_SERVER_ERROR.into_response())
}

async fn render(State(ctx): State<Arc<AppContext>>, Path(session): Path<u64>, Query(q): Query<RenderQuery>) -> ApiResult<Response> {
    let png = with_pdf(&ctx, session, move |s| s.render(q.page, q.scale)).await?;
    Ok(png_response(png))
}

async fn save(State(ctx): State<Arc<AppContext>>, Path(session): Path<u64>) -> ApiResult<Json<VersionView>> {
    let entry = session_entry(&ctx.editing, session)?;
    let (doc_id, bytes) = tokio::task::spawn_blocking(move || -> anyhow::Result<(i64, Vec<u8>)> {
        let e = entry.lock().map_err(|e| anyhow::anyhow!("{e}"))?;
        Ok((e.doc_id, e.session.to_bytes()?))
    })
    .await
    .map_err(|e| ApiError::internal(e.to_string()))?
    .map_err(|e| edit_error(&ctx, e))?;
    let version = save_version(&ctx, doc_id, bytes).await?;
    Ok(Json(version))
}

async fn extract(State(ctx): State<Arc<AppContext>>, Path(session): Path<u64>, Json(body): Json<PagesBody>) -> ApiResult<Response> {
    let count = body.pages.len();
    let bytes = with_pdf(&ctx, session, move |s| s.extract_bytes(&body.pages)).await?;
    let name = format!("extract-{count}.pdf");
    let disposition = format!("attachment; filename*=UTF-8''{}", urlencoding::encode(&name));
    Response::builder()
        .status(StatusCode::OK)
        .header(header::CONTENT_TYPE, "application/pdf")
        .header(header::CONTENT_DISPOSITION, disposition)
        .body(Body::from(bytes))
        .map_err(|e| ApiError::internal(e.to_string()))
}
