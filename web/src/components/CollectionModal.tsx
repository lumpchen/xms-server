import { useEffect, useState } from "react";
import { api } from "../api";
import { t } from "../i18n";
import type { Collection } from "../types";
import { Icon } from "./icons";

interface Props {
  collection?: Collection | null;
  onClose: () => void;
  onSaved: (c: Collection) => void | Promise<void>;
}

export function CollectionModal({ collection, onClose, onSaved }: Props) {
  const editing = !!collection;
  const [name, setName] = useState(collection?.name ?? "");
  const [description, setDescription] = useState(collection?.description ?? "");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const h = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", h);
    return () => window.removeEventListener("keydown", h);
  }, [onClose]);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    const n = name.trim();
    if (!n) return;
    setBusy(true);
    setError(null);
    try {
      const saved = collection ? await api.updateCollection(collection.id, { name: n, description: description.trim() }) : await api.createCollection(n, description.trim());
      await onSaved(saved);
      onClose();
    } catch (err) {
      setError(String(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="cms-modal-backdrop" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <form className="cms-modal" onSubmit={submit}>
        <div className="cms-modal-head">
          <h2>{editing ? t("重命名工作区") : t("新建工作区")}</h2>
          <button type="button" className="cms-iconbtn" onClick={onClose} aria-label={t("关闭")}>
            <Icon name="close" size={18} />
          </button>
        </div>
        <p className="cms-muted">{t("工作区用于归类文档。上传的文件保存在服务器受管存储中。")}</p>
        {error && <p className="cms-error">{error}</p>}
        <label className="cms-field">
          <span>{t("名称")}</span>
          <input autoFocus value={name} onChange={(e) => setName(e.target.value)} placeholder={t("例如：产品文档")} maxLength={120} />
        </label>
        <label className="cms-field">
          <span>{t("描述（可选）")}</span>
          <input value={description} onChange={(e) => setDescription(e.target.value)} placeholder={t("简单描述此工作区")} />
        </label>
        <div className="cms-modal-actions">
          <button type="button" className="cms-btn ghost" onClick={onClose} disabled={busy}>
            {t("取消")}
          </button>
          <button type="submit" className="cms-btn primary" disabled={busy || !name.trim()}>
            {busy ? t("保存中…") : editing ? t("保存") : t("新建")}
          </button>
        </div>
      </form>
    </div>
  );
}
