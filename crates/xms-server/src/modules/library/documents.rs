//! Document search, metadata, content, download/export and search history endpoints.

use std::path::PathBuf;
use std::sync::Arc;

use axum::body::Body;
use axum::extract::{Path, Query, State};
use axum::http::{header, StatusCode};
use axum::response::Response;
use axum::routing::{get, post};
use axum::{Json, Router};
use serde::Deserialize;
use xms_core::SearchQuery;

use crate::context::{with_library, AppContext};
use crate::error::{run_blocking, ApiError, ApiResult};

use super::dto::{DocumentDto, SearchHitDto, SearchRequest, StatsDto};

pub fn router() -> Router<Arc<AppContext>> {
    let r = Router::new()
        .route("/search", post(search))
        .route("/search/history", get(search_history).post(search_history_add).delete(search_history_delete))
        .route("/stats", get(stats))
        .route("/documents/count", get(count_documents))
        .route("/documents/status-counts", get(status_counts))
        .route("/documents/format-counts", get(format_counts))
        .route("/documents/{id}", get(get_document))
        .route("/documents/{id}/content", get(get_content))
        .route("/documents/{id}/content/pages", get(get_content_pages))
        .route("/documents/{id}/touch", post(touch_document))
        .route("/documents/{id}/file", get(download_document))
        .route("/documents/{id}/export-pdf", post(export_pdf));

    #[cfg(feature = "pdf-edit")]
    let r = r.route("/documents/{id}/unlock", post(unlock_pdf));
    r
}

async fn collection_map(ctx: &Arc<AppContext>) -> ApiResult<std::collections::HashMap<i64, i64>> {
    let content = ctx.content.clone();
    run_blocking(move || content.source_to_collection_map()).await
}

/// Resolve an optional client-facing collection id into the internal xms-core source id.
async fn resolve_collection_source(ctx: &Arc<AppContext>, collection_id: Option<i64>) -> ApiResult<Option<i64>> {
    match collection_id {
        None => Ok(None),
        Some(cid) => {
            let content = ctx.content.clone();
            match run_blocking(move || content.source_for_collection(cid)).await? {
                Some(sid) => Ok(Some(sid)),
                None => Err(ApiError::not_found("collection not found")),
            }
        }
    }
}

