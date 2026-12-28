//! Document version metadata repository (CMS database, table `document_versions`).

use std::path::PathBuf;
use std::time::{SystemTime, UNIX_EPOCH};

use anyhow::{Context, Result};
use rusqlite::{params, Connection};

#[derive(Debug, Clone)]
pub struct DocumentVersion {
    pub id: i64,
    pub document_id: i64,
    pub collection_id: i64,
    pub version: i64,
    pub name: String,
    /// Path relative to the managed content root (collections/... or versions/...).
    pub file_path: String,
    pub size: i64,
    pub created_at: i64,
    pub current: bool,
}

pub trait VersionRepository: Send + Sync {
    fn init(&self) -> Result<()>;
    fn list_for_document(&self, document_id: i64) -> Result<Vec<DocumentVersion>>;
    fn list_for_collection(&self, collection_id: i64) -> Result<Vec<DocumentVersion>>;
    fn latest_for_document(&self, document_id: i64) -> Result<Option<DocumentVersion>>;
    fn insert_version(
        &self,
        document_id: i64,
        collection_id: i64,
        version: i64,
        name: &str,
        file_path: &str,
        size: i64,
        created_at: i64,
        current: bool,
    ) -> Result<DocumentVersion>;
    fn set_file_path(&self, id: i64, file_path: &str, current: bool) -> Result<()>;
    fn update_meta(&self, id: i64, size: i64, created_at: i64) -> Result<()>;
    fn delete_for_document(&self, document_id: i64) -> Result<()>;
    fn delete_for_collection(&self, collection_id: i64) -> Result<()>;
}

pub struct SqliteVersionRepository {
    db_path: PathBuf,
}

impl SqliteVersionRepository {
    pub fn new(db_path: PathBuf) -> Self {
        Self { db_path }
    }

    fn conn(&self) -> Result<Connection> {
        let conn = Connection::open(&self.db_path).with_context(|| format!("open CMS database {}", self.db_path.display()))?;
        conn.execute_batch("PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON;")?;
        Ok(conn)
    }
}

fn now() -> i64 {
    SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_secs() as i64).unwrap_or(0)
}

const COLS: &str = "id, document_id, collection_id, version, name, file_path, size, created_at, current";

fn row_to_version(r: &rusqlite::Row) -> rusqlite::Result<DocumentVersion> {
    Ok(DocumentVersion {
        id: r.get(0)?,
        document_id: r.get(1)?,
        collection_id: r.get(2)?,
        version: r.get(3)?,
        name: r.get(4)?,
        file_path: r.get(5)?,
        size: r.get(6)?,
        created_at: r.get(7)?,
        current: r.get::<_, i64>(8)? != 0,
    })
}

impl VersionRepository for SqliteVersionRepository {
    fn init(&self) -> Result<()> {
        if let Some(parent) = self.db_path.parent() {
            std::fs::create_dir_all(parent)?;
        }
        let conn = self.conn()?;
        conn.execute_batch(
            "CREATE TABLE IF NOT EXISTS document_versions (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                document_id INTEGER NOT NULL,
                collection_id INTEGER NOT NULL,
                version INTEGER NOT NULL,
                name TEXT NOT NULL,
                file_path TEXT NOT NULL,
                size INTEGER NOT NULL,
                created_at INTEGER NOT NULL,
                current INTEGER NOT NULL DEFAULT 0,
                UNIQUE(document_id, version)
            );
            CREATE INDEX IF NOT EXISTS idx_document_versions_doc ON document_versions(document_id);
            CREATE INDEX IF NOT EXISTS idx_document_versions_col ON document_versions(collection_id);",
        )?;
        Ok(())
    }

    fn list_for_document(&self, document_id: i64) -> Result<Vec<DocumentVersion>> {
        let conn = self.conn()?;
        let mut stmt = conn.prepare(&format!("SELECT {COLS} FROM document_versions WHERE document_id = ?1 ORDER BY version DESC"))?;
        let rows = stmt.query_map([document_id], row_to_version)?;
        Ok(rows.collect::<rusqlite::Result<Vec<_>>>()?)
    }

    fn list_for_collection(&self, collection_id: i64) -> Result<Vec<DocumentVersion>> {
        let conn = self.conn()?;
        let mut stmt = conn.prepare(&format!("SELECT {COLS} FROM document_versions WHERE collection_id = ?1"))?;
        let rows = stmt.query_map([collection_id], row_to_version)?;
        Ok(rows.collect::<rusqlite::Result<Vec<_>>>()?)
    }

    fn latest_for_document(&self, document_id: i64) -> Result<Option<DocumentVersion>> {
        let conn = self.conn()?;
        let mut stmt = conn.prepare(&format!(
            "SELECT {COLS} FROM document_versions WHERE document_id = ?1 ORDER BY version DESC LIMIT 1"
        ))?;
        let mut rows = stmt.query_map([document_id], row_to_version)?;
        match rows.next() {
            Some(r) => Ok(Some(r?)),
            None => Ok(None),
        }
    }

    fn insert_version(
        &self,
        document_id: i64,
        collection_id: i64,
        version: i64,
        name: &str,
        file_path: &str,
        size: i64,
        created_at: i64,
        current: bool,
    ) -> Result<DocumentVersion> {
        let conn = self.conn()?;
        let ts = if created_at > 0 { created_at } else { now() };
        conn.execute(
            "INSERT INTO document_versions(document_id, collection_id, version, name, file_path, size, created_at, current)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)",
            params![document_id, collection_id, version, name, file_path, size, ts, if current { 1 } else { 0 }],
        )?;
        let id = conn.last_insert_rowid();
        Ok(DocumentVersion {
            id,
            document_id,
            collection_id,
            version,
            name: name.to_string(),
            file_path: file_path.to_string(),
            size,
            created_at: ts,
            current,
        })
    }

    fn set_file_path(&self, id: i64, file_path: &str, current: bool) -> Result<()> {
        let conn = self.conn()?;
        conn.execute(
            "UPDATE document_versions SET file_path = ?2, current = ?3 WHERE id = ?1",
            params![id, file_path, if current { 1 } else { 0 }],
        )?;
        Ok(())
    }

    fn update_meta(&self, id: i64, size: i64, created_at: i64) -> Result<()> {
        let conn = self.conn()?;
        conn.execute(
            "UPDATE document_versions SET size = ?2, created_at = ?3 WHERE id = ?1",
            params![id, size, created_at],
        )?;
        Ok(())
    }

    fn delete_for_document(&self, document_id: i64) -> Result<()> {
        let conn = self.conn()?;
        conn.execute("DELETE FROM document_versions WHERE document_id = ?1", [document_id])?;
        Ok(())
    }

    fn delete_for_collection(&self, collection_id: i64) -> Result<()> {
        let conn = self.conn()?;
        conn.execute("DELETE FROM document_versions WHERE collection_id = ?1", [collection_id])?;
        Ok(())
    }
}
