use std::sync::Arc;

use axum::extract::State;
use axum::Json;
use serde::Serialize;

use crate::context::AppContext;

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Health {
    status: &'static str,
    name: &'static str,
    version: &'static str,
}

/// `GET /api/health` — liveness/readiness probe. Does not expose storage paths.
pub async fn health(State(_ctx): State<Arc<AppContext>>) -> Json<Health> {
    Json(Health { status: "ok", name: "xms-server", version: env!("CARGO_PKG_VERSION") })
}
