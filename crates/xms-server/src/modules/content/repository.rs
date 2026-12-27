//! Collection metadata repository (CMS database, separate from xms-core's `library.db`).

use std::path::PathBuf;
use std::time::{SystemTime, UNIX_EPOCH};

use anyhow::{anyhow, Context, Result};
use rusqlite::{params, Connection, OptionalExtension};

use super::model::Collection;

pub trait CollectionRepository: Send + Sync {
    fn init(&self) -> Result<()>;
    fn list(&self) -> Result<Vec<Collection>>;
    fn get(&self, id: i64) -> Result<Option<Collection>>;
    fn create(&self, name: &str, description: &str) -> Result<Collection>;
    fn update(&self, id: i64, name: Option<&str>, description: Option<&str>) -> Result<Option<Collection>>;
    fn delete(&self, id: i64) -> Result<bool>;
    fn set_source_id(&self, id: i64, source_id: i64) -> Result<()>;
}

pub struct SqliteCollectionRepository {
    db_path: PathBuf,
}

impl SqliteCollectionRepository {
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

fn row_to_collection(r: &rusqlite::Row) -> rusqlite::Result<Collection> {
    Ok(Collection {
        id: r.get(0)?,
        name: r.get(1)?,
        description: r.get(2)?,
        source_id: r.get(3)?,
        created_at: r.get(4)?,
        updated_at: r.get(5)?,
    })
}

const COLS: &str = "id, name, description, source_id, created_at, updated_at";

impl CollectionRepository for SqliteCollectionRepository {
    fn init(&self) -> Result<()> {
        if let Some(parent) = self.db_path.parent() {
            std::fs::create_dir_all(parent)?;
        }
        let conn = self.conn()?;
        conn.execute_batch(
            "CREATE TABLE IF NOT EXISTS collections (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                name TEXT NOT NULL UNIQUE COLLATE NOCASE,
                description TEXT NOT NULL DEFAULT '',
                source_id INTEGER,
                created_at INTEGER NOT NULL,
                updated_at INTEGER NOT NULL
            );",
        )?;
        Ok(())
    }

    fn list(&self) -> Result<Vec<Collection>> {
        let conn = self.conn()?;
        let mut stmt = conn.prepare(&format!("SELECT {COLS} FROM collections ORDER BY name COLLATE NOCASE, id"))?;
        let rows = stmt.query_map([], row_to_collection)?;
        Ok(rows.collect::<rusqlite::Result<Vec<_>>>()?)
    }

    fn get(&self, id: i64) -> Result<Option<Collection>> {
        let conn = self.conn()?;
        Ok(conn
            .query_row(&format!("SELECT {COLS} FROM collections WHERE id = ?1"), [id], row_to_collection)
            .optional()?)
    }

    fn create(&self, name: &str, description: &str) -> Result<Collection> {
        let name = name.trim();
        if name.is_empty() {
            return Err(anyhow!("collection name is required"));
        }
        let conn = self.conn()?;
        let exists: Option<i64> = conn
            .query_row("SELECT id FROM collections WHERE name = ?1 COLLATE NOCASE", [name], |r| r.get(0))
            .optional()?;
        if exists.is_some() {
            return Err(anyhow!("a collection with this name already exists"));
        }
        let ts = now();
        conn.execute(
            "INSERT INTO collections(name, description, created_at, updated_at) VALUES (?1, ?2, ?3, ?3)",
            params![name, description.trim(), ts],
        )?;
        let id = conn.last_insert_rowid();
        Ok(Collection {
            id,
            name: name.to_string(),
            description: description.trim().to_string(),
            source_id: None,
            created_at: ts,
            updated_at: ts,
        })
    }

    fn update(&self, id: i64, name: Option<&str>, description: Option<&str>) -> Result<Option<Collection>> {
        let conn = self.conn()?;
        let current = conn
            .query_row(&format!("SELECT {COLS} FROM collections WHERE id = ?1"), [id], row_to_collection)
            .optional()?;
        let Some(current) = current else { return Ok(None) };
        let new_name = match name {
            Some(n) => {
                let n = n.trim();
                if n.is_empty() {
                    return Err(anyhow!("collection name is required"));
                }
                if !n.eq_ignore_ascii_case(&current.name) {
                    let taken: Option<i64> = conn
                        .query_row("SELECT id FROM collections WHERE name = ?1 COLLATE NOCASE AND id <> ?2", params![n, id], |r| r.get(0))
                        .optional()?;
                    if taken.is_some() {
                        return Err(anyhow!("a collection with this name already exists"));
                    }
                }
                n.to_string()
            }
            None => current.name.clone(),
        };
        let new_desc = description.map(|d| d.trim().to_string()).unwrap_or(current.description.clone());
        conn.execute(
            "UPDATE collections SET name = ?2, description = ?3, updated_at = ?4 WHERE id = ?1",
            params![id, new_name, new_desc, now()],
        )?;
        Ok(conn
            .query_row(&format!("SELECT {COLS} FROM collections WHERE id = ?1"), [id], row_to_collection)
            .optional()?)
    }

    fn delete(&self, id: i64) -> Result<bool> {
        let conn = self.conn()?;
        Ok(conn.execute("DELETE FROM collections WHERE id = ?1", [id])? > 0)
    }

    fn set_source_id(&self, id: i64, source_id: i64) -> Result<()> {
        let conn = self.conn()?;
        conn.execute("UPDATE collections SET source_id = ?2, updated_at = ?3 WHERE id = ?1", params![id, source_id, now()])?;
        Ok(())
    }
}
