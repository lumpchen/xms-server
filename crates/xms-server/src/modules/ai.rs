use std::collections::HashMap;
use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use axum::extract::{DefaultBodyLimit, Multipart, Query, State};
use axum::http::StatusCode;
use axum::routing::{get, post};
use axum::{Json, Router};
use serde::{Deserialize, Serialize};
use xms_core::Library;

#[cfg(feature = "llm")]
use xms_core::embed::Embedder;

use crate::config::Config;
use crate::context::AppContext;
use crate::error::{ApiError, ApiResult};
use crate::events::EventBus;
use crate::modules::content::storage::sanitize_filename;
use crate::routes_util::todo_router;

const SETTING: &str = "embed";
const DEFAULT_HF: &str = "https://huggingface.co";
const MIRROR_HF: &str = "https://hf-mirror.com";
const BATCH: usize = 32;

struct CatalogEntry {
    id: &'static str,
    name: &'static str,
    file: &'static str,
    path: &'static str,
    size: u64,
    desc: &'static str,
}

const CATALOG: &[CatalogEntry] = &[
    CatalogEntry {
        id: "bge-m3",
        name: "BGE-M3 (Q8_0)",
        file: "bge-m3-q8_0.gguf",
        path: "ggml-org/bge-m3-Q8_0-GGUF/resolve/main/bge-m3-q8_0.gguf",
        size: 634_553_760,
        desc: "中英文都好，支持长文本，推荐",
    },
    CatalogEntry {
        id: "bge-small-zh",
        name: "BGE-small-zh v1.5 (Q8_0)",
        file: "bge-small-zh-v1.5-q8_0.gguf",
        path: "CompendiumLabs/bge-small-zh-v1.5-gguf/resolve/main/bge-small-zh-v1.5-q8_0.gguf",
        size: 26_472_640,
        desc: "很小很快，只适合中文文档",
    },
];

