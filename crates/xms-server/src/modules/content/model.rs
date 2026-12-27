use serde::{Deserialize, Serialize};

/// Collection metadata row (internal; `source_id` is the internal xms-core source id and is never exposed).
#[derive(Debug, Clone)]
pub struct Collection {
    pub id: i64,
    pub name: String,
    pub description: String,
    pub source_id: Option<i64>,
    pub created_at: i64,
    pub updated_at: i64,
}

/// Public representation of a collection. Contains no server paths.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CollectionView {
    pub id: i64,
    pub name: String,
    pub description: String,
    pub document_count: i64,
    pub created_at: i64,
    pub updated_at: i64,
}

#[derive(Debug, Deserialize)]
pub struct CreateCollectionBody {
    pub name: String,
    #[serde(default)]
    pub description: String,
}

#[derive(Debug, Deserialize)]
pub struct UpdateCollectionBody {
    pub name: Option<String>,
    pub description: Option<String>,
}

/// One file received by an upload request (bytes + client-provided filename).
#[derive(Debug)]
pub struct UploadInput {
    pub filename: String,
    pub bytes: Vec<u8>,
}

#[derive(Debug, Serialize)]
pub struct UploadedFile {
    pub name: String,
    pub size: u64,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct UploadResult {
    pub saved: Vec<UploadedFile>,
    pub collection_id: i64,
}

#[derive(Debug, Deserialize)]
pub struct DeleteDocumentsBody {
    pub ids: Vec<i64>,
}

#[derive(Debug, Serialize)]
pub struct DeleteResult {
    pub deleted: Vec<i64>,
    pub failed: Vec<String>,
}
