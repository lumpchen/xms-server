//! Content management domain (bounded context):
//!
//! - `model`      — collection / upload / delete DTOs
//! - `repository` — collection metadata storage (its own `cms.db`, isolated from xms-core)
//! - `storage`    — managed content blob storage behind a trait (`ContentStorage`)
//! - `version_repository` — document version metadata (history of replaced files)
//! - `service`    — use cases: collections CRUD, uploads, document deletion, index sync
//! - `routes`     — thin HTTP controllers; no storage or filesystem details leak out

pub mod model;
pub mod repository;
pub mod routes;
pub mod service;
pub mod storage;
pub mod version_repository;

pub use service::ContentService;
