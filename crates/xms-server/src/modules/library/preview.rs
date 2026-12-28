use std::sync::Arc;

use axum::body::Body;
use axum::extract::{Path, Query, State};
use axum::http::{header, StatusCode};
use axum::response::{IntoResponse, Response};
use axum::routing::get;
use axum::{Json, Router};
use serde::Deserialize;
use xms_core::preview::layer::PageLayer;

use crate::context::{with_library, AppContext};
use crate::error::{run_blocking, ApiError, ApiResult};

pub fn router() -> Router<Arc<AppContext>> {
    let r = Router::new()
        .route("/documents/{id}/thumbnail", get(get_thumbnail))
        .route("/documents/{id}/render", get(render_preview))
        .route("/documents/{id}/versions/{version}/render", get(render_version_preview))
        .route("/documents/{id}/versions/{version}/pages", get(version_page_count))
        .route("/documents/{id}/page-layer", get(page_layer));

    #[cfg(feature = "excel-preview")]
    let r = r
        .route("/documents/{id}/grid/meta", get(grid_meta))
        .route("/documents/{id}/grid/cells", get(grid_cells))
        .route("/documents/{id}/grid/find", get(grid_find));
    r
}

fn png_response(bytes: Vec<u8>) -> Response {
    Response::builder()
        .status(StatusCode::OK)
        .header(header::CONTENT_TYPE, "image/png")
        .body(Body::from(bytes))
        .unwrap_or_else(|_| StatusCode::INTERNAL_SERVER_ERROR.into_response())
}

