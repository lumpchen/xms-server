import { useEffect } from "react";
import { t } from "../i18n";
import type { ConflictItem, ConflictPolicy } from "../types";
import { Icon, type IconName } from "./icons";

interface Props {
  conflicts: ConflictItem[];
  /** null = cancel the upload */
  onChoose: (policy: ConflictPolicy | null) => void;
}

const OPTIONS: { policy: ConflictPolicy; title: string; description: string; icon: IconName; tone: string }[] = [
  {
    policy: "rename",
    title: "自动重命名",
    description: "保留已有文件，新文件自动重命名（如 name-1.ext）",
    icon: "documents",
    tone: "blue",
  },
  {
    policy: "overwrite",
    title: "覆盖已有文件",
    description: "用新文件替换已有内容，原内容不保留",
    icon: "upload",
    tone: "orange",
  },
  {
    policy: "version",
    title: "创建新版本",
    description: "保留历史版本，新文件作为最新版本",
    icon: "clock",
    tone: "green",
  },
];

export function UploadConflictDialog({ conflicts, onChoose }: Props) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onChoose(null);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onChoose]);

  const shown = conflicts.slice(0, 4);
  return (
    <div className="cms-modal-backdrop cms-conflict-backdrop" onMouseDown={(e) => e.target === e.currentTarget && onChoose(null)}>
      <div className="cms-modal cms-conflict-modal" role="dialog" aria-modal="true" aria-label={t("同名文件已存在")}>
        <div className="cms-modal-head">
          <h2>{t("同名文件已存在")}</h2>
          <button type="button" className="cms-iconbtn" onClick={() => onChoose(null)} aria-label={t("关闭")}>
            <Icon name="close" size={18} />
          </button>
        </div>
        <p className="cms-muted">{t("以下文件已存在，请选择处理方式：")}</p>
        <ul className="cms-conflict-list">
          {shown.map((c, i) => (
            <li key={`${c.path}/${c.name}/${i}`}>
              <Icon name="file" size={15} />
              <span>{c.path ? `${c.path}/${c.name}` : c.name}</span>
            </li>
          ))}
          {conflicts.length > shown.length && <li className="cms-muted">{t("还有 {n} 个文件", { n: conflicts.length - shown.length })}</li>}
        </ul>
        <div className="cms-conflict-options">
          {OPTIONS.map((o) => (
            <button key={o.policy} type="button" className="cms-conflict-option" onClick={() => onChoose(o.policy)}>
              <span className={`cms-conflict-ico ${o.tone}`}>
                <Icon name={o.icon} size={19} />
              </span>
              <span>
                <strong>{t(o.title)}</strong>
                <small>{t(o.description)}</small>
              </span>
              <Icon name="chevronRight" size={16} />
            </button>
          ))}
        </div>
        <div className="cms-modal-actions">
          <button type="button" className="cms-btn ghost" onClick={() => onChoose(null)}>
            {t("取消")}
          </button>
        </div>
      </div>
    </div>
  );
}
