# xms-server 架构说明

## 1. 总体架构

```
┌────────────────────────── 浏览器（web/，React + Vite）──────────────────────────┐
│ App.tsx            内容库工作台：Collections / 搜索 / 上传 / 结果列表 / 详情        │
│ components/        Sidebar / CollectionsDialog / ResultList / DetailPane / ...   │
│ api.ts             HTTP 客户端（仅 ID + 字节流，不涉及服务器路径）                  │
│ events.ts          SSE 订阅 /api/events                                          │
└───────────────────────────▲───────────────────────────────▲────────────────────┘
                            │ fetch /api/*                   │ SSE /api/events
┌───────────────────────────┴───────────────────────────────┴────────────────────┐
│ crates/xms-server（axum）                                                       │
│   app.rs       组合根：装配模块路由 + 静态前端托管                                 │
│   context.rs   AppContext（config / events / scanner / content service）          │
│   modules/content  CMS 领域：collections、上传、受管存储、删除                      │
│   modules/library  检索、文档 DTO、预览、标签（基于 xms-core）                     │
│   modules/settings, jobs_api, health, ai(占位), editing(占位)                    │
│   jobs/scanner + watch  后台扫描、清理、文件监听、SSE 进度事件                     │
└───────────────┬───────────────────────────────┬────────────────────────────────┘
                │ CollectionRepository          │ ContentStorage
                │ (SQLite cms.db)               │ (LocalContentStorage)
                ▼                               ▼
        <data-dir>/cms.db              <data-dir>/content/collections/<id>/
                │
                │ xms-core Library（独立 SQLite library.db，通过 xms-core git 依赖）
                ▼
        <data-dir>/library.db          文档索引 / FTS5 / 标签 / 缩略图 / 预览缓存
```

## 2. 模块边界与隔离

### `modules/content`（CMS 领域）
- `model.rs`：内部 `Collection` 行模型；对外 `CollectionView`、`UploadResult`、`DeleteResult`
- `repository.rs`：`CollectionRepository` trait + `SqliteCollectionRepository`（独立 `cms.db`，不依赖 xms-core schema）
- `storage.rs`：`ContentStorage` trait + `LocalContentStorage`（受管存储，负责文件名清洗、重名处理、目录包含校验）
- `service.rs`：`ContentService` 编排用例——内容库 CRUD、上传入库、文档删除（文件 + 索引）、xms-core source 映射
- `routes.rs`：薄 HTTP 控制器，只做参数解析/调用 service/映射错误

依赖方向：`routes → service → (repository, storage, xms-core Library, Scanner)`。

### `modules/library`（文档检索/预览层）
- `dto.rs`：对外 `DocumentDto` / `SearchHitDto`，**不包含服务器路径、内部 source id、hash**
- `documents.rs`：搜索、详情、正文、下载、导出 PDF、解锁、搜索历史
- `preview.rs`：缩略图、页面渲染、文本层、Excel 网格
- `tags.rs`：标签
- 通过 `xms_core::Library::search_in_source(q, source_id)` 支持按内容库过滤（内部把 `collectionId` 解析为 source id）

### `jobs`
- `Scanner`：后台增量扫描、清理、SSE 事件（`scan-started` / `scan-progress` / `scan-listed` / `index-progress` / `scan-finished` / `scan-error`）
- `watch`：监听各内容库目录变化（`--no-watch` 可关闭）

### 占位模块
- `ai`：`/api/ask/*`、`/api/llm/*` → 501
- `editing`：`/api/pdf-edit/*`、`/api/docx-edit/*`、`/api/pptx-edit/*`、`/api/show/*`、`/api/edit-ai/*` → 501

## 3. 安全边界（BS 架构约束）