fn default_true() -> bool {
    true
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct EmbedConfig {
    #[serde(default = "default_true")]
    pub enabled: bool,
    #[serde(default)]
    pub model: Option<String>,
}

impl Default for EmbedConfig {
    fn default() -> Self {
        Self { enabled: true, model: None }
    }
}

impl EmbedConfig {
    pub fn load(lib: &Library) -> Self {
        lib.get_setting(SETTING).ok().flatten().and_then(|s| serde_json::from_str(&s).ok()).unwrap_or_default()
    }

    fn save(&self, lib: &Library) -> anyhow::Result<()> {
        lib.set_setting(SETTING, &serde_json::to_string(self)?)
    }
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct EmbedConfigView {
    pub enabled: bool,
    pub model: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct EmbedModelView {
    pub id: String,
    pub name: String,
    pub desc: String,
    pub size: u64,
    pub downloaded: bool,
    pub active: bool,
    pub custom: bool,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct EmbedStatusView {
    pub model: Option<String>,
    pub done: usize,
    pub total: usize,
    pub running: bool,
    pub enabled: bool,
    pub ready: bool,
}

struct ActiveModel {
    id: String,
    path: PathBuf,
    name: String,
}

pub struct EmbeddingService {
    config: Arc<Config>,
    events: EventBus,
    running: AtomicBool,
    pending: AtomicBool,
    stop: AtomicBool,
    downloads: Mutex<HashMap<String, Arc<AtomicBool>>>,
    #[cfg(feature = "llm")]
    embedder: Mutex<Option<(PathBuf, Arc<Embedder>)>>,
}

fn file_size(p: &Path) -> u64 {
    std::fs::metadata(p).map(|m| m.len()).unwrap_or(0)
}

fn gguf_files(dir: &Path) -> Vec<PathBuf> {
    let mut files: Vec<PathBuf> = std::fs::read_dir(dir)
        .map(|rd| rd.filter_map(|e| e.ok().map(|e| e.path())).collect())
        .unwrap_or_default();
    files.retain(|p| p.extension().is_some_and(|x| x.eq_ignore_ascii_case("gguf")));
    files.sort();
    files
}

fn catalog_by_id(id: &str) -> Option<&'static CatalogEntry> {
    CATALOG.iter().find(|e| e.id == id)
}

fn catalog_by_file(name: &str) -> Option<&'static CatalogEntry> {
    CATALOG.iter().find(|e| e.file == name)
}

fn active_for_path(p: &Path) -> ActiveModel {
    let file_name = p.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default();
    let id = catalog_by_file(&file_name).map(|e| e.id.to_string()).unwrap_or_else(|| file_name.clone());
    let name = p.file_stem().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default();
    ActiveModel { id, path: p.to_path_buf(), name }
}

fn resolve_by_id(dir: &Path, id: &str) -> Option<ActiveModel> {
    if let Some(e) = catalog_by_id(id) {
        let p = dir.join(e.file);
        return (p.is_file() && file_size(&p) == e.size).then(|| active_for_path(&p));
    }
    if id.ends_with(".gguf") && !id.contains('/') && !id.contains('\\') && id == Path::new(id).file_name()?.to_string_lossy() {
        let p = dir.join(id);
        return p.is_file().then(|| active_for_path(&p));
    }
    None
}

fn resolve_model(cfg: &EmbedConfig, dir: &Path) -> Option<ActiveModel> {
    if let Some(id) = cfg.model.as_deref() {
        if let Some(m) = resolve_by_id(dir, id) {
            return Some(m);
        }
    }
    gguf_files(dir).into_iter().next().map(|p| active_for_path(&p))
}

fn model_view_from_catalog(e: &CatalogEntry, dir: &Path, active: Option<&Path>) -> EmbedModelView {
    let p = dir.join(e.file);
    let have = p.is_file() && file_size(&p) == e.size;
    EmbedModelView {
        id: e.id.to_string(),
        name: e.name.to_string(),
        desc: e.desc.to_string(),
        size: e.size,
        downloaded: have,
        active: have && active == Some(p.as_path()),
        custom: false,
    }
}

fn agent() -> ureq::Agent {
    let config = ureq::config::Config::builder()
        .tls_config(ureq::tls::TlsConfig::builder().root_certs(ureq::tls::RootCerts::PlatformVerifier).build())
        .http_status_as_error(false)
        .timeout_connect(Some(Duration::from_secs(20)))
        .build();
    ureq::Agent::new_with_config(config)
}

fn http_error(status: u16, body: &str) -> anyhow::Error {
    let detail = body.chars().take(300).collect::<String>();
    anyhow::anyhow!("HTTP {status}: {}", detail.trim())
}

impl EmbeddingService {
    pub fn new(config: Arc<Config>, events: EventBus) -> Arc<Self> {
        let _ = std::fs::create_dir_all(&config.embed_dir);
        Arc::new(Self {
            config,
            events,
            running: AtomicBool::new(false),
            pending: AtomicBool::new(false),
            stop: AtomicBool::new(false),
            downloads: Mutex::new(HashMap::new()),
            #[cfg(feature = "llm")]
            embedder: Mutex::new(None),
        })
    }

    fn models_view(&self) -> anyhow::Result<Vec<EmbedModelView>> {
        let _ = std::fs::create_dir_all(&self.config.embed_dir);
        let lib = Library::open(&self.config.library_db)?;
        let cfg = EmbedConfig::load(&lib);
        let active = resolve_model(&cfg, &self.config.embed_dir);
        let active_path = active.as_ref().map(|m| m.path.as_path());
        let mut models: Vec<EmbedModelView> = CATALOG
            .iter()
            .map(|e| model_view_from_catalog(e, &self.config.embed_dir, active_path))
            .collect();
        for p in gguf_files(&self.config.embed_dir) {
            let name = p.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default();
            if catalog_by_file(&name).is_some() {
                continue;
            }
            if models.iter().any(|m| m.id == name) {
                continue;
            }
            models.push(EmbedModelView {
                id: name.clone(),
                name,
                desc: "Local model".to_string(),
                size: file_size(&p),
                downloaded: true,
                active: active_path == Some(p.as_path()),
                custom: true,
            });
        }
        Ok(models)
    }

    fn config_view(&self) -> anyhow::Result<EmbedConfigView> {
        let lib = Library::open(&self.config.library_db)?;
        let cfg = EmbedConfig::load(&lib);
        let model = resolve_model(&cfg, &self.config.embed_dir).map(|m| m.id);
        Ok(EmbedConfigView { enabled: cfg.enabled, model })
    }

    fn set_config(&self, input: EmbedConfig) -> anyhow::Result<EmbedConfigView> {
        let lib = Library::open(&self.config.library_db)?;
        let model = match input.model.as_deref().filter(|m| !m.trim().is_empty()) {
            Some(id) => {
                let Some(m) = resolve_by_id(&self.config.embed_dir, id) else {
                    return Err(anyhow::anyhow!("model is not downloaded: {id}"));
                };
                Some(m.id)
            }
            None => None,
        };
        let cfg = EmbedConfig { enabled: input.enabled, model };
        cfg.save(&lib)?;
        let view = EmbedConfigView {
            enabled: cfg.enabled,
            model: resolve_model(&cfg, &self.config.embed_dir).map(|m| m.id),
        };
        Ok(view)
    }

    fn status_view(&self) -> anyhow::Result<EmbedStatusView> {
        let lib = Library::open(&self.config.library_db)?;
        let cfg = EmbedConfig::load(&lib);
        let enabled = cfg.enabled;
        let active = if enabled { resolve_model(&cfg, &self.config.embed_dir) } else { None };
        let model_id = active.as_ref().map(|m| m.id.clone());
        let (done, total) = match &active {
            Some(m) => lib.embedding_counts(&m.name)?,
            None => (0, 0),
        };
        let ready = cfg!(feature = "llm") && enabled && active.is_some() && done > 0;
        Ok(EmbedStatusView { model: model_id, done, total, running: self.running.load(Ordering::SeqCst), enabled, ready })
    }

    fn upload_model(&self, filename: &str, bytes: &[u8]) -> anyhow::Result<EmbedModelView> {
        let base = sanitize_filename(filename)?;
        if !base.to_ascii_lowercase().ends_with(".gguf") || base.len() <= 5 {
            return Err(anyhow::anyhow!("only .gguf model files can be uploaded"));
        }
        let dir = &self.config.embed_dir;
        std::fs::create_dir_all(dir)?;
        let mut name = base.clone();
        if dir.join(&name).exists() {
            let stem = &base[..base.len() - 5];
            for n in 1..10_000u32 {
                let candidate = format!("{stem}-{n}.gguf");
                if !dir.join(&candidate).exists() {
                    name = candidate;
                    break;
                }
            }
        }
        std::fs::write(dir.join(&name), bytes)?;
        let lib = Library::open(&self.config.library_db)?;
        let mut cfg = EmbedConfig::load(&lib);
        if resolve_model(&cfg, dir).is_none() {
            cfg.model = Some(name.clone());
            let _ = cfg.save(&lib);
        }
        Ok(EmbedModelView {
            id: name.clone(),
            name,
            desc: "Local model".to_string(),
            size: bytes.len() as u64,
            downloaded: true,
            active: false,
            custom: true,
        })
    }

    fn delete_model(&self, id: &str) -> anyhow::Result<()> {
        let dir = &self.config.embed_dir;
        let file = if let Some(e) = catalog_by_id(id) {
            e.file.to_string()
        } else if id.ends_with(".gguf") && !id.contains('/') && !id.contains('\\') {
            id.to_string()
        } else {
            return Err(anyhow::anyhow!("model not found"));
        };
        let path = dir.join(&file);
        if !path.is_file() {
            return Err(anyhow::anyhow!("model not found"));
        }
        self.stop_and_wait();
        self.clear_embedder();
        let lib = Library::open(&self.config.library_db)?;
        let mut cfg = EmbedConfig::load(&lib);
        if resolve_model(&cfg, dir).map(|m| m.id) == Some(id.to_string()) || cfg.model.as_deref() == Some(id) {
            cfg.model = None;
            let _ = cfg.save(&lib);
        }
        std::fs::remove_file(&path)?;
        let _ = std::fs::remove_file(path.with_extension("gguf.part"));
        Ok(())
    }

    fn download_model(&self, id: &str) -> anyhow::Result<()> {
        let entry = catalog_by_id(id).ok_or_else(|| anyhow::anyhow!("unknown model"))?;
        let dir = &self.config.embed_dir;
        std::fs::create_dir_all(dir)?;
        if dir.join(entry.file).is_file() && file_size(&dir.join(entry.file)) == entry.size {
            return Ok(());
        }
        let cancel = {
            let mut downloads = self.downloads.lock().map_err(|e| anyhow::anyhow!("{e}"))?;
            if downloads.contains_key(id) {
                return Err(anyhow::anyhow!("model is already downloading"));
            }
            let c = Arc::new(AtomicBool::new(false));
            downloads.insert(id.to_string(), c.clone());
            c
        };
        let host = std::env::var("XMS_HF_ENDPOINT").unwrap_or_else(|_| DEFAULT_HF.to_string());
        let mut hosts: Vec<String> = Vec::new();
        for h in [host.trim().trim_end_matches('/'), MIRROR_HF, DEFAULT_HF] {
            if !h.is_empty() && !hosts.iter().any(|x| x == h) {
                hosts.push(h.to_string());
            }
        }
        let mut last = anyhow::anyhow!("cannot connect to download host");
        let mut ok = false;
        for h in &hosts {
            let url = format!("{h}/{}", entry.path);
            match self.download_url(id, &url, dir, entry.file, entry.size, &cancel) {
                Ok(()) => {
                    ok = true;
                    break;
                }
                Err(e) => {
                    if cancel.load(Ordering::Relaxed) {
                        last = e;
                        break;
                    }
                    last = e;
                }
            }
        }
        if let Ok(mut downloads) = self.downloads.lock() {
            downloads.remove(id);
        }
        if !ok {
            return Err(last);
        }
        let lib = Library::open(&self.config.library_db)?;
        let mut cfg = EmbedConfig::load(&lib);
        if resolve_model(&cfg, dir).is_none() || cfg.model.is_none() {
            cfg.model = Some(id.to_string());
            let _ = cfg.save(&lib);
        }
        Ok(())
    }

    fn download_url(&self, id: &str, url: &str, dir: &Path, file: &str, size: u64, cancel: &AtomicBool) -> anyhow::Result<()> {
        let dest = dir.join(file);
        let part = dir.join(format!("{file}.part"));
        let have = file_size(&part).min(size);
        let emit = |done: u64| {
            self.events.emit("model-download", serde_json::json!({ "id": id, "done": done, "total": size }));
        };
        if have < size {
            let mut req = agent().get(url);
            if have > 0 {
                req = req.header("Range", format!("bytes={have}-"));
            }
            let mut resp = req.call().map_err(|e| anyhow::anyhow!("cannot connect to download host: {e}"))?;
            let status = resp.status().as_u16();
            let resumed = status == 206;
            if status != 200 && status != 206 {
                let text = resp.body_mut().read_to_string().unwrap_or_default();
                return Err(http_error(status, &text));
            }
            let mut out = std::fs::OpenOptions::new().create(true).write(true).append(resumed).truncate(!resumed).open(&part)?;
            let mut done = if resumed { have } else { 0 };
            let mut reader = resp.body_mut().as_reader();
            let mut buf = vec![0u8; 256 * 1024];
            let mut last_emit = std::time::Instant::now() - Duration::from_secs(1);
            loop {
                if cancel.load(Ordering::Relaxed) {
                    return Err(anyhow::anyhow!("download cancelled"));
                }
                let n = reader.read(&mut buf).map_err(|e| anyhow::anyhow!("download interrupted: {e}"))?;
                if n == 0 {
                    break;
                }
                out.write_all(&buf[..n])?;
                done += n as u64;
                if last_emit.elapsed() >= Duration::from_millis(250) {
                    emit(done);
                    last_emit = std::time::Instant::now();
                }
            }
            out.flush()?;
        }
        let got = file_size(&part);
        if got != size {
            return Err(anyhow::anyhow!("downloaded file size is wrong ({got} / {size} bytes)"));
        }
        std::fs::rename(&part, &dest)?;
        emit(size);
        Ok(())
    }

    fn cancel_download(&self, id: &str) {
        if let Ok(downloads) = self.downloads.lock() {
            if let Some(c) = downloads.get(id) {
                c.store(true, Ordering::Relaxed);
            }
        }
    }

    fn stop_and_wait(&self) {
        self.stop.store(true, Ordering::SeqCst);
        for _ in 0..600 {
            if !self.running.load(Ordering::SeqCst) {
                break;
            }
            std::thread::sleep(Duration::from_millis(100));
        }
        self.stop.store(false, Ordering::SeqCst);
    }

    pub fn kick(self: &Arc<Self>) {
        self.pending.store(true, Ordering::SeqCst);
        if self.running.swap(true, Ordering::SeqCst) {
            return;
        }
        let svc = self.clone();
        std::thread::spawn(move || {
            loop {
                svc.pending.store(false, Ordering::SeqCst);
                svc.stop.store(false, Ordering::SeqCst);
                let res = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| svc.run_embed_job()));
                match res {
                    Ok(Ok(())) => {
                        svc.events.emit("embed-finished", serde_json::json!({ "error": null }));
                    }
                    Ok(Err(e)) => {
                        svc.events.emit("embed-finished", serde_json::json!({ "error": format!("{e:#}") }));
                    }
                    Err(_) => {
                        svc.events.emit("embed-finished", serde_json::json!({ "error": "embedding crashed" }));
                    }
                }
                if svc.stop.load(Ordering::SeqCst) || !svc.pending.swap(false, Ordering::SeqCst) {
                    break;
                }
            }
            svc.running.store(false, Ordering::SeqCst);
        });
    }

    pub fn restart(self: &Arc<Self>) {
        self.stop.store(true, Ordering::SeqCst);
        let svc = self.clone();
        std::thread::spawn(move || {
            for _ in 0..600 {
                if !svc.running.load(Ordering::SeqCst) {
                    break;
                }
                std::thread::sleep(Duration::from_millis(100));
            }
            svc.stop.store(false, Ordering::SeqCst);
            svc.kick();
        });
    }

    #[cfg(feature = "llm")]
    fn load_embedder(&self, path: &Path) -> anyhow::Result<Arc<Embedder>> {
        let mut slot = self.embedder.lock().map_err(|e| anyhow::anyhow!("{e}"))?;
        if let Some((p, e)) = slot.as_ref() {
            if p == path {
                return Ok(e.clone());
            }
        }
        let e = Arc::new(Embedder::load(path)?);
        *slot = Some((path.to_path_buf(), e.clone()));
        Ok(e)
    }

    fn clear_embedder(&self) {
        #[cfg(feature = "llm")]
        if let Ok(mut slot) = self.embedder.lock() {
            *slot = None;
        }
    }

    #[cfg(feature = "llm")]
    fn run_embed_job(&self) -> anyhow::Result<()> {
        let lib = Library::open(&self.config.library_db)?;
        let cfg = EmbedConfig::load(&lib);
        if !cfg.enabled {
            return Ok(());
        }
        let Some(model) = resolve_model(&cfg, &self.config.embed_dir) else {
            return Ok(());
        };
        let mut after = 0i64;
        loop {
            let (n, last) = lib.backfill_chunks_after(after, 200)?;
            if n == 0 {
                break;
            }
            after = last;
        }
        if lib.chunks_to_embed(&model.name, 1)?.is_empty() {
            let (done, total) = lib.embedding_counts(&model.name)?;
            self.events.emit("embed-progress", serde_json::json!({ "done": done, "total": total }));
            return Ok(());
        }
        let emb = self.load_embedder(&model.path)?;
        loop {
            if self.stop.load(Ordering::SeqCst) {
                break;
            }
            let todo = lib.chunks_to_embed(&emb.name, BATCH)?;
            if todo.is_empty() {
                break;
            }
            let texts: Vec<String> = todo.iter().map(|(_, t)| t.clone()).collect();
            let vecs = emb.embed(&texts)?;
            let rows: Vec<(i64, Vec<f32>)> = todo.iter().map(|(id, _)| *id).zip(vecs).collect();
            lib.store_vectors(&emb.name, &rows)?;
            let (done, total) = lib.embedding_counts(&emb.name)?;
            self.events.emit("embed-progress", serde_json::json!({ "done": done, "total": total }));
        }
        let (done, total) = lib.embedding_counts(&emb.name)?;
        self.events.emit("embed-progress", serde_json::json!({ "done": done, "total": total }));
        Ok(())
    }

    #[cfg(not(feature = "llm"))]
    fn run_embed_job(&self) -> anyhow::Result<()> {
        Ok(())
    }

    #[cfg(feature = "llm")]
    pub fn query_for_search(&self, lib: &Library, text: &str) -> anyhow::Result<Option<(String, Vec<f32>)>> {
        let cfg = EmbedConfig::load(lib);
        if !cfg.enabled {
            return Ok(None);
        }
        let Some(model) = resolve_model(&cfg, &self.config.embed_dir) else {
            return Ok(None);
        };
        let (done, _) = lib.embedding_counts(&model.name)?;
        if done == 0 {
            return Ok(None);
        }
        let emb = self.load_embedder(&model.path)?;
        let vec = emb.embed(&[text.to_string()])?.into_iter().next().ok_or_else(|| anyhow::anyhow!("empty embedding"))?;
        Ok(Some((emb.name.clone(), vec)))
    }

    #[cfg(not(feature = "llm"))]
    pub fn query_for_search(&self, _lib: &Library, _text: &str) -> anyhow::Result<Option<(String, Vec<f32>)>> {
        Ok(None)
    }
}

