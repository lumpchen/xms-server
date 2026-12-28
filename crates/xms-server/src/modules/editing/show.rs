//! PowerPoint slide-show sessions over `xms_core::pptx_show`.

use std::sync::Arc;

use axum::body::Body;
use axum::extract::{Path, Query, State};
use axum::http::{header, StatusCode};
use axum::response::{IntoResponse, Response};
use axum::routing::{delete, get, post};
use axum::{Json, Router};
use serde::{Deserialize, Serialize};
use xms_core::pptx_show::{ShowInfo, ShowSession, ShowWorker};

use crate::context::AppContext;
use crate::error::ApiError;

use super::{document_target, edit_error};

fn png_or_raw_response(bytes: Vec<u8>, content_type: &str) -> Response {
    Response::builder()
        .status(StatusCode::OK)
        .header(header::CONTENT_TYPE, content_type)
        .body(Body::from(bytes))
        .unwrap_or_else(|_| StatusCode::INTERNAL_SERVER_ERROR.into_response())
}

fn get_worker(ctx: &Arc<AppContext>, session: u64) -> Result<Arc<ShowWorker>, ApiError> {
    ctx.editing
        .shows
        .lock()
        .map_err(|e| ApiError::internal(e.to_string()))?
        .get(&session)
        .cloned()
        .ok_or_else(|| ApiError::not_found("the slide show has ended"))
}

async fn with_show<T, F>(ctx: &Arc<AppContext>, session: u64, f: F) -> Result<T, ApiError>
where
    T: Send + 'static,
    F: FnOnce(&mut ShowSession) -> anyhow::Result<T> + Send + 'static,
{
    let worker = get_worker(ctx, session)?;
    let res = tokio::task::spawn_blocking(move || -> anyhow::Result<T> {
        match worker.call(move |s| f(s)) {
            Ok(r) => r,
            Err(e) => Err(e),
        }
    })
    .await
    .map_err(|e| ApiError::internal(e.to_string()))?;
    res.map_err(|e| edit_error(ctx, e))
}

pub fn router() -> Router<Arc<AppContext>> {
    Router::new()
        .route("/show/open", post(open))
        .route("/show/{session}", delete(close))
        .route("/show/{session}/next", post(next))
        .route("/show/{session}/prev", post(prev))
        .route("/show/{session}/step-done", post(step_done))
        .route("/show/{session}/goto", post(goto))
        .route("/show/{session}/prefetch", post(prefetch))
        .route("/show/{session}/frame", get(frame))
        .route("/show/{session}/transition-pack", get(transition_pack))
        .route("/show/{session}/step-pack", get(step_pack))
}

