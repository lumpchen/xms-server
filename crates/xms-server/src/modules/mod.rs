//! Bounded modules. Each module owns its models, storage access, services and HTTP routes:
//! - `content`  — CMS domain: collections, managed uploads, document deletion
//! - `library`  — search, document views, previews, tags (backed by xms-core)
//! - `fonts`    — uploaded font files for the renderers
//! - `settings` — indexing limits
//! - `ai`       — Q&A / model settings (placeholder)
//! - `editing`  — PDF / Word / PowerPoint editing sessions (placeholder)
//! - `health`   — service health probe

pub mod ai;
pub mod content;
pub mod editing;
pub mod fonts;
pub mod health;
pub mod jobs_api;
pub mod library;
pub mod settings;
