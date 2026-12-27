// HTTP client for xms-server. All operations are addressed by opaque ids; the browser never
// lists or chooses server filesystem paths.
import { onEvent, type UnlistenFn } from "./events";
import type { Doc, EditAnswer, MarkState, WatermarkPlan, LlmStatus, Passage, ScanReport, GridCell, GridMatch, GridSheet, PageLayer, SearchHit, Tag, Collection, UploadResult, DeleteResult } from "./types";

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

export const api = {
  // ---- collections (CMS content management) ----
  listCollections: () => get<Collection[]>("/api/collections"),
  createCollection: (name: string, description = "") => post<Collection>("/api/collections", { name, description }),
  updateCollection: (id: number, patchBody: { name?: string; description?: string }) => patch<Collection>(`/api/collections/${id}`, patchBody),
  deleteCollection: (id: number) => del<void>(`/api/collections/${id}`),
  uploadFiles: async (collectionId: number, files: File[]): Promise<UploadResult> => {
    const fd = new FormData();
    for (const f of files) fd.append("file", f, f.name);
    const res = await fetch(`/api/collections/${collectionId}/upload`, { method: "POST", body: fd });
    if (!res.ok) throw new Error((await res.text().catch(() => "")) || `${res.status} ${res.statusText}`);
    return (await res.json()) as UploadResult;
  },

  // ---- search & documents ----
  search: (text: string, tags: string[], ext: string | null, collectionId: number | null, limit: number, offset: number, sort: string | null = null, desc = false) =>
    post<SearchHit[]>("/api/search", { text, tags, ext, collectionId, limit, offset, sort, desc }),
  touchDocument: (id: number) => post<void>(`/api/documents/${id}/touch`),
  countDocuments: (collectionId?: number | null) => get<number>(`/api/documents/count${qs({ collectionId })}`),
  formatCounts: () => get<[string, number][]>("/api/documents/format-counts"),
  statusCounts: () => get<[string, number][]>("/api/documents/status-counts"),
  getDocument: (id: number) => get<Doc | null>(`/api/documents/${id}`),
  getContent: (id: number) => get<string>(`/api/documents/${id}/content`),
  getContentPages: (id: number) => get<string[]>(`/api/documents/${id}/content/pages`),
  getThumbnail: (id: number) => get<ArrayBuffer>(`/api/documents/${id}/thumbnail`),
  gridMeta: (id: number) => get<GridSheet[]>(`/api/documents/${id}/grid/meta`),
  gridCells: (id: number, sheet: number, r0: number, r1: number, c0: number, c1: number) =>
    get<GridCell[]>(`/api/documents/${id}/grid/cells${qs({ sheet, r0, r1, c0, c1 })}`),
  gridFind: (id: number, query: string, caseSensitive: boolean) => get<GridMatch[]>(`/api/documents/${id}/grid/find${qs({ query, caseSensitive })}`),
  pageLayer: (id: number, page: number) => get<PageLayer>(`/api/documents/${id}/page-layer${qs({ page })}`),
  renderPreview: (id: number, page: number, scale: number) => get<ArrayBuffer>(`/api/documents/${id}/render${qs({ page, scale })}`),
  /** browser downloads the original file; the server owns its storage path */
  openDocument: (id: number) => {
    window.open(`/api/documents/${id}/file`, "_blank");
    return Promise.resolve();
  },
  deleteDocument: (id: number) => del<void>(`/api/documents/${id}`),
  deleteDocuments: (ids: number[]) => post<DeleteResult>("/api/documents/delete", { ids }),
  /** converts an Office document on the server and downloads the resulting PDF */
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
  unlockPdf: (id: number, password: string) => post<void>(`/api/documents/${id}/unlock`, { password }),

  // ---- tags ----
  listTags: () => get<Tag[]>("/api/tags"),
  tagDocument: (id: number, name: string) => post<void>(`/api/documents/${id}/tags`, { name }),
  untagDocument: (id: number, name: string) => del<void>(`/api/documents/${id}/tags${qs({ name })}`),
  deleteTag: (id: number) => del<void>(`/api/tags/${id}`),

  // ---- search history ----
  searchHistory: (filter: string, limit = 8) => get<string[]>(`/api/search/history${qs({ filter, limit })}`),
  searchHistoryAdd: (query: string) => post<void>("/api/search/history", { query }),
  searchHistoryDelete: (query: string) => del<void>(`/api/search/history${qs({ query })}`),
  searchHistoryClear: () => del<void>("/api/search/history"),

  // ---- misc ----
  startScan: () => post<boolean>("/api/scan"),
  isScanning: () => get<boolean>("/api/scan/status"),
  listFonts: () => get<string[]>("/api/fonts"),

  // ---- AI / Q&A placeholders (server-side module not implemented yet) ----
  llmStatus: () => get<LlmStatus>("/api/llm/status"),
  ask: (id: number, question: string, lang: string) => post<{ passages: Passage[]; text: string }>("/api/ask", { id, question, lang }),
  askDocument: (id: number, docId: number, question: string, lang: string) => post<{ passages: Passage[]; text: string }>("/api/ask/document", { id, docId, question, lang }),
  askCancel: () => post<void>("/api/ask/cancel"),
  planEdit: (request: string, history: [string, string][], marks: MarkState[]) => post<EditAnswer>("/api/edit-ai/plan", { request, history, marks }),
  applyWatermark: (id: number, plan: WatermarkPlan) => post<string>("/api/edit-ai/watermark", { id, plan }),
};

