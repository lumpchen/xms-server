import { useEffect, useRef, useState } from "react";
import { api } from "../api";
import { t } from "../i18n";
import type { Collection, LibraryStats, SearchHit, Tag } from "../types";
import { collectionColor, totalBytesLabel, timeAgo } from "../cmsFormat";
import { DocumentIcon } from "./DocumentIcon";
import { Icon, type IconName } from "./icons";
import type { PageKey } from "./AppSidebar";

interface Props {
  stats: LibraryStats;
  collections: Collection[];
  tags: Tag[];
  version: number;
  onOpenDocument: (id: number) => void;
  onNavigate: (page: PageKey) => void;
  onOpenWorkspace: (id: number) => void;
  onNewCollection: () => void;
  onDataChanged: () => void | Promise<void>;
  onToast: (kind: "info" | "error", text: string) => void;
}

export function DashboardPage({ stats, collections, tags, version, onOpenDocument, onNavigate, onOpenWorkspace, onNewCollection, onDataChanged, onToast }: Props) {
  const [recent, setRecent] = useState<SearchHit[]>([]);
  const [loading, setLoading] = useState(true);
  const [uploading, setUploading] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    let live = true;
    setLoading(true);
    api
      .search("", [], null, null, 6, 0, "added", true)
      .then((r) => live && setRecent(r))
      .finally(() => live && setLoading(false));
    return () => {
      live = false;
    };
  }, [version]);

  async function upload(files: File[]) {
    if (!files.length || uploading) return;
    const target = collections[0]?.id;
    if (target == null) {
      onToast("error", t("请先创建一个工作区再上传文件。"));
      return;
    }
    setUploading(true);
    try {
      const r = await api.uploadFiles(target, files);
      onToast("info", t("已上传 {n} 个文件，正在建立索引…", { n: r.saved.length }));
      await onDataChanged();
    } catch (e) {
      onToast("error", t("上传失败：{m}", { m: String(e) }));
    } finally {
      setUploading(false);
    }
  }

  const colName = (id: number | null) => collections.find((c) => c.id === id)?.name ?? t("默认工作区");

  const statCards: { label: string; value: string; icon: IconName; tone: string }[] = [
    { label: t("文档总数"), value: String(stats.documents), icon: "documents", tone: "blue" },
    { label: t("工作区"), value: String(stats.collections), icon: "workspaces", tone: "purple" },
    { label: t("存储用量"), value: totalBytesLabel(stats.bytes), icon: "database", tone: "green" },
    { label: t("标签"), value: String(tags.length), icon: "tag", tone: "orange" },
  ];

  return (
    <div className="cms-page">
      <input
        ref={fileRef}
        type="file"
        multiple
        hidden
        onChange={(e) => {
          const fs = e.target.files ? Array.from(e.target.files) : [];
          e.target.value = "";
          void upload(fs);
        }}
      />
      <div className="cms-page-head">
        <div>
          <h1>{t("首页")}</h1>
          <p className="cms-subtitle">{t("概览与快捷操作")}</p>
        </div>
      </div>

      <div className="cms-stat-grid">
        {statCards.map((s) => (
          <div key={s.label} className={`cms-card cms-stat-card tone-${s.tone}`}>
            <span className="cms-stat-ico">
              <Icon name={s.icon} size={22} />
            </span>
            <div>
              <div className="cms-stat-value">{s.value}</div>
              <div className="cms-stat-label">{s.label}</div>
            </div>
          </div>
        ))}
      </div>

      <div className="cms-dash-grid">
        <section className="cms-card cms-dash-card cms-dash-wide">
          <div className="cms-card-head">
            <h2>{t("最近文档")}</h2>
            <button type="button" className="cms-linkbtn" onClick={() => onNavigate("documents")}>
              {t("查看全部")} <Icon name="chevronRight" size={14} />
            </button>
          </div>
          {loading ? (
            <div className="cms-empty"><span className="cms-spinner" /></div>
          ) : recent.length === 0 ? (
            <div className="cms-empty"><p className="cms-muted">{t("还没有文档。上传一些文件开始吧。")}</p></div>
          ) : (
            <ul className="cms-doc-list">
              {recent.map(({ doc }) => (
                <li key={doc.id}>
                  <button type="button" className="cms-doc-row" onClick={() => onOpenDocument(doc.id)}>
                    <DocumentIcon ext={doc.ext} size={34} />
                    <div className="cms-doc-main">
                      <strong>{doc.title || doc.name}</strong>
                      <span className="cms-doc-inline-meta">
                        <span className="cms-dot" style={{ background: collectionColor(collections, doc.collectionId) }} />
                        {colName(doc.collectionId)}
                      </span>
                    </div>
                    <span className="cms-muted cms-doc-time">{timeAgo(doc.mtime)}</span>
                    <span className="cms-muted cms-doc-size">{totalBytesLabel(doc.size)}</span>
                  </button>
                </li>
              ))}
            </ul>
          )}
        </section>

        <section className="cms-card cms-dash-card">
          <div className="cms-card-head">
            <h2>{t("快捷操作")}</h2>
          </div>
          <div className="cms-quick-actions">
            <button type="button" className="cms-quick-btn" disabled={uploading} onClick={() => fileRef.current?.click()}>
              <span className="cms-quick-ico blue"><Icon name="upload" size={18} /></span>
              <span>{uploading ? t("上传中…") : t("上传文件")}</span>
            </button>
            <button type="button" className="cms-quick-btn" onClick={onNewCollection}>
              <span className="cms-quick-ico orange"><Icon name="folder" size={18} /></span>
              <span>{t("新建工作区")}</span>
            </button>
            <button type="button" className="cms-quick-btn" onClick={() => onNavigate("documents")}>
              <span className="cms-quick-ico pink"><Icon name="workspaces" size={18} /></span>
              <span>{t("浏览文档")}</span>
            </button>
            <button type="button" className="cms-quick-btn" onClick={() => onNavigate("search")}>
              <span className="cms-quick-ico green"><Icon name="search" size={18} /></span>
              <span>{t("搜索文档")}</span>
            </button>
          </div>
        </section>
      </div>

      <div className="cms-dash-grid">
        <section className="cms-card cms-dash-card">
          <div className="cms-card-head">
            <h2>{t("我的工作区")}</h2>
            <button type="button" className="cms-linkbtn" onClick={() => onNavigate("workspaces")}>
              {t("查看全部")} <Icon name="chevronRight" size={14} />
            </button>
          </div>
          <div className="cms-workspace-mini-grid">
            {collections.slice(0, 4).map((c, i) => (
              <button key={c.id} type="button" className="cms-workspace-mini" onClick={() => onOpenWorkspace(c.id)}>
                <span className="cms-workspace-mini-ico" style={{ background: `${collectionColor(collections, c.id)}18`, color: collectionColor(collections, c.id) }}>
                  <Icon name={i === 0 ? "workspaces" : i === 1 ? "users" : i === 2 ? "spark" : "folder"} size={20} />
                </span>
                <strong>{c.name}</strong>
                <span className="cms-muted">{t("{n} 个文档", { n: c.documentCount })}</span>
              </button>
            ))}
            <button type="button" className="cms-workspace-mini add" onClick={onNewCollection}>
              <span className="cms-workspace-mini-ico">
                <Icon name="plus" size={20} />
              </span>
              <strong>{t("新建工作区")}</strong>
            </button>
          </div>
        </section>

        <section className="cms-card cms-dash-card">
          <div className="cms-card-head">
            <h2>{t("最近动态")}</h2>
            <button type="button" className="cms-linkbtn" onClick={() => onNavigate("activity")}>
              {t("查看全部")} <Icon name="chevronRight" size={14} />
            </button>
          </div>
          {recent.length === 0 ? (
            <div className="cms-empty"><p className="cms-muted">{t("还没有动态记录。")}</p></div>
          ) : (
            <ul className="cms-activity-mini">
              {recent.slice(0, 3).map(({ doc }) => (
                <li key={doc.id}>
                  <DocumentIcon ext={doc.ext} size={32} />
                  <div>
                    <strong>{t("已索引 {name}", { name: doc.name })}</strong>
                    <span className="cms-muted">{timeAgo(doc.indexedAt)}</span>
                  </div>
                </li>
              ))}
            </ul>
          )}
        </section>
      </div>
    </div>
  );
}