pub fn router(max_upload: usize) -> Router<Arc<AppContext>> {
    Router::new()
        .route("/embed/config", get(get_config).put(set_config))
        .route("/embed/models", get(list_models).delete(delete_model))
        .route("/embed/models/download", post(download_model))
        .route("/embed/models/cancel", post(cancel_download))
        .route("/embed/models/upload", post(upload_model).layer(DefaultBodyLimit::max(max_upload)))
        .route("/embed/status", get(embed_status))
        .nest("/ask", todo_router("Q&A (ask)"))
        .nest("/llm", todo_router("LLM status/config"))
}

fn embed_err(e: anyhow::Error) -> ApiError {
    ApiError::bad_request(format!("{e:#}"))
}

async fn embed_blocking<T, F>(f: F) -> ApiResult<T>
where
    T: Send + 'static,
    F: FnOnce() -> anyhow::Result<T> + Send + 'static,
{
    tokio::task::spawn_blocking(f)
        .await
        .map_err(|e| ApiError::internal(e.to_string()))?
        .map_err(embed_err)
}

async fn get_config(State(ctx): State<Arc<AppContext>>) -> ApiResult<Json<EmbedConfigView>> {
    let embed = ctx.embed.clone();
    embed_blocking(move || embed.config_view()).await.map(Json)
}

