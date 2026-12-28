//! Application context (dependency container) shared by HTTP handlers.
//! Handlers receive `State<Arc<AppContext>>`; domain modules own their services and storage.

use std::sync::Arc;

use crate::config::Config;
use crate::error::{ApiError, ApiResult};
use crate::events::EventBus;
use crate::jobs::Scanner;
use crate::modules::content::ContentService;
use crate::modules::editing::EditingService;

pub struct AppContext {
    pub config: Arc<Config>,
    pub events: EventBus,
    pub scanner: Arc<Scanner>,
    pub content: Arc<ContentService>,
    pub editing: Arc<EditingService>,
}

/// Run `f` with a fresh xms-core `Library` connection on a blocking worker thread.
pub async fn with_library<T, F>(ctx: &Arc<AppContext>, f: F) -> ApiResult<T>
where
    T: Send + 'static,
    F: FnOnce(&mut xms_core::Library) -> anyhow::Result<T> + Send + 'static,
{
    let db = ctx.config.library_db.clone();
    tokio::task::spawn_blocking(move || {
        let mut lib = xms_core::Library::open(&db)?;
        f(&mut lib)
    })
    .await
    .map_err(|e| ApiError::internal(e.to_string()))?
    .map_err(ApiError::from)
}
