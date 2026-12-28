# xms-server

**xms 的 Browser/Server（BS）内容管理系统（CMS）**：浏览器前端 + Rust HTTP 服务端，核心文档处理复用共享库 [xms-core](../xms-core)。

- 服务端：Rust（`axum` + `tokio`）+ `xms-core`（索引/提取/全文搜索/预览等核心能力）
- 前端：React 19 + TypeScript + Vite
- 数据：`xms-core` 库 `data/library.db`、CMS 库 `data/cms.db`、受管内容存储 `data/content/`

> 设计原则：浏览器只操作不透明 ID（`collectionId`、`documentId`）和上传的字节流，**不提供任何服务器目录浏览/服务器路径选择接口**。服务端存储位置、扫描来源和配置都由服务端自己管理。

## 服务端模块划分（隔离设计）

```
crates/xms-server/src/
├─ main.rs            启动入口：加载配置、初始化各模块与后台任务、启动 HTTP
├─ config.rs          服务端配置（监听地址、数据目录、上传大小上限等）
├─ app.rs             组合根：装配各模块路由 + 前端静态资源托管
├─ context.rs         AppContext（依赖容器）与 with_library 辅助
├─ error.rs           统一 ApiError / run_blocking
├─ events.rs          事件总线 + GET /api/events（SSE）
├─ routes_util.rs     占位路由辅助
├─ jobs/              后台任务
│  ├─ scanner.rs      增量扫描、清理、进度事件
│  └─ watch.rs        文件监听（可关闭）
└─ modules/
   ├─ content/        CMS 内容管理领域（独立数据库 + 受管存储）
   │  ├─ model.rs         Collection / Upload / Delete DTO
   │  ├─ repository.rs    CollectionRepository trait + SQLite 实现（cms.db）
   │  ├─ storage.rs       ContentStorage trait + LocalContentStorage 实现
   │  ├─ service.rs       ContentService：内容库 CRUD、上传、删除、索引联动
   │  └─ routes.rs        HTTP 控制器（薄层）
   ├─ library/        文档检索 / 预览 / 标签（基于 xms-core）
   │  ├─ dto.rs           对外 DTO（隐藏服务器路径/source id/hash）
   │  ├─ documents.rs     搜索、详情、正文、下载、导出、解锁、搜索历史
   │  ├─ preview.rs       缩略图、页面渲染、文本层、Excel 网格
   │  └─ tags.rs          标签
   ├─ settings.rs     索引限制、只读字体列表
   ├─ jobs_api.rs     扫描触发/状态
   ├─ health.rs       健康检查
   ├─ ai.rs           问答/模型模块占位（501）
   └─ editing.rs      PDF/Word/PPT 编辑与放映模块占位（501）
```

前端（`web/`）同样按职责分层：`api.ts`（HTTP 客户端）、`events.ts`（SSE）、`App.tsx`（内容库工作台）、`components/`（列表、详情预览、内容库管理等）。

## 快速开始

环境要求：Rust 1.95+、Node.js 22+、CMake、C/C++ 工具链（首次构建需联网拉取依赖）。

### 1. 启动服务端

```sh
cargo run -p xms-server
# 默认监听 http://127.0.0.1:8787，数据目录 ./data
```

首次编译含文档渲染库（PDF / Word / PPT / Excel）耗时较长；只跑文本类内容管理与检索可先使用最小 feature：

```sh
cargo run -p xms-server --no-default-features
```

常用参数：`--bind 127.0.0.1:8787`、`--data-dir ./data`、`--db ./data/library.db`、`--web-dir web/dist`、`--no-watch`。
常用环境变量：`XMS_BIND`、`XMS_DATA_DIR`、`XMS_DB`、`XMS_WEB_DIR`、`XMS_MAX_UPLOAD_MB`（默认 512）。

### 2. 前端

```sh
cd web
npm install
npm run build        # 构建到 web/dist，由服务端直接托管
npm run dev          # 开发模式 http://127.0.0.1:5173，/api 代理到 8787
```

打开 http://127.0.0.1:8787 即可使用。

### 3. 快速验证

```sh
curl http://127.0.0.1:8787/api/collections
curl -X POST http://127.0.0.1:8787/api/collections \
  -H 'content-type: application/json' -d '{"name":"Reports","description":"月度报告"}'
curl -X POST http://127.0.0.1:8787/api/collections/1/upload -F 'file=@README.md'
curl -X POST http://127.0.0.1:8787/api/search \
  -H 'content-type: application/json' -d '{"text":"xms","tags":[],"limit":20,"offset":0}'
```

## 当前功能（CMS 基础）

- **内容库（Collection）**：创建 / 重命名 / 删除，文档计数；启动时自动创建默认内容库 `Library`
- **上传**：按钮选择客户端本地文件或拖拽上传到当前内容库；支持文件夹按格式批量上传；同名文件可提示选择自动重命名 / 覆盖已有文件 / 创建新版本；服务端清洗文件名、保存到受管存储并自动建索引
- **文档版本**：同名文件选择“创建新版本”时，旧内容归档到 `data/content/versions/<document-id>/`，保留历史版本可下载查看
- **检索与浏览**：按内容库 / 标签 / 类型 / 关键词（文件名、标题、正文，支持中文）筛选，排序、分页
- **预览与信息**：缩略图、页面渲染、Markdown/文本预览、Excel 网格、PDF 解锁、文档详情
- **标签**：打标签 / 去标签 / 删除标签
- **下载与删除**：按文档 ID 下载原件；删除文档会同时清理服务端受管存储文件与索引
- **任务进度**：扫描 / 索引进度通过 SSE 推送
- **设置**：语言切换、索引限制、存储统计、字体管理（上传/删除 .ttf/.otf/.ttc/.otc 字体并加载到文档渲染器）

## 安全与边界（BS 设计重点）

- **无服务器目录浏览**：已移除 `/api/fs/list`、任何服务器路径选择器、`/api/sources` 等暴露服务器路径的接口
- **客户端只提交字节与 ID**：上传只提交文件内容与目标 `collectionId`；下载/删除/预览只使用 `documentId`
- **对外 DTO 不含服务器路径**：`DocumentDto` 只包含 `id / collectionId / 名称 / 类型 / 大小 / 状态 / 标签` 等字段
- **存储隔离**：
  - CMS 元数据使用独立 `cms.db`（不与 `xms-core` 的 `library.db` 混表）
  - 内容文件保存在 `<data-dir>/content/collections/<collection-id>/`
  - 每次上传/删除触发扫描与索引同步，删除前校验路径必须位于受管存储根内
- **模块依赖**：`content` 依赖 `CollectionRepository` 与 `ContentStorage` 抽象；`library` 只依赖 `xms-core` 与对外 DTO；`AppContext` 作为依赖容器

## 后续规划

| 模块 | 说明 |
|---|---|
| 认证与权限 | 登录、角色（管理员/编辑者/只读）、审计日志 |
| 上传增强 | 分块/断点续传、配额、去重、更多文件校验 |
| 文档管理 | 跨内容库移动、批量操作、回收站/恢复、元数据编辑 |
| 编辑与预览 | PDF/Word/PPT 服务端编辑会话、导出任务 |
| 问答与模型 | 本地/在线模型配置仅存服务端，SSE 流式回答 |
| 水印与追溯 | 密钥仅存服务端，文件通过上传接口送入追溯流程 |

详细架构与 API 请见 [docs/architecture.md](docs/architecture.md)。