/// `POST /api/search` — body mirrors the public search request (no server paths).
async fn search(State(ctx): State<Arc<AppContext>>, Json(req): Json<SearchRequest>) -> ApiResult<Json<Vec<SearchHitDto>>> {
    let source_filter = resolve_collection_source(&ctx, req.collection_id).await?;
    let query = SearchQuery {
        text: req.text,
        tags: req.tags,
        ext: req.ext,
        scope: req.scope,
        limit: req.limit,
        offset: req.offset,
        sort: req.sort,
        desc: req.desc,
    };
    let hits = with_library(&ctx, move |lib| lib.search_in_source(&query, source_filter)).await?;
    let map = collection_map(&ctx).await?;
    Ok(Json(hits.into_iter().map(|h| SearchHitDto::from_hit(h, &map)).collect()))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CountQuery {
    #[serde(default)]
    pub collection_id: Option<i64>,
}

/// `GET /api/documents/count?collectionId=`
async fn count_documents(State(ctx): State<Arc<AppContext>>, Query(q): Query<CountQuery>) -> ApiResult<Json<i64>> {
    let source_filter = resolve_collection_source(&ctx, q.collection_id).await?;
    let n = with_library(&ctx, move |lib| match source_filter {
        Some(sid) => lib.count_documents_in_source(sid),
        None => lib.count_documents(),
    })
    .await?;
    Ok(Json(n))
}

/// `GET /api/stats` — overall library statistics for dashboards (no storage paths).
async fn stats(State(ctx): State<Arc<AppContext>>) -> ApiResult<Json<StatsDto>> {
    let src = with_library(&ctx, |l| l.source_stats()).await?;
    let documents = src.iter().map(|s| s.files).sum();
    let bytes = src.iter().map(|s| s.bytes).sum();
    let content = ctx.content.clone();
    let collections = run_blocking(move || content.list_collections()).await?.len() as i64;
    Ok(Json(StatsDto { documents, bytes, collections }))
}

/// `GET /api/documents/status-counts`
async fn status_counts(State(ctx): State<Arc<AppContext>>) -> ApiResult<Json<Vec<(String, i64)>>> {
    with_library(&ctx, |l| l.status_counts()).await.map(Json)
}

/// `GET /api/documents/format-counts`
async fn format_counts(State(ctx): State<Arc<AppContext>>) -> ApiResult<Json<Vec<(String, i64)>>> {
    with_library(&ctx, |l| l.format_counts()).await.map(Json)
}

/// `GET /api/documents/{id}`
async fn get_document(State(ctx): State<Arc<AppContext>>, Path(id): Path<i64>) -> ApiResult<Json<Option<DocumentDto>>> {
    let doc = with_library(&ctx, move |l| l.get_document(id)).await?;
    let map = collection_map(&ctx).await?;
    Ok(Json(doc.map(|d| DocumentDto::from_doc(d, &map))))
}

/// `GET /api/documents/{id}/content` — extracted text, capped so a huge file doesn't flood the UI.
async fn get_content(State(ctx): State<Arc<AppContext>>, Path(id): Path<i64>) -> ApiResult<Json<String>> {
    let t = with_library(&ctx, move |l| {
        let mut t = l.get_content(id)?.unwrap_or_default();
        if t.len() > 20_000 {
            let mut cut = 20_000;
            while !t.is_char_boundary(cut) {
                cut -= 1;
            }
            t.truncate(cut);
        }
        Ok(t)
    })
    .await?;
    Ok(Json(t))
}

/// `GET /api/documents/{id}/content/pages`
async fn get_content_pages(State(ctx): State<Arc<AppContext>>, Path(id): Path<i64>) -> ApiResult<Json<Vec<String>>> {
    with_library(&ctx, move |l| l.get_content_pages(id)).await.map(Json)
}

/// `POST /api/documents/{id}/touch`
async fn touch_document(State(ctx): State<Arc<AppContext>>, Path(id): Path<i64>) -> ApiResult<StatusCode> {
    with_library(&ctx, move |l| l.touch_document(id)).await?;
    Ok(StatusCode::NO_CONTENT)
}

/// `GET /api/documents/{id}/file` — download the original file by document id.
async fn download_document(State(ctx): State<Arc<AppContext>>, Path(id): Path<i64>) -> ApiResult<Response> {
    let doc = with_library(&ctx, move |l| l.get_document(id))
        .await?
        .ok_or_else(|| ApiError::not_found("document not found"))?;
    let _ = with_library(&ctx, move |l| l.touch_document(id)).await;
    let bytes = std::fs::read(&doc.path)?;
    let disposition = format!("attachment; filename*=UTF-8''{}", urlencoding::encode(&doc.name));
    Response::builder()
        .status(StatusCode::OK)
        .header(header::CONTENT_TYPE, "application/octet-stream")
        .header(header::CONTENT_DISPOSITION, disposition)
        .body(Body::from(bytes))
        .map_err(|e| ApiError::internal(e.to_string()))
}

/// `POST /api/documents/{id}/export-pdf` — convert Word/PowerPoint/Excel to PDF on the server and
/// stream the result back; the client never supplies a server output path.
async fn export_pdf(State(ctx): State<Arc<AppContext>>, Path(id): Path<i64>) -> ApiResult<Response> {
    let doc = with_library(&ctx, move |l| l.get_document(id))
        .await?
        .ok_or_else(|| ApiError::not_found("document not found"))?;
    let tmp_dir = ctx.config.tmp_dir().join("exports");
    std::fs::create_dir_all(&tmp_dir)?;
    let stem = PathBuf::from(&doc.name).file_stem().map(|s| s.to_string_lossy().into_owned()).unwrap_or_else(|| "document".into());
    let out = tmp_dir.join(format!("{stem}-{}-{}.pdf", doc.id, std::process::id()));
    let out_for_task = out.clone();
    let exported = with_library(&ctx, move |l| l.export_pdf(id, &out_for_task)).await;
    if let Err(e) = exported {
        let _ = std::fs::remove_file(&out);
        return Err(e);
    }
    let bytes = tokio::fs::read(&out).await.map_err(|e| ApiError::internal(e.to_string()));
    let _ = tokio::fs::remove_file(&out).await;
    let bytes = bytes?;
    let filename = format!("{stem}.pdf");
    let disposition = format!("attachment; filename*=UTF-8''{}", urlencoding::encode(&filename));
    Response::builder()
        .status(StatusCode::OK)
        .header(header::CONTENT_TYPE, "application/pdf")
        .header(header::CONTENT_DISPOSITION, disposition)
        .body(Body::from(bytes))
        .map_err(|e| ApiError::internal(e.to_string()))
}

#[cfg(feature = "pdf-edit")]
#[derive(Deserialize)]
pub struct UnlockBody {
    pub password: String,
}

/// `POST /api/documents/{id}/unlock` { password } — unlock a password-protected PDF in server memory.
#[cfg(feature = "pdf-edit")]
async fn unlock_pdf(State(ctx): State<Arc<AppContext>>, Path(id): Path<i64>, Json(body): Json<UnlockBody>) -> ApiResult<StatusCode> {
    let path = with_library(&ctx, move |l| {
        l.get_document(id)?.map(|d| d.path).ok_or_else(|| anyhow::anyhow!("document not found"))
    })
    .await?;
    let p = path.clone();
    tokio::task::spawn_blocking(move || xms_core::unlock::unlock_pdf(std::path::Path::new(&p), &body.password))
        .await
        .map_err(|e| ApiError::internal(e.to_string()))?
        .map_err(|e| match e {
            xms_core::unlock::UnlockError::WrongPassword => ApiError::bad_request("wrong-password"),
            xms_core::unlock::UnlockError::OwnerPasswordNeeded => ApiError::bad_request("owner-password-needed"),
            xms_core::unlock::UnlockError::NotProtected => ApiError::bad_request("not-protected"),
            other => ApiError::internal(other.to_string()),
        })?;
    xms_core::preview::clear_parsed();
    with_library(&ctx, move |l| l.requeue_document(id)).await?;
    ctx.scanner.trigger_scan();
    Ok(StatusCode::NO_CONTENT)
}

// ---- search history ----

#[derive(Deserialize)]
pub struct SearchHistoryQuery {
    #[serde(default)]
    pub filter: String,
    #[serde(default = "default_limit")]
    pub limit: i64,
}

fn default_limit() -> i64 {
    8
}

/// `GET /api/search/history?filter=&limit=`
async fn search_history(State(ctx): State<Arc<AppContext>>, Query(q): Query<SearchHistoryQuery>) -> ApiResult<Json<Vec<String>>> {
    with_library(&ctx, move |l| l.list_searches(&q.filter, q.limit)).await.map(Json)
}

#[derive(Deserialize)]
pub struct AddHistoryBody {
    pub query: String,
}

/// `POST /api/search/history` { query }
async fn search_history_add(State(ctx): State<Arc<AppContext>>, Json(body): Json<AddHistoryBody>) -> ApiResult<StatusCode> {
    with_library(&ctx, move |l| l.add_search(&body.query)).await?;
    Ok(StatusCode::NO_CONTENT)
}

#[derive(Deserialize)]
pub struct DeleteHistoryQuery {
    #[serde(default)]
    pub query: Option<String>,
}

/// `DELETE /api/search/history?query=` removes one entry; without `query` clears all.
async fn search_history_delete(State(ctx): State<Arc<AppContext>>, Query(q): Query<DeleteHistoryQuery>) -> ApiResult<StatusCode> {
    match q.query.filter(|s| !s.is_empty()) {
        Some(query) => with_library(&ctx, move |l| l.delete_search(&query)).await?,
        None => with_library(&ctx, |l| l.clear_searches()).await?,
    }
    Ok(StatusCode::NO_CONTENT)
}
