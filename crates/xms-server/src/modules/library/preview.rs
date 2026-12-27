//! Document preview endpoints (thumbnails, rendered pages, page layers, Excel grid).
//! Addressed by document id only; internal storage paths stay on the server.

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
use crate::error::ApiResult;

pub fn router() -> Router<Arc<AppContext>> {
    let r = Router::new()
        .route("/documents/{id}/thumbnail", get(get_thumbnail))
        .route("/documents/{id}/render", get(render_preview))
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

/// `GET /api/documents/{id}/thumbnail`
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

/// `GET /api/documents/{id}/render?page=0&scale=1.5`
async fn render_preview(State(ctx): State<Arc<AppContext>>, Path(id): Path<i64>, Query(q): Query<RenderQuery>) -> ApiResult<Response> {
    let png = with_library(&ctx, move |l| l.render_preview(id, q.page, q.scale)).await?;
    Ok(png_response(png))
}

#[derive(Deserialize)]
pub struct PageQuery {
    #[serde(default)]
    pub page: usize,
}

/// `GET /api/documents/{id}/page-layer?page=0`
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
