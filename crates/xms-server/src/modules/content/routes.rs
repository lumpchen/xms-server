//! HTTP controllers for content management. Thin layer: parse HTTP input, call
//! `ContentService` on a blocking worker, map results/errors. No filesystem details here.

use std::sync::Arc;

use axum::body::Body;
use axum::extract::{DefaultBodyLimit, Multipart, Path, State};
use axum::http::{header, StatusCode};
use axum::response::Response;
use axum::routing::{delete, get, post};
use axum::{Json, Router};

use crate::context::AppContext;
use crate::error::{run_blocking, ApiError, ApiResult};

use super::model::{
    CheckConflictsBody, CollectionView, ConflictCheckResult, ConflictPolicy, CreateCollectionBody, DeleteDocumentsBody, DeleteResult,
    UpdateCollectionBody, UploadInput, UploadResult, VersionView,
};

pub fn router(max_upload_bytes: usize) -> Router<Arc<AppContext>> {
    Router::new()
        .route("/collections", get(list_collections).post(create_collection))
        .route("/collections/{id}", get(get_collection).patch(update_collection).delete(delete_collection))
        .route("/collections/{id}/upload", post(upload).layer(DefaultBodyLimit::max(max_upload_bytes)))
        .route("/collections/{id}/upload/check", post(check_upload_conflicts))
        .route("/documents/delete", post(delete_documents))
        .route("/documents/{id}", delete(delete_document))
        .route("/documents/{id}/versions", get(list_versions))
        .route("/documents/{id}/versions/{version}/download", get(download_version))
}

async fn list_collections(State(ctx): State<Arc<AppContext>>) -> ApiResult<Json<Vec<CollectionView>>> {
    let content = ctx.content.clone();
    run_blocking(move || content.list_collections()).await.map(Json)
}

async fn get_collection(State(ctx): State<Arc<AppContext>>, Path(id): Path<i64>) -> ApiResult<Json<CollectionView>> {
    let content = ctx.content.clone();
    let view = run_blocking(move || content.get_collection(id)).await?;
    view.map(Json).ok_or_else(|| ApiError::not_found("collection not found"))
}

async fn create_collection(State(ctx): State<Arc<AppContext>>, Json(body): Json<CreateCollectionBody>) -> ApiResult<(StatusCode, Json<CollectionView>)> {
    let content = ctx.content.clone();
    let view = run_blocking(move || content.create_collection(&body.name, &body.description)).await?;
    Ok((StatusCode::CREATED, Json(view)))
}

async fn update_collection(
    State(ctx): State<Arc<AppContext>>,
    Path(id): Path<i64>,
    Json(body): Json<UpdateCollectionBody>,
) -> ApiResult<Json<CollectionView>> {
    let content = ctx.content.clone();
    let view = run_blocking(move || content.update_collection(id, body.name.as_deref(), body.description.as_deref())).await?;
    view.map(Json).ok_or_else(|| ApiError::not_found("collection not found"))
}

async fn delete_collection(State(ctx): State<Arc<AppContext>>, Path(id): Path<i64>) -> ApiResult<StatusCode> {
    let content = ctx.content.clone();
    let removed = run_blocking(move || content.delete_collection(id)).await?;
    if removed {
        Ok(StatusCode::NO_CONTENT)
    } else {
        Err(ApiError::not_found("collection not found"))
    }
}

