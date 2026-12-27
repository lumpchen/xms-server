import { useEffect, useMemo, useRef, useState, type DragEvent } from "react";
import { api, confirmAction } from "../api";
import { t } from "../i18n";
import type { Collection, SearchHit, Tag } from "../types";
import { collectionColor, dotColor, formatDate, timeAgo, totalBytesLabel } from "../cmsFormat";
import { DocumentIcon } from "./DocumentIcon";
import { Icon } from "./icons";

interface Props {
  collections: Collection[];
  tags: Tag[];
  version: number;
  selectedCollectionId: number | null;
  onSelectCollection: (id: number | null) => void;
  onOpenDocument: (id: number) => void;
  onNewCollection: () => void;
  onDataChanged: () => void | Promise<void>;
  onToast: (kind: "info" | "error", text: string) => void;
}

type SortKey = "modified" | "name" | "size" | "type" | "added";
type DateFilter = "all" | "today" | "7d" | "30d";

const PAGE_SIZE = 10;
const TYPES: { key: string; label: string; ext: string | null }[] = [
  { key: "all", label: "全部", ext: null },
  { key: "pdf", label: "PDF", ext: "pdf" },
  { key: "word", label: "Word", ext: "docx" },
  { key: "excel", label: "Excel", ext: "xlsx" },
  { key: "ppt", label: "PPT", ext: "pptx" },
  { key: "image", label: "图片", ext: "png" },
  { key: "text", label: "文本", ext: "txt" },
];

