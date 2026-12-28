//! Server configuration: parsed once at startup from CLI flags and environment variables.
//! All storage locations live on the server side; clients never see or choose them.

use std::net::SocketAddr;
use std::path::PathBuf;

use anyhow::{anyhow, Context};

/// Default request size cap for uploads: 512 MB (override with `XMS_MAX_UPLOAD_MB`).
const DEFAULT_MAX_UPLOAD_MB: u64 = 512;

#[derive(Debug, Clone)]
pub struct Config {
    pub bind: SocketAddr,
    pub data_dir: PathBuf,
    /// xms-core library database (documents, full-text index, tags).
    pub library_db: PathBuf,
    /// CMS metadata database (collections), isolated from xms-core's schema.
    pub cms_db: PathBuf,
    /// Managed content storage root (`<data_dir>/content`).
    pub content_dir: PathBuf,
    /// Managed font directory (`<data_dir>/fonts`) loaded by the document renderers.
    pub fonts_dir: PathBuf,
    /// Built frontend directory served for non-API routes.
    pub web_dir: PathBuf,
    pub watch_fs: bool,
    pub max_upload_bytes: usize,
}

const HELP: &str = "\
xms-server — browser/server content management system over xms-core

USAGE:
    xms-server [OPTIONS]

OPTIONS:
    --bind <ADDR>       Listen address (default: 127.0.0.1:8787, env XMS_BIND)
    --data-dir <DIR>    Data directory (default: ./data, env XMS_DATA_DIR)
    --db <FILE>         xms-core library database (default: <data-dir>/library.db, env XMS_DB)
    --web-dir <DIR>     Built frontend directory (default: ./web/dist, env XMS_WEB_DIR)
    --no-watch          Do not watch managed collections for file changes
    -h, --help          Show this help

ENVIRONMENT:
    RUST_LOG            Tracing filter (default: info,tower_http=warn)
    XMS_MAX_UPLOAD_MB   Upload size limit in MB (default: 512, max: 4096)
    XMS_PADDLE_DIR      PaddleOCR model directory
    XMS_TESSERACT       Path to the Tesseract executable (OCR fallback)
    XMS_CJK_FONT        Path to a CJK font file
";

fn env_or(name: &str, default: impl Into<String>) -> String {
    std::env::var(name).unwrap_or_else(|_| default.into())
}

fn env_max_upload_bytes() -> usize {
    let mb = std::env::var("XMS_MAX_UPLOAD_MB")
        .ok()
        .and_then(|v| v.parse::<u64>().ok())
        .filter(|v| (1..=4096).contains(v))
        .unwrap_or(DEFAULT_MAX_UPLOAD_MB);
    usize::try_from(mb.saturating_mul(1024 * 1024)).unwrap_or(usize::MAX)
}

impl Config {
    /// Parse arguments. `Ok(None)` means `--help` was printed.
    pub fn from_args() -> anyhow::Result<Option<Self>> {
        let mut bind = env_or("XMS_BIND", "127.0.0.1:8787");
        let mut data_dir = PathBuf::from(env_or("XMS_DATA_DIR", "./data"));
        let mut db: Option<PathBuf> = std::env::var("XMS_DB").ok().map(PathBuf::from);
        let mut web_dir = PathBuf::from(env_or("XMS_WEB_DIR", "web/dist"));
        let mut watch_fs = true;

        let mut args = std::env::args().skip(1);
        while let Some(a) = args.next() {
            match a.as_str() {
                "-h" | "--help" => {
                    print!("{HELP}");
                    return Ok(None);
                }
                "--bind" => bind = args.next().ok_or_else(|| anyhow!("--bind needs a value"))?,
                "--data-dir" => data_dir = PathBuf::from(args.next().ok_or_else(|| anyhow!("--data-dir needs a value"))?),
                "--db" => db = Some(PathBuf::from(args.next().ok_or_else(|| anyhow!("--db needs a value"))?)),
                "--web-dir" => web_dir = PathBuf::from(args.next().ok_or_else(|| anyhow!("--web-dir needs a value"))?),
                "--no-watch" => watch_fs = false,
                other => return Err(anyhow!("unknown argument: {other} (try --help)")),
            }
        }

        let bind: SocketAddr = bind.parse().with_context(|| format!("invalid --bind address: {bind}"))?;
        let library_db = db.unwrap_or_else(|| data_dir.join("library.db"));
        let cms_db = data_dir.join("cms.db");
        let content_dir = data_dir.join("content");
        let fonts_dir = data_dir.join("fonts");
        Ok(Some(Self {
            bind,
            data_dir,
            library_db,
            cms_db,
            content_dir,
            fonts_dir,
            web_dir,
            watch_fs,
            max_upload_bytes: env_max_upload_bytes(),
        }))
    }

    /// Scratch directory for server-side derived files (exports, temporary renders).
    pub fn tmp_dir(&self) -> PathBuf {
        self.data_dir.join("tmp")
    }
}
