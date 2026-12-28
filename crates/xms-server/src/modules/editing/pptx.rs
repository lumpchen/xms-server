//! PowerPoint (.pptx) text/slide editing sessions over `xms_core::pptx_edit::PptxSession`.

use std::collections::HashMap;
use std::sync::Arc;

use axum::body::Body;
use axum::extract::{Path, State};
use axum::http::{header, StatusCode};
use axum::response::Response;
use axum::routing::{delete, post};
use axum::{Json, Router};
use serde::{Deserialize, Serialize};
use xms_core::pptx_edit::{PptxSession, PptxState};

use crate::context::AppContext;
use crate::error::{ApiError, ApiResult};
use crate::modules::content::model::VersionView;

use super::docx::{session_temp_file, ClickBody, FormatBody, InsertPictureBody, KeyBody, OpBody, PointBody, TypeBody};
use super::{document_target, edit_error, remove_upload_file, save_version, EditingService};

pub struct PptxEntry {
    pub doc_id: i64,
    pub session: PptxSession,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PptxEdit {
    pub session: u64,
    #[serde(flatten)]
    pub state: PptxState,
}

fn resp(session: u64, state: PptxState) -> PptxEdit {
    PptxEdit { session, state }
}

fn entry_of(editing: &EditingService, session: u64) -> ApiResult<Arc<std::sync::Mutex<PptxEntry>>> {
    editing
        .pptx_sessions
        .lock()
        .map_err(|e| ApiError::internal(e.to_string()))?
        .get(&session)
        .cloned()
        .ok_or_else(|| ApiError::not_found("the editing session has ended"))
}

async fn with_pptx<T, F>(ctx: &Arc<AppContext>, session: u64, f: F) -> ApiResult<T>
where
    T: Send + 'static,
    F: FnOnce(&mut PptxSession) -> anyhow::Result<T> + Send + 'static,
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

async fn do_pptx<F>(ctx: &Arc<AppContext>, session: u64, f: F) -> ApiResult<Json<PptxEdit>>
where
    F: FnOnce(&mut PptxSession) -> anyhow::Result<()> + Send + 'static,
{
    with_pptx(ctx, session, move |s| {
        f(s)?;
        Ok(resp(session, s.state()))
    })
    .await
    .map(Json)
}

pub fn router() -> Router<Arc<AppContext>> {
    Router::new()
        .route("/pptx-edit/open", post(open))
        .route("/pptx-edit/{session}", delete(close))
        .route("/pptx-edit/{session}/click", post(click))
        .route("/pptx-edit/{session}/select-word", post(select_word))
        .route("/pptx-edit/{session}/select-all", post(select_all))
        .route("/pptx-edit/{session}/type", post(type_text))
        .route("/pptx-edit/{session}/key", post(key))
        .route("/pptx-edit/{session}/format", post(format))
        .route("/pptx-edit/{session}/undo", post(undo))
        .route("/pptx-edit/{session}/redo", post(redo))
        .route("/pptx-edit/{session}/slide/insert", post(slide_insert))
        .route("/pptx-edit/{session}/slide/duplicate", post(slide_duplicate))
        .route("/pptx-edit/{session}/slide/delete", post(slide_delete))
        .route("/pptx-edit/{session}/slide/move", post(slide_move))
        .route("/pptx-edit/{session}/slide/hide", post(slide_hide))
        .route("/pptx-edit/{session}/table", post(table))
        .route("/pptx-edit/{session}/object", post(object))
        .route("/pptx-edit/{session}/insert-picture", post(insert_picture))
        .route("/pptx-edit/{session}/render", post(render))
        .route("/pptx-edit/{session}/save", post(save))
}

#[derive(Deserialize)]
pub struct OpenBody {
    pub id: i64,
}

async fn open(State(ctx): State<Arc<AppContext>>, Json(body): Json<OpenBody>) -> ApiResult<Json<PptxEdit>> {
    let (_, ext, path) = document_target(&ctx, body.id).await?;
    if !ext.eq_ignore_ascii_case("pptx") {
        return Err(ApiError::bad_request("only .pptx files can be edited"));
    }
    let sid = ctx.editing.allocate_id();
    let path_str = path.to_string_lossy().into_owned();
    let (session, state) = tokio::task::spawn_blocking(move || -> anyhow::Result<(PptxSession, PptxState)> {
        let mut s = PptxSession::open(&path_str)?;
        let st = s.state();
        Ok((s, st))
    })
    .await
    .map_err(|e| ApiError::internal(e.to_string()))?
    .map_err(|e| edit_error(&ctx, e))?;
    ctx.editing
        .pptx_sessions
        .lock()
        .map_err(|e| ApiError::internal(e.to_string()))?
        .insert(sid, Arc::new(std::sync::Mutex::new(PptxEntry { doc_id: body.id, session })));
    Ok(Json(resp(sid, state)))
}

async fn close(State(ctx): State<Arc<AppContext>>, Path(session): Path<u64>) -> ApiResult<StatusCode> {
    ctx.editing
        .pptx_sessions
        .lock()
        .map_err(|e| ApiError::internal(e.to_string()))?
        .remove(&session);
    Ok(StatusCode::NO_CONTENT)
}

async fn click(State(ctx): State<Arc<AppContext>>, Path(session): Path<u64>, Json(b): Json<ClickBody>) -> ApiResult<Json<PptxEdit>> {
    do_pptx(&ctx, session, move |s| {
        s.click(b.page, b.x, b.y, b.extend);
        Ok(())
    })
    .await
}

async fn select_word(State(ctx): State<Arc<AppContext>>, Path(session): Path<u64>, Json(b): Json<PointBody>) -> ApiResult<Json<PptxEdit>> {
    do_pptx(&ctx, session, move |s| {
        s.select_word(b.page, b.x, b.y);
        Ok(())
    })
    .await
}

async fn select_all(State(ctx): State<Arc<AppContext>>, Path(session): Path<u64>) -> ApiResult<Json<PptxEdit>> {
    do_pptx(&ctx, session, |s| {
        s.select_all();
        Ok(())
    })
    .await
}

async fn type_text(State(ctx): State<Arc<AppContext>>, Path(session): Path<u64>, Json(b): Json<TypeBody>) -> ApiResult<Json<PptxEdit>> {
    do_pptx(&ctx, session, move |s| s.type_text(&b.text)).await
}

async fn key(State(ctx): State<Arc<AppContext>>, Path(session): Path<u64>, Json(b): Json<KeyBody>) -> ApiResult<Json<PptxEdit>> {
    do_pptx(&ctx, session, move |s| s.key(&b.key, b.shift, b.ctrl)).await
}

async fn format(State(ctx): State<Arc<AppContext>>, Path(session): Path<u64>, Json(b): Json<FormatBody>) -> ApiResult<Json<PptxEdit>> {
    do_pptx(&ctx, session, move |s| s.format(&b.kind, &b.value)).await
}

async fn undo(State(ctx): State<Arc<AppContext>>, Path(session): Path<u64>) -> ApiResult<Json<PptxEdit>> {
    do_pptx(&ctx, session, |s| {
        s.undo();
        Ok(())
    })
    .await
}

async fn redo(State(ctx): State<Arc<AppContext>>, Path(session): Path<u64>) -> ApiResult<Json<PptxEdit>> {
    do_pptx(&ctx, session, |s| {
        s.redo();
        Ok(())
    })
    .await
}

#[derive(Deserialize)]
pub struct SlideInsertBody {
    pub at: usize,
}

async fn slide_insert(State(ctx): State<Arc<AppContext>>, Path(session): Path<u64>, Json(b): Json<SlideInsertBody>) -> ApiResult<Json<PptxEdit>> {
    do_pptx(&ctx, session, move |s| s.insert_blank_slide(b.at).map(|_| ())).await
}

#[derive(Deserialize)]
pub struct SlidePagesBody {
    pub pages: Vec<usize>,
}

async fn slide_duplicate(State(ctx): State<Arc<AppContext>>, Path(session): Path<u64>, Json(b): Json<SlidePagesBody>) -> ApiResult<Json<PptxEdit>> {
    do_pptx(&ctx, session, move |s| s.duplicate_slides(&b.pages).map(|_| ())).await
}

async fn slide_delete(State(ctx): State<Arc<AppContext>>, Path(session): Path<u64>, Json(b): Json<SlidePagesBody>) -> ApiResult<Json<PptxEdit>> {
    do_pptx(&ctx, session, move |s| s.delete_slides(&b.pages).map(|_| ())).await
}

#[derive(Deserialize)]
pub struct SlideMoveBody {
    pub pages: Vec<usize>,
    pub to: usize,
}

async fn slide_move(State(ctx): State<Arc<AppContext>>, Path(session): Path<u64>, Json(b): Json<SlideMoveBody>) -> ApiResult<Json<PptxEdit>> {
    do_pptx(&ctx, session, move |s| s.move_slides(&b.pages, b.to).map(|_| ())).await
}

async fn slide_hide(State(ctx): State<Arc<AppContext>>, Path(session): Path<u64>, Json(b): Json<SlidePagesBody>) -> ApiResult<Json<PptxEdit>> {
    do_pptx(&ctx, session, move |s| s.toggle_hidden(&b.pages)).await
}

async fn table(State(ctx): State<Arc<AppContext>>, Path(session): Path<u64>, Json(b): Json<OpBody>) -> ApiResult<Json<PptxEdit>> {
    do_pptx(&ctx, session, move |s| s.table_op(&b.op, b.value.as_deref().unwrap_or(""))).await
}

async fn object(State(ctx): State<Arc<AppContext>>, Path(session): Path<u64>, Json(b): Json<OpBody>) -> ApiResult<Json<PptxEdit>> {
    if b.op == "replace" {
        let Some(upload_id) = b.value.as_deref().filter(|v| !v.is_empty()) else {
            return Err(ApiError::bad_request("choose a picture file first"));
        };
        let up = ctx.editing.resolve_upload(upload_id)?;
        let path = up.path.to_string_lossy().into_owned();
        let res = with_pptx(&ctx, session, move |s| {
            s.object_op("replace", &path)?;
            Ok(resp(session, s.state()))
        })
        .await;
        remove_upload_file(&up);
        return res.map(Json);
    }
    do_pptx(&ctx, session, move |s| s.object_op(&b.op, b.value.as_deref().unwrap_or(""))).await
}

async fn insert_picture(State(ctx): State<Arc<AppContext>>, Path(session): Path<u64>, Json(b): Json<InsertPictureBody>) -> ApiResult<Json<PptxEdit>> {
    let Some(upload_id) = b.upload_id else {
        return Err(ApiError::bad_request("choose a picture file first"));
    };
    let up = ctx.editing.resolve_upload(&upload_id)?;
    let path = up.path.to_string_lossy().into_owned();
    let res = with_pptx(&ctx, session, move |s| {
        s.insert_picture(&path)?;
        Ok(resp(session, s.state()))
    })
    .await;
    remove_upload_file(&up);
    res.map(Json)
}

#[derive(Deserialize)]
pub struct RenderBody {
    #[serde(default)]
    pub page: usize,
    #[serde(default = "default_scale")]
    pub scale: f64,
    #[serde(default)]
    pub prompts: Option<HashMap<String, String>>,
}

fn default_scale() -> f64 {
    1.0
}

async fn render(State(ctx): State<Arc<AppContext>>, Path(session): Path<u64>, Json(b): Json<RenderBody>) -> ApiResult<Response> {
    let png = with_pptx(&ctx, session, move |s| s.render(b.page, b.scale, b.prompts.as_ref())).await?;
    Response::builder()
        .status(StatusCode::OK)
        .header(header::CONTENT_TYPE, "image/png")
        .body(Body::from(png))
        .map_err(|e| ApiError::internal(e.to_string()))
}

async fn save(State(ctx): State<Arc<AppContext>>, Path(session): Path<u64>) -> ApiResult<Json<VersionView>> {
    let entry = entry_of(&ctx.editing, session)?;
    let tmp = session_temp_file(&ctx, "pptx", session, "pptx");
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
