import { useCallback, useEffect, useRef, useState } from "react";
import { api, confirmAction, onEmbed, onModelDownload, pickLocalFile } from "../api";
import { t } from "../i18n";
import type { EmbedConfigView, EmbedModelInfo, EmbedStatus } from "../types";
import { totalBytesLabel } from "../cmsFormat";
import { Icon } from "./icons";

interface Props {
  onToast: (kind: "info" | "error", text: string) => void;
}

export function EmbedSettings({ onToast }: Props) {
  const [cfg, setCfg] = useState<EmbedConfigView | null>(null);
  const [models, setModels] = useState<EmbedModelInfo[]>([]);
  const [status, setStatus] = useState<EmbedStatus | null>(null);
  const [progress, setProgress] = useState<Record<string, { done: number; total: number }>>({});
  const [busy, setBusy] = useState<string | null>(null);
  const [uploading, setUploading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const live = useRef(true);

  const refresh = useCallback(async () => {
    const [c, m, s] = await Promise.all([api.getEmbedConfig(), api.listEmbedModels(), api.embedStatus()]);
    if (!live.current) return;
    setCfg(c);
    setModels(m);
    setStatus(s);
  }, []);

  useEffect(() => {
    live.current = true;
    refresh().catch((e) => setError(String(e)));
    const unDownload = onModelDownload((p) => setProgress((cur) => ({ ...cur, [p.id]: { done: p.done, total: p.total } })));
    const unEmbed = onEmbed({
      progress: (done, total) => setStatus((s) => (s ? { ...s, done, total, running: true } : s)),
      finished: (e) => {
        if (e) setError(e);
        api.embedStatus().then((s) => live.current && setStatus(s)).catch(() => {});
      },
    });
    const timer = window.setInterval(() => {
      api.embedStatus().then((s) => live.current && setStatus(s)).catch(() => {});
    }, 4000);
    return () => {
      live.current = false;
      unDownload();
      unEmbed.forEach((f) => f());
      window.clearInterval(timer);
    };
  }, [refresh]);

  async function save(next: EmbedConfigView) {
    setError(null);
    try {
      const saved = await api.setEmbedConfig(next);
      setCfg(saved);
      setTimeout(() => live.current && refresh().catch(() => {}), 500);
      await refresh();
    } catch (e) {
      setError(String(e));
    }
  }

  async function download(m: EmbedModelInfo) {
    setError(null);
    setBusy(`download:${m.id}`);
    setProgress((cur) => ({ ...cur, [m.id]: { done: 0, total: m.size } }));
    try {
      await api.downloadEmbedModel(m.id);
      onToast("info", t("模型下载完成：{name}", { name: m.name }));
    } catch (e) {
      if (!String(e).toLowerCase().includes("cancel")) setError(String(e));
    } finally {
      setProgress((cur) => {
        const { [m.id]: _, ...rest } = cur;
        return rest;
      });
      setBusy(null);
      refresh().catch(() => {});
    }
  }

  async function remove(m: EmbedModelInfo) {
    if (!(await confirmAction(t("删除模型文件 {name}？", { name: m.name })))) return;
    setError(null);
    setBusy(`delete:${m.id}`);
    try {
      await api.deleteEmbedModel(m.id);
      onToast("info", t("已删除模型：{name}", { name: m.name }));
      await refresh();
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(null);
    }
  }

  async function upload() {
    const file = await pickLocalFile(".gguf");
    if (!file) return;
    if (!/\.gguf$/i.test(file.name)) {
      setError(t("请选择 .gguf 模型文件"));
      return;
    }
    setError(null);
    setUploading(true);
    try {
      const model = await api.uploadEmbedModel(file);
      onToast("info", t("模型已上传：{name}", { name: model.name }));
      if (!cfg?.model) {
        try {
          const saved = await api.setEmbedConfig({ enabled: cfg?.enabled ?? true, model: model.id });
          setCfg(saved);
        } catch {}
      }
      await refresh();
    } catch (e) {
      setError(String(e));
    } finally {
      setUploading(false);
    }
  }

  function modelLabel(id: string | null | undefined): string {
    if (!id) return "";
    return models.find((m) => m.id === id)?.name ?? id;
  }

  const pct = status && status.total > 0 ? Math.min(100, (status.done / status.total) * 100) : 0;

  return (
    <section className="cms-card cms-settings-card">
      <div className="cms-settings-title-row">
        <div>
          <h2>{t("语义检索（向量模型）")}</h2>
          <p className="cms-muted">
            {t("给文档的每一段文字生成向量后，搜索可以按意思而不只是按字面找资料，问法和原文用词不同也能找到。模型与计算都在本机完成。")}
          </p>
        </div>
        {cfg && (
          <label className="cms-switch">
            <input type="checkbox" checked={cfg.enabled} onChange={(e) => void save({ ...cfg, enabled: e.target.checked })} />
            <span>{t("为文档生成向量")}</span>
          </label>
        )}
      </div>
      {error && <p className="cms-error" role="alert">{error}</p>}
      {!cfg ? (
        <p className="cms-muted">{t("加载中…")}</p>
      ) : (
        <>
          <div className="cms-embed-list">
            {models.map((m) => {
              const pr = progress[m.id];
              const working = busy === `download:${m.id}`;
              return (
                <div key={m.id} className={"cms-embed-row" + (m.active ? " active" : "")}>
                  <div className="cms-embed-main">
                    <div className="cms-embed-name">
                      {m.name}
                      {m.active && <span className="cms-pill-tag">{t("使用中")}</span>}
                      {m.custom && <span className="cms-embed-tag">{t("本地模型")}</span>}
                    </div>
                    <div className="cms-muted cms-small">
                      {(m.custom ? m.desc : t(m.desc))} · {totalBytesLabel(m.size)}
                    </div>
                    {pr && (
                      <div className="cms-embed-progress" title={`${totalBytesLabel(pr.done)} / ${totalBytesLabel(pr.total)}`}>
                        <span style={{ width: `${Math.min(100, (pr.done / Math.max(1, pr.total)) * 100)}%` }} />
                      </div>
                    )}
                  </div>
                  <div className="cms-embed-actions">
                    {pr ? (
                      <button type="button" className="cms-btn small" onClick={() => void api.cancelEmbedDownload(m.id).catch(() => {})}>
                        {t("取消")}
                      </button>
                    ) : m.downloaded ? (
                      <>
                        {!m.active && (
                          <button
                            type="button"
                            className="cms-btn small primary"
                            disabled={busy != null}
                            onClick={() => void save({ enabled: cfg.enabled, model: m.id })}
                          >
                            {t("使用")}
                          </button>
                        )}
                        <button type="button" className="cms-btn small danger" disabled={busy != null} onClick={() => void remove(m)}>
                          {t("删除")}
                        </button>
                      </>
                    ) : (
                      <button type="button" className="cms-btn small" disabled={working || busy != null} onClick={() => void download(m)}>
                        {working ? t("下载中…") : t("下载")}
                      </button>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
          <div className="cms-embed-foot">
            <button type="button" className="cms-btn" disabled={uploading || busy != null} onClick={() => void upload()}>
              <Icon name="upload" size={15} /> {uploading ? t("上传中…") : t("上传本地 .gguf 模型")}
            </button>
            {status && status.model && (
              <span className="cms-muted cms-small">
                {status.total === 0
                  ? t("还没有可处理的文档内容。")
                  : status.done >= status.total
                    ? t("向量已全部生成：{done} 段（{model}）", { done: status.done, model: modelLabel(status.model) })
                    : t("正在生成向量：{done} / {total} 段（{model}）", {
                        done: status.done,
                        total: status.total,
                        model: modelLabel(status.model),
                      })}
              </span>
            )}
          </div>
          {status && status.model && status.total > 0 && status.done < status.total && (
            <div className="cms-progress cms-embed-bar">
              <span style={{ width: `${pct}%` }} />
            </div>
          )}
          {cfg.enabled && status && !status.model && <p className="cms-muted cms-small">{t("下载或选择一个向量模型后开始生成。")}</p>}
          {status?.ready && <p className="cms-muted cms-small cms-embed-ready">{t("语义检索已可用。")}</p>}
        </>
      )}
    </section>
  );
}
