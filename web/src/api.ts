// HTTP client for xms-server. All operations are addressed by opaque ids; the browser never
// lists or chooses server filesystem paths.
import { onEvent, type UnlistenFn } from "./events";
import type { Collection, DeleteResult, Doc, IndexLimits, LibraryStats, ScanReport, SearchHit, Tag, UploadResult } from "./types";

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

export const api = {
  // ---- collections (workspaces) ----
  listCollections: () => get<Collection[]>("/api/collections"),
  createCollection: (name: string, description = "") => post<Collection>("/api/collections", { name, description }),
  updateCollection: (id: number, body: { name?: string; description?: string }) => patch<Collection>(`/api/collections/${id}`, body),
  deleteCollection: (id: number) => del<void>(`/api/collections/${id}`),
  uploadFiles: async (collectionId: number, files: File[]): Promise<UploadResult> => {
    const fd = new FormData();
    for (const f of files) fd.append("file", f, f.name);
    const res = await fetch(`/api/collections/${collectionId}/upload`, { method: "POST", body: fd });
    if (!res.ok) throw new Error((await res.text().catch(() => "")) || `${res.status} ${res.statusText}`);
    return (await res.json()) as UploadResult;
  },

  // ---- search & documents ----
  stats: () => get<LibraryStats>("/api/stats"),
  search: (text: string, tags: string[], ext: string | null, collectionId: number | null, limit: number, offset: number, sort: string | null = null, desc = false) =>
    post<SearchHit[]>("/api/search", { text, tags, ext, collectionId, limit, offset, sort, desc }),
  touchDocument: (id: number) => post<void>(`/api/documents/${id}/touch`),
  countDocuments: (collectionId?: number | null) => get<number>(`/api/documents/count${qs({ collectionId })}`),
  getDocument: (id: number) => get<Doc | null>(`/api/documents/${id}`),
  getContent: (id: number) => get<string>(`/api/documents/${id}/content`),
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

  // ---- tags ----
  listTags: () => get<Tag[]>("/api/tags"),
  tagDocument: (id: number, name: string) => post<void>(`/api/documents/${id}/tags`, { name }),
  untagDocument: (id: number, name: string) => del<void>(`/api/documents/${id}/tags${qs({ name })}`),

  // ---- settings ----
  getIndexLimits: () => get<IndexLimits>("/api/settings/index-limits"),
  setIndexLimits: (limits: IndexLimits) => put<IndexLimits>("/api/settings/index-limits", limits),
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