1. 客户端只操作 `collectionId` / `documentId` / `tagId` 和上传字节流。
2. **不存在**服务器文件系统浏览、任意服务器路径读取/写入接口（已移除 `/api/fs/list`、`/api/sources`、`/api/forensic/trace?path=` 等）。
3. 上传内容写入服务端受管存储：`<data-dir>/content/collections/<collection-id>/`；文件名清洗、路径穿越拒绝、重名自动改名（`name-1.ext`）。
4. 删除文档/内容库前校验文件位于受管存储根内；内容库删除同时清理索引与目录。
5. 下载/导出只返回文件字节流（Content-Disposition），不暴露服务器路径。
6. 服务端默认只监听 `127.0.0.1`；对外部署前需在网关层加认证/权限/审计。

## 4. REST API 一览（`/api`）

### 内容库（CMS）
| 方法 | 路径 | 请求 | 返回 |
|---|---|---|---|
| GET | `/api/collections` | | `CollectionView[]` |
| POST | `/api/collections` | `{ name, description? }` | `CollectionView` |
| GET | `/api/collections/{id}` | | `CollectionView` |
| PATCH | `/api/collections/{id}` | `{ name?, description? }` | `CollectionView` |
| DELETE | `/api/collections/{id}` | | 204（删除文档索引与受管目录） |
| POST | `/api/collections/{id}/upload/check` | `{ files: [{ name, path }] }` | `{ conflicts: [{ name, path }] }` |
| POST | `/api/collections/{id}/upload` | multipart `file`（可多个）、`path` 相对目录、`conflict=rename\|overwrite\|version` | `{ saved, collectionId }` |
| GET | `/api/documents/{id}/versions` | | `VersionView[]`（最新在前） |
| GET | `/api/documents/{id}/versions/{version}/download` | | 下载某版本文件 |
| POST | `/api/documents/delete` | `{ ids }` | `{ deleted, failed }` |
| DELETE | `/api/documents/{id}` | | 204 |

### 检索、文档与标签
| 方法 | 路径 | 说明 |
|---|---|---|
| POST | `/api/search` | `{ text, tags, ext, collectionId?, scope?, limit, offset, sort?, desc }` → `SearchHitDto[]` |
| GET | `/api/documents/count` | `?collectionId=` → 数量 |
| GET | `/api/documents/status-counts` / `format-counts` | 全局状态/类型统计 |
| GET | `/api/documents/{id}` | `DocumentDto \| null` |
| GET | `/api/documents/{id}/content` / `content/pages` | 提取文本 |
| POST | `/api/documents/{id}/touch` | 最近访问 |
| GET | `/api/documents/{id}/file` | 下载原件 |
| POST | `/api/documents/{id}/export-pdf` | 服务端转换后直接返回 PDF 字节流 |
| POST | `/api/documents/{id}/unlock` | `{ password }` 解锁加密 PDF（feature `pdf-edit`） |
| GET | `/api/tags` | 标签列表 |
| POST / DELETE | `/api/documents/{id}/tags` | `{ name }` / `?name=` |
| DELETE | `/api/tags/{id}` | 删除标签 |

### 预览、任务、系统
| 方法 | 路径 | 说明 |
|---|---|---|
| GET | `/api/documents/{id}/thumbnail` | PNG 缩略图 |
| GET | `/api/documents/{id}/render` | `?page=&scale=` PNG 页面 |
| GET | `/api/documents/{id}/page-layer` | `?page=` 文本/图片层 |
| GET | `/api/documents/{id}/grid/meta\|cells\|find` | Excel 网格 |
| POST / GET | `/api/scan`, `/api/scan/status` | 触发扫描 / 扫描状态 |
| GET | `/api/events` | SSE 事件流 |
| GET | `/api/health` | 健康检查（不暴露存储路径） |
| GET / PUT | `/api/settings/index-limits` | 索引限制 |
| GET | `/api/fonts` | 只读字体列表 |
| GET / POST / DELETE | `/api/search/history` | 搜索历史 |

## 5. 数据布局

```
<data-dir>/
├─ library.db                     xms-core 文档索引库（WAL）
├─ cms.db                         CMS 元数据库（collections，WAL）
├─ content/collections/<id>/      受管内容文件（上传文档）
├─ content/versions/<doc-id>/     历史版本归档文件
├─ tmp/exports/                   导出临时文件（用完即删）
└─ models/                        本地模型（预留）
```