async fn get_thumbnail(State(ctx): State<Arc<AppContext>>, Path(id): Path<i64>) -> ApiResult<Response> {
    let png = with_library(&ctx, move |l| l.get_thumbnail(id)).await?;
    Ok(png_response(png.unwrap_or_default()))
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

async fn render_preview(State(ctx): State<Arc<AppContext>>, Path(id): Path<i64>, Query(q): Query<RenderQuery>) -> ApiResult<Response> {
    let png = with_library(&ctx, move |l| l.render_preview(id, q.page, q.scale)).await?;
    Ok(png_response(png))
}


fn render_version_bytes(ext: &str, bytes: &[u8], page: usize, scale: f64) -> anyhow::Result<Vec<u8>> {
    match ext {
        #[cfg(feature = "pptx-preview")]
        "pptx" => xms_core::preview::pptx::render_slide_png(bytes, page, scale),
        #[cfg(feature = "pdf-preview")]
        "pdf" => xms_core::preview::pdf::render_page_png(bytes, page, scale),
        #[cfg(feature = "excel-preview")]
        "xlsx" | "xlsm" | "xls" => xms_core::preview::xlsx::render_page_png(bytes, ext, page, scale),
        #[cfg(feature = "word-preview")]
        "docx" => xms_core::preview::docx::render_page_png(bytes, page, scale),
        #[cfg(feature = "image-preview")]
        "png" | "jpg" | "jpeg" | "bmp" | "webp" | "tif" | "tiff" => {
            if page > 0 {
                return Err(anyhow::anyhow!("image has a single page"));
            }
            let edge = (1000.0 * scale).clamp(200.0, 2400.0) as u32;
            xms_core::preview::img::render_png(bytes, edge)
        }
        other => {
            let _ = (bytes, page, scale);
            Err(anyhow::anyhow!("no in-process preview for .{other}"))
        }
    }
}

fn version_byte_count(ext: &str, bytes: &[u8]) -> anyhow::Result<Option<usize>> {
    match ext {
        #[cfg(feature = "pptx-preview")]
        "pptx" => Ok(Some(xms_core::preview::pptx::slide_count(bytes)?)),
        #[cfg(feature = "pdf-preview")]
        "pdf" => Ok(Some(xms_core::preview::pdf::page_count(bytes)?)),
        #[cfg(feature = "excel-preview")]
        "xlsx" | "xlsm" | "xls" => Ok(Some(xms_core::preview::xlsx::page_count(bytes, ext)?)),
        #[cfg(feature = "word-preview")]
        "docx" => Ok(Some(xms_core::preview::docx::page_count(bytes)?)),
        #[cfg(feature = "image-preview")]
        "png" | "jpg" | "jpeg" | "bmp" | "webp" | "tif" | "tiff" => Ok(Some(1)),
        other => {
            let _ = (bytes, other);
            Ok(None)
        }
    }
}

fn ext_of(name: &str) -> String {
    name.rsplit('.').next().unwrap_or("").to_ascii_lowercase()
}

async fn render_version_preview(
    State(ctx): State<Arc<AppContext>>,
    Path((id, version)): Path<(i64, i64)>,
    Query(q): Query<RenderQuery>,
) -> ApiResult<Response> {
    let content = ctx.content.clone();
    let (name, bytes) = run_blocking(move || content.version_download(id, version))
        .await?
        .ok_or_else(|| ApiError::not_found("version not found"))?;
    let ext = ext_of(&name);
    let png = tokio::task::spawn_blocking(move || render_version_bytes(&ext, &bytes, q.page, q.scale))
        .await
        .map_err(|e| ApiError::internal(e.to_string()))?
        .map_err(|e| ApiError::bad_request(format!("{e:#}")))?;
    Ok(png_response(png))
}

async fn version_page_count(State(ctx): State<Arc<AppContext>>, Path((id, version)): Path<(i64, i64)>) -> ApiResult<Json<Option<usize>>> {
    let content = ctx.content.clone();
    let (name, bytes) = run_blocking(move || content.version_download(id, version))
        .await?
        .ok_or_else(|| ApiError::not_found("version not found"))?;
    let ext = ext_of(&name);
    let count = tokio::task::spawn_blocking(move || version_byte_count(&ext, &bytes))
        .await
        .map_err(|e| ApiError::internal(e.to_string()))?
        .map_err(|e| ApiError::bad_request(format!("{e:#}")))?;
    Ok(Json(count))
}

#[derive(Deserialize)]
pub struct PageQuery {
    #[serde(default)]
    pub page: usize,
}

async fn page_layer(State(ctx): State<Arc<AppContext>>, Path(id): Path<i64>, Query(q): Query<PageQuery>) -> ApiResult<Json<PageLayer>> {
    with_library(&ctx, move |l| l.page_layer(id, q.page)).await.map(Json)
}

#[cfg(feature = "excel-preview")]
async fn grid_meta(State(ctx): State<Arc<AppContext>>, Path(id): Path<i64>) -> ApiResult<Json<serde_json::Value>> {
    use crate::error::ApiError;
    let meta = with_library(&ctx, move |l| l.grid_meta(id)).await?;
    Ok(Json(serde_json::to_value(meta).map_err(|e| ApiError::internal(e.to_string()))?))
}

#[cfg(feature = "excel-preview")]
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CellsQuery {
    pub sheet: usize,
    pub r0: u32,
    pub r1: u32,
    pub c0: u32,
    pub c1: u32,
}

#[cfg(feature = "excel-preview")]
async fn grid_cells(State(ctx): State<Arc<AppContext>>, Path(id): Path<i64>, Query(q): Query<CellsQuery>) -> ApiResult<Json<serde_json::Value>> {
    use crate::error::ApiError;
    let cells = with_library(&ctx, move |l| l.grid_cells(id, q.sheet, q.r0, q.r1, q.c0, q.c1)).await?;
    Ok(Json(serde_json::to_value(cells).map_err(|e| ApiError::internal(e.to_string()))?))
}

#[cfg(feature = "excel-preview")]
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FindQuery {
    pub query: String,
    #[serde(default)]
    pub case_sensitive: bool,
}

#[cfg(feature = "excel-preview")]
async fn grid_find(State(ctx): State<Arc<AppContext>>, Path(id): Path<i64>, Query(q): Query<FindQuery>) -> ApiResult<Json<serde_json::Value>> {
    use crate::error::ApiError;
    let m = with_library(&ctx, move |l| l.grid_find(id, &q.query, q.case_sensitive)).await?;
    Ok(Json(serde_json::to_value(m).map_err(|e| ApiError::internal(e.to_string()))?))
}
