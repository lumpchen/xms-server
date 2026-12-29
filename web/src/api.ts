

import { onEvent, type UnlistenFn } from "./events";
import type { AskAnswer, Collection, ConflictCheckResult, ConflictPolicy, DeleteResult, Doc, DocumentVersion, EmbedConfigView, EmbedModelInfo, EmbedStatus, FontFileInfo, IndexLimits, LibraryStats, LlmConfigInput, LlmConfigView, LlmStatus, ScanReport, SearchHit, SearchMode, Tag, UploadEntry, UploadResult } from "./types";

export type { UnlistenFn };

async function request<T>(method: string, path: string, body?: unknown): Promise<T> {
  const init: RequestInit = { method, headers: {} };
  if (body !== undefined) {
    (init.headers as Record<string, string>)["Content-Type"] = "application/json";
    init.body = JSON.stringify(body);
  }
  const res = await fetch(path, init);
  if (!res.ok) {
    const text = await res.text().catch(() => "");
    throw new Error(text || `${res.status} ${res.statusText}`);
  }
  if (res.status === 204) return undefined as T;
  const ct = res.headers.get("content-type") ?? "";
  if (ct.includes("application/json")) return (await res.json()) as T;
  if (ct.startsWith("image/") || ct.includes("octet-stream")) return (await res.arrayBuffer()) as unknown as T;
  return (await res.text()) as unknown as T;
}

const get = <T>(path: string) => request<T>("GET", path);
const post = <T>(path: string, body?: unknown) => request<T>("POST", path, body);
const patch = <T>(path: string, body?: unknown) => request<T>("PATCH", path, body);
const put = <T>(path: string, body?: unknown) => request<T>("PUT", path, body);
const del = <T>(path: string) => request<T>("DELETE", path);

function qs(params: Record<string, string | number | boolean | undefined | null>): string {
  const p = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) {
    if (v !== undefined && v !== null) p.set(k, String(v));
  }
  const s = p.toString();
  return s ? `?${s}` : "";
}

function saveBlob(blob: Blob, filename: string) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

async function uploadEntries(collectionId: number, entries: UploadEntry[], conflict: ConflictPolicy = "rename"): Promise<UploadResult> {
  const fd = new FormData();
  fd.append("conflict", conflict);
  for (const e of entries) {
    fd.append("path", e.path || "");
    fd.append("file", e.file, e.file.name);
  }
  const res = await fetch(`/api/collections/${collectionId}/upload`, { method: "POST", body: fd });
  if (!res.ok) throw new Error((await res.text().catch(() => "")) || `${res.status} ${res.statusText}`);
  return (await res.json()) as UploadResult;
}

export function pickLocalFile(accept: string): Promise<File | null> {
  return new Promise((resolve) => {
    const input = document.createElement("input");
    input.type = "file";
    input.accept = accept;
    input.style.position = "fixed";
    input.style.left = "-9999px";
    document.body.appendChild(input);
    let settled = false;
    const done = (file: File | null) => {
      if (settled) return;
      settled = true;
      input.remove();
      resolve(file);
    };
    input.addEventListener("change", () => {
      const f = input.files?.[0] ?? null;
      done(f);
    });
    input.addEventListener("cancel", () => done(null));

    const onFocus = () => {
      window.setTimeout(() => {
        if (!settled && (!input.files || input.files.length === 0)) done(null);
      }, 400);
    };
    window.addEventListener("focus", onFocus, { once: true });
    input.click();
  });
}

export interface EditUpload {
  id: string;
  name: string;
  size: number;
}

export async function uploadEditFile(file: File): Promise<EditUpload> {
  const fd = new FormData();
  fd.append("file", file, file.name);
  const res = await fetch("/api/edit-uploads", { method: "POST", body: fd });
  if (!res.ok) throw new Error((await res.text().catch(() => "")) || `${res.status} ${res.statusText}`);
  return (await res.json()) as EditUpload;
}