/** Progress of model downloads (future model module). */
export function onModelDownload(h: (p: { id: string; done: number; total: number }) => void): Promise<UnlistenFn> {
  return Promise.resolve(onEvent<{ id: string; done: number; total: number }>("model-download", h));
}

/** Vectors being made for the documents' text: progress, and the end of a run. */
export function onEmbed(h: { progress: (done: number, total: number) => void; finished: (error: string | null) => void }): Promise<UnlistenFn[]> {
  return Promise.resolve([
    onEvent<{ done: number; total: number }>("embed-progress", (p) => h.progress(p.done, p.total)),
    onEvent<{ error: string | null }>("embed-finished", (p) => h.finished(p.error)),
  ]);
}

/** The passages found for question `id`, then its answer piece by piece. */
export function onAsk(handlers: { keywords?: (id: number, words: string[], semantic: boolean) => void; sources: (id: number, passages: Passage[]) => void; token: (id: number, text: string) => void }): Promise<UnlistenFn[]> {
  return Promise.resolve([
    onEvent<{ id: number; keywords: string[]; semantic: boolean }>("ask-keywords", (p) => handlers.keywords?.(p.id, p.keywords, p.semantic)),
    onEvent<{ id: number; passages: Passage[] }>("ask-sources", (p) => handlers.sources(p.id, p.passages)),
    onEvent<{ id: number; text: string }>("ask-token", (p) => handlers.token(p.id, p.text)),
  ]);
}

/** Editing pictures is not wired to a browser upload flow yet; returns null instead of touching server paths. */
export async function pickImagePath(): Promise<string | null> {
  return null;
}

/** State of a PDF page-editing session after any change. */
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
  insertPicture: (session: number, path: string) => post<DocxEdit>(`/api/docx-edit/${session}/insert-picture`, { path }),
  render: (session: number, page: number, scale: number) => get<ArrayBuffer>(`/api/docx-edit/${session}/render${qs({ page, scale })}`),
  saveAs: (session: number) => post<string | null>(`/api/docx-edit/${session}/save-as`),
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
  insertPicture: (session: number, path: string) => post<DocxEdit>(`/api/pptx-edit/${session}/insert-picture`, { path }),
  render: (session: number, page: number, scale: number, prompts?: Record<string, string>) =>
    post<ArrayBuffer>(`/api/pptx-edit/${session}/render`, { page, scale, prompts }),
  saveAs: (session: number) => post<string | null>(`/api/pptx-edit/${session}/save-as`),
};

