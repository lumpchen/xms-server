//! Server-side indexing settings (admin-facing). No filesystem path configuration is accepted
//! from clients in the BS edition; storage locations are owned by server configuration.

use std::sync::Arc;

use axum::extract::State;
use axum::routing::get;
use axum::{Json, Router};
use xms_core::IndexLimits;

use crate::context::{with_library, AppContext};
use crate::error::ApiResult;

pub fn router() -> Router<Arc<AppContext>> {
    Router::new()
        .route("/settings/index-limits", get(get_index_limits).put(set_index_limits))
        .route("/fonts", get(list_fonts))
}

/// `GET /api/fonts` — font family names available to the document renderers (no paths).
async fn list_fonts() -> Json<Vec<String>> {
    let fams = tokio::task::spawn_blocking(xms_core::fonts::available_families).await.unwrap_or_default();
    Json(fams)
}

async fn get_index_limits(State(ctx): State<Arc<AppContext>>) -> ApiResult<Json<IndexLimits>> {
    with_library(&ctx, |l| Ok(l.index_limits())).await.map(Json)
}

async fn set_index_limits(State(ctx): State<Arc<AppContext>>, Json(limits): Json<IndexLimits>) -> ApiResult<Json<IndexLimits>> {
    let (saved, changed) = with_library(&ctx, move |l| l.set_index_limits(limits)).await?;
    if changed {
        ctx.scanner.trigger_scan();
    }
    Ok(Json(saved))
}