const IMAGE_ACCEPT = "image/png,image/jpeg,image/gif,image/bmp,image/webp,image/tiff,.png,.jpg,.jpeg,.gif,.bmp,.webp,.tif,.tiff";

async function pickAndUpload(accept: string): Promise<string | null> {
  const file = await pickLocalFile(accept);
  if (!file) return null;
  const up = await uploadEditFile(file);
  return up.id;
}

export const api = {

  listCollections: () => get<Collection[]>("/api/collections"),
  createCollection: (name: string, description = "") => post<Collection>("/api/collections", { name, description }),
  updateCollection: (id: number, body: { name?: string; description?: string }) => patch<Collection>(`/api/collections/${id}`, body),
  deleteCollection: (id: number) => del<void>(`/api/collections/${id}`),
  uploadFiles: (collectionId: number, files: File[], conflict: ConflictPolicy = "rename") =>
    uploadEntries(collectionId, files.map((f) => ({ file: f, path: "" })), conflict),
  uploadEntries: (collectionId: number, entries: UploadEntry[], conflict: ConflictPolicy = "rename") =>
    uploadEntries(collectionId, entries, conflict),
  checkUploadConflicts: (collectionId: number, files: { name: string; path: string }[]) =>
    post<ConflictCheckResult>(`/api/collections/${collectionId}/upload/check`, { files }),

  stats: () => get<LibraryStats>("/api/stats"),
  search: (text: string, tags: string[], ext: string | null, collectionId: number | null, limit: number, offset: number, sort: string | null = null, desc = false, mode: SearchMode = "keyword") =>
    post<SearchHit[]>("/api/search", { text, tags, ext, collectionId, limit, offset, sort, desc, mode }),
  touchDocument: (id: number) => post<void>(`/api/documents/${id}/touch`),
  countDocuments: (collectionId?: number | null) => get<number>(`/api/documents/count${qs({ collectionId })}`),
  getDocument: (id: number) => get<Doc | null>(`/api/documents/${id}`),
  getContent: (id: number) => get<string>(`/api/documents/${id}/content`),
  renderPreview: (id: number, page: number, scale: number) => get<ArrayBuffer>(`/api/documents/${id}/render${qs({ page, scale })}`),
  renderVersionPreview: (id: number, version: number, page: number, scale: number) =>
    get<ArrayBuffer>(`/api/documents/${id}/versions/${version}/render${qs({ page, scale })}`),
  getVersionPages: (id: number, version: number) => get<number | null>(`/api/documents/${id}/versions/${version}/pages`),
  getVersionContent: (id: number, version: number) => get<string>(`/api/documents/${id}/versions/${version}/content`),

  openDocument: (id: number) => {
    window.open(`/api/documents/${id}/file`, "_blank");
    return Promise.resolve();
  },
  unlockPdf: (id: number, password: string) => post<void>(`/api/documents/${id}/unlock`, { password }),
  deleteDocument: (id: number) => del<void>(`/api/documents/${id}`),
  deleteDocuments: (ids: number[]) => post<DeleteResult>("/api/documents/delete", { ids }),
  listVersions: (id: number) => get<DocumentVersion[]>(`/api/documents/${id}/versions`),
  openDocumentVersion: (id: number, version: number) => {
    window.open(`/api/documents/${id}/versions/${version}/download`, "_blank");
    return Promise.resolve();
  },

  exportPdf: async (id: number): Promise<string> => {
    const res = await fetch(`/api/documents/${id}/export-pdf`, { method: "POST" });
    if (!res.ok) throw new Error((await res.text().catch(() => "")) || `${res.status} ${res.statusText}`);
    const blob = await res.blob();
    const cd = res.headers.get("content-disposition") ?? "";
    const m = /filename\*=UTF-8''([^;]+)/i.exec(cd);
    const name = m ? decodeURIComponent(m[1]) : `document-${id}.pdf`;
    saveBlob(blob, name);
    return name;
  },

  listTags: () => get<Tag[]>("/api/tags"),
  tagDocument: (id: number, name: string) => post<void>(`/api/documents/${id}/tags`, { name }),
  untagDocument: (id: number, name: string) => del<void>(`/api/documents/${id}/tags${qs({ name })}`),

  getIndexLimits: () => get<IndexLimits>("/api/settings/index-limits"),
  setIndexLimits: (limits: IndexLimits) => put<IndexLimits>("/api/settings/index-limits", limits),

  fontFamilies: () => get<string[]>("/api/fonts"),
  listFonts: () => get<string[]>("/api/fonts"),
  listFontFiles: () => get<FontFileInfo[]>("/api/fonts/files"),
  uploadFonts: async (files: File[]): Promise<{ saved: { name: string; size: number }[] }> => {
    const fd = new FormData();
    for (const f of files) fd.append("file", f, f.name);
    const res = await fetch("/api/fonts/upload", { method: "POST", body: fd });
    if (!res.ok) throw new Error((await res.text().catch(() => "")) || `${res.status} ${res.statusText}`);
    return (await res.json()) as { saved: { name: string; size: number }[] };
  },
  deleteFontFile: (name: string) => del<void>(`/api/fonts/files${qs({ name })}`),

  getEmbedConfig: () => get<EmbedConfigView>("/api/embed/config"),
  setEmbedConfig: (config: { enabled: boolean; model: string | null }) => put<EmbedConfigView>("/api/embed/config", config),
  listEmbedModels: () => get<EmbedModelInfo[]>("/api/embed/models"),
  embedStatus: () => get<EmbedStatus>("/api/embed/status"),
  downloadEmbedModel: async (id: string): Promise<void> => {
    const res = await fetch("/api/embed/models/download", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ id }),
    });
    if (!res.ok) throw new Error((await res.text().catch(() => "")) || `${res.status} ${res.statusText}`);
  },
  cancelEmbedDownload: (id: string) => post<void>("/api/embed/models/cancel", { id }),
  deleteEmbedModel: (id: string) => del<void>(`/api/embed/models${qs({ id })}`),
  uploadEmbedModel: async (file: File): Promise<EmbedModelInfo> => {
    const fd = new FormData();
    fd.append("file", file, file.name);
    const res = await fetch("/api/embed/models/upload", { method: "POST", body: fd });
    if (!res.ok) throw new Error((await res.text().catch(() => "")) || `${res.status} ${res.statusText}`);
    return (await res.json()) as EmbedModelInfo;
  },

  getLlmConfig: () => get<LlmConfigView>("/api/llm/config"),
  setLlmConfig: (config: LlmConfigInput) => put<LlmConfigView>("/api/llm/config", config),
  listLlmModels: () => get<EmbedModelInfo[]>("/api/llm/models"),
  llmStatus: () => get<LlmStatus>("/api/llm/status"),
  downloadLlmModel: async (id: string): Promise<void> => {
    const res = await fetch("/api/llm/models/download", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ id }),
    });
    if (!res.ok) throw new Error((await res.text().catch(() => "")) || `${res.status} ${res.statusText}`);
  },
  cancelLlmDownload: (id: string) => post<void>("/api/llm/models/cancel", { id }),
  deleteLlmModel: (id: string) => del<void>(`/api/llm/models${qs({ id })}`),
  uploadLlmModel: async (file: File): Promise<EmbedModelInfo> => {
    const fd = new FormData();
    fd.append("file", file, file.name);
    const res = await fetch("/api/llm/models/upload", { method: "POST", body: fd });
    if (!res.ok) throw new Error((await res.text().catch(() => "")) || `${res.status} ${res.statusText}`);
    return (await res.json()) as EmbedModelInfo;
  },
  askDocument: (docId: number, question: string, lang: string) => post<AskAnswer>("/api/ask/document", { docId, question, lang }),
};

