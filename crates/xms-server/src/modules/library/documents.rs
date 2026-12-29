use std::path::PathBuf;
use std::sync::Arc;

use axum::body::Body;
use axum::extract::{Path, Query, State};
use axum::http::{header, StatusCode};
use axum::response::Response;
use axum::routing::{get, post};
use axum::{Json, Router};
use serde::Deserialize;
use xms_core::{Document, SearchHit, SearchQuery};

use crate::context::{with_library, AppContext};
use crate::error::{run_blocking, ApiError, ApiResult};
use crate::modules::ai::EmbeddingService;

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
        .route("/documents/{id}/versions/{version}/content", get(get_version_content))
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

#[derive(Clone, Copy, PartialEq, Eq)]
enum SearchMode {
    Auto,
    Keyword,
    Semantic,
    Hybrid,
}

fn parse_search_mode(raw: Option<&str>) -> ApiResult<SearchMode> {
    match raw.unwrap_or("keyword").trim().to_ascii_lowercase().as_str() {
        "" | "keyword" => Ok(SearchMode::Keyword),
        "auto" => Ok(SearchMode::Auto),
        "semantic" => Ok(SearchMode::Semantic),
        "hybrid" => Ok(SearchMode::Hybrid),
        _ => Err(ApiError::bad_request("invalid search mode (expected auto, keyword, semantic or hybrid)")),
    }
}

fn looks_like_semantic_query(text: &str) -> bool {
    let t = text.trim();
    if t.is_empty() {
        return false;
    }
    if t.contains('"') || t.contains('“') || t.contains('”') {
        return false;
    }
    if t.contains('?') || t.contains('？') {
        return true;
    }
    const ZH_CUES: &[&str] = &[
        "什么", "怎么", "如何", "为什么", "为何", "哪些", "哪个", "哪里", "是否", "能否", "可否", "请问", "介绍", "解释", "说明", "总结",
        "概括", "区别", "差异", "原因", "方法", "步骤", "含义", "意思", "关系", "影响", "多少", "作用", "分析", "比较", "对比", "优缺点", "建议",
        "吗", "呢",
    ];
    if ZH_CUES.iter().any(|c| t.contains(c)) {
        return true;
    }
    let lower = t.to_lowercase();
    let words: Vec<&str> = lower
        .split(|c: char| !c.is_alphanumeric() && c != '_' && c != '-')
        .filter(|w| !w.is_empty())
        .collect();
    const EN_CUES: &[&str] = &[
        "what", "how", "why", "when", "where", "which", "who", "whom", "whose", "does", "do", "did", "can", "could", "should", "would",
        "explain", "describe", "summary", "summarize", "compare", "difference", "differences", "tell", "please", "meaning", "overview",
    ];
    if words.iter().any(|w| EN_CUES.contains(w)) {
        return true;
    }
    const EXTS: &[&str] = &["pdf", "docx", "doc", "pptx", "ppt", "xlsx", "xls", "md", "txt", "csv", "png", "jpg", "jpeg", "json"];
    if words.iter().any(|w| EXTS.contains(w)) || t.contains('/') || t.contains('\\') {
        return false;
    }
    if words.len() >= 3 {
        return true;
    }
    let cjk = t
        .chars()
        .filter(|c| matches!(*c as u32, 0x3400..=0x4DBF | 0x4E00..=0x9FFF | 0xF900..=0xFAFF))
        .count();
    cjk >= 4
}

fn semantic_snippet(text: &str) -> String {
    let flat = text.split_whitespace().collect::<Vec<_>>().join(" ");
    if flat.chars().count() > 220 {
        let cut: String = flat.chars().take(220).collect();
        format!("…{cut}…")
    } else {
        flat
    }
}

fn matches_filters(doc: &Document, query: &SearchQuery, source_filter: Option<i64>) -> bool {
    if let Some(sid) = source_filter {
        if doc.source_id != sid {
            return false;
        }
    }
    if let Some(ext) = &query.ext {
        if doc.ext != ext.trim_start_matches('.').to_ascii_lowercase() {
            return false;
        }
    }
    for tag in &query.tags {
        if !doc.tags.iter().any(|t| t == tag) {
            return false;
        }
    }
    true
}

fn semantic_hits(lib: &xms_core::Library, model: &str, vec: &[f32], query: &SearchQuery, source_filter: Option<i64>) -> anyhow::Result<Vec<SearchHit>> {
    let passages = lib.nearest_chunks(model, vec, 300)?;
    let mut seen = std::collections::HashSet::new();
    let mut out = Vec::new();
    for (_, p) in passages {
        if !seen.insert(p.doc_id) {
            continue;
        }
        let Some(doc) = lib.get_document(p.doc_id)? else { continue };
        if !matches_filters(&doc, query, source_filter) {
            continue;
        }
        out.push(SearchHit { doc, snippet: Some(semantic_snippet(&p.text)), page: p.page });
    }
    Ok(out)
}

