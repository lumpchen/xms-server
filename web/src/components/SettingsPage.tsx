import { useEffect, useState } from "react";
import { api } from "../api";
import { getLang, setLang, t } from "../i18n";
import type { IndexLimits, LibraryStats } from "../types";
import { totalBytesLabel } from "../cmsFormat";
import { Icon } from "./icons";

interface Props {
  stats: LibraryStats;
  onToast: (kind: "info" | "error", text: string) => void;
}

export function SettingsPage({ stats, onToast }: Props) {
  const [limits, setLimits] = useState<IndexLimits | null>(null);
  const [busy, setBusy] = useState(false);
  const lang = getLang();

  useEffect(() => {
    api.getIndexLimits().then(setLimits).catch((e) => onToast("error", String(e)));
  }, [onToast]);

  async function saveLimits(e: React.FormEvent) {
    e.preventDefault();
    if (!limits) return;
    setBusy(true);
    try {
      const saved = await api.setIndexLimits(limits);
      setLimits(saved);
      onToast("info", t("索引设置已保存"));
    } catch (err) {
      onToast("error", String(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="cms-page">
      <div className="cms-page-head">
        <div>
          <h1>{t("设置")}</h1>
          <p className="cms-subtitle">{t("管理语言、索引与存储信息")}</p>
        </div>
      </div>
      <div className="cms-settings-grid">
        <div className="cms-settings-main">
          <section className="cms-card cms-settings-card">
            <h2>{t("常规")}</h2>
            <div className="cms-setting-row">
              <div>
                <div className="cms-setting-title">{t("界面语言")}</div>
                <div className="cms-muted">{t("切换中文 / English")}</div>
              </div>
              <div className="cms-segmented">
                <button type="button" className={lang === "zh" ? "on" : ""} onClick={() => setLang("zh")}>
                  中文
                </button>
                <button type="button" className={lang === "en" ? "on" : ""} onClick={() => setLang("en")}>
                  English
                </button>
              </div>
            </div>
            <div className="cms-setting-row">
              <div>
                <div className="cms-setting-title">{t("存储用量")}</div>
                <div className="cms-muted">
                  {t("{n} 个文档，共 {size}", { n: stats.documents, size: totalBytesLabel(stats.bytes) })}
                </div>
              </div>
              <span className="cms-pill-tag">{t("{n} 个工作区", { n: stats.collections })}</span>
            </div>
          </section>

          <section className="cms-card cms-settings-card">
            <h2>{t("索引设置")}</h2>
            <p className="cms-muted">{t("控制大文件索引页数与读取上限。")}</p>
            {limits ? (
              <form className="cms-limits-form" onSubmit={saveLimits}>
                <label className="cms-field">
                  <span>{t("大文件阈值（MB）")}</span>
                  <input type="number" min={1} value={limits.largeFileMb} onChange={(e) => setLimits({ ...limits, largeFileMb: Number(e.target.value) || 0 })} />
                </label>
                <label className="cms-field">
                  <span>{t("大文件索引页数")}</span>
                  <input type="number" min={1} value={limits.partialPages} onChange={(e) => setLimits({ ...limits, partialPages: Number(e.target.value) || 0 })} />
                </label>
                <label className="cms-field">
                  <span>{t("Word/Excel 读取大小（MB）")}</span>
                  <input type="number" min={1} value={limits.ooxmlHeadMb} onChange={(e) => setLimits({ ...limits, ooxmlHeadMb: Number(e.target.value) || 0 })} />
                </label>
                <div className="cms-form-actions">
                  <button type="submit" className="cms-btn primary" disabled={busy}>
                    {busy ? t("保存中…") : t("保存设置")}
                  </button>
                </div>
              </form>
            ) : (
              <p className="cms-muted">{t("加载中…")}</p>
            )}
          </section>
        </div>
        <aside className="cms-security-card">
          <div className="cms-security-icon">
            <Icon name="lock" size={28} />
          </div>
          <h2>{t("您的数据受到保护")}</h2>
          <p>{t("所有文档都保存在本地服务器的受管存储中，不暴露服务器路径。")}</p>
        </aside>
      </div>
    </div>
  );
}