export interface EditState {
  session: number;
  pages: number;

  rotations: number[];
  canUndo: boolean;
  canRedo: boolean;

  revision: number;
}

export type Anchor =
  | "topLeft" | "topCenter" | "topRight"
  | "middleLeft" | "center" | "middleRight"
  | "bottomLeft" | "bottomCenter" | "bottomRight";
export type Rgb = [number, number, number];
export type FontFamily = "helvetica" | "times" | "courier";

export type AddSpec =
  | { kind: "headerFooter"; texts: string[]; fontSize: number; color: Rgb; family: FontFamily; startNumber: number; replace: boolean }
  | { kind: "bates"; digits: number; start: number; prefix: string; suffix: string; slot: number; fontSize: number; color: Rgb }
  | { kind: "watermark"; text: string; fontSize: number; color: Rgb; opacity: number; rotation: number; behind: boolean }
  | { kind: "background"; color: Rgb; opacity: number }
  | { kind: "text"; text: string; size: number; color: Rgb; family: FontFamily; bold: boolean; italic: boolean; anchor: Anchor; margin: number }
  | { kind: "image"; anchor: Anchor; margin: number; widthPercent: number };

export type ItemKind = "text" | "image" | "addedText" | "addedImage";
export interface PageItem {
  kind: ItemKind;
  index: number;
  rect: [number, number, number, number];
  text: string;
  size: number;
  color: Rgb;
  family: FontFamily;
  bold: boolean;
  italic: boolean;
  align: TextAlign;
}
export type TextAlign = "left" | "center" | "right" | "justify";
export interface TextFormat {
  family?: FontFamily;
  bold?: boolean;
  italic?: boolean;
  align?: TextAlign;
  size?: number;
  color?: Rgb;
}
export interface PageItems {
  width: number;
  height: number;
  items: PageItem[];
}

