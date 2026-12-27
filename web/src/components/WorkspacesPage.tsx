import { api, confirmAction } from "../api";
import { t } from "../i18n";
import type { Collection } from "../types";
import { dotColor } from "../cmsFormat";
import { Icon, type IconName } from "./icons";

interface Props {
  collections: Collection[];
  onOpenWorkspace: (id: number) => void;
  onNewCollection: () => void;
  onEditCollection: (c: Collection) => void;
  onDataChanged: () => void | Promise<void>;
  onToast: (kind: "info" | "error", text: string) => void;
}

const CARD_ICONS: IconName[] = ["workspaces", "users", "spark", "folder", "documents", "tasks"];

export function WorkspacesPage({ collections, onOpenWorkspace, onNewCollection, onEditCollection, onDataChanged, onToast }: Props) {
  async function remove(c: Collection) {
    if (!(await confirmAction(t("删除工作区“{name}”及其中的所有文档吗？此操作不可恢复。", { name: c.name })))) return;
    try {
      await api.deleteCollection(c.id);
      onToast("info", t("已删除工作区“{name}”", { name: c.name }));
      await onDataChanged();
    } catch (e) {
      onToast("error", String(e));
    }
  }

  return (
    <div className="cms-page">
      <div className="cms-page-head">
        <div>
          <h1>{t("工作区")}</h1>
          <p className="cms-subtitle">{t("按主题或团队整理文档")}</p>
        </div>
        <div className="cms-page-actions">
          <button type="button" className="cms-btn primary" onClick={onNewCollection}>
            <Icon name="plus" size={16} /> {t("新建工作区")}
          </button>
        </div>
      </div>
      <div className="cms-workspace-grid">
        {collections.map((c, i) => (
          <article key={c.id} className="cms-card cms-workspace-card">
            <div className="cms-workspace-top">
              <span className="cms-workspace-ico" style={{ background: `${dotColor(i)}18`, color: dotColor(i) }}>
                <Icon name={CARD_ICONS[i % CARD_ICONS.length]} size={22} />
              </span>
              <div className="cms-workspace-menu">
                <button type="button" className="cms-iconbtn" title={t("重命名")} aria-label={t("重命名")} onClick={() => onEditCollection(c)}>
                  <Icon name="edit" size={16} />
                </button>
                <button type="button" className="cms-iconbtn danger" title={t("删除")} aria-label={t("删除")} onClick={() => remove(c)}>
                  <Icon name="trash" size={16} />
                </button>
              </div>
            </div>
            <h2>{c.name}</h2>
            <p className="cms-muted">{c.description || t("文档集合")}</p>
            <div className="cms-workspace-foot">
              <span className="cms-muted">{t("{n} 个文档", { n: c.documentCount })}</span>
              <button type="button" className="cms-linkbtn" onClick={() => onOpenWorkspace(c.id)}>
                {t("查看")} <Icon name="chevronRight" size={14} />
              </button>
            </div>
          </article>
        ))}
        <button type="button" className="cms-workspace-add" onClick={onNewCollection}>
          <span className="cms-workspace-add-ico">
            <Icon name="plus" size={22} />
          </span>
          <strong>{t("新建工作区")}</strong>
          <span className="cms-muted">{t("创建新的文档集合")}</span>
        </button>
      </div>
    </div>
  );
}
