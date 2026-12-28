import { useMemo, useState } from "react";
import { api } from "../api";
import { t } from "../i18n";
import type { ConflictItem, ConflictPolicy, FolderFile } from "../types";
import { totalBytesLabel } from "../cmsFormat";
import { Icon } from "./icons";
import { UploadConflictDialog } from "./UploadConflictDialog";

interface Props {
  collectionId: number;
  collectionName: string;
  folderName: string;
  files: FolderFile[];
  onClose: () => void;
  /** Called after uploading (success or partial) so the list can refresh. */
  onComplete: (uploadedCount: number) => void | Promise<void>;
}

const MAX_FILES_PER_BATCH = 8;
const MAX_BYTES_PER_BATCH = 32 * 1024 * 1024;

export function UploadFolderDialog({ collectionId, collectionName, folderName, files, onClose, onComplete }: Props) {
  const groups = useMemo(() => {
    const counts = new Map<string, number>();
    for (const f of files) counts.set(f.ext, (counts.get(f.ext) ?? 0) + 1);
    return [...counts.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
  }, [files]);

  const [selected, setSelected] = useState<Set<string>>(() => new Set(groups.map(([ext]) => ext)));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [progress, setProgress] = useState<{ done: number; total: number } | null>(null);
  const [conflicts, setConflicts] = useState<ConflictItem[] | null>(null);

  const chosen = useMemo(() => files.filter((f) => selected.has(f.ext)), [files, selected]);
  const chosenBytes = useMemo(() => chosen.reduce((n, f) => n + f.file.size, 0), [chosen]);

  function toggle(ext: string) {
    setSelected((cur) => {
      const next = new Set(cur);
      if (next.has(ext)) next.delete(ext);
      else next.add(ext);
      return next;
    });
  }

  async function beginUpload() {
    if (busy || chosen.length === 0) return;
    setError(null);
    try {
      const check = await api.checkUploadConflicts(
        collectionId,
        chosen.map((f) => ({ name: f.file.name, path: f.path })),
      );
      if (check.conflicts.length) {
        setConflicts(check.conflicts);
        return;
      }
    } catch (e) {
      setError(t("上传失败：{m}", { m: String(e) }));
      return;
    }
    await startUpload("rename");
  }

  async function startUpload(policy: ConflictPolicy) {
    if (busy || chosen.length === 0) return;
    setBusy(true);
    setError(null);
    const total = chosen.length;
    setProgress({ done: 0, total });
    let done = 0;
    try {
      let i = 0;
      while (i < chosen.length) {
        const batch: FolderFile[] = [];
        let bytes = 0;
        while (i < chosen.length && batch.length < MAX_FILES_PER_BATCH && (batch.length === 0 || bytes + chosen[i].file.size <= MAX_BYTES_PER_BATCH)) {
          batch.push(chosen[i]);
          bytes += chosen[i].file.size;
          i++;
        }
        await api.uploadEntries(
          collectionId,
          batch.map((f) => ({ file: f.file, path: f.path })),
          policy,
        );
        done += batch.length;
        setProgress({ done, total });
      }
      await onComplete(done);
      onClose();
    } catch (e) {
      if (done > 0) await onComplete(done);
      setError(t("部分文件上传失败：{m}", { m: String(e) }));
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <div className="cms-modal-backdrop" onMouseDown={(e) => !busy && e.target === e.currentTarget && onClose()}>
      <div className="cms-modal cms-folder-modal" role="dialog" aria-modal="true" aria-label={t("上传文件夹")}>
        <div className="cms-modal-head">
          <h2>{t("上传文件夹")}</h2>
          <button type="button" className="cms-iconbtn" onClick={onClose} disabled={busy} aria-label={t("关闭")}>
            <Icon name="close" size={18} />
          </button>
        </div>

        <div className="cms-folder-summary">
          <span className="cms-folder-ico">
            <Icon name="folder" size={22} />
          </span>
          <div>
            <strong>{folderName}</strong>
            <span className="cms-muted">{t("扫描到 {n} 个文件，共 {m} 种格式", { n: files.length, m: groups.length })}</span>
          </div>
        </div>

        <div className="cms-folder-target">
          <span className="cms-muted">{t("目标工作区")}</span>
          <span className="cms-pill-tag">{collectionName}</span>
        </div>

        {error && <p className="cms-error">{error}</p>}

        <div>
          <div className="cms-format-head">
            <h3>{t("选择要上传的格式")}</h3>
            <div>
              <button
                type="button"
                className="cms-linkbtn"
                disabled={busy}
                onClick={() => setSelected(new Set(groups.map(([ext]) => ext)))}
              >
                {t("全选")}
              </button>
              <span className="cms-muted"> · </span>
              <button type="button" className="cms-linkbtn" disabled={busy} onClick={() => setSelected(new Set())}>
                {t("清空")}
              </button>
            </div>
          </div>
          <div className="cms-format-grid">
            {groups.map(([ext, count]) => (
              <label key={ext} className={"cms-format-item" + (selected.has(ext) ? " on" : "")}>
                <input type="checkbox" checked={selected.has(ext)} onChange={() => toggle(ext)} disabled={busy} />
                <span className="cms-format-name">{ext === "other" ? t("其他") : ext.toUpperCase()}</span>
                <span className="cms-format-count">{count}</span>
              </label>
            ))}
          </div>
        </div>

        <div className="cms-folder-foot">
          <span className="cms-muted">
            {t("已选 {n} / {total} 个文件 · {size}", { n: chosen.length, total: files.length, size: totalBytesLabel(chosenBytes) })}
          </span>
          {progress && <span>{t("正在上传 {done} / {total}", { done: progress.done, total: progress.total })}</span>}
        </div>
        {progress && (
          <div className="cms-progress">
            <span style={{ width: `${Math.round((progress.done / progress.total) * 100)}%` }} />
          </div>
        )}

        <div className="cms-modal-actions">
          <button type="button" className="cms-btn ghost" onClick={onClose} disabled={busy}>
            {t("取消")}
          </button>
          <button type="button" className="cms-btn primary" onClick={() => void beginUpload()} disabled={busy || chosen.length === 0}>
            <Icon name="upload" size={16} /> {busy ? t("上传中…") : t("开始上传")}
          </button>
        </div>
      </div>
      </div>
      {conflicts && (
        <UploadConflictDialog
          conflicts={conflicts}
          onChoose={(policy) => {
            setConflicts(null);
            if (policy) void startUpload(policy);
          }}
        />
      )}
    </>
  );
}