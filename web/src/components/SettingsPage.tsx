import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { api, confirmAction } from "../api";
import { getLang, setLang, t } from "../i18n";
import type { FontFaceInfo, FontFileInfo, IndexLimits, LibraryStats } from "../types";
import { formatDate, totalBytesLabel } from "../cmsFormat";
import { Icon } from "./icons";
import { UploadFontFolderDialog, type FontFolderFile } from "./UploadFontFolderDialog";
import { EmbedSettings } from "./EmbedSettings";
import { LlmSettings } from "./LlmSettings";

interface Props {
  stats: LibraryStats;
  onToast: (kind: "info" | "error", text: string) => void;
}

interface FontVariant {
  file: FontFileInfo;
  face: FontFaceInfo;
  key: string;
}

interface FontFamilyGroup {
  family: string;
  variants: FontVariant[];
}

const FONT_EXTS = new Set(["ttf", "otf", "ttc", "otc"]);

function groupFonts(files: FontFileInfo[]): FontFamilyGroup[] {
  const map = new Map<string, FontFamilyGroup>();
  for (const file of files) {
    const fallback = file.name.replace(/\.[^.]+$/, "");
    const faces: FontFaceInfo[] =
      file.faces.length > 0
        ? file.faces
        : [{ family: fallback, subfamily: "Regular", fullName: null, weight: null, italic: false }];
    faces.forEach((face, idx) => {
      const family = (face.family || fallback).trim() || fallback;
      const key = family.toLowerCase();
      let group = map.get(key);
      if (!group) {
        group = { family, variants: [] };
        map.set(key, group);
      }
      group.variants.push({ file, face, key: `${file.name}#${idx}` });
    });
  }
  const groups = [...map.values()];
  groups.sort((a, b) => a.family.localeCompare(b.family, undefined, { sensitivity: "base" }));
  for (const g of groups) {
    g.variants.sort(
      (a, b) =>
        (a.face.weight ?? 400) - (b.face.weight ?? 400) ||
        Number(a.face.italic) - Number(b.face.italic) ||
        a.face.subfamily.localeCompare(b.face.subfamily) ||
        a.file.name.localeCompare(b.file.name),
    );
  }
  return groups;
}

