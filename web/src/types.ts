export interface IndexLimits {
  largeFileMb: number;
  partialPages: number;
  ooxmlHeadMb: number;
}

export interface Collection {
  id: number;
  name: string;
  description: string;
  documentCount: number;
  createdAt: number;
  updatedAt: number;
}

export interface UploadedFile {
  name: string;
  size: number;
}

export interface UploadResult {
  saved: UploadedFile[];
  collectionId: number;
}

export interface UploadEntry {
  file: File;

  path: string;
}

export interface FolderFile {
  file: File;

  path: string;

  ext: string;
}

export interface DeleteResult {
  deleted: number[];
  failed: string[];
}

export interface LibraryStats {
  documents: number;
  bytes: number;
  collections: number;
}

export interface Doc {
  id: number;
  collectionId: number | null;
  name: string;
  ext: string;
  size: number;
  mtime: number;
  title: string | null;
  author: string | null;
  created: string | null;
  modified: string | null;
  pages: number | null;
  status: string;
  error: string | null;
  indexedAt: number;
  tags: string[];
}

export interface Tag {
  id: number;
  name: string;
  color: string | null;
  count: number;
}

export interface SearchHit {
  doc: Doc;
  snippet: string | null;
  page?: number | null;
}

export interface ScanReport {
  added: number;
  updated: number;
  unchanged: number;
  removed: number;
  failed: number;
}

export interface FontFaceInfo {
  family: string;
  subfamily: string;
  fullName: string | null;
  weight: number | null;
  italic: boolean;
}

export interface FontFileInfo {
  name: string;
  size: number;
  modified: number;
  format: string;
  faces: FontFaceInfo[];
}

export type ConflictPolicy = "rename" | "overwrite" | "version";

export interface ConflictItem {
  name: string;
  path: string;
}

export interface ConflictCheckResult {
  conflicts: ConflictItem[];
}

export interface DocumentVersion {
  id: number | null;
  version: number;
  name: string;
  size: number;
  createdAt: number;
  current: boolean;
}

export interface BatchResult {
  folder: string | null;
  batch?: string | null;
  made: { id: number; recipient: string; name: string }[];
  failed: [string, string][];
}

export interface EmbedConfigView {
  enabled: boolean;
  model: string | null;
}

export interface EmbedModelInfo {
  id: string;
  name: string;
  desc: string;
  size: number;
  downloaded: boolean;
  active: boolean;
  custom: boolean;
}

export interface EmbedStatus {
  model: string | null;
  done: number;
  total: number;
  running: boolean;
  enabled: boolean;
  ready: boolean;
}

export type SearchMode = "auto" | "keyword" | "semantic" | "hybrid";

export interface ApiView {
  provider: string;
  baseUrl: string;
  model: string;
  hasKey: boolean;
}

export interface LlmConfigView {
  mode: "local" | "api";
  model: string | null;
  api: ApiView;
}

export interface LlmConfigInput {
  mode: "local" | "api";
  model: string | null;
  api: { provider: string; baseUrl: string; model: string; key?: string };
}

export interface LlmStatus {
  backend: "local" | "api";
  label: string;
  ready: boolean;
  host: string | null;
}

export interface AskPassage {
  docId: number;
  name: string;
  page: number | null;
  text: string;
}

export interface AskAnswer {
  passages: AskPassage[];
  text: string;
}