export function DocumentsPage({ collections, tags, version, selectedCollectionId, onSelectCollection, onOpenDocument, onNewCollection, onDataChanged, onToast }: Props) {
  const [query, setQuery] = useState("");
  const [typeFilter, setTypeFilter] = useState("all");
  const [activeTag, setActiveTag] = useState<string | null>(null);
  const [sortKey, setSortKey] = useState<SortKey>("modified");
  const [sortDesc, setSortDesc] = useState(true);
  const [dateFilter, setDateFilter] = useState<DateFilter>("all");
  const [view, setView] = useState<"list" | "grid">("list");
  const [page, setPage] = useState(1);
  const [hits, setHits] = useState<SearchHit[]>([]);
  const [loading, setLoading] = useState(false);
  const [hasMore, setHasMore] = useState(false);
  const [totalDefault, setTotalDefault] = useState(0);
  const [checked, setChecked] = useState<Set<number>>(new Set());
  const [uploading, setUploading] = useState<number | null>(null);
  const [dragOver, setDragOver] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);
  const seq = useRef(0);

  const ext = TYPES.find((x) => x.key === typeFilter)?.ext ?? null;

  useEffect(() => {
    setPage(1);
    setChecked(new Set());
  }, [selectedCollectionId, query, typeFilter, activeTag, sortKey, sortDesc, dateFilter]);

  useEffect(() => {
    api
      .countDocuments(selectedCollectionId)
      .then(setTotalDefault)
      .catch(() => {});
  }, [selectedCollectionId, version]);

  const sortArg = sortKey === "modified" ? "mtime" : sortKey === "added" ? "added" : sortKey;

  useEffect(() => {
    const mine = ++seq.current;
    setLoading(true);
    const timer = window.setTimeout(async () => {
      try {
        const r = await api.search(query.trim(), activeTag ? [activeTag] : [], ext, selectedCollectionId, PAGE_SIZE, (page - 1) * PAGE_SIZE, sortArg, sortDesc);
        if (mine !== seq.current) return;
        setHits(r);
        setHasMore(r.length === PAGE_SIZE);
      } catch (e) {
        if (mine === seq.current) onToast("error", String(e));
      } finally {
        if (mine === seq.current) setLoading(false);
      }
    }, query ? 180 : 0);
    return () => window.clearTimeout(timer);
  }, [query, activeTag, ext, selectedCollectionId, page, sortArg, sortDesc, version, onToast]);

  const visibleHits = useMemo(() => {
    const now = Date.now() / 1000;
    if (dateFilter === "all") return hits;
    const threshold = dateFilter === "today" ? now - 86400 : dateFilter === "7d" ? now - 86400 * 7 : now - 86400 * 30;
    return hits.filter((h) => h.doc.mtime >= threshold);
  }, [hits, dateFilter]);

  const hasExtraFilters = query.trim() !== "" || typeFilter !== "all" || activeTag != null || dateFilter !== "all";
  const total = hasExtraFilters ? visibleHits.length : totalDefault;
  const pages = hasExtraFilters ? Math.max(1, page + (hasMore ? 1 : 0)) : Math.max(1, Math.ceil(totalDefault / PAGE_SIZE));
  const rangeFrom = visibleHits.length === 0 ? 0 : (page - 1) * PAGE_SIZE + 1;
  const rangeTo = visibleHits.length === 0 ? 0 : rangeFrom + visibleHits.length - 1;

  function resetFilters() {
    setQuery("");
    setTypeFilter("all");
    setActiveTag(null);
    setDateFilter("all");
    setSortKey("modified");
    setSortDesc(true);
    setPage(1);
  }

  async function uploadFiles(files: File[]) {
    if (!files.length || uploading != null) return;
    const target = selectedCollectionId ?? collections[0]?.id;
    if (target == null) {
      onToast("error", t("请先创建一个工作区再上传文件。"));
      return;
    }
    setUploading(files.length);
    try {
      const r = await api.uploadFiles(target, files);
      onToast("info", t("已上传 {n} 个文件，正在建立索引…", { n: r.saved.length }));
      await onDataChanged();
    } catch (e) {
      onToast("error", t("上传失败：{m}", { m: String(e) }));
    } finally {
      setUploading(null);
    }
  }

  const isFileDrag = (e: DragEvent) => Array.from(e.dataTransfer.types ?? []).includes("Files");

  function toggleChecked(id: number) {
    setChecked((s) => {
      const n = new Set(s);
      if (n.has(id)) n.delete(id);
      else n.add(id);
      return n;
    });
  }

  async function removeOne(hit: SearchHit) {
    if (!(await confirmAction(t("删除“{name}”吗？文件会从服务器存储中删除，且无法恢复。", { name: hit.doc.name })))) return;
    try {
      await api.deleteDocument(hit.doc.id);
      onToast("info", t("已删除“{name}”", { name: hit.doc.name }));
      await onDataChanged();
    } catch (e) {
      onToast("error", String(e));
    }
  }

  async function removeChecked() {
    const ids = [...checked];
    if (!ids.length) return;
    if (!(await confirmAction(t("删除选中的 {n} 个文件吗？文件会从服务器存储中删除，且无法恢复。", { n: ids.length })))) return;
    try {
      const r = await api.deleteDocuments(ids);
      setChecked(new Set());
      if (r.failed.length) onToast("error", t("有 {n} 个文件没能删除：", { n: r.failed.length }) + r.failed.slice(0, 3).join("；"));
      else onToast("info", t("已删除 {n} 个文档", { n: r.deleted.length }));
      await onDataChanged();
    } catch (e) {
      onToast("error", String(e));
    }
  }

  const colName = (id: number | null) => collections.find((c) => c.id === id)?.name ?? t("默认工作区");
  const allChecked = visibleHits.length > 0 && visibleHits.every((h) => checked.has(h.doc.id));

  function pageNumbers(): number[] {
    const out: number[] = [];
    const start = Math.max(1, Math.min(page - 2, pages - 4));
    for (let p = start; p <= Math.min(pages, start + 4); p++) out.push(p);
    return out;
  }

  return (
    <div
      className="cms-page cms-docs-page"
      onDragEnter={(e) => {
        if (isFileDrag(e)) {
          e.preventDefault();
          setDragOver(true);
        }
      }}
      onDragOver={(e) => {
        if (isFileDrag(e)) {
          e.preventDefault();
          e.dataTransfer.dropEffect = "copy";
        }
      }}
      onDragLeave={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setDragOver(false);
      }}
      onDrop={(e) => {
        if (!isFileDrag(e)) return;
        e.preventDefault();
        setDragOver(false);
        void uploadFiles(Array.from(e.dataTransfer.files ?? []));
      }}
    >
      {dragOver && (
        <div className="cms-drop-overlay">
          <div className="cms-drop-box">
            <Icon name="upload" size={26} />
            {t("松开鼠标上传文件到工作区")}
          </div>
        </div>
      )}
      <input
        ref={fileRef}
        type="file"
        multiple
        hidden
        onChange={(e) => {
          const fs = e.target.files ? Array.from(e.target.files) : [];
          e.target.value = "";
          void uploadFiles(fs);
        }}
      />

      <div className="cms-page-head">
        <div>
          <h1>{t("文档")}</h1>
          <p className="cms-subtitle">{t("管理和查找你的文档")}</p>
        </div>
        <div className="cms-page-actions">
          <button type="button" className="cms-btn primary" disabled={uploading != null} onClick={() => fileRef.current?.click()}>
            <Icon name="upload" size={16} /> {uploading != null ? t("上传中…") : t("上传")}
          </button>
          <button type="button" className="cms-btn" onClick={onNewCollection}>
            <Icon name="folder" size={16} /> {t("新建工作区")}
          </button>
          <button type="button" className="cms-iconbtn bordered" title={t("刷新")} aria-label={t("刷新")} onClick={() => onDataChanged()}>
            <Icon name="refresh" size={17} />
          </button>
        </div>
      </div>

      <div className="cms-type-pills">
        {TYPES.map((x) => (
          <button key={x.key} type="button" className={"cms-pill" + (typeFilter === x.key ? " on" : "")} onClick={() => setTypeFilter(x.key)}>
            {t(x.label)}
          </button>
        ))}
      </div>

      <div className="cms-docs-layout">
        <aside className="cms-card cms-spaces-card">
          <div className="cms-card-head">
            <h2>{t("我的工作区")}</h2>
            <button type="button" className="cms-iconbtn" onClick={onNewCollection} title={t("新建工作区")} aria-label={t("新建工作区")}>
              <Icon name="plus" size={17} />
            </button>
          </div>
          <ul className="cms-space-list">
            <li>
              <button type="button" className={"cms-space-row" + (selectedCollectionId === null ? " on" : "")} onClick={() => onSelectCollection(null)}>
                <Icon name="folder" size={16} />
                <span>{t("全部文档")}</span>
                <span className="cms-space-count">{totalDefault}</span>
              </button>
            </li>
            {collections.map((c, i) => (
              <li key={c.id}>
                <button type="button" className={"cms-space-row" + (selectedCollectionId === c.id ? " on" : "")} onClick={() => onSelectCollection(c.id)}>
                  <span className="cms-dot" style={{ background: dotColor(i) }} />
                  <span>{c.name}</span>
                  <span className="cms-space-count">{c.documentCount}</span>
                </button>
              </li>
            ))}
          </ul>
          <div className="cms-divider" />
          <div className="cms-card-head">
            <h2>{t("标签")}</h2>
          </div>
          {tags.length === 0 ? (
            <p className="cms-muted cms-small">{t("还没有标签。打开文档后可添加。")}</p>
          ) : (
            <ul className="cms-space-list">
              {tags.map((tag, i) => (
                <li key={tag.id}>
                  <button type="button" className={"cms-space-row" + (activeTag === tag.name ? " on" : "")} onClick={() => setActiveTag(activeTag === tag.name ? null : tag.name)}>
                    <span className="cms-dot" style={{ background: dotColor(i + 3) }} />
                    <span>{tag.name}</span>
                    <span className="cms-space-count">{tag.count}</span>
                  </button>
                </li>
              ))}
            </ul>
          )}
        </aside>

        <section className="cms-card cms-docs-card">
          <div className="cms-docs-toolbar">
            <div className="cms-segmented">
              <button type="button" className={view === "list" ? "on" : ""} onClick={() => setView("list")} aria-label={t("列表视图")} title={t("列表视图")}>
                <Icon name="list" size={16} />
              </button>
              <button type="button" className={view === "grid" ? "on" : ""} onClick={() => setView("grid")} aria-label={t("网格视图")} title={t("网格视图")}>
                <Icon name="grid" size={16} />
              </button>
            </div>
            <select className="cms-select" value={activeTag ?? ""} onChange={(e) => setActiveTag(e.target.value || null)} aria-label={t("标签")}>
              <option value="">{t("全部标签")}</option>
              {tags.map((tag) => (
                <option key={tag.id} value={tag.name}>{tag.name}</option>
              ))}
            </select>
            <select className="cms-select" value={dateFilter} onChange={(e) => setDateFilter(e.target.value as DateFilter)} aria-label={t("修改时间")}>
              <option value="all">{t("修改时间：全部")}</option>
              <option value="today">{t("今天")}</option>
              <option value="7d">{t("最近 7 天")}</option>
              <option value="30d">{t("最近 30 天")}</option>
            </select>
            <div className="cms-toolbar-search">
              <Icon name="search" size={15} />
              <input value={query} onChange={(e) => setQuery(e.target.value)} placeholder={t("在当前范围搜索...")} aria-label={t("在当前范围搜索")} />
            </div>
            {hasExtraFilters && (
              <button type="button" className="cms-linkbtn" onClick={resetFilters}>
                {t("重置")}
              </button>
            )}
            {checked.size > 0 && (
              <button type="button" className="cms-btn danger small" onClick={removeChecked}>
                <Icon name="trash" size={14} /> {t("删除所选 ({n})", { n: checked.size })}
              </button>
            )}
          </div>

          {loading ? (
            <div className="cms-empty"><span className="cms-spinner" /></div>
          ) : visibleHits.length === 0 ? (
            <div className="cms-empty">
              <span className="cms-empty-icon"><Icon name="documents" size={30} /></span>
              <h2>{hasExtraFilters ? t("没有找到匹配的文档") : t("还没有文档")}</h2>
              <p className="cms-muted">{hasExtraFilters ? t("尝试调整筛选条件或搜索关键词。") : t("点击上传或拖入文件到工作区。")}</p>
              {!hasExtraFilters && (
                <button type="button" className="cms-btn primary" onClick={() => fileRef.current?.click()}>
                  <Icon name="upload" size={16} /> {t("上传文件")}
                </button>
              )}
            </div>
          ) : view === "list" ? (
            <div className="cms-table-wrap">
              <table className="cms-table">
                <thead>
                  <tr>
                    <th className="cms-check-col">
                      <input
                        type="checkbox"
                        checked={allChecked}
                        onChange={(e) => setChecked(e.target.checked ? new Set(visibleHits.map((h) => h.doc.id)) : new Set())}
                        aria-label={t("全选")}
                      />
                    </th>
                    <th>
                      <button type="button" className="cms-th-sort" onClick={() => { setSortKey("name"); setSortDesc(false); }}>
                        {t("名称")}
                      </button>
                    </th>
                    <th>{t("位置")}</th>
                    <th>
                      <button type="button" className="cms-th-sort" onClick={() => { setSortKey("modified"); setSortDesc(true); }}>
                        {t("修改时间")}
                      </button>
                    </th>
                    <th>
                      <button type="button" className="cms-th-sort" onClick={() => { setSortKey("size"); setSortDesc(true); }}>
                        {t("大小")}
                      </button>
                    </th>
                    <th className="cms-actions-col">{t("操作")}</th>
                  </tr>
                </thead>
                <tbody>
                  {visibleHits.map(({ doc }) => (
                    <tr key={doc.id} className={checked.has(doc.id) ? "checked" : ""}>
                      <td className="cms-check-col">
                        <input type="checkbox" checked={checked.has(doc.id)} onChange={() => toggleChecked(doc.id)} aria-label={t("选择 {name}", { name: doc.name })} />
                      </td>
                      <td>
                        <button type="button" className="cms-name-cell" onClick={() => onOpenDocument(doc.id)}>
                          <DocumentIcon ext={doc.ext} size={34} />
                          <span>
                            <strong>{doc.title || doc.name}</strong>
                            {doc.title && doc.title !== doc.name && <small>{doc.name}</small>}
                          </span>
                        </button>
                      </td>
                      <td>
                        <span className="cms-location">
                          <span className="cms-dot" style={{ background: collectionColor(collections, doc.collectionId) }} />
                          {colName(doc.collectionId)}
                        </span>
                      </td>
                      <td title={formatDate(doc.mtime)}>{timeAgo(doc.mtime)}</td>
                      <td>{totalBytesLabel(doc.size)}</td>
                      <td className="cms-actions-col">
                        <div className="cms-row-actions">
                          <button type="button" className="cms-iconbtn" title={t("查看")} aria-label={t("查看")} onClick={() => onOpenDocument(doc.id)}>
                            <Icon name="eye" size={16} />
                          </button>
                          <button type="button" className="cms-iconbtn" title={t("下载")} aria-label={t("下载")} onClick={() => api.openDocument(doc.id)}>
                            <Icon name="download" size={16} />
                          </button>
                          <button type="button" className="cms-iconbtn danger" title={t("删除")} aria-label={t("删除")} onClick={() => removeOne({ doc, snippet: null, page: null })}>
                            <Icon name="trash" size={16} />
                          </button>
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : (
            <div className="cms-doc-grid">
              {visibleHits.map(({ doc }) => (
                <article key={doc.id} className="cms-doc-card">
                  <button type="button" className="cms-doc-card-main" onClick={() => onOpenDocument(doc.id)}>
                    <DocumentIcon ext={doc.ext} size={42} />
                    <strong>{doc.title || doc.name}</strong>
                    <span className="cms-muted">{colName(doc.collectionId)}</span>
                    <span className="cms-muted cms-small">{timeAgo(doc.mtime)} · {totalBytesLabel(doc.size)}</span>
                  </button>
                  <div className="cms-doc-card-actions">
                    <button type="button" className="cms-iconbtn" title={t("下载")} onClick={() => api.openDocument(doc.id)}>
                      <Icon name="download" size={16} />
                    </button>
                    <button type="button" className="cms-iconbtn danger" title={t("删除")} onClick={() => removeOne({ doc, snippet: null, page: null })}>
                      <Icon name="trash" size={16} />
                    </button>
                  </div>
                </article>
              ))}
            </div>
          )}

          {!loading && visibleHits.length > 0 && (
            <div className="cms-table-foot">
              <span className="cms-muted">
                {hasExtraFilters ? t("显示 {from}–{to} 项", { from: rangeFrom, to: rangeTo }) : t("显示 {from}–{to}，共 {total} 项", { from: rangeFrom, to: rangeTo, total })}
              </span>
              <div className="cms-pagination">
                <button type="button" className="cms-pagebtn" disabled={page <= 1} onClick={() => setPage((p) => Math.max(1, p - 1))} aria-label={t("上一页")}>
                  <Icon name="chevronLeft" size={15} />
                </button>
                {pageNumbers().map((p) => (
                  <button key={p} type="button" className={"cms-pagebtn" + (p === page ? " on" : "")} onClick={() => setPage(p)}>
                    {p}
                  </button>
                ))}
                <button type="button" className="cms-pagebtn" disabled={page >= pages} onClick={() => setPage((p) => p + 1)} aria-label={t("下一页")}>
                  <Icon name="chevronRight" size={15} />
                </button>
              </div>
            </div>
          )}
        </section>
      </div>
    </div>
  );
}
