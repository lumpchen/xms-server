import { useCallback, useEffect, useRef, useState } from "react";
import { api, confirmAction, onModelDownload, pickLocalFile } from "../api";
import { t } from "../i18n";
import type { EmbedModelInfo, LlmConfigView } from "../types";
import { totalBytesLabel } from "../cmsFormat";
import { Icon } from "./icons";

interface Props {
  onToast: (kind: "info" | "error", text: string) => void;
}

const PRESETS = [
  { id: "openai", name: "OpenAI", baseUrl: "https://api.openai.com/v1", model: "gpt-4o-mini" },
  { id: "deepseek", name: "DeepSeek", baseUrl: "https://api.deepseek.com", model: "deepseek-chat" },
  { id: "moonshot", name: "Moonshot (Kimi)", baseUrl: "https://api.moonshot.cn/v1", model: "moonshot-v1-8k" },
  { id: "qwen", name: "Qwen (DashScope)", baseUrl: "https://dashscope.aliyuncs.com/compatible-mode/v1", model: "qwen-plus" },
  { id: "ollama", name: "Ollama (localhost)", baseUrl: "http://localhost:11434/v1", model: "qwen2.5:3b" },
  { id: "custom", name: "Custom (OpenAI compatible)", baseUrl: "", model: "" },
];

export function LlmSettings({ onToast }: Props) {
  const [cfg, setCfg] = useState<LlmConfigView | null>(null);
  const [models, setModels] = useState<EmbedModelInfo[]>([]);
  const [progress, setProgress] = useState<Record<string, { done: number; total: number }>>({});
  const [busy, setBusy] = useState<string | null>(null);
  const [uploading, setUploading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [provider, setProvider] = useState("custom");
  const [baseUrl, setBaseUrl] = useState("");
  const [apiModel, setApiModel] = useState("");
  const [apiKey, setApiKey] = useState("");
  const live = useRef(true);

  const refresh = useCallback(async () => {
    const [c, m] = await Promise.all([api.getLlmConfig(), api.listLlmModels()]);
    if (!live.current) return;
    setCfg(c);
    setModels(m);
  }, []);

  useEffect(() => {
    live.current = true;
    refresh()
      .then(() => api.getLlmConfig())
      .then((c) => {
        if (!live.current) return;
        setProvider(c.api.provider || "custom");
        setBaseUrl(c.api.baseUrl);
        setApiModel(c.api.model);
      })
      .catch((e) => setError(String(e)));
    const unDownload = onModelDownload((p) => setProgress((cur) => ({ ...cur, [p.id]: { done: p.done, total: p.total } })));
    return () => {
      live.current = false;
      unDownload();
    };
  }, [refresh]);

  async function save(next: LlmConfigView, key?: string) {
    setError(null);
    try {
      const saved = await api.setLlmConfig({
        mode: next.mode,
        model: next.model,
        api: {
          provider,
          baseUrl,
          model: apiModel,
          key: key && key.trim() ? key.trim() : undefined,
        },
      });
      setCfg(saved);
      if (key) setApiKey("");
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
      await api.downloadLlmModel(m.id);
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
      await api.deleteLlmModel(m.id);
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
      const model = await api.uploadLlmModel(file);
      onToast("info", t("模型已上传：{name}", { name: model.name }));
      if (!cfg?.model) {
        await save({ ...(cfg as LlmConfigView), mode: "local", model: model.id });
      }
      await refresh();
    } catch (e) {
      setError(String(e));
    } finally {
      setUploading(false);
    }
  }

  function pickProvider(id: string) {
    setProvider(id);
    const p = PRESETS.find((x) => x.id === id);
    if (p && id !== "custom") {
      setBaseUrl(p.baseUrl);
      setApiModel(p.model);
    }
  }

  const apiReady = baseUrl.trim() !== "" && apiModel.trim() !== "";

  return (
    <section className="cms-card cms-settings-card">
      <div className="cms-settings-title-row">
        <div>
          <h2>{t("文档 AI 对话模型")}</h2>
          <p className="cms-muted">{t("用于文档内 AI 对话：先在文档中找出相关段落，再交给本地模型或在线接口作答。")}</p>
        </div>
        {cfg && (
          <div className="cms-segmented">
            <button type="button" className={cfg.mode === "local" ? "on" : ""} onClick={() => void save({ ...cfg, mode: "local" })}>
              {t("本地模型")}
            </button>
            <button type="button" className={cfg.mode === "api" ? "on" : ""} onClick={() => void save({ ...cfg, mode: "api" })}>
              {t("在线接口")}
            </button>
          </div>
        )}
      </div>
      {error && <p className="cms-error" role="alert">{error}</p>}
      {!cfg ? (
        <p className="cms-muted">{t("加载中…")}</p>
      ) : cfg.mode === "api" ? (
        <div className="cms-llm-form">
          <p className="cms-muted cms-small cms-llm-warn">{t("使用在线接口时，问题和检索到的文档片段会发送到对方服务器。涉及机密文档请使用本地模型。")}</p>
          <div className="cms-limits-form">
            <label className="cms-field">
              <span>{t("服务商")}</span>
              <select value={provider} onChange={(e) => pickProvider(e.target.value)}>
                {PRESETS.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.id === "custom" ? t("自定义（兼容 OpenAI 接口）") : p.name}
                  </option>
                ))}
              </select>
            </label>
            <label className="cms-field">
              <span>{t("接口地址")}</span>
              <input value={baseUrl} onChange={(e) => setBaseUrl(e.target.value)} placeholder="https://api.example.com/v1" spellCheck={false} />
            </label>
            <label className="cms-field">
              <span>{t("模型名")}</span>
              <input value={apiModel} onChange={(e) => setApiModel(e.target.value)} placeholder="deepseek-chat" spellCheck={false} />
            </label>
            <label className="cms-field">
              <span>API Key</span>
              <input
                type="password"
                value={apiKey}
                onChange={(e) => setApiKey(e.target.value)}
                placeholder={cfg.api.hasKey ? t("已保存（留空保持不变）") : ""}
                autoComplete="off"
                spellCheck={false}
              />
            </label>
          </div>
          <div className="cms-form-actions">
            <button type="button" className="cms-btn primary" disabled={!apiReady} onClick={() => void save({ ...cfg, mode: "api" }, apiKey)}>
              {t("保存并使用")}
            </button>
          </div>
        </div>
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
                      <button type="button" className="cms-btn small" onClick={() => void api.cancelLlmDownload(m.id).catch(() => {})}>
                        {t("取消")}
                      </button>
                    ) : m.downloaded ? (
                      <>
                        {!m.active && (
                          <button
                            type="button"
                            className="cms-btn small primary"
                            disabled={busy != null}
                            onClick={() => void save({ ...cfg, mode: "local", model: m.id })}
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
            {cfg.model && <span className="cms-muted cms-small">{t("当前使用：{name}", { name: models.find((m) => m.id === cfg.model)?.name ?? cfg.model })}</span>}
          </div>
        </>
      )}
    </section>
  );
}
