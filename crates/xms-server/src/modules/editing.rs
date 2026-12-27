//! Document editing / slideshow module placeholder (PDF / Word / PowerPoint).
//! Editing sessions will live server-side; clients only exchange session ids and opaque ids.

use std::sync::Arc;

use axum::Router;

use crate::context::AppContext;
use crate::routes_util::todo_router;

pub fn router() -> Router<Arc<AppContext>> {
    Router::new()
        .nest("/pdf-edit", todo_router("PDF editing (pdf_edit)"))
        .nest("/docx-edit", todo_router("Word editing (docx_edit)"))
        .nest("/pptx-edit", todo_router("PowerPoint editing (pptx_edit)"))
        .nest("/show", todo_router("Presentation slideshow (pptx_show)"))
        .nest("/edit-ai", todo_router("Conversational editing (edit_ai)"))
}
