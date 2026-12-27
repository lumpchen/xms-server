import { useCallback, useEffect, useState } from "react";
import { api, confirmAction, pngToUrl } from "../api";
import { t } from "../i18n";
import type { Collection, Doc } from "../types";
import { collectionColor, formatDate, totalBytesLabel } from "../cmsFormat";
import { DocumentIcon, fileGroup } from "./DocumentIcon";
import { Icon } from "./icons";
import { MarkdownContent } from "./MarkdownContent";

interface Props {
  docId: number;
  collections: Collection[];
  onClose: () => void;
  onDeleted: () => void;
  onTagsChanged: () => void;
}

const TEXT_EXTS = new Set(["txt", "md", "csv", "log", "json", "xml", "yaml", "yml"]);

export function DocumentViewer({ docId, collections, onClose, onDeleted, onTagsChanged }: Props) {
  const [doc, setDoc] = useState<Doc | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [content, setContent] = useState<string | null>(null);
  const [contentLoading, setContentLoading] = useState(false);
  const [page, setPage] = useState(0);
  const [scale, setScale] = useState(1);
  const [imgUrl, setImgUrl] = useState<string | null>(null);
  const [imgLoading, setImgLoading] = useState(false);
  const [imgError, setImgError] = useState<string | null>(null);
  const [tab, setTab] = useState<"info" | "activity">("info");
  const [newTag, setNewTag] = useState("");
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<string | null>(null);

  const isText = doc != null && TEXT_EXTS.has(doc.ext.toLowerCase());

  useEffect(() => {
    const h = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", h);
    return () => window.removeEventListener("keydown", h);
  }, [onClose]);

  useEffect(() => {
    let live = true;
    setLoading(true);
    setError(null);
    setDoc(null);
    setContent(null);
    setPage(0);
    setScale(1);
    setTab("info");
    setNote(null);
    api
      .getDocument(docId)
      .then((d) => {
        if (!live) return;
        if (!d) {
          setError(t("文档不存在"));
          return;
        }
        setDoc(d);
        api.touchDocument(docId).catch(() => {});
      })
      .catch((e) => live && setError(String(e)))
      .finally(() => live && setLoading(false));
    return () => {
      live = false;
    };
  }, [docId]);

  useEffect(() => {
    if (!doc || !isText) return;
    let live = true;
    setContentLoading(true);
    api
      .getContent(doc.id)
      .then((c) => live && setContent(c))
      .catch((e) => live && setNote(String(e)))
      .finally(() => live && setContentLoading(false));
    return () => {
      live = false;
    };
  }, [doc, isText]);

  useEffect(() => {
    if (!doc || isText) return;
    let live = true;
    let url: string | null = null;
    setImgLoading(true);
    setImgError(null);
    api
      .renderPreview(doc.id, page, scale)
      .then((buf) => {
        if (!live) return;
        url = pngToUrl(buf);
        setImgUrl((old) => {
          if (old) URL.revokeObjectURL(old);
          return url;
        });
      })
      .catch((e) => {
        if (!live) return;
        setImgUrl((old) => {
          if (old) URL.revokeObjectURL(old);
          return null;
        });
        setImgError(String(e));
      })
      .finally(() => live && setImgLoading(false));
    return () => {
      live = false;
      if (url) URL.revokeObjectURL(url);
    };
  }, [doc, isText, page, scale]);

  const addTag = useCallback(async () => {
    if (!doc) return;
    const name = newTag.trim();
    if (!name) return;
    try {
      await api.tagDocument(doc.id, name);
      setDoc({ ...doc, tags: [...new Set([...doc.tags, name])].sort() });
      setNewTag("");
      onTagsChanged();
    } catch (e) {
      setNote(String(e));
    }
  }, [doc, newTag, onTagsChanged]);

  async function removeTag(name: string) {
    if (!doc) return;
    try {
      await api.untagDocument(doc.id, name);
      setDoc({ ...doc, tags: doc.tags.filter((x) => x !== name) });
      onTagsChanged();
    } catch (e) {
      setNote(String(e));
    }
  }

  async function exportPdf() {
    if (!doc) return;
    setBusy(true);
    setNote(null);
    try {
      const name = await api.exportPdf(doc.id);
      setNote(t("已导出：{name}", { name }));
    } catch (e) {
      setNote(t("导出失败：{m}", { m: String(e) }));
    } finally {
      setBusy(false);
    }
  }

  async function removeDoc() {
    if (!doc) return;
    if (!(await confirmAction(t("删除“{name}”吗？文件会从服务器存储中删除，且无法恢复。", { name: doc.name })))) return;
    setBusy(true);
    try {
      await api.deleteDocument(doc.id);
      onDeleted();
      onClose();
    } catch (e) {
      setNote(String(e));
    } finally {
      setBusy(false);
    }
  }

  const col = doc?.collectionId != null ? collections.find((c) => c.id === doc.collectionId) : undefined;
  const group = doc ? fileGroup(doc.ext) : "other";
  const canExport = group === "word" || group === "ppt" || group === "excel";
  const totalPages = doc?.pages && doc.pages > 0 ? doc.pages : 1;

  return (
    <div className="cms-viewer-backdrop" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="cms-viewer" role="dialog" aria-modal="true" aria-label={doc?.name ?? t("文档预览")}>
        <header className="cms-viewer-head">
          <div className="cms-viewer-title">
            {doc && <DocumentIcon ext={doc.ext} size={36} />}
            <div>
              <h2>{doc?.name ?? t("文档预览")}</h2>
              {doc && (
                <span className="cms-viewer-sub">
                  <span className="cms-dot" style={{ background: collectionColor(collections, doc.collectionId) }} />
                  {col?.name ?? t("默认工作区")}
                </span>
              )}
            </div>
          </div>
          <div className="cms-viewer-actions">
            {doc && (
              <>
                <button type="button" className="cms-btn" onClick={() => api.openDocument(doc.id)}>
                  <Icon name="download" size={16} /> {t("下载")}
                </button>
                {canExport && (
                  <button type="button" className="cms-btn" onClick={exportPdf} disabled={busy}>
                    <Icon name="file" size={16} /> {t("导出 PDF")}
                  </button>
                )}
                <button type="button" className="cms-btn danger" onClick={removeDoc} disabled={busy}>
                  <Icon name="trash" size={16} /> {t("删除")}
                </button>
              </>
            )}
            <button type="button" className="cms-iconbtn" onClick={onClose} aria-label={t("关闭")}>
              <Icon name="close" size={20} />
            </button>
          </div>
        </header>

        {loading && <div className="cms-viewer-loading"><span className="cms-spinner" /> {t("加载中…")}</div>}
        {error && <div className="cms-viewer-error">{error}</div>}

        {doc && (
          <div className="cms-viewer-body">
            <div className="cms-viewer-preview">
              <div className="cms-preview-toolbar">
                {isText ? (
                  <span className="cms-muted">{t("文本预览")}</span>
                ) : (
                  <>
                    <div className="cms-pager">
                      <button type="button" className="cms-iconbtn" disabled={page <= 0} onClick={() => setPage((p) => Math.max(0, p - 1))} aria-label={t("上一页")}>
                        <Icon name="chevronLeft" size={16} />
                      </button>
                      <span>{page + 1} / {totalPages}</span>
                      <button type="button" className="cms-iconbtn" disabled={page + 1 >= totalPages} onClick={() => setPage((p) => p + 1)} aria-label={t("下一页")}>
                        <Icon name="chevronRight" size={16} />
                      </button>
                    </div>
                    <div className="cms-zoom">
                      <button type="button" className="cms-iconbtn" onClick={() => setScale((s) => Math.max(0.5, Math.round((s - 0.25) * 100) / 100))} aria-label={t("缩小")}>
                        −
                      </button>
                      <span>{Math.round(scale * 100)}%</span>
                      <button type="button" className="cms-iconbtn" onClick={() => setScale((s) => Math.min(2.5, Math.round((s + 0.25) * 100) / 100))} aria-label={t("放大")}>
                        +
                      </button>
                    </div>
                  </>
                )}
              </div>
              <div className="cms-preview-canvas">
                {isText && contentLoading && <div className="cms-viewer-loading"><span className="cms-spinner" /></div>}
                {isText && !contentLoading && content !== null && (
                  doc.ext.toLowerCase() === "md" ? <div className="cms-preview-page"><MarkdownContent text={content} /></div> : <div className="cms-preview-page"><pre className="cms-text-preview">{content}</pre></div>
                )}
                {!isText && imgLoading && <div className="cms-viewer-loading"><span className="cms-spinner" /> {t("正在渲染预览…")}</div>}
                {!isText && !imgLoading && imgUrl && (
                  <img className="cms-preview-img" src={imgUrl} alt={doc.name} style={{ transform: `scale(${scale})` }} />
                )}
                {!isText && !imgLoading && !imgUrl && (
                  <div className="cms-preview-fallback">
                    <DocumentIcon ext={doc.ext} size={56} />
                    <strong>{doc.name}</strong>
                    <span className="cms-muted">{imgError ? t("当前无法渲染预览：{m}", { m: imgError }) : t("暂不支持预览此格式，可下载后查看。")}</span>
                  </div>
                )}
              </div>
            </div>

            <aside className="cms-viewer-side">
              <div className="cms-viewer-tabs">
                <button type="button" className={tab === "info" ? "on" : ""} onClick={() => setTab("info")}>
                  {t("信息")}
                </button>
                <button type="button" className={tab === "activity" ? "on" : ""} onClick={() => setTab("activity")}>
                  {t("动态")}
                </button>
              </div>
              {note && <p className="cms-inline-note">{note}</p>}
              {tab === "info" ? (
                <div className="cms-viewer-info">
                  <section>
                    <h3>{t("标签")}</h3>
                    <div className="cms-tag-editor">
                      {doc.tags.map((tag) => (
                        <span key={tag} className="cms-tag-chip">
                          {tag}
                          <button type="button" onClick={() => removeTag(tag)} aria-label={t("移除标签")}>
                            ×
                          </button>
                        </span>
                      ))}
                    </div>
                    <input
                      className="cms-tag-input"
                      value={newTag}
                      onChange={(e) => setNewTag(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === "Enter") {
                          e.preventDefault();
                          void addTag();
                        }
                      }}
                      placeholder={t("添加标签，按回车确认")}
                    />
                  </section>
                  <section>
                    <h3>{t("详情")}</h3>
                    <dl className="cms-meta-list">
                      <div><dt>{t("类型")}</dt><dd>{doc.ext.toUpperCase()}</dd></div>
                      <div><dt>{t("大小")}</dt><dd>{totalBytesLabel(doc.size)}</dd></div>
                      <div><dt>{t("工作区")}</dt><dd>{col?.name ?? t("默认工作区")}</dd></div>
                      {doc.pages != null && <div><dt>{t("页数")}</dt><dd>{doc.pages}</dd></div>}
                      <div><dt>{t("作者")}</dt><dd>{doc.author || "—"}</dd></div>
                      <div><dt>{t("修改时间")}</dt><dd>{formatDate(doc.mtime)}</dd></div>
                      <div><dt>{t("索引时间")}</dt><dd>{formatDate(doc.indexedAt)}</dd></div>
                    </dl>
                  </section>
                </div>
              ) : (
                <div className="cms-viewer-activity">
                  <div className="cms-timeline-item">
                    <span className="cms-timeline-dot blue" />
                    <div>
                      <strong>{t("文档已索引")}</strong>
                      <span className="cms-muted">{formatDate(doc.indexedAt)}</span>
                    </div>
                  </div>
                  <div className="cms-timeline-item">
                    <span className="cms-timeline-dot green" />
                    <div>
                      <strong>{t("文件最后修改")}</strong>
                      <span className="cms-muted">{formatDate(doc.mtime)}</span>
                    </div>
                  </div>
                </div>
              )}
            </aside>
          </div>
        )}
      </div>
    </div>
  );
}