export interface DocxFormat {
  bold: boolean;
  italic: boolean;
  underline: boolean;
  size: number;
  font: string;
  color: string;
  highlight: string | null;
  align: "left" | "center" | "right" | "justify";
}

export interface DocxEdit {
  session: number;
  pages: number;
  revision: number;
  canUndo: boolean;
  canRedo: boolean;
  caret: { page: number; x: number; y: number; h: number } | null;
  rects: { page: number; x: number; y: number; w: number; h: number }[];
  hasSelection: boolean;
  selectedText: string;
  format: DocxFormat;
  frame?: { page: number; x: number; y: number; w: number; h: number } | null;
  hidden?: number[];
  object?: { page: number; kind: "picture" | "table" | "group" | "shape" | "other"; x: number; y: number; w: number; h: number; rot: number; crop: [number, number, number, number] | null; editing: boolean; floating?: boolean; wrap?: string } | null;
  table?: { rows: number; cols: number; row: number; col: number } | null;
}

export async function pickImagePath(): Promise<string | null> {
  return pickAndUpload(IMAGE_ACCEPT);
}

export async function pickPdfPath(): Promise<string | null> {
  return pickAndUpload("application/pdf,.pdf");
}

export const docxEdit = {
  open: (id: number) => post<DocxEdit>("/api/docx-edit/open", { id }),
  close: (session: number) => del<void>(`/api/docx-edit/${session}`),
  click: (session: number, page: number, x: number, y: number, extend: boolean) => post<DocxEdit>(`/api/docx-edit/${session}/click`, { page, x, y, extend }),
  selectWord: (session: number, page: number, x: number, y: number) => post<DocxEdit>(`/api/docx-edit/${session}/select-word`, { page, x, y }),
  selectAll: (session: number) => post<DocxEdit>(`/api/docx-edit/${session}/select-all`),
  type: (session: number, text: string) => post<DocxEdit>(`/api/docx-edit/${session}/type`, { text }),
  key: (session: number, key: string, shift: boolean, ctrl: boolean) => post<DocxEdit>(`/api/docx-edit/${session}/key`, { key, shift, ctrl }),
  format: (session: number, kind: string, value: string) => post<DocxEdit>(`/api/docx-edit/${session}/format`, { kind, value }),
  undo: (session: number) => post<DocxEdit>(`/api/docx-edit/${session}/undo`),
  redo: (session: number) => post<DocxEdit>(`/api/docx-edit/${session}/redo`),
  table: (session: number, op: string, value?: string) => post<DocxEdit>(`/api/docx-edit/${session}/table`, { op, value }),
  object: (session: number, op: string, value?: string) => post<DocxEdit>(`/api/docx-edit/${session}/object`, { op, value }),
  insertPicture: (session: number, uploadId: string) => post<DocxEdit>(`/api/docx-edit/${session}/insert-picture`, { uploadId }),
  render: (session: number, page: number, scale: number) => get<ArrayBuffer>(`/api/docx-edit/${session}/render${qs({ page, scale })}`),
  saveVersion: (session: number) => post<DocumentVersion>(`/api/docx-edit/${session}/save`),
};