export const pdfEdit = {
  open: (id: number) => post<EditState>("/api/pdf-edit/open", { id }),
  close: (session: number) => del<void>(`/api/pdf-edit/${session}`),
  rotate: (session: number, pages: number[], degrees: number) => post<EditState>(`/api/pdf-edit/${session}/rotate`, { pages, degrees }),
  delete: (session: number, pages: number[]) => post<EditState>(`/api/pdf-edit/${session}/delete`, { pages }),
  move: (session: number, pages: number[], to: number) => post<EditState>(`/api/pdf-edit/${session}/move`, { pages, to }),
  insertBlank: (session: number, at: number) => post<EditState>(`/api/pdf-edit/${session}/insert-blank`, { at }),
  insertPdf: (session: number, at: number, path?: string) => post<EditState | null>(`/api/pdf-edit/${session}/insert-pdf`, { at, path }),
  addContent: (session: number, pages: number[], spec: AddSpec) => post<EditState | null>(`/api/pdf-edit/${session}/add-content`, { pages, spec }),
  pageItems: (session: number, page: number, all: boolean) => get<PageItems>(`/api/pdf-edit/${session}/page-items${qs({ page, all })}`),
  itemText: (session: number, page: number, kind: ItemKind, index: number, text: string, format: TextFormat) =>
    post<EditState>(`/api/pdf-edit/${session}/item/text`, { page, kind, index, text, format }),
  itemDelete: (session: number, page: number, kind: ItemKind, index: number) =>
    post<EditState>(`/api/pdf-edit/${session}/item/delete`, { page, kind, index }),
  itemPlace: (session: number, page: number, kind: ItemKind, index: number, rect: [number, number, number, number]) =>
    post<EditState>(`/api/pdf-edit/${session}/item/place`, { page, kind, index, rect }),
  imageReplace: (session: number, page: number, kind: ItemKind, index: number, path?: string) =>
    post<EditState | null>(`/api/pdf-edit/${session}/item/replace-image`, { page, kind, index, path }),
  addTextAt: (session: number, page: number, rect: [number, number, number, number], text: string, format: TextFormat) =>
    post<EditState>(`/api/pdf-edit/${session}/add-text`, { page, rect, text, format }),
  addImageAt: (session: number, page: number, rect: [number, number, number, number], path?: string) =>
    post<EditState | null>(`/api/pdf-edit/${session}/add-image`, { page, rect, path }),
  forensic: (session: number, recipient: string, note: string, strength: number) =>
    post<{ state: EditState; delivery: { id: number; recipient: string } }>(`/api/pdf-edit/${session}/forensic`, { recipient, note, strength }),
  forensicBatch: (session: number, recipients: string[], note: string, strength: number, folder?: string) =>
    post<{ folder: string | null; made: { id: number; recipient: string; output: string }[]; failed: [string, string][] }>(`/api/pdf-edit/${session}/forensic-batch`, { recipients, note, strength, folder }),
  protect: (session: number, openPassword: string, ownerPassword: string, allowPrint: boolean, allowCopy: boolean, allowEdit: boolean) =>
    post<EditState>(`/api/pdf-edit/${session}/protect`, { openPassword: openPassword || null, ownerPassword: ownerPassword || null, allowPrint, allowCopy, allowEdit }),
  undo: (session: number) => post<EditState>(`/api/pdf-edit/${session}/undo`),
  redo: (session: number) => post<EditState>(`/api/pdf-edit/${session}/redo`),
  render: (session: number, page: number, scale: number) => get<ArrayBuffer>(`/api/pdf-edit/${session}/render${qs({ page, scale })}`),
  saveAs: (session: number, path?: string) => post<string | null>(`/api/pdf-edit/${session}/save-as`, { path }),
  extract: (session: number, pages: number[], path?: string) => post<string | null>(`/api/pdf-edit/${session}/extract`, { pages, path }),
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
