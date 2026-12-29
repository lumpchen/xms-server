use std::sync::Arc;

use anyhow::Context;
use xms_core::Library;
use xms_server::app::build_router;
use xms_server::config::Config;
use xms_server::context::AppContext;
use xms_server::events::EventBus;
use xms_server::jobs::Scanner;
use xms_server::modules::content::repository::SqliteCollectionRepository;
use xms_server::modules::content::storage::LocalContentStorage;
use xms_server::modules::content::version_repository::SqliteVersionRepository;
use xms_server::modules::ai::EmbeddingService;
use xms_server::modules::content::ContentService;
use xms_server::modules::editing::EditingService;

fn init_tracing() {
    let filter = std::env::var("RUST_LOG").unwrap_or_else(|_| "info,tower_http=warn".into());
    let _ = tracing_subscriber::fmt()
        .with_env_filter(tracing_subscriber::EnvFilter::new(filter))
        .with_target(false)
        .try_init();
}

#[tokio::main]
async fn main() -> anyhow::Result<()> {
    let Some(cfg) = Config::from_args()? else { return Ok(()) };
    init_tracing();

    std::fs::create_dir_all(&cfg.data_dir).with_context(|| format!("create data dir {}", cfg.data_dir.display()))?;
    if let Some(parent) = cfg.library_db.parent() {
        std::fs::create_dir_all(parent).ok();
    }
    std::fs::create_dir_all(&cfg.content_dir).with_context(|| format!("create content dir {}", cfg.content_dir.display()))?;
    std::fs::create_dir_all(cfg.tmp_dir()).ok();
    std::fs::create_dir_all(&cfg.fonts_dir).with_context(|| format!("create fonts dir {}", cfg.fonts_dir.display()))?;
    std::fs::create_dir_all(&cfg.embed_dir).with_context(|| format!("create embed dir {}", cfg.embed_dir.display()))?;
    std::fs::create_dir_all(&cfg.llm_dir).with_context(|| format!("create models dir {}", cfg.llm_dir.display()))?;

    Library::open(&cfg.library_db).with_context(|| format!("open library {}", cfg.library_db.display()))?;

    let cfg = Arc::new(cfg);
    let events = EventBus::new();
    let scanner = Scanner::start(cfg.library_db.clone(), events.clone(), cfg.watch_fs);

    let fonts_dir = cfg.fonts_dir.clone();
    tokio::task::spawn_blocking(move || {
        let dir = fonts_dir.to_string_lossy().into_owned();
        xms_core::fonts::apply(&[dir]);
    })
    .await
    .ok();

    if Library::open(&cfg.library_db).and_then(|l| l.has_removed_sources()).unwrap_or(false) {
        scanner.start_purge();
    }

    let repo = Arc::new(SqliteCollectionRepository::new(cfg.cms_db.clone()));
    let versions = Arc::new(SqliteVersionRepository::new(cfg.cms_db.clone()));
    let storage = Arc::new(LocalContentStorage::new(cfg.content_dir.clone()));
    let content = ContentService::new(cfg.clone(), repo, versions, storage, scanner.clone())?;
    let editing = EditingService::new(cfg.clone(), content.clone());
    let embed = EmbeddingService::new(cfg.clone(), events.clone());

    let ctx = Arc::new(AppContext { config: cfg.clone(), events, scanner, content, editing, embed });
    ctx.embed.kick();
    let mut ev_rx = ctx.events.subscribe();
    let embed_bg = ctx.embed.clone();
    tokio::spawn(async move {
        loop {
            match ev_rx.recv().await {
                Ok(ev) if ev.event == "scan-finished" => embed_bg.kick(),
                Ok(_) => {}
                Err(tokio::sync::broadcast::error::RecvError::Lagged(_)) => continue,
                Err(tokio::sync::broadcast::error::RecvError::Closed) => break,
            }
        }
    });
    let app = build_router(ctx, &cfg.web_dir);
    let listener = tokio::net::TcpListener::bind(cfg.bind).await.with_context(|| format!("bind {}", cfg.bind))?;
    tracing::info!("xms-server listening on http://{} (data dir: {})", cfg.bind, cfg.data_dir.display());
    axum::serve(listener, app).with_graceful_shutdown(shutdown_signal()).await.context("serve")?;
    Ok(())
}

async fn shutdown_signal() {
    let ctrl_c = async {
        let _ = tokio::signal::ctrl_c().await;
    };
    #[cfg(unix)]
    let terminate = async {
        if let Ok(mut sig) = tokio::signal::unix::signal(tokio::signal::unix::SignalKind::terminate()) {
            sig.recv().await;
        }
    };
    #[cfg(not(unix))]
    let terminate = std::future::pending::<()>();
    tokio::select! {
        _ = ctrl_c => {},
        _ = terminate => {},
    }
    tracing::info!("shutting down");
}