export function SettingsPage({ stats, onToast }: Props) {
  const [limits, setLimits] = useState<IndexLimits | null>(null);
  const [busy, setBusy] = useState(false);
  const [fontFiles, setFontFiles] = useState<FontFileInfo[]>([]);
  const [familyCount, setFamilyCount] = useState<number | null>(null);
  const [fontsLoading, setFontsLoading] = useState(true);
  const [fontUploading, setFontUploading] = useState(false);
  const [uploadMenuOpen, setUploadMenuOpen] = useState(false);
  const [folderDraft, setFolderDraft] = useState<{ folderName: string; files: FontFolderFile[] } | null>(null);
  const [fontFilter, setFontFilter] = useState("");
  const [expandedFamilies, setExpandedFamilies] = useState<Set<string>>(new Set());
  const fontRef = useRef<HTMLInputElement>(null);
  const fontFolderRef = useRef<HTMLInputElement>(null);
  const uploadMenuRef = useRef<HTMLDivElement>(null);
  const lang = getLang();

  const fontGroups = useMemo(() => groupFonts(fontFiles), [fontFiles]);
  const fontQuery = fontFilter.trim().toLowerCase();
  const filteredFontGroups = useMemo(() => {
    if (!fontQuery) return fontGroups;
    return fontGroups.filter(
      (g) =>
        g.family.toLowerCase().includes(fontQuery) ||
        g.variants.some((v) => v.file.name.toLowerCase().includes(fontQuery) || v.face.subfamily.toLowerCase().includes(fontQuery)),
    );
  }, [fontGroups, fontQuery]);
  const allFamiliesExpanded =
    filteredFontGroups.length > 0 && filteredFontGroups.every((g) => expandedFamilies.has(g.family.toLowerCase()));

  function toggleFamily(family: string) {
    const key = family.toLowerCase();
    setExpandedFamilies((cur) => {
      const next = new Set(cur);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  }

  function toggleAllFamilies() {
    setExpandedFamilies(allFamiliesExpanded ? new Set() : new Set(filteredFontGroups.map((g) => g.family.toLowerCase())));
  }

  useEffect(() => {
    api.getIndexLimits().then(setLimits).catch((e) => onToast("error", String(e)));
  }, [onToast]);

  useEffect(() => {
    const el = fontFolderRef.current;
    if (!el) return;
    el.setAttribute("webkitdirectory", "");
    el.setAttribute("directory", "");
    el.setAttribute("multiple", "");
  }, []);

  useEffect(() => {
    if (!uploadMenuOpen) return;
    const onDown = (e: MouseEvent) => {
      if (!uploadMenuRef.current?.contains(e.target as Node)) setUploadMenuOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setUploadMenuOpen(false);
    };
    document.addEventListener("mousedown", onDown);
    window.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDown);
      window.removeEventListener("keydown", onKey);
    };
  }, [uploadMenuOpen]);

  const refreshFonts = useCallback(async () => {
    setFontsLoading(true);
    try {
      const [files, families] = await Promise.all([api.listFontFiles(), api.fontFamilies().catch(() => [])]);
      setFontFiles(files);
      setFamilyCount(families.length);
    } catch (e) {
      onToast("error", String(e));
    } finally {
      setFontsLoading(false);
    }
  }, [onToast]);

  useEffect(() => {
    refreshFonts().catch(() => {});
  }, [refreshFonts]);

  async function uploadFonts(list: File[]) {
    if (!list.length || fontUploading) return;
    const fonts = list.filter((f) => /\.(ttf|otf|ttc|otc)$/i.test(f.name));
    if (!fonts.length) {
      onToast("error", t("请选择 .ttf / .otf / .ttc / .otc 字体文件。"));
      return;
    }
    setFontUploading(true);
    try {
      const r = await api.uploadFonts(fonts);
      onToast("info", t("字体已上传：{n} 个，正在加载…", { n: r.saved.length }));
      await refreshFonts();
    } catch (e) {
      onToast("error", t("字体上传失败：{m}", { m: String(e) }));
    } finally {
      setFontUploading(false);
    }
  }

  function onFontFolderPicked(list: File[]) {
    if (!list.length) return;
    const files: FontFolderFile[] = [];
    let folderName = "";
    for (const f of list) {
      const rel = (f as File & { webkitRelativePath?: string }).webkitRelativePath || f.name;
      const parts = rel.split("/").filter(Boolean);
      if (!folderName && parts.length > 1) folderName = parts[0];
      if (!parts.length) continue;
      if (parts.some((p) => p.startsWith(".") || p.startsWith("~$"))) continue;
      const name = parts[parts.length - 1];
      const dot = name.lastIndexOf(".");
      const ext = dot > 0 ? name.slice(dot + 1).toLowerCase() : "";
      if (!FONT_EXTS.has(ext)) continue;
      files.push({ file: f, ext });
    }
    if (!files.length) {
      onToast("error", t("所选文件夹中没有支持的字体文件（.ttf / .otf / .ttc / .otc）。"));
      return;
    }
    setFolderDraft({ folderName: folderName || t("文件夹"), files });
  }

  async function deleteFont(f: FontFileInfo) {
    if (!(await confirmAction(t("删除字体“{name}”吗？", { name: f.name })))) return;
    try {
      await api.deleteFontFile(f.name);
      onToast("info", t("已删除字体“{name}”", { name: f.name }));
      await refreshFonts();
    } catch (e) {
      onToast("error", String(e));
    }
  }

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
          <p className="cms-subtitle">{t("管理语言、索引、字体与存储信息")}</p>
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

          <LlmSettings onToast={onToast} />

          <EmbedSettings onToast={onToast} />

          <section className="cms-card cms-settings-card">
            <div className="cms-settings-title-row">
              <div>
                <h2>{t("字体管理")}</h2>
                <p className="cms-muted">{t("上传 .ttf / .otf / .ttc / .otc 字体文件，供文档预览、渲染与编辑使用。")}</p>
              </div>
              <div className="cms-upload-menu-wrap" ref={uploadMenuRef}>
                <button
                  type="button"
                  className="cms-btn primary"
                  onClick={() => setUploadMenuOpen((v) => !v)}
                  disabled={fontUploading}
                  aria-haspopup="menu"
                  aria-expanded={uploadMenuOpen}
                >
                  <Icon name="upload" size={16} /> {fontUploading ? t("上传中…") : t("上传字体")} <Icon name="chevronDown" size={14} />
                </button>
                {uploadMenuOpen && (
                  <div className="cms-upload-menu" role="menu">
                    <button
                      type="button"
                      role="menuitem"
                      onClick={() => {
                        setUploadMenuOpen(false);
                        fontRef.current?.click();
                      }}
                    >
                      <span className="cms-upload-menu-ico"><Icon name="file" size={17} /></span>
                      <span>
                        <strong>{t("上传字体文件")}</strong>
                        <small>{t("选择一个或多个字体文件")}</small>
                      </span>
                    </button>
                    <button
                      type="button"
                      role="menuitem"
                      onClick={() => {
                        setUploadMenuOpen(false);
                        fontFolderRef.current?.click();
                      }}
                    >
                      <span className="cms-upload-menu-ico"><Icon name="folder" size={17} /></span>
                      <span>
                        <strong>{t("上传字体文件夹")}</strong>
                        <small>{t("扫描目录并按字体类型上传")}</small>
                      </span>
                    </button>
                  </div>
                )}
              </div>
            </div>
            <input
              ref={fontRef}
              type="file"
              accept=".ttf,.otf,.ttc,.otc"
              multiple
              hidden
              onChange={(e) => {
                const fs = e.target.files ? Array.from(e.target.files) : [];
                e.target.value = "";
                void uploadFonts(fs);
              }}
            />
            <input
              ref={fontFolderRef}
              type="file"
              hidden
              onChange={(e) => {
                const fs = e.target.files ? Array.from(e.target.files) : [];
                e.target.value = "";
                onFontFolderPicked(fs);
              }}
            />
            {fontsLoading ? (
              <p className="cms-muted">{t("加载中…")}</p>
            ) : fontGroups.length === 0 ? (
              <p className="cms-muted cms-small">{t("还没有上传字体。")}</p>
            ) : (
              <>
                <div className="cms-font-toolbar">
                  <div className="cms-toolbar-search cms-font-search">
                    <Icon name="search" size={15} />
                    <input
                      value={fontFilter}
                      onChange={(e) => setFontFilter(e.target.value)}
                      placeholder={t("搜索字体...")}
                      aria-label={t("搜索字体")}
                    />
                    {fontFilter && (
                      <button type="button" className="cms-clear" onClick={() => setFontFilter("")} aria-label={t("清空")}>
                        <Icon name="close" size={12} />
                      </button>
                    )}
                  </div>
                  <span className="cms-muted cms-font-toolbar-meta">
                    {t("{families} 个字体族 · {files} 个文件", { families: fontGroups.length, files: fontFiles.length })}
                  </span>
                  <button type="button" className="cms-linkbtn" onClick={toggleAllFamilies}>
                    {allFamiliesExpanded ? t("全部收起") : t("全部展开")}
                  </button>
                </div>
                {filteredFontGroups.length === 0 ? (
                  <p className="cms-muted cms-small cms-font-no-match">{t("没有匹配的字体")}</p>
                ) : (
                  <div className="cms-font-families">
                    {filteredFontGroups.map((g) => {
                      const key = g.family.toLowerCase();
                      const open = fontQuery !== "" || expandedFamilies.has(key);
                      const styleSummary = g.variants.map((v) => v.face.subfamily || t("常规")).join(" · ");
                      return (
                        <section key={g.family} className={"cms-font-family" + (open ? " open" : "")}>
                          <button
                            type="button"
                            className="cms-font-family-row"
                            onClick={() => toggleFamily(g.family)}
                            aria-expanded={open}
                          >
                            <span className="cms-font-family-ico"><Icon name="file" size={16} /></span>
                            <span className="cms-font-family-title">
                              <strong>{g.family}</strong>
                              <small className="cms-muted">{styleSummary}</small>
                            </span>
                            <span className="cms-font-count-pill">{t("{n} 个变体", { n: g.variants.length })}</span>
                            <Icon name="chevronDown" size={16} className={"cms-font-family-chevron" + (open ? " open" : "")} />
                          </button>
                          {open && (
                            <ul className="cms-font-variants">
                              {g.variants.map((v) => (
                                <li key={v.key} className="cms-font-variant">
                                  <span className="cms-font-variant-badge">{v.face.subfamily || t("常规")}</span>
                                  <div className="cms-font-variant-info">
                                    <strong>{v.file.name}</strong>
                                    <span className="cms-muted">
                                      {v.file.format.toUpperCase()} · {totalBytesLabel(v.file.size)} · {formatDate(v.file.modified)}
                                    </span>
                                  </div>
                                  <button
                                    type="button"
                                    className="cms-iconbtn danger"
                                    title={t("删除")}
                                    aria-label={t("删除")}
                                    onClick={() => void deleteFont(v.file)}
                                  >
                                    <Icon name="trash" size={16} />
                                  </button>
                                </li>
                              ))}
                            </ul>
                          )}
                        </section>
                      );
                    })}
                  </div>
                )}
              </>
            )}
            {familyCount != null && <p className="cms-muted cms-small cms-font-count">{t("可用字体族：{n}", { n: familyCount })}</p>}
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
      {folderDraft && (
        <UploadFontFolderDialog
          folderName={folderDraft.folderName}
          files={folderDraft.files}
          onClose={() => setFolderDraft(null)}
          onComplete={async (n) => {
            if (n > 0) onToast("info", t("字体已上传：{n} 个，正在加载…", { n }));
            await refreshFonts();
          }}
        />
      )}
    </div>
  );
}
