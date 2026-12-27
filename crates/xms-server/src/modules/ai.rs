//! AI / Q&A module placeholder. Model configuration and secrets are server-side only;
//! endpoints are declared but not implemented yet.

use std::sync::Arc;

use axum::Router;

use crate::context::AppContext;
use crate::routes_util::todo_router;

pub fn router() -> Router<Arc<AppContext>> {
    Router::new()
        .nest("/ask", todo_router("Q&A (ask)"))
        .nest("/llm", todo_router("LLM status/config"))
}
