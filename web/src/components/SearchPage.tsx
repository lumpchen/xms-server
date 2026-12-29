import { useEffect, useRef, useState } from "react";
import { api } from "../api";
import { t } from "../i18n";
import type { Collection, SearchHit, Tag } from "../types";
import { collectionColor, timeAgo, totalBytesLabel } from "../cmsFormat";
import { DocumentIcon } from "./DocumentIcon";
import { Icon } from "./icons";

interface Props {
  query: string;
  collections: Collection[];
  tags: Tag[];
  onOpenDocument: (id: number) => void;
}

const TYPES: { key: string; label: string; ext: string | null }[] = [
  { key: "all", label: "全部", ext: null },
  { key: "pdf", label: "PDF", ext: "pdf" },
  { key: "word", label: "Word", ext: "docx" },
  { key: "excel", label: "Excel", ext: "xlsx" },
  { key: "ppt", label: "PPT", ext: "pptx" },
  { key: "image", label: "图片", ext: "png" },
  { key: "text", label: "文本", ext: "txt" },
];

function Snippet({ text }: { text: string }) {
  const parts = text.split(/(<mark>.*?<\/mark>)/g);
  return (
    <span>
      {parts.map((p, i) => (p.startsWith("<mark>") && p.endsWith("</mark>") ? <mark key={i}>{p.slice(6, -7)}</mark> : <span key={i}>{p}</span>))}
    </span>
  );
}

export function SearchPage({ query, collections, tags, onOpenDocument }: Props) {
  const [type, setType] = useState("all");
  const [collectionId, setCollectionId] = useState<number | null>(null);
  const [activeTag, setActiveTag] = useState<string | null>(null);
  const [advanced, setAdvanced] = useState(false);
  const [hits, setHits] = useState<SearchHit[]>([]);
  const [loading, setLoading] = useState(false);
  const [searched, setSearched] = useState(false);
  const [searchError, setSearchError] = useState<string | null>(null);
  const seq = useRef(0);

  const ext = TYPES.find((x) => x.key === type)?.ext ?? null;
  const hasCriteria = query.trim() !== "" || type !== "all" || collectionId != null || activeTag != null;

  useEffect(() => {
    if (!hasCriteria) {
      setHits([]);
      setSearched(false);
      setLoading(false);
      return;
    }
    const mine = ++seq.current;
    setLoading(true);
    setSearchError(null);
    const timer = window.setTimeout(async () => {
      try {
        const r = await api.search(query.trim(), activeTag ? [activeTag] : [], ext, collectionId, 50, 0, null, false, "auto");
        if (mine !== seq.current) return;
        setHits(r);
        setSearched(true);
      } catch (e) {
        if (mine !== seq.current) return;
        setHits([]);
        setSearched(true);
        setSearchError(String(e));
      } finally {
        if (mine === seq.current) setLoading(false);
      }
    }, 250);
    return () => window.clearTimeout(timer);
  }, [query, type, ext, collectionId, activeTag, hasCriteria]);

  const colName = (id: number | null) => collections.find((c) => c.id === id)?.name ?? t("默认工作区");

  return (
    <div className="cms-page">
      <div className="cms-page-head">
        <div>
          <h1>{t("搜索")}</h1>
          <p className="cms-subtitle">{t("在顶部搜索框输入关键词或自然语言问题，自动选择关键词或语义检索")}</p>
        </div>
      </div>

      <div className="cms-search-filters">
        <div className="cms-type-pills">
          {TYPES.map((x) => (
            <button key={x.key} type="button" className={"cms-pill" + (type === x.key ? " on" : "")} onClick={() => setType(x.key)}>
              {t(x.label)}
            </button>
          ))}
        </div>
        <button type="button" className="cms-linkbtn" onClick={() => setAdvanced((v) => !v)}>
          {t("高级搜索")} <Icon name="chevronDown" size={14} style={{ transform: advanced ? "rotate(180deg)" : undefined }} />
        </button>
      </div>

      {advanced && (
        <div className="cms-card cms-advanced-row">
          <label className="cms-inline-field">
            <span>{t("工作区")}</span>
            <select className="cms-select" value={collectionId ?? ""} onChange={(e) => setCollectionId(e.target.value ? Number(e.target.value) : null)}>
              <option value="">{t("全部工作区")}</option>
              {collections.map((c) => (
                <option key={c.id} value={c.id}>{c.name}</option>
              ))}
            </select>
          </label>
          <label className="cms-inline-field">
            <span>{t("标签")}</span>
            <select className="cms-select" value={activeTag ?? ""} onChange={(e) => setActiveTag(e.target.value || null)}>
              <option value="">{t("全部标签")}</option>
              {tags.map((tag) => (
                <option key={tag.id} value={tag.name}>{tag.name}</option>
              ))}
            </select>
          </label>
        </div>
      )}

      {searched && (
        <h2 className="cms-results-title">
          {t("搜索结果")} <span>({hits.length})</span>
        </h2>
      )}

      {loading && (
        <div className="cms-card cms-empty"><span className="cms-spinner" /></div>
      )}

      {!loading && searched && searchError && (
        <div className="cms-card cms-empty">
          <span className="cms-empty-icon"><Icon name="search" size={28} /></span>
          <h2>{t("搜索失败")}</h2>
          <p className="cms-muted">{searchError}</p>
        </div>
      )}

      {!loading && searched && !searchError && hits.length === 0 && (
        <div className="cms-card cms-empty">
          <span className="cms-empty-icon"><Icon name="search" size={28} /></span>
          <h2>{t("没有找到匹配的文档")}</h2>
          <p className="cms-muted">{t("尝试更换关键词或调整筛选条件。")}</p>
        </div>
      )}

      {!loading && !searched && (
        <div className="cms-card cms-empty">
          <span className="cms-empty-icon"><Icon name="search" size={28} /></span>
          <h2>{t("开始搜索你的文档")}</h2>
          <p className="cms-muted">{t("在顶部搜索框输入关键词或自然语言问题。")}</p>
        </div>
      )}

      {!loading && !searchError && hits.length > 0 && (
        <div className="cms-card cms-search-results">
          {hits.map(({ doc, snippet }) => (
            <div key={doc.id} className="cms-search-row">
              <button type="button" className="cms-search-main" onClick={() => onOpenDocument(doc.id)}>
                <DocumentIcon ext={doc.ext} size={40} />
                <div className="cms-search-info">
                  <strong>{doc.title || doc.name}</strong>
                  {snippet ? (
                    <p className="cms-search-snippet"><Snippet text={snippet} /></p>
                  ) : (
                    <p className="cms-search-snippet cms-muted">{doc.title && doc.title !== doc.name ? doc.name : colName(doc.collectionId)}</p>
                  )}
                  <div className="cms-search-meta">
                    <span className="cms-location">
                      <span className="cms-dot" style={{ background: collectionColor(collections, doc.collectionId) }} />
                      {colName(doc.collectionId)}
                    </span>
                    <span>{timeAgo(doc.mtime)}</span>
                    <span>{totalBytesLabel(doc.size)}</span>
                  </div>
                </div>
              </button>
              <div className="cms-row-actions">
                <button type="button" className="cms-iconbtn" title={t("查看")} aria-label={t("查看")} onClick={() => onOpenDocument(doc.id)}>
                  <Icon name="eye" size={17} />
                </button>
                <button type="button" className="cms-iconbtn" title={t("下载")} aria-label={t("下载")} onClick={() => api.openDocument(doc.id)}>
                  <Icon name="download" size={17} />
                </button>
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
