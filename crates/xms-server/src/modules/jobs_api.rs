use std::sync::Arc;

use axum::extract::State;
use axum::routing::{get, post};
use axum::{Json, Router};

use crate::context::AppContext;

pub fn router() -> Router<Arc<AppContext>> {
    Router::new()
        .route("/scan", post(start_scan))
        .route("/scan/status", get(scan_status))
}

async fn start_scan(State(ctx): State<Arc<AppContext>>) -> Json<bool> {
    ctx.scanner.trigger_scan();
    Json(true)
}

async fn scan_status(State(ctx): State<Arc<AppContext>>) -> Json<bool> {
    Json(ctx.scanner.is_scanning())
}
