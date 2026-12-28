//! Word (.docx) text-editing sessions over `xms_core::docx_edit::DocxSession`.

use std::sync::Arc;

use axum::body::Body;
use axum::extract::{Path, Query, State};
use axum::http::{header, StatusCode};
use axum::response::{IntoResponse, Response};
use axum::routing::{delete, get, post};
use axum::{Json, Router};
use serde::{Deserialize, Serialize};
use xms_core::docx_edit::{DocxSession, DocxState};

use crate::context::AppContext;
use crate::error::{ApiError, ApiResult};
use crate::modules::content::model::VersionView;

use super::{document_target, edit_error, remove_upload_file, save_version, EditingService};

pub struct DocxEntry {
    pub doc_id: i64,
    pub session: DocxSession,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DocxEdit {
    pub session: u64,
    #[serde(flatten)]
    pub state: DocxState,
}

fn resp(session: u64, state: DocxState) -> DocxEdit {
    DocxEdit { session, state }
}

fn entry_of(editing: &EditingService, session: u64) -> ApiResult<Arc<std::sync::Mutex<DocxEntry>>> {
    editing
        .docx_sessions
        .lock()
        .map_err(|e| ApiError::internal(e.to_string()))?
        .get(&session)
        .cloned()
        .ok_or_else(|| ApiError::not_found("the editing session has ended"))
}

async fn with_docx<T, F>(ctx: &Arc<AppContext>, session: u64, f: F) -> ApiResult<T>
where
    T: Send + 'static,
    F: FnOnce(&mut DocxSession) -> anyhow::Result<T> + Send + 'static,
{
    let entry = entry_of(&ctx.editing, session)?;
    let res = tokio::task::spawn_blocking(move || {
        let mut e = entry.lock().map_err(|e| anyhow::anyhow!("{e}"))?;
        f(&mut e.session)
    })
    .await
    .map_err(|e| ApiError::internal(e.to_string()))?;
    res.map_err(|e| edit_error(ctx, e))
}

async fn do_docx<F>(ctx: &Arc<AppContext>, session: u64, f: F) -> ApiResult<Json<DocxEdit>>
where
    F: FnOnce(&mut DocxSession) -> anyhow::Result<()> + Send + 'static,
{
    with_docx(ctx, session, move |s| {
        f(s)?;
        Ok(resp(session, s.state()))
    })
    .await
    .map(Json)
}

pub fn router() -> Router<Arc<AppContext>> {
    Router::new()
        .route("/docx-edit/open", post(open))
        .route("/docx-edit/{session}", delete(close))
        .route("/docx-edit/{session}/click", post(click))
        .route("/docx-edit/{session}/select-word", post(select_word))
        .route("/docx-edit/{session}/select-all", post(select_all))
        .route("/docx-edit/{session}/type", post(type_text))
        .route("/docx-edit/{session}/key", post(key))
        .route("/docx-edit/{session}/format", post(format))
        .route("/docx-edit/{session}/undo", post(undo))
        .route("/docx-edit/{session}/redo", post(redo))
        .route("/docx-edit/{session}/table", post(table))
        .route("/docx-edit/{session}/object", post(object))
        .route("/docx-edit/{session}/insert-picture", post(insert_picture))
        .route("/docx-edit/{session}/render", get(render))
        .route("/docx-edit/{session}/save", post(save))
}

#[derive(Deserialize)]
pub struct OpenBody {
    pub id: i64,
}

async fn open(State(ctx): State<Arc<AppContext>>, Json(body): Json<OpenBody>) -> ApiResult<Json<DocxEdit>> {
    let (_, ext, path) = document_target(&ctx, body.id).await?;
    if !ext.eq_ignore_ascii_case("docx") {
        return Err(ApiError::bad_request("only .docx files can be edited"));
    }
    let sid = ctx.editing.allocate_id();
    let path_str = path.to_string_lossy().into_owned();
    let (session, state) = tokio::task::spawn_blocking(move || -> anyhow::Result<(DocxSession, DocxState)> {
        let mut s = DocxSession::open(&path_str)?;
        let st = s.state();
        Ok((s, st))
    })
    .await
    .map_err(|e| ApiError::internal(e.to_string()))?
    .map_err(|e| edit_error(&ctx, e))?;
    ctx.editing
        .docx_sessions
        .lock()
        .map_err(|e| ApiError::internal(e.to_string()))?
        .insert(sid, Arc::new(std::sync::Mutex::new(DocxEntry { doc_id: body.id, session })));
    Ok(Json(resp(sid, state)))
}

async fn close(State(ctx): State<Arc<AppContext>>, Path(session): Path<u64>) -> ApiResult<StatusCode> {
    ctx.editing
        .docx_sessions
        .lock()
        .map_err(|e| ApiError::internal(e.to_string()))?
        .remove(&session);
    Ok(StatusCode::NO_CONTENT)
}

#[derive(Deserialize)]
pub struct ClickBody {
    pub page: usize,
    pub x: f32,
    pub y: f32,
    #[serde(default)]
    pub extend: bool,
}

async fn click(State(ctx): State<Arc<AppContext>>, Path(session): Path<u64>, Json(b): Json<ClickBody>) -> ApiResult<Json<DocxEdit>> {
    do_docx(&ctx, session, move |s| {
        s.click(b.page, b.x, b.y, b.extend);
        Ok(())
    })
    .await
}

#[derive(Deserialize)]
pub struct PointBody {
    pub page: usize,
    pub x: f32,
    pub y: f32,
}

async fn select_word(State(ctx): State<Arc<AppContext>>, Path(session): Path<u64>, Json(b): Json<PointBody>) -> ApiResult<Json<DocxEdit>> {
    do_docx(&ctx, session, move |s| {
        s.select_word(b.page, b.x, b.y);
        Ok(())
    })
    .await
}

async fn select_all(State(ctx): State<Arc<AppContext>>, Path(session): Path<u64>) -> ApiResult<Json<DocxEdit>> {
    do_docx(&ctx, session, |s| {
        s.select_all();
        Ok(())
    })
    .await
}

#[derive(Deserialize)]
pub struct TypeBody {
    pub text: String,
}

async fn type_text(State(ctx): State<Arc<AppContext>>, Path(session): Path<u64>, Json(b): Json<TypeBody>) -> ApiResult<Json<DocxEdit>> {
    do_docx(&ctx, session, move |s| s.type_text(&b.text)).await
}

#[derive(Deserialize)]
pub struct KeyBody {
    pub key: String,
    #[serde(default)]
    pub shift: bool,
    #[serde(default)]
    pub ctrl: bool,
}

async fn key(State(ctx): State<Arc<AppContext>>, Path(session): Path<u64>, Json(b): Json<KeyBody>) -> ApiResult<Json<DocxEdit>> {
    do_docx(&ctx, session, move |s| s.key(&b.key, b.shift, b.ctrl)).await
}

#[derive(Deserialize)]
pub struct FormatBody {
    pub kind: String,
    #[serde(default)]
    pub value: String,
}

async fn format(State(ctx): State<Arc<AppContext>>, Path(session): Path<u64>, Json(b): Json<FormatBody>) -> ApiResult<Json<DocxEdit>> {
    do_docx(&ctx, session, move |s| s.format(&b.kind, &b.value)).await
}

async fn undo(State(ctx): State<Arc<AppContext>>, Path(session): Path<u64>) -> ApiResult<Json<DocxEdit>> {
    do_docx(&ctx, session, |s| {
        s.undo();
        Ok(())
    })
    .await
}

async fn redo(State(ctx): State<Arc<AppContext>>, Path(session): Path<u64>) -> ApiResult<Json<DocxEdit>> {
    do_docx(&ctx, session, |s| {
        s.redo();
        Ok(())
    })
    .await
}

#[derive(Deserialize)]
pub struct OpBody {
    pub op: String,
    #[serde(default)]
    pub value: Option<String>,
}

async fn table(State(ctx): State<Arc<AppContext>>, Path(session): Path<u64>, Json(b): Json<OpBody>) -> ApiResult<Json<DocxEdit>> {
    do_docx(&ctx, session, move |s| s.table_op(&b.op, b.value.as_deref().unwrap_or(""))).await
}

async fn object(State(ctx): State<Arc<AppContext>>, Path(session): Path<u64>, Json(b): Json<OpBody>) -> ApiResult<Json<DocxEdit>> {
    if b.op == "replace" {
        let Some(upload_id) = b.value.as_deref().filter(|v| !v.is_empty()) else {
            return Err(ApiError::bad_request("choose a picture file first"));
        };
        let up = ctx.editing.resolve_upload(upload_id)?;
        let path = up.path.to_string_lossy().into_owned();
        let res = with_docx(&ctx, session, move |s| {
            s.object_op("replace", &path)?;
            Ok(resp(session, s.state()))
        })
        .await;
        remove_upload_file(&up);
        return res.map(Json);
    }
    do_docx(&ctx, session, move |s| s.object_op(&b.op, b.value.as_deref().unwrap_or(""))).await
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct InsertPictureBody {
    #[serde(default)]
    pub upload_id: Option<String>,
}

async fn insert_picture(State(ctx): State<Arc<AppContext>>, Path(session): Path<u64>, Json(b): Json<InsertPictureBody>) -> ApiResult<Json<DocxEdit>> {
    let Some(upload_id) = b.upload_id else {
        return Err(ApiError::bad_request("choose a picture file first"));
    };
    let up = ctx.editing.resolve_upload(&upload_id)?;
    let path = up.path.to_string_lossy().into_owned();
    let res = with_docx(&ctx, session, move |s| {
        s.insert_picture(&path)?;
        Ok(resp(session, s.state()))
    })
    .await;
    remove_upload_file(&up);
    res.map(Json)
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
    let png = with_docx(&ctx, session, move |s| s.render(q.page, q.scale)).await?;
    Ok(png_response(png))
}

pub fn session_temp_file(ctx: &AppContext, prefix: &str, session: u64, ext: &str) -> std::path::PathBuf {
    let dir = ctx.config.tmp_dir().join("edit-saves");
    let _ = std::fs::create_dir_all(&dir);
    dir.join(format!("{prefix}-{session}-{}.{ext}", std::process::id()))
}

async fn save(State(ctx): State<Arc<AppContext>>, Path(session): Path<u64>) -> ApiResult<Json<VersionView>> {
    let entry = entry_of(&ctx.editing, session)?;
    let tmp = session_temp_file(&ctx, "docx", session, "docx");
    let tmp_str = tmp.to_string_lossy().into_owned();
    let doc_id = tokio::task::spawn_blocking(move || -> anyhow::Result<i64> {
        let e = entry.lock().map_err(|e| anyhow::anyhow!("{e}"))?;
        e.session.save_as(&tmp_str)?;
        Ok(e.doc_id)
    })
    .await
    .map_err(|e| ApiError::internal(e.to_string()))?
    .map_err(|e| edit_error(&ctx, e))?;
    let bytes = tokio::fs::read(&tmp).await;
    let _ = tokio::fs::remove_file(&tmp).await;
    let bytes = bytes.map_err(|e| ApiError::internal(e.to_string()))?;
    let version = save_version(&ctx, doc_id, bytes).await?;
    Ok(Json(version))
}
