//! Composition root: assemble module routers and static frontend hosting.

use std::path::Path;
use std::sync::Arc;

use axum::http::StatusCode;
use axum::routing::get;
use axum::Router;
use tower_http::cors::CorsLayer;
use tower_http::services::{ServeDir, ServeFile};
use tower_http::trace::TraceLayer;

use crate::context::AppContext;
use crate::events::events;
use crate::modules::{ai, content, editing, fonts, health, jobs_api, library, settings};

/// All `/api/*` routes.
fn api_router(ctx: Arc<AppContext>) -> Router {
    let max_upload = ctx.config.max_upload_bytes;
    Router::new()
        .route("/health", get(health::health))
        .route("/events", get(events))
        .merge(content::routes::router(max_upload))
        .merge(library::router())
        .merge(settings::router())
        .merge(fonts::router(max_upload))
        .merge(jobs_api::router())
        .merge(ai::router())
        .merge(editing::router(max_upload))
        .fallback(|| async { (StatusCode::NOT_FOUND, "unknown API endpoint") })
        .with_state(ctx)
}

/// Build the full application router: `/api` endpoints plus the SPA served from `web_dir`.
pub fn build_router(ctx: Arc<AppContext>, web_dir: &Path) -> Router {
    let index = web_dir.join("index.html");
    let static_files = ServeDir::new(web_dir).not_found_service(ServeFile::new(index));

    Router::new()
        .nest("/api", api_router(ctx))
        .fallback_service(static_files)
        .layer(CorsLayer::permissive())
        .layer(TraceLayer::new_for_http())
}