async fn set_config(State(ctx): State<Arc<AppContext>>, Json(body): Json<EmbedConfig>) -> ApiResult<Json<EmbedConfigView>> {
    let embed = ctx.embed.clone();
    let view = embed_blocking(move || embed.set_config(body)).await?;
    ctx.embed.clear_embedder();
    ctx.embed.restart();
    Ok(Json(view))
}

async fn list_models(State(ctx): State<Arc<AppContext>>) -> ApiResult<Json<Vec<EmbedModelView>>> {
    let embed = ctx.embed.clone();
    let models = embed_blocking(move || embed.models_view()).await?;
    Ok(Json(models))
}

async fn embed_status(State(ctx): State<Arc<AppContext>>) -> ApiResult<Json<EmbedStatusView>> {
    let embed = ctx.embed.clone();
    let status = embed_blocking(move || embed.status_view()).await?;
    Ok(Json(status))
}

#[derive(Deserialize)]
pub struct DownloadBody {
    pub id: String,
}

async fn download_model(State(ctx): State<Arc<AppContext>>, Json(body): Json<DownloadBody>) -> ApiResult<StatusCode> {
    let embed = ctx.embed.clone();
    let id = body.id;
    let res = embed_blocking(move || embed.download_model(&id)).await;
    res?;
    ctx.embed.restart();
    Ok(StatusCode::NO_CONTENT)
}