async fn upload(State(ctx): State<Arc<AppContext>>, Path(id): Path<i64>, mut multipart: Multipart) -> ApiResult<Json<UploadResult>> {
    // verify the collection exists before consuming the body
    let content = ctx.content.clone();
    let exists = run_blocking(move || content.get_collection(id)).await?.is_some();
    if !exists {
        return Err(ApiError::not_found("collection not found"));
    }

    let mut files: Vec<UploadInput> = Vec::new();
    let mut current_dir: Option<String> = None;
    let mut conflict_policy = ConflictPolicy::Rename;
    while let Some(field) = multipart
        .next_field()
        .await
        .map_err(|e| ApiError::bad_request(format!("invalid upload data: {e}")))?
    {
        match field.name() {
            Some("conflict") => {
                let text = field
                    .text()
                    .await
                    .map_err(|e| ApiError::bad_request(format!("failed to read conflict policy: {e}")))?;
                conflict_policy = ConflictPolicy::parse(&text)
                    .ok_or_else(|| ApiError::bad_request("invalid conflict policy (expected rename, overwrite or version)"))?;
            }
            Some("path") => {
                let text = field
                    .text()
                    .await
                    .map_err(|e| ApiError::bad_request(format!("failed to read relative path: {e}")))?;
                let trimmed = text.trim();
                current_dir = if trimmed.is_empty() { None } else { Some(trimmed.to_string()) };
            }
            Some("file") => {
                let filename = field.file_name().unwrap_or("").to_string();
                if filename.trim().is_empty() {
                    return Err(ApiError::bad_request("uploaded file is missing a file name"));
                }
                let bytes = field
                    .bytes()
                    .await
                    .map_err(|e| ApiError::bad_request(format!("failed to read uploaded file: {e}")))?;
                files.push(UploadInput { filename, bytes: bytes.to_vec(), relative_dir: current_dir.clone() });
            }
            _ => continue,
        }
    }
    if files.is_empty() {
        return Err(ApiError::bad_request("no files were uploaded (multipart field name must be `file`)"));
    }

    let content = ctx.content.clone();
    let result = run_blocking(move || content.upload_files(id, conflict_policy, files)).await?;
    Ok(Json(result))
}

/// `POST /api/collections/{id}/upload/check` — preflight check for existing same-name files.
async fn check_upload_conflicts(
    State(ctx): State<Arc<AppContext>>,
    Path(id): Path<i64>,
    Json(body): Json<CheckConflictsBody>,
) -> ApiResult<Json<ConflictCheckResult>> {
    let content = ctx.content.clone();
    let exists = run_blocking(move || content.get_collection(id)).await?.is_some();
    if !exists {
        return Err(ApiError::not_found("collection not found"));
    }
    let files = body.files;
    let content = ctx.content.clone();
    let conflicts = run_blocking(move || content.check_conflicts(id, files)).await?;
    Ok(Json(ConflictCheckResult { conflicts }))
}

async fn delete_documents(State(ctx): State<Arc<AppContext>>, Json(body): Json<DeleteDocumentsBody>) -> ApiResult<Json<DeleteResult>> {
    let content = ctx.content.clone();
    let result = run_blocking(move || Ok(content.delete_documents(body.ids))).await?;
    Ok(Json(result))
}

async fn delete_document(State(ctx): State<Arc<AppContext>>, Path(id): Path<i64>) -> ApiResult<StatusCode> {
    let content = ctx.content.clone();
    let result = run_blocking(move || Ok(content.delete_documents(vec![id]))).await?;
    if let Some(msg) = result.failed.into_iter().next() {
        return Err(ApiError::bad_request(msg));
    }
    Ok(StatusCode::NO_CONTENT)
}

/// `GET /api/documents/{id}/versions` — version history (newest first).
async fn list_versions(State(ctx): State<Arc<AppContext>>, Path(id): Path<i64>) -> ApiResult<Json<Vec<VersionView>>> {
    let content = ctx.content.clone();
    let versions = run_blocking(move || content.list_versions(id)).await?;
    versions.map(Json).ok_or_else(|| ApiError::not_found("document not found"))
}

/// `GET /api/documents/{id}/versions/{version}/download` — download a stored version.
async fn download_version(State(ctx): State<Arc<AppContext>>, Path((id, version)): Path<(i64, i64)>) -> ApiResult<Response> {
    let content = ctx.content.clone();
    let found = run_blocking(move || content.version_download(id, version)).await?;
    let Some((name, bytes)) = found else {
        return Err(ApiError::not_found("version not found"));
    };
    let disposition = format!("attachment; filename*=UTF-8''{}", urlencoding::encode(&name));
    Response::builder()
        .status(StatusCode::OK)
        .header(header::CONTENT_TYPE, "application/octet-stream")
        .header(header::CONTENT_DISPOSITION, disposition)
        .body(Body::from(bytes))
        .map_err(|e| ApiError::internal(e.to_string()))
}