fn merge_hybrid(keyword: Vec<SearchHit>, semantic: Vec<SearchHit>, offset: usize, limit: usize) -> Vec<SearchHit> {
    struct Acc {
        score: f64,
        hit: SearchHit,
    }
    let mut list: Vec<Acc> = Vec::new();
    let mut add = |rank: usize, hit: SearchHit| {
        let weight = 1.0 / (60.0 + rank as f64);
        if let Some(acc) = list.iter_mut().find(|a| a.hit.doc.id == hit.doc.id) {
            acc.score += weight;
            let has_mark = acc.hit.snippet.as_deref().is_some_and(|s| s.contains("<mark>"));
            let new_mark = hit.snippet.as_deref().is_some_and(|s| s.contains("<mark>"));
            if !has_mark && new_mark {
                acc.hit.snippet = hit.snippet;
            }
            if acc.hit.page.is_none() {
                acc.hit.page = hit.page;
            }
        } else {
            list.push(Acc { score: weight, hit });
        }
    };
    for (rank, hit) in keyword.into_iter().enumerate() {
        add(rank, hit);
    }
    for (rank, hit) in semantic.into_iter().enumerate() {
        add(rank, hit);
    }
    list.sort_by(|a, b| b.score.total_cmp(&a.score));
    list.into_iter().skip(offset).take(limit).map(|a| a.hit).collect()
}

fn search_with_embeddings(db: &PathBuf, embed: &Arc<EmbeddingService>, mode: SearchMode, req: &SearchRequest, source_filter: Option<i64>) -> anyhow::Result<Vec<SearchHit>> {
    let lib = xms_core::Library::open(db)?;
    let limit = if req.limit == 0 { 50 } else { req.limit };
    let query = SearchQuery {
        text: req.text.clone(),
        tags: req.tags.clone(),
        ext: req.ext.clone(),
        scope: req.scope.clone(),
        limit,
        offset: req.offset,
        sort: req.sort.clone(),
        desc: req.desc,
    };
    if matches!(req.sort.as_deref(), Some(s) if s != "relevance" && !s.is_empty()) {
        return lib.search_in_source(&query, source_filter);
    }
    if mode == SearchMode::Keyword || mode == SearchMode::Auto {
        return lib.search_in_source(&query, source_filter);
    }
    let semantic = embed.query_for_search(&lib, &req.text)?;
    match (mode, semantic) {
        (SearchMode::Auto, _) | (SearchMode::Keyword, _) => lib.search_in_source(&query, source_filter),
        (SearchMode::Semantic, None) => Err(anyhow::anyhow!(
            "semantic search is not ready: enable an embedding model in Settings and wait until document vectors are generated"
        )),
        (SearchMode::Hybrid, None) => lib.search_in_source(&query, source_filter),
        (SearchMode::Semantic, Some((model, vec))) => {
            let hits = semantic_hits(&lib, &model, &vec, &query, source_filter)?;
            Ok(hits.into_iter().skip(query.offset).take(limit).collect())
        }
        (SearchMode::Hybrid, Some((model, vec))) => {
            let keyword_query = SearchQuery {
                limit: (limit + query.offset).max(100).min(500),
                offset: 0,
                ..query.clone()
            };
            let keyword_hits = lib.search_in_source(&keyword_query, source_filter)?;
            let sem_hits = semantic_hits(&lib, &model, &vec, &query, source_filter)?;
            Ok(merge_hybrid(keyword_hits, sem_hits, query.offset, limit))
        }
    }
}