async fn cancel_download(State(ctx): State<Arc<AppContext>>, Json(body): Json<DownloadBody>) -> ApiResult<StatusCode> {
    ctx.embed.cancel_download(&body.id);
    Ok(StatusCode::NO_CONTENT)
}

async fn upload_model(State(ctx): State<Arc<AppContext>>, mut multipart: Multipart) -> ApiResult<Json<EmbedModelView>> {
    let mut filename: Option<String> = None;
    let mut bytes: Option<Vec<u8>> = None;
    while let Some(field) = multipart
        .next_field()
        .await
        .map_err(|e| ApiError::bad_request(format!("invalid upload data: {e}")))?
    {
        if field.name() == Some("file") {
            filename = Some(field.file_name().unwrap_or("").to_string());
            bytes = Some(
                field
                    .bytes()
                    .await
                    .map_err(|e| ApiError::bad_request(format!("failed to read uploaded file: {e}")))?
                    .to_vec(),
            );
            break;
        }
    }
    let Some(filename) = filename.filter(|n| !n.trim().is_empty()) else {
        return Err(ApiError::bad_request("uploaded file is missing a file name"));
    };
    let Some(bytes) = bytes else {
        return Err(ApiError::bad_request("no file was uploaded (multipart field name must be `file`)"));
    };
    let embed = ctx.embed.clone();
    let view = embed_blocking(move || embed.upload_model(&filename, &bytes)).await?;
    ctx.embed.restart();
    Ok(Json(view))
}

#[derive(Deserialize)]
pub struct ModelQuery {
    pub id: String,
}

async fn delete_model(State(ctx): State<Arc<AppContext>>, Query(q): Query<ModelQuery>) -> ApiResult<StatusCode> {
    let embed = ctx.embed.clone();
    let id = q.id;
    embed_blocking(move || embed.delete_model(&id)).await?;
    ctx.embed.restart();
    Ok(StatusCode::NO_CONTENT)
}
