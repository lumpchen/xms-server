import { useEffect, useState } from "react";
import { api, confirmAction } from "../api";
import { t } from "../i18n";
import type { Collection } from "../types";

interface Props {
  collections: Collection[];
  onChanged: () => Promise<void>;
  onClose: () => void;
}

/** Manage collections (CMS content libraries): create, rename, delete. */
export function CollectionsDialog({ collections, onChanged, onClose }: Props) {
  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const [editingId, setEditingId] = useState<number | null>(null);
  const [editName, setEditName] = useState("");
  const [editDesc, setEditDesc] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const h = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", h);
    return () => window.removeEventListener("keydown", h);
  }, [onClose]);

  async function run(fn: () => Promise<void>) {
    setBusy(true);
    setError(null);
    try {
      await fn();
      await onChanged();
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(false);
    }
  }

  const create = (e: React.FormEvent) => {
    e.preventDefault();
    const n = name.trim();
    if (!n) return;
    void run(async () => {
      await api.createCollection(n, description.trim());
      setName("");
      setDescription("");
    });
  };

  const saveEdit = (id: number) => {
    const n = editName.trim();
    if (!n) return;
    void run(async () => {
      await api.updateCollection(id, { name: n, description: editDesc.trim() });
      setEditingId(null);
    });
  };

  const remove = (c: Collection) => {
    void (async () => {
      if (!(await confirmAction(t("删除内容库“{name}”及其中的所有文档吗？此操作不可恢复。", { name: c.name })))) return;
      await run(async () => {
        await api.deleteCollection(c.id);
        if (editingId === c.id) setEditingId(null);
      });
    })();
  };

  return (
    <div className="ac-backdrop" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="ac-dialog col-dialog" role="dialog" aria-modal="true" aria-label={t("管理内容库")}>
        <h2>{t("管理内容库")}</h2>
        <p className="ac-hint">{t("内容库用于归类文档。上传的文档保存在服务器受管存储中，不会暴露服务器路径。")}</p>
        {error && <p className="pe-error">{error}</p>}
        <ul className="col-list">
          {collections.map((c) => (
            <li key={c.id} className="col-row">
              {editingId === c.id ? (
                <div className="col-edit">
                  <input value={editName} onChange={(e) => setEditName(e.target.value)} placeholder={t("名称")} autoFocus />
                  <input value={editDesc} onChange={(e) => setEditDesc(e.target.value)} placeholder={t("描述（可选）")} />
                  <div className="col-actions">
                    <button type="button" className="primary" disabled={busy || !editName.trim()} onClick={() => saveEdit(c.id)}>{t("保存")}</button>
                    <button type="button" onClick={() => setEditingId(null)} disabled={busy}>{t("取消")}</button>
                  </div>
                </div>
              ) : (
                <>
                  <div className="col-info">
                    <strong>{c.name}</strong>
                    <span className="muted">{t("{n} 个文档", { n: c.documentCount })}</span>
                    {c.description && <span className="ac-hint">{c.description}</span>}
                  </div>
                  <div className="col-actions">
                    <button type="button" onClick={() => { setEditingId(c.id); setEditName(c.name); setEditDesc(c.description); }} disabled={busy}>{t("重命名")}</button>
                    <button type="button" className="danger" onClick={() => remove(c)} disabled={busy}>{t("删除")}</button>
                  </div>
                </>
              )}
            </li>
          ))}
        </ul>
        <form className="col-create" onSubmit={create}>
          <h3>{t("新建内容库")}</h3>
          <div className="col-create-row">
            <input value={name} onChange={(e) => setName(e.target.value)} placeholder={t("名称")} aria-label={t("名称")} />
            <input value={description} onChange={(e) => setDescription(e.target.value)} placeholder={t("描述（可选）")} aria-label={t("描述（可选）")} />
            <button type="submit" className="primary" disabled={busy || !name.trim()}>{t("新建")}</button>
          </div>
        </form>
        <div className="ac-actions">
          <button type="button" onClick={onClose}>{t("关闭")}</button>
        </div>
      </div>
    </div>
  );
}
