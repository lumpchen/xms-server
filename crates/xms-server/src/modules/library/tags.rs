//! Hierarchical tags (`/` creates hierarchy; names are case-insensitive).

use std::sync::Arc;

use axum::extract::{Path, Query, State};
use axum::http::StatusCode;
use axum::routing::{delete, get, post};
use axum::{Json, Router};
use serde::Deserialize;
use xms_core::Tag;

use crate::context::{with_library, AppContext};
use crate::error::ApiResult;

pub fn router() -> Router<Arc<AppContext>> {
    Router::new()
        .route("/tags", get(list_tags))
        .route("/tags/{id}", delete(delete_tag))
        .route("/documents/{id}/tags", post(tag_document).delete(untag_document))
}

async fn list_tags(State(ctx): State<Arc<AppContext>>) -> ApiResult<Json<Vec<Tag>>> {
    with_library(&ctx, |l| l.list_tags()).await.map(Json)
}

#[derive(Deserialize)]
pub struct TagBody {
    pub name: String,
}

async fn tag_document(State(ctx): State<Arc<AppContext>>, Path(id): Path<i64>, Json(body): Json<TagBody>) -> ApiResult<StatusCode> {
    with_library(&ctx, move |l| l.tag_document(id, &body.name)).await?;
    Ok(StatusCode::NO_CONTENT)
}

#[derive(Deserialize)]
pub struct UntagQuery {
    pub name: String,
}

async fn untag_document(State(ctx): State<Arc<AppContext>>, Path(id): Path<i64>, Query(q): Query<UntagQuery>) -> ApiResult<StatusCode> {
    with_library(&ctx, move |l| l.untag_document(id, &q.name)).await?;
    Ok(StatusCode::NO_CONTENT)
}

async fn delete_tag(State(ctx): State<Arc<AppContext>>, Path(id): Path<i64>) -> ApiResult<StatusCode> {
    with_library(&ctx, move |l| l.delete_tag(id)).await?;
    Ok(StatusCode::NO_CONTENT)
}