export const pptxEdit = {
  open: (id: number) => post<DocxEdit>("/api/pptx-edit/open", { id }),
  close: (session: number) => del<void>(`/api/pptx-edit/${session}`),
  click: (session: number, page: number, x: number, y: number, extend: boolean) => post<DocxEdit>(`/api/pptx-edit/${session}/click`, { page, x, y, extend }),
  selectWord: (session: number, page: number, x: number, y: number) => post<DocxEdit>(`/api/pptx-edit/${session}/select-word`, { page, x, y }),
  selectAll: (session: number) => post<DocxEdit>(`/api/pptx-edit/${session}/select-all`),
  type: (session: number, text: string) => post<DocxEdit>(`/api/pptx-edit/${session}/type`, { text }),
  key: (session: number, key: string, shift: boolean, ctrl: boolean) => post<DocxEdit>(`/api/pptx-edit/${session}/key`, { key, shift, ctrl }),
  format: (session: number, kind: string, value: string) => post<DocxEdit>(`/api/pptx-edit/${session}/format`, { kind, value }),
  undo: (session: number) => post<DocxEdit>(`/api/pptx-edit/${session}/undo`),
  redo: (session: number) => post<DocxEdit>(`/api/pptx-edit/${session}/redo`),
  slideInsert: (session: number, at: number) => post<DocxEdit>(`/api/pptx-edit/${session}/slide/insert`, { at }),
  slideDuplicate: (session: number, pages: number[]) => post<DocxEdit>(`/api/pptx-edit/${session}/slide/duplicate`, { pages }),
  slideDelete: (session: number, pages: number[]) => post<DocxEdit>(`/api/pptx-edit/${session}/slide/delete`, { pages }),
  slideMove: (session: number, pages: number[], to: number) => post<DocxEdit>(`/api/pptx-edit/${session}/slide/move`, { pages, to }),
  slideHide: (session: number, pages: number[]) => post<DocxEdit>(`/api/pptx-edit/${session}/slide/hide`, { pages }),
  table: (session: number, op: string, value?: string) => post<DocxEdit>(`/api/pptx-edit/${session}/table`, { op, value }),
  object: (session: number, op: string, value?: string) => post<DocxEdit>(`/api/pptx-edit/${session}/object`, { op, value }),
  insertPicture: (session: number, uploadId: string) => post<DocxEdit>(`/api/pptx-edit/${session}/insert-picture`, { uploadId }),
  render: (session: number, page: number, scale: number, prompts?: Record<string, string>) =>
    post<ArrayBuffer>(`/api/pptx-edit/${session}/render`, { page, scale, prompts }),
  saveVersion: (session: number) => post<DocumentVersion>(`/api/pptx-edit/${session}/save`),
};

