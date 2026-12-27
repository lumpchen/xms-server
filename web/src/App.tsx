import { SearchHistory } from "./components/SearchHistory";
import { useCallback, useEffect, useRef, useState, type DragEvent } from "react";
import { api, confirmAction, onScan } from "./api";
import { getLang, setLang, t, useLang } from "./i18n";
import { DetailPane } from "./components/DetailPane";
import { CollectionsDialog } from "./components/CollectionsDialog";
import { ResultList, type ViewMode } from "./components/ResultList";
import { Sidebar } from "./components/Sidebar";
import type { Collection, ScanReport, SearchHit, Tag } from "./types";
import "./styles.css";

const PAGE = 50;

export type SortKey = "relevance" | "name" | "size" | "mtime" | "type" | "added";
const firstDesc = (k: SortKey) => k !== "name" && k !== "type";

function savedSort(): { key: SortKey; desc: boolean } {
  try {
    const v = JSON.parse(localStorage.getItem("xms.sort") ?? "");
    if (["relevance", "name", "size", "mtime", "type", "added"].includes(v.key)) return { key: v.key, desc: !!v.desc };
  } catch {}
  return { key: "relevance", desc: false };
}

export default function App() {
  useLang();
  const [collections, setCollections] = useState<Collection[]>([]);
  const [activeCollectionId, setActiveCollectionId] = useState<number | null>(null);
  const [tags, setTags] = useState<Tag[]>([]);
  const [collectionsOpen, setCollectionsOpen] = useState(false);

  const [total, setTotal] = useState(0);
  const [formats, setFormats] = useState<[string, number][]>([]);

  const [query, setQuery] = useState("");
  const [searchFocused, setSearchFocused] = useState(false);
  const [ext, setExt] = useState<string | null>(null);
  const [activeTags, setActiveTags] = useState<string[]>([]);
  const [sort, setSort] = useState(savedSort);
  const [view, setView] = useState<ViewMode>(() => {
    const v = localStorage.getItem("xms.view");
    return v === "list" || v === "compact" ? v : "gallery";
  });
  const [hits, setHits] = useState<SearchHit[]>([]);
  const [hasMore, setHasMore] = useState(false);
  const [loading, setLoading] = useState(false);
  const [selectedId, setSelectedId] = useState<number | null>(null);
  const [checked, setChecked] = useState<Set<number>>(new Set());
  const anchor = useRef<number | null>(null);
  const [reload, setReload] = useState(0);

  const [scanning, setScanning] = useState(false);
  const [progress, setProgress] = useState<ScanReport | null>(null);
  const [indexing, setIndexing] = useState<{ done: number; total: number } | null>(null);
  const [scanNote, setScanNote] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [uploading, setUploading] = useState<number | null>(null);
  const [dragOver, setDragOver] = useState(false);
  const fileInput = useRef<HTMLInputElement>(null);

  const seq = useRef(0);
  const loadingMore = useRef(false);
  const skipped = useRef(0);
  const sortArg = sort.key === "relevance" ? null : sort.key;

  function pickSort(key: SortKey) {
    const next = { key, desc: key === sort.key ? sort.desc : firstDesc(key) };
    localStorage.setItem("xms.sort", JSON.stringify(next));
    setSort(next);
  }
  function flipSort() {
    const next = { ...sort, desc: !sort.desc };
    localStorage.setItem("xms.sort", JSON.stringify(next));
    setSort(next);
  }

  const refreshCollections = useCallback(async () => {
    const cs = await api.listCollections();
    setCollections(cs);
    setActiveCollectionId((cur) => {
      if (cur == null || !cs.some((c) => c.id === cur)) return cs[0]?.id ?? null;
      return cur;
    });
    return cs;
  }, []);

  const refreshSummary = useCallback(async () => {
    const [tgs, fm, n] = await Promise.all([api.listTags(), api.formatCounts(), api.countDocuments(activeCollectionId)]);
    setTags(tgs);
    setFormats(fm);
    setTotal(n);
  }, [activeCollectionId]);

  useEffect(() => {
    refreshCollections().catch((e) => setError(String(e)));
  }, [refreshCollections]);

  useEffect(() => {
    refreshSummary().catch((e) => setError(String(e)));
  }, [refreshSummary, reload]);

  useEffect(() => {
    if (ext != null && formats.length > 0 && !formats.some(([e]) => e === ext)) setExt(null);
  }, [formats, ext]);

  // scan events
  useEffect(() => {
    api.isScanning().then(setScanning).catch(() => {});
    let lastSummary = 0;
    const un = onScan({
      started: () => {
        setScanning(true);
        setProgress(null);
        setIndexing(null);
        setScanNote(null);
      },
      progress: setProgress,
      listed: () => {
        refreshCollections();
        refreshSummary();
        setReload((n) => n + 1);
      },
      indexing: (done, total) => {
        setIndexing({ done, total });
        const now = Date.now();
        if (now - lastSummary > 3000) {
          lastSummary = now;
          refreshSummary().catch(() => {});
        }
      },
      finished: (r) => {
        setScanning(false);
        setProgress(null);
        setIndexing(null);
        setScanNote(t("新增 {added}，更新 {updated}，移除 {removed}", { ...r }) + (r.failed ? t("，失败 {failed}", { ...r }) : ""));
        refreshCollections();
        refreshSummary();
        setReload((n) => n + 1);
      },
      error: (m) => {
        setScanning(false);
        setError(t("扫描失败：{m}", { m }));
      },
    });
    return () => {
      un.then((fns) => fns.forEach((f) => f()));
    };
  }, [refreshCollections, refreshSummary]);

  useEffect(() => {
    const q = query.trim();
    if (q.length < 2) return;
    const timer = setTimeout(() => api.searchHistoryAdd(q).catch(() => {}), 2000);
    return () => clearTimeout(timer);
  }, [query]);

  useEffect(() => {
    setChecked(new Set());
  }, [activeCollectionId, query, ext, activeTags]);

  // search (debounced) whenever inputs change
  useEffect(() => {
    const mine = ++seq.current;
    const timer = setTimeout(async () => {
      setLoading(true);
      try {
        const r = await api.search(query, activeTags, ext, activeCollectionId, PAGE, 0, sortArg, sort.desc);
        if (mine !== seq.current) return;
        skipped.current = 0;
        setHits(r);
        setHasMore(r.length === PAGE);
      } catch (e) {
        if (mine === seq.current) setError(String(e));
      } finally {
        if (mine === seq.current) setLoading(false);
      }
    }, query ? 180 : 0);
    return () => clearTimeout(timer);
  }, [activeCollectionId, query, ext, activeTags, reload, sort]);

  async function loadMore() {
    if (loadingMore.current) return;
    loadingMore.current = true;
    const mine = ++seq.current;
    setLoading(true);
    try {
      const r = await api.search(query, activeTags, ext, activeCollectionId, PAGE, hits.length + skipped.current, sortArg, sort.desc);
      if (mine !== seq.current) return;
      const seen = new Set(hits.map((x) => x.doc.id));
      const fresh = r.filter((x) => !seen.has(x.doc.id));
      skipped.current += r.length - fresh.length;
      setHits((h) => {
        const have = new Set(h.map((x) => x.doc.id));
        return [...h, ...fresh.filter((x) => !have.has(x.doc.id))];
      });
      setHasMore(r.length === PAGE);
    } catch (e) {
      setError(String(e));
    } finally {
      loadingMore.current = false;
      setLoading(false);
    }
  }

  async function uploadFiles(files: File[]) {
    if (files.length === 0 || uploading != null) return;
    const target = activeCollectionId ?? collections[0]?.id;
    if (target == null) {
      setError(t("请先创建一个内容库再上传文件。"));
      return;
    }
    setError(null);
    setUploading(files.length);
    try {
      const r = await api.uploadFiles(target, files);
      if (activeCollectionId == null) setActiveCollectionId(target);
      setScanNote(t("已上传 {n} 个文件，正在建立索引…", { n: r.saved.length }));
      await Promise.all([refreshCollections(), refreshSummary()]);
      setReload((n) => n + 1);
    } catch (e) {
      setError(t("上传失败：{m}", { m: String(e) }));
    } finally {
      setUploading(null);
    }
  }

  const isFileDrag = (e: DragEvent) => Array.from(e.dataTransfer.types ?? []).includes("Files");

  function selectRow(id: number, mods: { ctrl: boolean; shift: boolean }) {
    if (mods.shift && anchor.current != null) {
      const a = hits.findIndex((h) => h.doc.id === anchor.current);
      const b = hits.findIndex((h) => h.doc.id === id);
      if (a >= 0 && b >= 0) {
        setChecked(new Set(hits.slice(Math.min(a, b), Math.max(a, b) + 1).map((h) => h.doc.id)));
        setSelectedId(id);
        return;
      }
    }
    if (mods.ctrl) {
      const next = new Set(checked);
      if (next.size === 0 && selectedId != null) next.add(selectedId);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      setChecked(next);
      anchor.current = id;
    } else {
      setChecked(new Set());
      anchor.current = id;
    }
    setSelectedId(id);
    api.touchDocument(id).catch(() => {});
  }

  function targets(): number[] {
    return checked.size > 0 ? [...checked] : selectedId != null ? [selectedId] : [];
  }

  async function deleteSelected() {
    const ids = targets();
    if (ids.length === 0) return;
    const names = ids.length === 1 ? hits.find((h) => h.doc.id === ids[0])?.doc.name ?? "" : "";
    const msg = ids.length === 1
      ? t("删除“{name}”吗？文件会从服务器存储中删除，且无法恢复。", { name: names })
      : t("删除选中的 {n} 个文件吗？文件会从服务器存储中删除，且无法恢复。", { n: ids.length });
    if (!(await confirmAction(msg))) return;
    try {
      const r = await api.deleteDocuments(ids);
      setChecked(new Set());
      if (selectedId != null && r.deleted.includes(selectedId)) setSelectedId(null);
      setReload((n) => n + 1);
      await Promise.all([refreshCollections(), refreshSummary()]);
      if (r.failed.length > 0) setError(t("有 {n} 个文件没能删除：", { n: r.failed.length }) + r.failed.slice(0, 3).join("；"));
    } catch (e) {
      setError(String(e));
    }
  }

  function toggleTag(name: string) {
    setActiveTags((ts) => (ts.includes(name) ? ts.filter((x) => x !== name) : [...ts, name]));
  }

  const uploadTarget = activeCollectionId ?? collections[0]?.id;

  return (
    <div
      className={"app" + (dragOver ? " drag-over" : "")}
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
      <input
        ref={fileInput}
        type="file"
        multiple
        hidden
        onChange={(e) => {
          const fs = e.target.files ? Array.from(e.target.files) : [];
          e.target.value = "";
          void uploadFiles(fs);
        }}
      />
      {dragOver && (
        <div className="drop-overlay" aria-hidden="true">
          <div className="drop-box">{t("松开鼠标上传文件到内容库")}</div>
        </div>
      )}
      <Sidebar
        total={total}
        formats={formats}
        tags={tags}
        collections={collections}
        activeCollectionId={activeCollectionId}
        activeTags={activeTags}
        ext={ext}
        scanning={scanning}
        progress={progress}
        indexing={indexing}
        scanNote={scanNote}
        onSelectCollection={(id) => {
          setActiveCollectionId(id);
          setSelectedId(null);
          setChecked(new Set());
        }}
        onManageCollections={() => setCollectionsOpen(true)}
        onToggleTag={toggleTag}
        onExt={setExt}
        onToggleLang={() => setLang(getLang() === "zh" ? "en" : "zh")}
      />
      <main className="main">
        <div className="searchbar">
          <div className="searchfield">
            <svg className="searchfield-icon" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" aria-hidden="true">
              <circle cx="10.5" cy="10.5" r="6.5" />
              <path d="M15.5 15.5L21 21" />
            </svg>
            <input
              autoFocus
              type="search"
              placeholder={t("搜索文件名、标题和正文（支持中文）")}
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              onFocus={() => setSearchFocused(true)}
              onBlur={() => setSearchFocused(false)}
            />
            {searchFocused && <SearchHistory query={query} onPick={(q) => setQuery(q)} />}
            {loading && <span className="spinner" role="status" aria-label={t("加载中…")} />}
          </div>
          {(
            <>
              <div className="pill sortpill" role="group" aria-label={t("排序")}>
                <span className="pill-label">{t("排序")}</span>
                <select value={sort.key} onChange={(e) => pickSort(e.target.value as SortKey)} title={t("排序")}>
                  <option value="relevance">{t("相关度 / 最新")}</option>
                  <optgroup label={t("按属性")}>
                    <option value="name">{t("名称")}</option>
                    <option value="size">{t("大小")}</option>
                    <option value="type">{t("类型")}</option>
                  </optgroup>
                  <optgroup label={t("按时间")}>
                    <option value="mtime">{t("修改时间")}</option>
                    <option value="added">{t("加入时间")}</option>
                  </optgroup>
                </select>
                {sort.key !== "relevance" && (
                  <button className="pill-dir" onClick={flipSort} title={sort.desc ? t("降序（点击改为升序）") : t("升序（点击改为降序）")}>
                    {sort.desc ? "↓" : "↑"}
                  </button>
                )}
              </div>
              <div className="pill viewpill" role="group" aria-label={t("视图")}>
                {(["gallery", "list", "compact"] as ViewMode[]).map((v) => (
                  <button
                    key={v}
                    className={view === v ? "on" : ""}
                    aria-pressed={view === v}
                    title={v === "gallery" ? t("画廊") : v === "list" ? t("列表") : t("紧凑")}
                    onClick={() => {
                      localStorage.setItem("xms.view", v);
                      setView(v);
                    }}
                  >
                    <svg width="16" height="16" viewBox="0 0 16 16" fill="currentColor" aria-hidden="true">
                      {v === "gallery" ? (
                        <>
                          <rect x="1.5" y="1.5" width="5.5" height="5.5" rx="1.2" />
                          <rect x="9" y="1.5" width="5.5" height="5.5" rx="1.2" />
                          <rect x="1.5" y="9" width="5.5" height="5.5" rx="1.2" />
                          <rect x="9" y="9" width="5.5" height="5.5" rx="1.2" />
                        </>
                      ) : v === "list" ? (
                        <>
                          <rect x="1.5" y="2.5" width="13" height="3" rx="1" />
                          <rect x="1.5" y="6.5" width="13" height="3" rx="1" />
                          <rect x="1.5" y="10.5" width="13" height="3" rx="1" />
                        </>
                      ) : (
                        <>
                          <rect x="1.5" y="2.5" width="13" height="1.6" rx="0.8" />
                          <rect x="1.5" y="5.7" width="13" height="1.6" rx="0.8" />
                          <rect x="1.5" y="8.9" width="13" height="1.6" rx="0.8" />
                          <rect x="1.5" y="12.1" width="13" height="1.6" rx="0.8" />
                        </>
                      )}
                    </svg>
                  </button>
                ))}
              </div>
              <button
                className="upload-btn"
                onClick={() => fileInput.current?.click()}
                disabled={uploading != null || uploadTarget == null}
                title={t("上传文件到内容库")}
              >
                ⬆ {uploading != null ? t("上传中…") : t("上传")}
              </button>
              {activeTags.map((tg) => (
                <button key={tg} className="chip on" onClick={() => toggleTag(tg)} title={t("取消筛选")}>
                  {tg} ×
                </button>
              ))}
            </>
          )}
        </div>
        {error && (
          <div className="error" onClick={() => setError(null)}>
            {error}
          </div>
        )}
        {checked.size > 0 && (
          <div className="selbar" role="toolbar" aria-label={t("多选")}>
            <span>{t("已选 {n} 项", { n: checked.size })}</span>
            <button className="danger" onClick={deleteSelected}>{t("删除")}</button>
            <button onClick={() => setChecked(new Set())}>{t("取消选择")}</button>
          </div>
        )}
        <ResultList
          view={view}
          hits={hits}
          selectedId={selectedId}
          checked={checked}
          loading={loading}
          hasMore={hasMore}
          query={query}
          onSelect={selectRow}
          onSelectAll={() => {
            setChecked(new Set(hits.map((h) => h.doc.id)));
            if (selectedId == null && hits[0]) setSelectedId(hits[0].doc.id);
          }}
          onDelete={deleteSelected}
          onMore={loadMore}
        />
      </main>
      <DetailPane
        id={selectedId}
        startPage={selectedId != null ? hits.find((h) => h.doc.id === selectedId)?.page ?? 0 : 0}
        allTags={tags}
        onDeleted={() => {
          setChecked(new Set());
          setSelectedId(null);
          setReload((n) => n + 1);
          Promise.all([refreshCollections(), refreshSummary()]).catch(() => {});
        }}
        onChanged={() => {
          api.listTags().then(setTags);
          setReload((n) => n + 1);
          refreshCollections().catch(() => {});
        }}
      />
      {collectionsOpen && (
        <CollectionsDialog
          collections={collections}
          onChanged={async () => {
            await refreshCollections();
            setReload((n) => n + 1);
            await refreshSummary();
          }}
          onClose={() => setCollectionsOpen(false)}
        />
      )}
    </div>
  );
}
