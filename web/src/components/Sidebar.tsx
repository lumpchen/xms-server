import { t } from "../i18n";
import type { Collection, ScanReport, Tag } from "../types";

export const EXT_FILTERS = ["pdf", "docx", "xlsx", "pptx", "txt", "md", "png", "jpg"];

interface Props {
  total: number;
  formats: [string, number][];
  tags: Tag[];
  collections: Collection[];
  activeCollectionId: number | null;
  activeTags: string[];
  ext: string | null;
  scanning: boolean;
  progress: ScanReport | null;
  indexing: { done: number; total: number } | null;
  scanNote: string | null;
  onSelectCollection: (id: number | null) => void;
  onManageCollections: () => void;
  onToggleTag: (name: string) => void;
  onExt: (ext: string | null) => void;
  onToggleLang: () => void;
}

function typeChips(formats: [string, number][], chosen: string | null): [string, number][] {
  const list = formats.length > 0 ? [...formats] : EXT_FILTERS.map((e): [string, number] => [e, 0]);
  if (chosen && !list.some(([e]) => e === chosen)) list.push([chosen, 0]);
  return list;
}

export function Sidebar(p: Props) {
  const done = p.progress ? p.progress.added + p.progress.updated + p.progress.unchanged : 0;
  return (
    <aside className="sidebar">
      <div className="brand">
        xms-server <span className="muted">{t("{n} 个文件", { n: p.total })}</span>
      </div>

      <section>
        <header>
          <h2>{t("内容库")}</h2>
          <button className="link" onClick={p.onManageCollections}>{t("管理")}</button>
        </header>
        <ul className="views">
          <li>
            <button className={"view-row" + (p.activeCollectionId === null ? " on" : "")} onClick={() => p.onSelectCollection(null)}>
              {t("全部文档")}
            </button>
          </li>
          {p.collections.map((c) => (
            <li key={c.id}>
              <button
                className={"view-row" + (p.activeCollectionId === c.id ? " on" : "")}
                onClick={() => p.onSelectCollection(c.id)}
                title={c.description || undefined}
              >
                {c.name} <span className="muted">{c.documentCount}</span>
              </button>
            </li>
          ))}
        </ul>
      </section>

      <section>
        <header><h2>{t("类型")}</h2></header>
        <div className="chips">
          {typeChips(p.formats, p.ext).map(([e, n]) => (
            <button key={e} className={"chip" + (p.ext === e ? " on" : "") + (n === 0 ? " is-empty" : "")} onClick={() => p.onExt(p.ext === e ? null : e)}>
              {e}
              {n > 0 && <span className="chip-count">{n}</span>}
            </button>
          ))}
        </div>
      </section>

      <section className="grow">
        <header><h2>{t("标签")}</h2></header>
        {p.tags.length === 0 && <p className="hint">{t("还没有标签。选中文档后可在右侧添加。")}</p>}
        <ul className="tags">
          {p.tags.map((tag) => (
            <li key={tag.id}>
              <button className={"tag-row" + (p.activeTags.includes(tag.name) ? " on" : "")} onClick={() => p.onToggleTag(tag.name)}>
                <span>{tag.name}</span>
                <span className="muted">{tag.count}</span>
              </button>
            </li>
          ))}
        </ul>
      </section>

      <footer className="side-foot">
        {p.scanning && !p.indexing && <p className="hint">{t("扫描中，已发现 {n} 个文件", { n: done })}</p>}
        {p.scanning && p.indexing && (
          <p className="hint">{t("正在提取内容 {done} / {total}（此时已可按文件名搜索）", { done: p.indexing.done, total: p.indexing.total })}</p>
        )}
        {!p.scanning && p.scanNote && <p className="hint">{p.scanNote}</p>}
        <button className="smenu-btn" onClick={p.onToggleLang}>
          <span className="smenu-ico">文</span>
          <span className="grow-text">{t("切换语言")}</span>
        </button>
      </footer>
    </aside>
  );
}
