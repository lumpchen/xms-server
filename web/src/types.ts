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