export const pdfEdit = {
  open: (id: number) => post<EditState>("/api/pdf-edit/open", { id }),
  close: (session: number) => del<void>(`/api/pdf-edit/${session}`),
  rotate: (session: number, pages: number[], degrees: number) => post<EditState>(`/api/pdf-edit/${session}/rotate`, { pages, degrees }),
  delete: (session: number, pages: number[]) => post<EditState>(`/api/pdf-edit/${session}/delete`, { pages }),

  move: (session: number, pages: number[], to: number) => post<EditState>(`/api/pdf-edit/${session}/move`, { pages, to }),
  insertBlank: (session: number, at: number) => post<EditState>(`/api/pdf-edit/${session}/insert-blank`, { at }),

  insertPdf: async (session: number, at: number): Promise<EditState | null> => {
    const uploadId = await pickPdfPath();
    if (!uploadId) return null;
    return post<EditState>(`/api/pdf-edit/${session}/insert-pdf`, { at, uploadId });
  },

  addContent: async (session: number, pages: number[], spec: AddSpec): Promise<EditState | null> => {
    let uploadId: string | undefined;
    if (spec.kind === "image") {
      const picked = await pickImagePath();
      if (!picked) return null;
      uploadId = picked;
    }
    return post<EditState>(`/api/pdf-edit/${session}/add-content`, { pages, spec, uploadId });
  },
  pageItems: (session: number, page: number, all: boolean) => get<PageItems>(`/api/pdf-edit/${session}/page-items${qs({ page, all })}`),
  itemText: (session: number, page: number, kind: ItemKind, index: number, text: string, format: TextFormat) =>
    post<EditState>(`/api/pdf-edit/${session}/item/text`, { page, kind, index, text, format }),
  itemDelete: (session: number, page: number, kind: ItemKind, index: number) =>
    post<EditState>(`/api/pdf-edit/${session}/item/delete`, { page, kind, index }),
  itemPlace: (session: number, page: number, kind: ItemKind, index: number, rect: [number, number, number, number]) =>
    post<EditState>(`/api/pdf-edit/${session}/item/place`, { page, kind, index, rect }),

  imageReplace: async (session: number, page: number, kind: ItemKind, index: number): Promise<EditState | null> => {
    const uploadId = await pickImagePath();
    if (!uploadId) return null;
    return post<EditState>(`/api/pdf-edit/${session}/item/replace-image`, { page, kind, index, uploadId });
  },
  addTextAt: (session: number, page: number, rect: [number, number, number, number], text: string, format: TextFormat) =>
    post<EditState>(`/api/pdf-edit/${session}/add-text`, { page, rect, text, format }),

  addImageAt: async (session: number, page: number, rect: [number, number, number, number]): Promise<EditState | null> => {
    const uploadId = await pickImagePath();
    if (!uploadId) return null;
    return post<EditState>(`/api/pdf-edit/${session}/add-image`, { page, rect, uploadId });
  },
  forensic: (session: number, recipient: string, note: string, strength: number) =>
    post<{ state: EditState; delivery: { id: number; recipient: string } }>(`/api/pdf-edit/${session}/forensic`, { recipient, note, strength }),
  forensicBatch: (session: number, recipients: string[], note: string, strength: number) =>
    post<{ folder: string | null; batch?: string | null; made: { id: number; recipient: string; name: string }[]; failed: [string, string][] }>(`/api/pdf-edit/${session}/forensic-batch`, { recipients, note, strength }),
  downloadForensicBatch: async (session: number, batch: string): Promise<string> => {
    const res = await fetch(`/api/pdf-edit/${session}/forensic-batch/${encodeURIComponent(batch)}/download`);
    if (!res.ok) throw new Error((await res.text().catch(() => "")) || `${res.status} ${res.statusText}`);
    const blob = await res.blob();
    const name = "forensic-copies.zip";
    saveBlob(blob, name);
    return name;
  },
  protect: (session: number, openPassword: string, ownerPassword: string, allowPrint: boolean, allowCopy: boolean, allowEdit: boolean) =>
    post<EditState>(`/api/pdf-edit/${session}/protect`, { openPassword: openPassword || null, ownerPassword: ownerPassword || null, allowPrint, allowCopy, allowEdit }),
  undo: (session: number) => post<EditState>(`/api/pdf-edit/${session}/undo`),
  redo: (session: number) => post<EditState>(`/api/pdf-edit/${session}/redo`),
  render: (session: number, page: number, scale: number) => get<ArrayBuffer>(`/api/pdf-edit/${session}/render${qs({ page, scale })}`),

  saveVersion: (session: number) => post<DocumentVersion>(`/api/pdf-edit/${session}/save`),

  extract: async (session: number, pages: number[]): Promise<string> => {
    const res = await fetch(`/api/pdf-edit/${session}/extract`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ pages }),
    });
    if (!res.ok) throw new Error((await res.text().catch(() => "")) || `${res.status} ${res.statusText}`);
    const blob = await res.blob();
    const cd = res.headers.get("content-disposition") ?? "";
    const m = /filename\*=UTF-8''([^;]+)/i.exec(cd);
    const name = m ? decodeURIComponent(m[1]) : `extract-${pages.length}.pdf`;
    saveBlob(blob, name);
    return name;
  },
};

