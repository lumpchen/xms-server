//! Font management: upload / list / delete server-managed fonts under `<data_dir>/fonts`.
//! Uploaded fonts are loaded into the shared xms-core renderer font databases so Word/PowerPoint
//! previews, rendering and editing can use them. No client filesystem paths are exposed.

use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::UNIX_EPOCH;

use anyhow::{anyhow, Result};
use axum::extract::{DefaultBodyLimit, Multipart, Query, State};
use axum::http::StatusCode;
use axum::routing::{get, post};
use axum::{Json, Router};
use serde::{Deserialize, Serialize};
use ttf_parser::{name_id, Face, PlatformId};

use crate::context::AppContext;
use crate::error::{run_blocking, ApiError, ApiResult};

const FONT_EXTS: [&str; 4] = ["ttf", "otf", "ttc", "otc"];
/// Same per-file limit as xms-core's font loader.
const MAX_FONT_BYTES: usize = 96 * 1024 * 1024;

pub fn router(max_upload_bytes: usize) -> Router<Arc<AppContext>> {
    Router::new()
        .route("/fonts", get(list_families))
        .route("/fonts/files", get(list_files).delete(delete_file))
        .route("/fonts/upload", post(upload_fonts).layer(DefaultBodyLimit::max(max_upload_bytes)))
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FontFaceInfo {
    pub family: String,
    pub subfamily: String,
    pub full_name: Option<String>,
    pub weight: Option<u16>,
    pub italic: bool,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FontFileInfo {
    pub name: String,
    pub size: u64,
    pub modified: u64,
    pub format: String,
    /// Faces contained in the file (collections like .ttc/.otc can contain several).
    pub faces: Vec<FontFaceInfo>,
}

#[derive(Debug, Serialize)]
pub struct UploadedFont {
    pub name: String,
    pub size: u64,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FontUploadResult {
    pub saved: Vec<UploadedFont>,
}

fn is_font_name(name: &str) -> bool {
    Path::new(name)
        .extension()
        .and_then(|e| e.to_str())
        .map(|e| FONT_EXTS.contains(&e.to_ascii_lowercase().as_str()))
        .unwrap_or(false)
}

fn sanitize_font_filename(raw: &str) -> Result<String> {
    let base = raw.rsplit(['/', '\\']).next().unwrap_or("").trim();
    if base.is_empty() || base == "." || base == ".." || base.contains('\0') {
        return Err(anyhow!("invalid font file name: {raw}"));
    }
    if base.len() > 240 {
        return Err(anyhow!("font file name is too long"));
    }
    if !is_font_name(base) {
        return Err(anyhow!("unsupported font format (supported: .ttf .otf .ttc .otc)"));
    }
    Ok(base.to_string())
}

fn unique_font_path(dir: &Path, name: &str) -> PathBuf {
    let first = dir.join(name);
    if !first.exists() {
        return first;
    }
    let p = Path::new(name);
    let stem = p.file_stem().and_then(|s| s.to_str()).unwrap_or(name);
    let ext = p.extension().and_then(|e| e.to_str());
    for n in 1..10_000u32 {
        let candidate = match ext {
            Some(ext) if !ext.is_empty() => dir.join(format!("{stem}-{n}.{ext}")),
            _ => dir.join(format!("{stem}-{n}")),
        };
        if !candidate.exists() {
            return candidate;
        }
    }
    dir.join(format!("{stem}-{}", std::process::id()))
}

fn style_name(weight: u16, italic: bool) -> String {
    let base = match weight {
        100 => "Thin",
        200 => "ExtraLight",
        300 => "Light",
        400 => "Regular",
        500 => "Medium",
        600 => "SemiBold",
        700 => "Bold",
        800 => "ExtraBold",
        900 => "Black",
        _ => "Regular",
    };
    if italic { format!("{base} Italic") } else { base.to_string() }
}

/// Pick the best localized name for one of the requested name IDs (prefer Windows English).
fn pick_name(face: &Face<'_>, ids: &[u16]) -> Option<String> {
    for id in ids {
        let mut best: Option<(u8, String)> = None;
        for name in face.names() {
            if name.name_id != *id {
                continue;
            }
            let text = match name.to_string() {
                Some(t) => Some(t),
                None if name.platform_id == PlatformId::Macintosh => {
                    Some(name.name.iter().map(|&b| b as char).collect::<String>())
                }
                None => None,
            };
            let Some(text) = text else { continue };
            let text = text.trim().to_string();
            if text.is_empty() {
                continue;
            }
            let score = if name.platform_id == PlatformId::Windows && name.language_id == 0x0409 {
                0
            } else if name.platform_id == PlatformId::Windows {
                1
            } else {
                2
            };
            if best.as_ref().map(|(s, _)| score < *s).unwrap_or(true) {
                best = Some((score, text));
            }
        }
        if let Some((_, text)) = best {
            return Some(text);
        }
    }
    None
}

/// Read family / style names from a font file (supports .ttf, .otf, .ttc, .otc).
fn parse_faces(data: &[u8], fallback_name: &str) -> Vec<FontFaceInfo> {
    let count = ttf_parser::fonts_in_collection(data).unwrap_or(1);
    let mut faces = Vec::new();
    for index in 0..count.max(1) {
        let Ok(face) = Face::parse(data, index) else { continue };
        let family = pick_name(&face, &[name_id::TYPOGRAPHIC_FAMILY, name_id::FAMILY])
            .unwrap_or_else(|| fallback_name.to_string());
        let weight = face.weight().to_number();
        let italic = face.is_italic() || face.is_oblique();
        let subfamily = pick_name(&face, &[name_id::TYPOGRAPHIC_SUBFAMILY, name_id::SUBFAMILY])
            .unwrap_or_else(|| style_name(weight, italic));
        let full_name = pick_name(&face, &[name_id::FULL_NAME]);
        faces.push(FontFaceInfo {
            family,
            subfamily,
            full_name,
            weight: Some(weight),
            italic,
        });
    }
    if faces.is_empty() {
        faces.push(FontFaceInfo {
            family: fallback_name.to_string(),
            subfamily: "Regular".to_string(),
            full_name: None,
            weight: None,
            italic: false,
        });
    }
    faces
}

/// `GET /api/fonts` — font family names available to the document renderers (no paths).
async fn list_families() -> Json<Vec<String>> {
    let fams = tokio::task::spawn_blocking(xms_core::fonts::available_families).await.unwrap_or_default();
    Json(fams)
}

/// `GET /api/fonts/files` — uploaded font files in the managed font directory.
async fn list_files(State(ctx): State<Arc<AppContext>>) -> ApiResult<Json<Vec<FontFileInfo>>> {
    let dir = ctx.config.fonts_dir.clone();
    let files = run_blocking(move || -> Result<Vec<FontFileInfo>> {
        if !dir.is_dir() {
            return Ok(Vec::new());
        }
        let mut out = Vec::new();
        for ent in std::fs::read_dir(&dir)? {
            let Ok(ent) = ent else { continue };
            let name = ent.file_name().to_string_lossy().into_owned();
            if name.starts_with('.') || !is_font_name(&name) {
                continue;
            }
            let path = ent.path();
            let Ok(meta) = std::fs::metadata(&path) else { continue };
            if !meta.is_file() {
                continue;
            }
            let modified = meta
                .modified()
                .ok()
                .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
                .map(|d| d.as_secs())
                .unwrap_or(0);
            let format = Path::new(&name)
                .extension()
                .and_then(|e| e.to_str())
                .map(|e| e.to_ascii_lowercase())
                .unwrap_or_default();
            let stem = Path::new(&name).file_stem().and_then(|s| s.to_str()).unwrap_or(&name).to_string();
            let faces = match std::fs::read(&path) {
                Ok(bytes) => parse_faces(&bytes, &stem),
                Err(_) => parse_faces(&[], &stem),
            };
            out.push(FontFileInfo { name, size: meta.len(), modified, format, faces });
        }
        out.sort_by(|a, b| a.name.to_lowercase().cmp(&b.name.to_lowercase()));
        Ok(out)
    })
    .await?;
    Ok(Json(files))
}

/// `POST /api/fonts/upload` — multipart `file` fields (.ttf/.otf/.ttc/.otc).
async fn upload_fonts(State(ctx): State<Arc<AppContext>>, mut multipart: Multipart) -> ApiResult<Json<FontUploadResult>> {
    let mut uploads: Vec<(String, Vec<u8>)> = Vec::new();
    while let Some(field) = multipart
        .next_field()
        .await
        .map_err(|e| ApiError::bad_request(format!("invalid upload data: {e}")))?
    {
        if field.name() != Some("file") {
            continue;
        }
        let filename = field.file_name().unwrap_or("").to_string();
        let bytes = field
            .bytes()
            .await
            .map_err(|e| ApiError::bad_request(format!("failed to read uploaded font: {e}")))?;
        if bytes.is_empty() {
            return Err(ApiError::bad_request("font file is empty"));
        }
        if bytes.len() > MAX_FONT_BYTES {
            return Err(ApiError::bad_request("font file is too large (max 96 MB)"));
        }
        uploads.push((filename, bytes.to_vec()));
    }
    if uploads.is_empty() {
        return Err(ApiError::bad_request("no font files were uploaded (multipart field name must be `file`)"));
    }
    for (filename, _) in &uploads {
        sanitize_font_filename(filename).map_err(|e| ApiError::bad_request(format!("{e:#}")))?;
    }

    let fonts_dir = ctx.config.fonts_dir.clone();
    let saved = run_blocking(move || -> Result<Vec<UploadedFont>> {
        std::fs::create_dir_all(&fonts_dir)?;
        let mut saved = Vec::with_capacity(uploads.len());
        for (filename, bytes) in uploads {
            let name = sanitize_font_filename(&filename)?;
            let path = unique_font_path(&fonts_dir, &name);
            std::fs::write(&path, &bytes)?;
            let final_name = path.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or(name);
            saved.push(UploadedFont { name: final_name, size: bytes.len() as u64 });
        }
        // Load the new fonts into the renderer font DBs (also drops cached layouts).
        let dir = fonts_dir.to_string_lossy().into_owned();
        xms_core::fonts::apply(&[dir]);
        Ok(saved)
    })
    .await?;

    Ok(Json(FontUploadResult { saved }))
}

#[derive(Deserialize)]
pub struct DeleteFontQuery {
    pub name: String,
}

/// `DELETE /api/fonts/files?name=` — remove a managed font file.
async fn delete_file(State(ctx): State<Arc<AppContext>>, Query(q): Query<DeleteFontQuery>) -> ApiResult<StatusCode> {
    let fonts_dir = ctx.config.fonts_dir.clone();
    let name = q.name;
    let removed = run_blocking(move || -> Result<bool> {
        let safe = sanitize_font_filename(&name)?;
        let dir_canon = std::fs::canonicalize(&fonts_dir).unwrap_or_else(|_| fonts_dir.clone());
        let path = fonts_dir.join(&safe);
        let parent = path.parent().and_then(|p| std::fs::canonicalize(p).ok());
        if parent.as_deref() != Some(dir_canon.as_path()) {
            return Err(anyhow!("invalid font file path"));
        }
        match std::fs::remove_file(&path) {
            Ok(()) => {
                xms_core::preview::clear_parsed();
                Ok(true)
            }
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(false),
            Err(e) => Err(e.into()),
        }
    })
    .await?;
    if removed {
        Ok(StatusCode::NO_CONTENT)
    } else {
        Err(ApiError::not_found("font file not found"))
    }
}
