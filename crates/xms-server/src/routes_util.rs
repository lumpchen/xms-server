use std::sync::Arc;

use axum::extract::State;
use axum::routing::any;
use axum::Router;

use crate::context::AppContext;
use crate::error::ApiError;

pub fn todo_router(feature: &'static str) -> Router<Arc<AppContext>> {
    let todo = move |State(_state): State<Arc<AppContext>>| {
        let feature = feature;
        async move { Err::<axum::Json<serde_json::Value>, ApiError>(ApiError::todo(feature)) }
    };
    Router::new().route("/", any(todo.clone())).route("/{*rest}", any(todo))
}