#[derive(Deserialize)]
pub struct OpenBody {
    pub id: i64,
    #[serde(default)]
    pub edit: Option<u64>,
    #[serde(default)]
    pub start: usize,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ShowOpened {
    pub session: u64,
    #[serde(flatten)]
    pub info: ShowInfo,
}

async fn open(State(ctx): State<Arc<AppContext>>, Json(body): Json<OpenBody>) -> Result<Json<ShowOpened>, ApiError> {
    let (_, ext, path) = document_target(&ctx, body.id).await?;
    let from_edit = match body.edit {
        Some(e) => {
            let entry = ctx
                .editing
                .pptx_sessions
                .lock()
                .map_err(|e| ApiError::internal(e.to_string()))?
                .get(&e)
                .cloned()
                .ok_or_else(|| ApiError::not_found("the editing session has ended"))?;
            if entry.lock().map_err(|e| ApiError::internal(e.to_string()))?.doc_id != body.id {
                return Err(ApiError::bad_request("the editing session belongs to another document"));
            }
            Some(entry)
        }
        None => None,
    };
    if from_edit.is_none() && !ext.eq_ignore_ascii_case("pptx") {
        return Err(ApiError::bad_request("only .pptx files can be shown"));
    }
    let path_str = path.to_string_lossy().into_owned();
    let sid = ctx.editing.allocate_id();
    let start = body.start;
    let (worker, info) = tokio::task::spawn_blocking(move || -> anyhow::Result<(ShowWorker, ShowInfo)> {
        let session = match from_edit {
            Some(entry) => {
                let e = entry.lock().map_err(|e| anyhow::anyhow!("{e}"))?;
                let pres = e.session.presentation();
                ShowSession::new(pres, start)?
            }
            None => ShowSession::open(&path_str, start)?,
        };
        let info = session.info();
        Ok((ShowWorker::start(session), info))
    })
    .await
    .map_err(|e| ApiError::internal(e.to_string()))?
    .map_err(|e| edit_error(&ctx, e))?;
    ctx.editing
        .shows
        .lock()
        .map_err(|e| ApiError::internal(e.to_string()))?
        .insert(sid, Arc::new(worker));
    Ok(Json(ShowOpened { session: sid, info }))
}

async fn close(State(ctx): State<Arc<AppContext>>, Path(session): Path<u64>) -> Result<StatusCode, ApiError> {
    ctx.editing
        .shows
        .lock()
        .map_err(|e| ApiError::internal(e.to_string()))?
        .remove(&session);
    Ok(StatusCode::NO_CONTENT)
}

async fn next(State(ctx): State<Arc<AppContext>>, Path(session): Path<u64>) -> Result<Json<ShowInfo>, ApiError> {
    with_show(&ctx, session, |s| Ok(s.next())).await.map(Json)
}

async fn prev(State(ctx): State<Arc<AppContext>>, Path(session): Path<u64>) -> Result<Json<ShowInfo>, ApiError> {
    with_show(&ctx, session, |s| Ok(s.prev())).await.map(Json)
}

async fn step_done(State(ctx): State<Arc<AppContext>>, Path(session): Path<u64>) -> Result<Json<ShowInfo>, ApiError> {
    with_show(&ctx, session, |s| Ok(s.step_done())).await.map(Json)
}

#[derive(Deserialize)]
pub struct GotoBody {
    pub slide: usize,
}

async fn goto(State(ctx): State<Arc<AppContext>>, Path(session): Path<u64>, Json(b): Json<GotoBody>) -> Result<Json<ShowInfo>, ApiError> {
    with_show(&ctx, session, move |s| Ok(s.goto(b.slide))).await.map(Json)
}

#[derive(Deserialize)]
pub struct PrefetchBody {
    pub scale: f64,
}

async fn prefetch(State(ctx): State<Arc<AppContext>>, Path(session): Path<u64>, Json(b): Json<PrefetchBody>) -> Result<StatusCode, ApiError> {
    with_show(&ctx, session, move |s| {
        s.prefetch(b.scale);
        Ok(())
    })
    .await?;
    Ok(StatusCode::NO_CONTENT)
}

#[derive(Deserialize)]
pub struct FrameQuery {
    pub phase: String,
    #[serde(default)]
    pub t: f64,
    #[serde(default = "default_scale")]
    pub scale: f64,
}

fn default_scale() -> f64 {
    1.0
}

async fn frame(State(ctx): State<Arc<AppContext>>, Path(session): Path<u64>, Query(q): Query<FrameQuery>) -> Result<Response, ApiError> {
    let bytes = with_show(&ctx, session, move |s| s.frame(&q.phase, q.t, q.scale)).await?;
    Ok(png_or_raw_response(bytes, "image/png"))
}

#[derive(Deserialize)]
pub struct PackQuery {
    pub scale: f64,
    #[serde(default)]
    pub frames: usize,
}

async fn transition_pack(State(ctx): State<Arc<AppContext>>, Path(session): Path<u64>, Query(q): Query<PackQuery>) -> Result<Response, ApiError> {
    let bytes = with_show(&ctx, session, move |s| Ok(s.transition_pack(q.scale, q.frames)?.unwrap_or_default())).await?;
    Ok(png_or_raw_response(bytes, "application/octet-stream"))
}

async fn step_pack(State(ctx): State<Arc<AppContext>>, Path(session): Path<u64>, Query(q): Query<PackQuery>) -> Result<Response, ApiError> {
    let bytes = with_show(&ctx, session, move |s| Ok(s.step_pack(q.scale, q.frames)?.unwrap_or_default())).await?;
    Ok(png_or_raw_response(bytes, "application/octet-stream"))
}
