//! Library module: read/search/preview/tag views over documents indexed by xms-core.
//! Documents are always addressed by opaque id; responses never include server paths.

pub mod documents;
pub mod dto;
pub mod preview;
pub mod tags;

use std::sync::Arc;

use axum::Router;

use crate::context::AppContext;

pub fn router() -> Router<Arc<AppContext>> {
    Router::new()
        .merge(documents::router())
        .merge(preview::router())
        .merge(tags::router())
}