export interface ShowInfo {
  slide: number;
  slides: number;
  slideW: number;
  slideH: number;
  position: number;
  total: number;
  steps: number;
  step: number;
  playing: boolean;
  transition: number;
  stepDuration: number;
  ended: boolean;
  notes: string;
}

export const showApi = {
  open: (id: number, edit: number | null, start: number) => post<ShowInfo & { session: number }>("/api/show/open", { id, edit, start }),
  close: (session: number) => del<void>(`/api/show/${session}`),
  next: (session: number) => post<ShowInfo>(`/api/show/${session}/next`),
  prev: (session: number) => post<ShowInfo>(`/api/show/${session}/prev`),
  stepDone: (session: number) => post<ShowInfo>(`/api/show/${session}/step-done`),
  goto: (session: number, slide: number) => post<ShowInfo>(`/api/show/${session}/goto`, { slide }),
  transitionPack: (session: number, scale: number, frames: number) => get<ArrayBuffer>(`/api/show/${session}/transition-pack${qs({ scale, frames })}`),
  stepPack: (session: number, scale: number, frames: number) => get<ArrayBuffer>(`/api/show/${session}/step-pack${qs({ scale, frames })}`),
  prefetch: (session: number, scale: number) => post<void>(`/api/show/${session}/prefetch`, { scale }),
  frame: (session: number, phase: "transition" | "step" | "static", t: number, scale: number) =>
    get<ArrayBuffer>(`/api/show/${session}/frame${qs({ phase, t, scale })}`),
};

export function onScan(handlers: {
  started?: () => void;
  progress?: (r: ScanReport) => void;
  listed?: (r: ScanReport) => void;
  indexing?: (done: number, total: number) => void;
  finished?: (r: ScanReport) => void;
  error?: (msg: string) => void;
}): Promise<UnlistenFn[]> {
  return Promise.resolve([
    onEvent<ScanReport>("scan-listed", (r) => handlers.listed?.(r)),
    onEvent<{ done: number; total: number }>("index-progress", (p) => handlers.indexing?.(p.done, p.total)),
    onEvent("scan-started", () => handlers.started?.()),
    onEvent<ScanReport>("scan-progress", (r) => handlers.progress?.(r)),
    onEvent<ScanReport>("scan-finished", (r) => handlers.finished?.(r)),
    onEvent<string>("scan-error", (msg) => handlers.error?.(msg)),
  ]);
}

export function pngToUrl(buf: ArrayBuffer): string | null {
  return buf.byteLength === 0 ? null : URL.createObjectURL(new Blob([buf], { type: "image/png" }));
}

export async function confirmAction(message: string): Promise<boolean> {
  return window.confirm(message);
}

export function onModelDownload(handler: (p: { id: string; done: number; total: number }) => void): UnlistenFn {
  return onEvent<{ id: string; done: number; total: number }>("model-download", handler);
}

export function onEmbed(handlers: { progress: (done: number, total: number) => void; finished: (error: string | null) => void }): UnlistenFn[] {
  return [
    onEvent<{ done: number; total: number }>("embed-progress", (p) => handlers.progress(p.done, p.total)),
    onEvent<{ error: string | null }>("embed-finished", (p) => handlers.finished(p.error ?? null)),
  ];
}
