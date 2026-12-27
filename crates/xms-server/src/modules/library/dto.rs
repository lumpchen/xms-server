//! Public DTOs for the library/search module. They deliberately omit internal server paths,
//! source ids and content hashes; documents are addressed only by opaque ids.

use std::collections::HashMap;

use serde::{Deserialize, Serialize};
use xms_core::{Document, SearchHit};

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DocumentDto {
    pub id: i64,
    pub collection_id: Option<i64>,
    pub name: String,
    pub ext: String,
    pub size: i64,
    pub mtime: i64,
    pub title: Option<String>,
    pub author: Option<String>,
    pub created: Option<String>,
    pub modified: Option<String>,
    pub pages: Option<i64>,
    pub status: String,
    pub error: Option<String>,
    pub indexed_at: i64,
    pub tags: Vec<String>,
}

impl DocumentDto {
    pub fn from_doc(doc: Document, source_map: &HashMap<i64, i64>) -> Self {
        Self {
            id: doc.id,
            collection_id: source_map.get(&doc.source_id).copied(),
            name: doc.name,
            ext: doc.ext,
            size: doc.size,
            mtime: doc.mtime,
            title: doc.title,
            author: doc.author,
            created: doc.created,
            modified: doc.modified,
            pages: doc.pages,
            status: doc.status,
            error: doc.error,
            indexed_at: doc.indexed_at,
            tags: doc.tags,
        }
    }
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SearchHitDto {
    pub doc: DocumentDto,
    pub snippet: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub page: Option<usize>,
}

impl SearchHitDto {
    pub fn from_hit(hit: SearchHit, source_map: &HashMap<i64, i64>) -> Self {
        Self { doc: DocumentDto::from_doc(hit.doc, source_map), snippet: hit.snippet, page: hit.page }
    }
}

#[derive(Debug, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SearchRequest {
    #[serde(default)]
    pub text: String,
    #[serde(default)]
    pub tags: Vec<String>,
    #[serde(default)]
    pub ext: Option<String>,
    /// Optional collection id filter (server resolves it to the internal source).
    #[serde(default)]
    pub collection_id: Option<i64>,
    #[serde(default)]
    pub scope: Option<String>,
    #[serde(default)]
    pub limit: usize,
    #[serde(default)]
    pub offset: usize,
    #[serde(default)]
    pub sort: Option<String>,
    #[serde(default)]
    pub desc: bool,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct StatsDto {
    pub documents: i64,
    pub bytes: i64,
    pub collections: i64,
}