async fn search(State(ctx): State<Arc<AppContext>>, Json(req): Json<SearchRequest>) -> ApiResult<Json<Vec<SearchHitDto>>> {
    let requested = parse_search_mode(req.mode.as_deref())?;
    let mode = if requested == SearchMode::Auto {
        if !req.text.trim().is_empty() && looks_like_semantic_query(&req.text) {
            SearchMode::Hybrid
        } else {
            SearchMode::Keyword
        }
    } else {
        requested
    };
    let source_filter = resolve_collection_source(&ctx, req.collection_id).await?;
    let map = collection_map(&ctx).await?;
    let hits = if mode == SearchMode::Keyword || req.text.trim().is_empty() {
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
        with_library(&ctx, move |lib| lib.search_in_source(&query, source_filter)).await?
    } else {
        let db = ctx.config.library_db.clone();
        let embed = ctx.embed.clone();
        let hits = tokio::task::spawn_blocking(move || search_with_embeddings(&db, &embed, mode, &req, source_filter))
            .await
            .map_err(|e| ApiError::internal(e.to_string()))?
            .map_err(|e| ApiError::bad_request(format!("{e:#}")))?;
        hits
    };
    Ok(Json(hits.into_iter().map(|h| SearchHitDto::from_hit(h, &map)).collect()))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CountQuery {
    #[serde(default)]
    pub collection_id: Option<i64>,
}

async fn count_documents(State(ctx): State<Arc<AppContext>>, Query(q): Query<CountQuery>) -> ApiResult<Json<i64>> {
    let source_filter = resolve_collection_source(&ctx, q.collection_id).await?;
    let n = with_library(&ctx, move |lib| match source_filter {
        Some(sid) => lib.count_documents_in_source(sid),
        None => lib.count_documents(),
    })
    .await?;
    Ok(Json(n))
}

async fn stats(State(ctx): State<Arc<AppContext>>) -> ApiResult<Json<StatsDto>> {
    let src = with_library(&ctx, |l| l.source_stats()).await?;
    let documents = src.iter().map(|s| s.files).sum();
    let bytes = src.iter().map(|s| s.bytes).sum();
    let content = ctx.content.clone();
    let collections = run_blocking(move || content.list_collections()).await?.len() as i64;
    Ok(Json(StatsDto { documents, bytes, collections }))
}

async fn status_counts(State(ctx): State<Arc<AppContext>>) -> ApiResult<Json<Vec<(String, i64)>>> {
    with_library(&ctx, |l| l.status_counts()).await.map(Json)
}

async fn format_counts(State(ctx): State<Arc<AppContext>>) -> ApiResult<Json<Vec<(String, i64)>>> {
    with_library(&ctx, |l| l.format_counts()).await.map(Json)
}

async fn get_document(State(ctx): State<Arc<AppContext>>, Path(id): Path<i64>) -> ApiResult<Json<Option<DocumentDto>>> {
    let doc = with_library(&ctx, move |l| l.get_document(id)).await?;
    let map = collection_map(&ctx).await?;
    Ok(Json(doc.map(|d| DocumentDto::from_doc(d, &map))))
}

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

async fn get_content_pages(State(ctx): State<Arc<AppContext>>, Path(id): Path<i64>) -> ApiResult<Json<Vec<String>>> {
    with_library(&ctx, move |l| l.get_content_pages(id)).await.map(Json)
}

async fn get_version_content(State(ctx): State<Arc<AppContext>>, Path((id, version)): Path<(i64, i64)>) -> ApiResult<Json<String>> {
    let content = ctx.content.clone();
    let (_, bytes) = run_blocking(move || content.version_download(id, version))
        .await?
        .ok_or_else(|| ApiError::not_found("version not found"))?;
    let mut t = String::from_utf8_lossy(&bytes).into_owned();
    if t.len() > 20_000 {
        let mut cut = 20_000;
        while !t.is_char_boundary(cut) {
            cut -= 1;
        }
        t.truncate(cut);
    }
    Ok(Json(t))
}

async fn touch_document(State(ctx): State<Arc<AppContext>>, Path(id): Path<i64>) -> ApiResult<StatusCode> {
    with_library(&ctx, move |l| l.touch_document(id)).await?;
    Ok(StatusCode::NO_CONTENT)
}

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

async fn search_history(State(ctx): State<Arc<AppContext>>, Query(q): Query<SearchHistoryQuery>) -> ApiResult<Json<Vec<String>>> {
    with_library(&ctx, move |l| l.list_searches(&q.filter, q.limit)).await.map(Json)
}

#[derive(Deserialize)]
pub struct AddHistoryBody {
    pub query: String,
}

async fn search_history_add(State(ctx): State<Arc<AppContext>>, Json(body): Json<AddHistoryBody>) -> ApiResult<StatusCode> {
    with_library(&ctx, move |l| l.add_search(&body.query)).await?;
    Ok(StatusCode::NO_CONTENT)
}

#[derive(Deserialize)]
pub struct DeleteHistoryQuery {
    #[serde(default)]
    pub query: Option<String>,
}

async fn search_history_delete(State(ctx): State<Arc<AppContext>>, Query(q): Query<DeleteHistoryQuery>) -> ApiResult<StatusCode> {
    match q.query.filter(|s| !s.is_empty()) {
        Some(query) => with_library(&ctx, move |l| l.delete_search(&query)).await?,
        None => with_library(&ctx, |l| l.clear_searches()).await?,
    }
    Ok(StatusCode::NO_CONTENT)
}
