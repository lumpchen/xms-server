import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { api, confirmAction, docxEdit, pdfEdit, pngToUrl, pptxEdit, type AddSpec } from "../api";
import { t } from "../i18n";
import type { Collection, Doc, DocumentVersion } from "../types";
import { collectionColor, formatDate, totalBytesLabel } from "../cmsFormat";
import { DocumentChat } from "./DocumentChat";
import { DocumentIcon, fileGroup } from "./DocumentIcon";
import { Icon } from "./icons";
import { MarkdownContent } from "./MarkdownContent";
import { AddContentDialog, type AddKind } from "./AddContentDialog";
import { DocxEditLayer } from "./DocxEditLayer";
import { DocxToolbar } from "./DocxToolbar";
import { EncryptDialog } from "./EncryptDialog";
import { ForensicDialog } from "./ForensicDialog";
import { PageGrid, range } from "./PageGrid";
import { PageItemsLayer } from "./PageItemsLayer";
import { PdfTools } from "./PdfTools";
import { SlideShow } from "./SlideShow";
import { UnlockForm } from "./UnlockForm";
import { useDocxEditor } from "./useDocxEditor";
import { usePdfEditor } from "./usePdfEditor";

interface Props {
  docId: number;
  collections: Collection[];
  onBack: () => void;
  onDeleted: () => void;
  onTagsChanged: () => void;
  onDocumentChanged?: () => void;
  onToast?: (kind: "info" | "error", text: string) => void;
}

const TEXT_EXTS = new Set(["txt", "md", "csv", "log", "json", "xml", "yaml", "yml"]);

const PICTURE_EXTS = new Set(["png", "jpg", "jpeg", "bmp", "webp", "tif", "tiff"]);

const VIEW_SCALE = 2.5;

const MAX_RENDER = 6;
const MIN_ZOOM = 10;
const MAX_ZOOM = 800;
const ZOOM_STEP = 25;

const FIT_PAD = 60;

const slidePrompts = () => ({
  title: t("单击此处添加标题"),
  subtitle: t("单击此处添加副标题"),
  body: t("单击此处添加文本"),
  chart: t("单击图标添加图表"),
  table: t("单击图标添加表格"),
  picture: t("单击图标添加图片"),
  media: t("单击图标添加媒体"),
  diagram: t("单击图标添加 SmartArt 图形"),
});

export function DocumentViewer({ docId, collections, onBack, onDeleted, onTagsChanged, onDocumentChanged, onToast }: Props) {
  const [doc, setDoc] = useState<Doc | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [content, setContent] = useState<string | null>(null);
  const [contentLoading, setContentLoading] = useState(false);

  const [page, setPage] = useState(0);
  const [maxPage, setMaxPage] = useState<number | null>(null);
  const [draft, setDraft] = useState("1");

  const [zoom, setZoom] = useState<"fit" | number>("fit");
  const [nat, setNat] = useState<{ w: number; h: number } | null>(null);

  const [imgScale, setImgScale] = useState(VIEW_SCALE);
  const [wantScale, setWantScale] = useState(VIEW_SCALE);
  const nextScale = useRef(VIEW_SCALE);
  const shownKey = useRef("");
  const [imgUrl, setImgUrl] = useState<string | null>(null);
  const imgUrlRef = useRef<string | null>(null);
  const [imgLoading, setImgLoading] = useState(false);
  const [imgError, setImgError] = useState<string | null>(null);

  const [box, setBox] = useState<{ w: number; h: number } | null>(null);
  const viewportRef = useRef<HTMLDivElement>(null);
  const anchor = useRef<{ fx: number; fy: number; vx: number; vy: number } | null>(null);
  const [canPan, setCanPan] = useState(false);
  const [panning, setPanning] = useState(false);
  const panFrom = useRef<{ x: number; y: number; left: number; top: number } | null>(null);

  const [sideTab, setSideTab] = useState<"details" | "chat">("details");
  const [openSections, setOpenSections] = useState<Set<"info" | "versions" | "activity">>(() => new Set(["info"]));
  const [versions, setVersions] = useState<DocumentVersion[] | null>(null);
  const [versionsLoading, setVersionsLoading] = useState(false);
  const [versionsTick, setVersionsTick] = useState(0);
  const [viewVersion, setViewVersion] = useState<number | null>(null);
  const [newTag, setNewTag] = useState("");
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<string | null>(null);

  const [editMode, setEditMode] = useState(false);
  const [saving, setSaving] = useState(false);
  const ext = doc?.ext.toLowerCase() ?? "";
  const pdfEnabled = editMode && ext === "pdf";
  const isPdfDoc = ext === "pdf";
  const isDocxDoc = ext === "docx";
  const isPptxDoc = ext === "pptx";
  const isDocx = isDocxDoc || isPptxDoc;
  const textKind = isPptxDoc ? "pptx" : "docx";
  const textEnabled = editMode && isDocx;
  const ed = usePdfEditor(docId, pdfEnabled);
  const st = ed.st;
  const dx = useDocxEditor(docId, textEnabled, textKind);
  const dsession = dx.st?.session;
  const drev = dx.st?.revision ?? 0;

  const [organizing, setOrganizing] = useState(false);

  const [editing, setEditing] = useState(false);

  const [placing, setPlacing] = useState<"text" | "image" | null>(null);

  const [adding2, setAdding2] = useState(false);
  const [slides, setSlides] = useState(false);
  const [showing, setShowing] = useState(false);
  const [sel, setSel] = useState<number[]>([]);
  const [adding, setAdding] = useState<AddKind | null>(null);
  const [encryptOpen, setEncryptOpen] = useState(false);
  const [forensicOpen, setForensicOpen] = useState(false);
  const [barHost, setBarHost] = useState<HTMLDivElement | null>(null);

  const isText = doc != null && TEXT_EXTS.has(ext);
  const waitingPdf = pdfEnabled && !st && !ed.error;
  const waitingDoc = textEnabled && !dx.st && !dx.error;
  const showPdfGrid = pdfEnabled && organizing && st != null;
  const showSlideGrid = textEnabled && isPptxDoc && slides && dx.st != null;
  const gridShown = showPdfGrid || showSlideGrid;

  const replaceImgUrl = useCallback((next: string | null) => {
    const old = imgUrlRef.current;
    imgUrlRef.current = next;
    setImgUrl(next);
    if (old && old !== next) URL.revokeObjectURL(old);
  }, []);

  useEffect(
    () => () => {
      if (imgUrlRef.current) {
        URL.revokeObjectURL(imgUrlRef.current);
        imgUrlRef.current = null;
      }
    },
    [],
  );

  useEffect(() => {
    let live = true;
    setLoading(true);
    setError(null);
    setDoc(null);
    setContent(null);
    setPage(0);
    setMaxPage(null);
    setDraft("1");
    setZoom("fit");
    setNat(null);
    setImgScale(VIEW_SCALE);
    setWantScale(VIEW_SCALE);
    nextScale.current = VIEW_SCALE;
    shownKey.current = "";
    replaceImgUrl(null);
    setImgLoading(false);
    setImgError(null);
    setCanPan(false);
    setPanning(false);
    setSideTab("details");
    setOpenSections(new Set(["info"]));
    setVersions(null);
    setVersionsLoading(false);
    setViewVersion(null);
    setNote(null);
    setEditMode(false);
    setSaving(false);
    setOrganizing(false);
    setEditing(false);
    setPlacing(null);
    setAdding2(false);
    setSlides(false);
    setShowing(false);
    setSel([]);
    setAdding(null);
    setEncryptOpen(false);
    setForensicOpen(false);
    api
      .getDocument(docId)
      .then((d) => {
        if (!live) return;
        if (!d) {
          setError(t("文档不存在"));
          return;
        }
        setDoc(d);
        api.touchDocument(docId).catch(() => {});
      })
      .catch((e) => live && setError(String(e)))
      .finally(() => live && setLoading(false));
    return () => {
      live = false;
    };
  }, [docId, replaceImgUrl]);

  useEffect(() => {
    if (!doc || !isText) return;
    let live = true;
    setContentLoading(true);
    setContent(null);
    const req = viewVersion != null ? api.getVersionContent(doc.id, viewVersion) : api.getContent(doc.id);
    req
      .then((c) => live && setContent(c))
      .catch((e) => live && setNote(String(e)))
      .finally(() => live && setContentLoading(false));
    return () => {
      live = false;
    };
  }, [doc, isText, viewVersion]);

  useEffect(() => {
    if (!openSections.has("versions") || !doc) return;
    let live = true;
    setVersionsLoading(true);
    api
      .listVersions(doc.id)
      .then((v) => live && setVersions(v))
      .catch((e) => live && setNote(String(e)))
      .finally(() => live && setVersionsLoading(false));
    return () => {
      live = false;
    };
  }, [openSections, doc, versionsTick]);

  useEffect(() => {
    if (!doc || viewVersion == null) return;
    let live = true;
    api
      .getVersionPages(doc.id, viewVersion)
      .then((p) => live && setMaxPage(p != null && p > 0 ? p - 1 : null))
      .catch(() => live && setMaxPage(null));
    return () => {
      live = false;
    };
  }, [doc, viewVersion]);

  const last = st ? st.pages - 1 : dx.st ? dx.st.pages - 1 : (maxPage ?? (viewVersion == null && doc?.pages != null && doc.pages > 0 ? doc.pages - 1 : null));
  const canPrev = page > 0;
  const canNext = last == null || page < last;

  const go = useCallback(
    (p: number, lastPage: number | null = last) => {
      let n = Math.max(0, Math.floor(p));
      if (lastPage != null) n = Math.min(n, lastPage);
      setPage(n);
      setDraft(String(n + 1));
    },
    [last],
  );

  const docPages = st?.pages ?? dx.st?.pages;
  useEffect(() => {
    if (docPages != null && page >= docPages) go(docPages - 1, docPages - 1);
  }, [docPages, page, go]);

  const caretPage = dx.st?.caret?.page;
  const caretKey = dx.st ? `${dx.st.revision}|${caretPage}|${dx.st.caret?.y}` : "";
  const pageRef = useRef(page);
  pageRef.current = page;
  useEffect(() => {
    if (textEnabled && caretPage != null && caretPage !== pageRef.current) go(caretPage);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [caretKey, textEnabled]);

  useEffect(() => {
    const el = viewportRef.current;
    if (!el) return;
    const measure = () => {
      if (el.clientWidth > 0 && el.clientHeight > 0) setBox({ w: el.clientWidth, h: el.clientHeight });
    };
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, [doc, isText, pdfEnabled, textEnabled, gridShown]);

  const base = nat && nat.w > 0 && nat.h > 0 && imgScale > 0 ? { w: nat.w / imgScale, h: nat.h / imgScale } : null;
  const fitPct =
    base && box && base.w > 0 && base.h > 0
      ? Math.max(MIN_ZOOM, Math.min(((box.w - FIT_PAD) / base.w) * 100, ((box.h - FIT_PAD) / base.h) * 100, MAX_ZOOM))
      : 100;
  const pct = zoom === "fit" ? fitPct : zoom;

  useLayoutEffect(() => {
    const a = anchor.current;
    const el = viewportRef.current;
    const pg = el?.querySelector(".cms-pv-wrap");
    anchor.current = null;
    if (!a || !el || !pg) return;
    const r = el.getBoundingClientRect();
    const w = pg.getBoundingClientRect();
    el.scrollLeft += w.left + a.fx * w.width - (r.left + a.vx);
    el.scrollTop += w.top + a.fy * w.height - (r.top + a.vy);
  }, [pct]);

  useEffect(() => {
    if (!doc || isText) return;
    if (PICTURE_EXTS.has(ext)) return;
    if (textEnabled || pdfEnabled) return;
    const cap = base ? Math.max(0.5, Math.min(MAX_RENDER, 12000 / Math.max(base.w, base.h), Math.sqrt(36e6 / (base.w * base.h)))) : MAX_RENDER;
    const want = Math.min(Math.floor(cap * 2) / 2, Math.max(VIEW_SCALE, Math.ceil((pct / 100) * (window.devicePixelRatio || 1) * 2) / 2));
    const timer = window.setTimeout(() => setWantScale(Math.max(0.5, want)), 250);
    return () => window.clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pct, nat, imgScale, doc, isText, ext, textEnabled, pdfEnabled]);

  useEffect(() => {
    const el = viewportRef.current;
    if (!el) return;
    const check = () => setCanPan(el.scrollWidth > el.clientWidth + 1 || el.scrollHeight > el.clientHeight + 1);
    check();
    const ro = new ResizeObserver(check);
    ro.observe(el);
    const wrap = el.querySelector(".cms-pv-wrap");
    if (wrap) ro.observe(wrap);
    return () => ro.disconnect();
  }, [pct, nat, imgUrl, doc, isText]);

  useEffect(() => {
    if (!panning) return;
    const move = (e: MouseEvent) => {
      const el = viewportRef.current;
      const f = panFrom.current;
      if (!el || !f) return;
      el.scrollLeft = f.left - (e.clientX - f.x);
      el.scrollTop = f.top - (e.clientY - f.y);
    };
    const up = () => {
      panFrom.current = null;
      setPanning(false);
    };
    window.addEventListener("mousemove", move);
    window.addEventListener("mouseup", up);
    return () => {
      window.removeEventListener("mousemove", move);
      window.removeEventListener("mouseup", up);
    };
  }, [panning]);

  function zoomTo(p: number, at?: { x: number; y: number }) {
    const el = viewportRef.current;
    const pg = el?.querySelector(".cms-pv-wrap");
    if (el && pg) {
      const r = el.getBoundingClientRect();
      const w = pg.getBoundingClientRect();
      const vx = at ? at.x - r.left : el.clientWidth / 2;
      const vy = at ? at.y - r.top : el.clientHeight / 2;
      if (w.width > 0 && w.height > 0) {
        anchor.current = { fx: (r.left + vx - w.left) / w.width, fy: (r.top + vy - w.top) / w.height, vx, vy };
      }
    }
    setZoom(Math.round(Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, p))));
  }

  const pdfSession = pdfEnabled ? st?.session : undefined;
  const pdfRev = pdfEnabled ? st?.revision : undefined;
  const docSession = textEnabled ? dx.st?.session : undefined;
  useEffect(() => {
    if (!doc || isText) return;
    if (waitingPdf || waitingDoc) return;
    if (pdfEnabled && pdfSession == null) {
      setImgLoading(false);
      if (ed.error) setImgError(ed.error);
      return;
    }
    if (textEnabled && docSession == null) {
      setImgLoading(false);
      if (dx.error) setImgError(dx.error);
      return;
    }
    let live = true;
    const key = `${doc.id}|v${viewVersion ?? ""}|${page}|${pdfSession ?? ""}|${pdfRev ?? ""}|${docSession ?? ""}|${drev}`;
    const quiet = shownKey.current === key;
    if (!quiet) {
      setImgLoading(true);
      setImgError(null);
    }
    const req =
      viewVersion != null
        ? api.renderVersionPreview(doc.id, viewVersion, page, wantScale)
        : pdfSession != null
          ? pdfEdit.render(pdfSession, page, wantScale)
          : docSession != null
            ? textKind === "pptx"
              ? pptxEdit.render(docSession, page, wantScale, slidePrompts())
              : docxEdit.render(docSession, page, wantScale)
            : api.renderPreview(doc.id, page, wantScale);
    req
      .then((buf) => {
        if (!live) return;
        const url = pngToUrl(buf);
        if (url) {
          nextScale.current = wantScale;
          shownKey.current = key;
          replaceImgUrl(url);
        } else if (!quiet) {
          setImgError(t("此类型暂无预览"));
        }
      })
      .catch((e) => {
        if (!live) return;

        if (quiet) return;
        if (page > 0 && pdfSession == null && docSession == null) {

          const prev = page - 1;
          setMaxPage(prev);
          setPage(prev);
          setDraft(String(prev + 1));
        } else {
          setImgError(String(e));
        }
      })
      .finally(() => {
        if (live && !quiet) setImgLoading(false);
      });
    return () => {
      live = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [doc, isText, page, wantScale, viewVersion, pdfEnabled, pdfSession, pdfRev, textEnabled, docSession, drev, textKind, waitingPdf, waitingDoc, replaceImgUrl, ed.error, dx.error]);

  const targets = organizing ? sel : [page];
  const hasTarget = targets.length > 0;
  const scope = organizing ? t("所选 {n} 页", { n: sel.length }) : t("当前页");
  const lastSel = sel.length ? sel[sel.length - 1] : null;

  const insertAt = organizing ? (lastSel != null ? lastSel + 1 : (st?.pages ?? 0)) : page + 1;

  function reveal(from: number, count: number, lastPage: number) {
    if (organizing) setSel(range(from, count));
    else go(from, lastPage);
  }

  const slideCount = dx.st?.pages ?? 0;
  const slideWork = dx.busy || !dx.st;
  const slideCopy = async () => {
    if (!sel.length) return;
    const first = sel[sel.length - 1] + 1;
    if (await dx.slideDuplicate(sel)) setSel(range(first, sel.length));
  };
  const slideRemove = async () => {
    if (!sel.length) return;
    if (sel.length >= slideCount) return dx.setError(t("至少要保留一页"));
    if (await dx.slideDelete(sel)) setSel([]);
  };
  const slideMoveTo = async (pagesToMove: number[], to: number) => {
    const next = await dx.slideMove(pagesToMove, to);
    if (next) setSel(range(Math.min(to, next.pages - pagesToMove.length), pagesToMove.length));
  };
  const slideMoveBy = (where: "first" | "earlier" | "later" | "last") => {
    if (!sel.length) return;
    const n = sel.length;
    const to = { first: 0, earlier: sel[0] - 1, later: sel[n - 1] - n + 2, last: slideCount }[where];
    const start = Math.max(0, Math.min(to, slideCount - n));
    if (sel.every((p, k) => p === start + k)) return;
    slideMoveTo(sel, start);
  };
  const slideToggleHide = () => sel.length && dx.slideHide(sel);

  const rotate = (deg: number) => ed.rotate(targets, deg);
  const removePage = async () => {
    if (!st) return;
    if (targets.length >= st.pages) return ed.setError(t("至少要保留一页"));
    const next = await ed.remove(targets);
    if (next) setSel([]);
  };
  const insertBlank = async () => {
    const next = await ed.insertBlank(insertAt);
    if (next) reveal(insertAt, 1, next.pages - 1);
  };
  const insertPdf = async () => {
    const before = st?.pages ?? 0;
    const next = await ed.insertPdf(insertAt);
    if (next) reveal(insertAt, next.pages - before, next.pages - 1);
  };
  const movePages = async (pagesToMove: number[], to: number) => {
    const next = await ed.move(pagesToMove, to);
    if (next) setSel(range(to, pagesToMove.length));
  };
  const moveBy = (where: "first" | "earlier" | "later" | "last") => {
    if (!st || !sel.length) return;
    const n = sel.length;
    const to = { first: 0, earlier: sel[0] - 1, later: sel[n - 1] - n + 2, last: st.pages }[where];
    const start = Math.max(0, Math.min(to, st.pages - n));
    if (sel.every((p, k) => p === start + k)) return;
    movePages(sel, start);
  };
  const addContent = async (pagesTo: number[], spec: AddSpec) => {
    const next = await ed.addContent(pagesTo, spec);
    if (next) setAdding(null);
    return next != null;
  };

  const dirty = editMode && ((pdfEnabled && ed.dirty) || (textEnabled && dx.dirty));

  async function saveEdit() {
    if (!doc || saving || !dirty) return;
    setSaving(true);
    setNote(null);
    try {
      const saved = pdfEnabled ? await ed.saveVersion() : await dx.saveVersion();
      if (saved) {
        const msg = t("已保存为新版本 v{n}", { n: saved.version });
        setNote(msg);
        onToast?.("info", msg);
        setDoc((d) => (d ? { ...d, size: saved.size, mtime: saved.createdAt } : d));
        setVersionsTick((v) => v + 1);
        onDocumentChanged?.();
      } else {
        const msg = ed.error ?? dx.error;
        if (msg) onToast?.("error", msg);
      }
    } finally {
      setSaving(false);
    }
  }

  function applyVersion(next: number | null) {
    if (next === viewVersion) return;
    setViewVersion(next);
    setPage(0);
    setDraft("1");
    setMaxPage(null);
    setZoom("fit");
    setImgError(null);
    setNote(null);
    shownKey.current = "";
    replaceImgUrl(null);
  }

  async function showVersion(v: DocumentVersion) {
    const next = v.current ? null : v.version;
    if (next === viewVersion) return;
    if (editMode) {
      if (saving) return;
      if (dirty && !(await confirmAction(t("有未保存的修改，退出编辑后将丢失。确定退出吗？")))) return;
      resetSubModes();
      setEditMode(false);
    }
    applyVersion(next);
  }

  function toggleSection(k: "info" | "versions" | "activity") {
    setOpenSections((cur) => {
      const next = new Set(cur);
      if (next.has(k)) next.delete(k);
      else next.add(k);
      return next;
    });
  }

  function resetSubModes() {
    setOrganizing(false);
    setEditing(false);
    setPlacing(null);
    setAdding2(false);
    setSlides(false);
    setSel([]);
    setAdding(null);
    setEncryptOpen(false);
    setForensicOpen(false);
  }

  async function exitEdit() {
    if (saving) return;
    if (dirty && !(await confirmAction(t("有未保存的修改，退出编辑后将丢失。确定退出吗？")))) return;
    resetSubModes();
    setNote(null);
    setEditMode(false);
  }

  async function handleBack() {
    if (editMode) {
      if (saving) return;
      if (dirty && !(await confirmAction(t("有未保存的修改，退出编辑后将丢失。确定退出吗？")))) return;
    }
    onBack();
  }

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (adding || encryptOpen || forensicOpen || showing) return;
      const tag = (e.target as HTMLElement | null)?.tagName;
      if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return;
      const mod = e.ctrlKey || e.metaKey;
      const k = e.key.toLowerCase();
      if (e.key === "F5" && isPptxDoc && viewVersion == null) {
        e.preventDefault();
        setShowing(true);
        return;
      }
      if (e.key === "Escape") {
        e.preventDefault();
        if (placing) {
          setPlacing(null);
          return;
        }
        if (editMode) {
          void exitEdit();
          return;
        }
        if (viewVersion != null) {
          applyVersion(null);
          return;
        }
        onBack();
        return;
      }
      if (pdfEnabled && st && mod && k === "z" && !e.shiftKey) {
        e.preventDefault();
        if (st.canUndo) ed.undo();
        return;
      }
      if (pdfEnabled && st && mod && (k === "y" || (e.shiftKey && k === "z"))) {
        e.preventDefault();
        if (st.canRedo) ed.redo();
        return;
      }
      if (gridShown && slides) {
        if (mod && k === "z" && !e.shiftKey) {
          e.preventDefault();
          if (dx.st?.canUndo) dx.undo();
        } else if (mod && (k === "y" || (e.shiftKey && k === "z"))) {
          e.preventDefault();
          if (dx.st?.canRedo) dx.redo();
        } else if (e.altKey && e.key === "ArrowLeft") {
          e.preventDefault();
          slideMoveBy("earlier");
        } else if (e.altKey && e.key === "ArrowRight") {
          e.preventDefault();
          slideMoveBy("later");
        } else if (mod && k === "a" && dx.st) {
          e.preventDefault();
          setSel(range(0, dx.st.pages));
        } else if (e.key === "Delete" && sel.length && !dx.busy) {
          slideRemove();
        }
        return;
      }
      if (pdfEnabled && organizing) {
        if (e.altKey && e.key === "ArrowLeft") {
          e.preventDefault();
          moveBy("earlier");
        } else if (e.altKey && e.key === "ArrowRight") {
          e.preventDefault();
          moveBy("later");
        } else if (mod && k === "a" && st) {
          e.preventDefault();
          setSel(range(0, st.pages));
        } else if (e.key === "Delete" && sel.length) {
          removePage();
        }
        return;
      }
      if (isText && doc) return;
      if ((e.key === "ArrowLeft" || e.key === "PageUp") && canPrev && !imgLoading) {
        go(page - 1);
      } else if ((e.key === "ArrowRight" || e.key === "PageDown") && canNext && !imgLoading) {
        go(page + 1);
      } else if (e.key === "+" || e.key === "=") {
        e.preventDefault();
        zoomTo(pct + ZOOM_STEP);
      } else if (e.key === "-") {
        e.preventDefault();
        zoomTo(pct - ZOOM_STEP);
      } else if (e.key === "0") {
        e.preventDefault();
        setZoom("fit");
      } else if (pdfEnabled && !editing && e.key === "Delete" && st) {
        removePage();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });

  const addTag = useCallback(async () => {
    if (!doc) return;
    const name = newTag.trim();
    if (!name) return;
    try {
      await api.tagDocument(doc.id, name);
      setDoc({ ...doc, tags: [...new Set([...doc.tags, name])].sort() });
      setNewTag("");
      onTagsChanged();
    } catch (e) {
      setNote(String(e));
    }
  }, [doc, newTag, onTagsChanged]);

  async function removeTag(name: string) {
    if (!doc) return;
    try {
      await api.untagDocument(doc.id, name);
      setDoc({ ...doc, tags: doc.tags.filter((x) => x !== name) });
      onTagsChanged();
    } catch (e) {
      setNote(String(e));
    }
  }

  async function exportPdf() {
    if (!doc) return;
    setBusy(true);
    setNote(null);
    try {
      const name = await api.exportPdf(doc.id);
      setNote(t("已导出：{name}", { name }));
    } catch (e) {
      setNote(t("导出失败：{m}", { m: String(e) }));
    } finally {
      setBusy(false);
    }
  }

  async function removeDoc() {
    if (!doc) return;
    if (!(await confirmAction(t("删除“{name}”吗？文件会从服务器存储中删除，且无法恢复。", { name: doc.name })))) return;
    setBusy(true);
    try {
      await api.deleteDocument(doc.id);
      onDeleted();
      onBack();
    } catch (e) {
      setNote(String(e));
    } finally {
      setBusy(false);
    }
  }

  const col = doc?.collectionId != null ? collections.find((c) => c.id === doc.collectionId) : undefined;
  const group = doc ? fileGroup(doc.ext) : "other";
  const canExport = group === "word" || group === "ppt" || group === "excel";
  const canEdit = isPdfDoc || isDocx;
  const working = imgLoading || ed.busy || dx.busy;
  const imgStyle = base ? { width: `${(base.w * pct) / 100}px`, height: `${(base.h * pct) / 100}px` } : { visibility: "hidden" as const, width: 0, height: 0 };
  const statusError = (pdfEnabled && ed.error) || (textEnabled && dx.error) || imgError;
  const statusInfo = (pdfEnabled && ed.note) || (textEnabled && dx.note) || note;
  const statusText = statusError ?? statusInfo;

  return (
    <div className="cms-viewer-page" aria-label={doc?.name ?? t("文档预览")}>
      <header className="cms-viewer-head">
        <div className="cms-viewer-title">
          <button type="button" className="cms-back-btn" onClick={() => void handleBack()}>
            <Icon name="chevronLeft" size={16} /> {t("返回")}
          </button>
          {doc && <DocumentIcon ext={doc.ext} size={36} />}
          <div>
            <h2>
              {doc?.name ?? t("文档预览")}
              {dirty ? " ●" : ""}
            </h2>
            {doc && (
              <span className="cms-viewer-sub">
                <span className="cms-dot" style={{ background: collectionColor(collections, doc.collectionId) }} />
                {col?.name ?? t("默认工作区")}
              </span>
            )}
          </div>
        </div>
        <div className="cms-viewer-actions">
          {doc && (
            <>
              {!pdfEnabled && viewVersion == null && (
                <button
                  type="button"
                  className={"cms-btn" + (sideTab === "chat" ? " primary" : "")}
                  onClick={() => setSideTab(sideTab === "chat" ? "details" : "chat")}
                  title={t("针对这份文档提问")}
                >
                  <Icon name="spark" size={16} /> {t("问文档")}
                </button>
              )}
              {canEdit && !editMode && viewVersion == null && (
                <button type="button" className="cms-btn primary" onClick={() => setEditMode(true)} disabled={busy}>
                  <Icon name="edit" size={16} /> {t("编辑")}
                </button>
              )}
              {isPptxDoc && viewVersion == null && (
                <button type="button" className="cms-btn" onClick={() => setShowing(true)} title={t("从当前幻灯片开始放映 (F5)")}>
                  ▶ {t("放映")}
                </button>
              )}
              {isPptxDoc && viewVersion == null && (
                <button
                  type="button"
                  className={"cms-btn" + (editMode && slides ? " primary" : "")}
                  aria-pressed={editMode && slides}
                  onClick={() => {
                    if (!editMode) setEditMode(true);
                    setSlides((v) => !v);
                    setSel(editMode && slides ? [] : [page]);
                  }}
                  title={t("用缩略图选择幻灯片：复制、删除、隐藏、拖动调整顺序")}
                >
                  ▦ {t("幻灯片")}
                </button>
              )}
              {editMode && (
                <>
                  {pdfEnabled && (
                    <>
                      <button type="button" className="cms-btn" disabled={!st?.canUndo || ed.busy} onClick={() => void ed.undo()} title={t("撤销 (Ctrl+Z)")}>
                        {t("撤销")}
                      </button>
                      <button type="button" className="cms-btn" disabled={!st?.canRedo || ed.busy} onClick={() => void ed.redo()} title={t("重做 (Ctrl+Y)")}>
                        {t("重做")}
                      </button>
                    </>
                  )}
                  <button
                    type="button"
                    className="cms-btn primary"
                    onClick={() => void saveEdit()}
                    disabled={saving || !dirty || (pdfEnabled ? !st : !dx.st)}
                    title={t("保存修改并生成新版本")}
                  >
                    {saving ? t("保存中…") : t("保存新版本")}
                  </button>
                  <button type="button" className="cms-btn" onClick={() => void exitEdit()} disabled={saving}>
                    {t("完成")}
                  </button>
                </>
              )}
              {!editMode && (
                <>
                  <button
                    type="button"
                    className="cms-btn"
                    onClick={() => (viewVersion != null ? api.openDocumentVersion(doc.id, viewVersion) : api.openDocument(doc.id))}
                  >
                    <Icon name="download" size={16} /> {t("下载")}
                  </button>
                  {canExport && viewVersion == null && (
                    <button type="button" className="cms-btn" onClick={exportPdf} disabled={busy}>
                      <Icon name="file" size={16} /> {t("导出 PDF")}
                    </button>
                  )}
                  {viewVersion == null && (
                    <button type="button" className="cms-btn danger" onClick={removeDoc} disabled={busy}>
                      <Icon name="trash" size={16} /> {t("删除")}
                    </button>
                  )}
                </>
              )}
            </>
          )}
        </div>
      </header>

      {textEnabled && <DocxToolbar dx={dx} tables />}

      {loading && <div className="cms-viewer-loading"><span className="cms-spinner" /> {t("加载中…")}</div>}
      {error && <div className="cms-viewer-error">{error}</div>}

      {doc && (
        <div className={"cms-viewer-body" + (pdfEnabled ? " pdf-editing" : "") + (!pdfEnabled && sideTab === "chat" ? " chat-tab" : "")}>
          {pdfEnabled && (
            <PdfTools
              disabled={!st || ed.busy}
              hasTarget={hasTarget}
              organizing={organizing}
              editing={editing}
              onToggleEdit={() => {
                setEditing((v) => !v);
                setPlacing(null);
                setAdding2(false);
                setOrganizing(false);
              }}
              scope={scope}
              onRotate={rotate}
              onRemove={removePage}
              onInsertBlank={insertBlank}
              onInsertPdf={insertPdf}
              onExtract={() => ed.extract(targets)}
              onToggleOrganize={() => {
                setOrganizing((o) => !o);
                setEditing(false);
                setAdding2(false);
                setSel(organizing ? [] : [page]);
              }}
              onMove={moveBy}
              onProtect={() => {
                ed.setError(null);
                setEncryptOpen(true);
              }}
              onForensic={() => {
                ed.setError(null);
                setForensicOpen(true);
              }}
              onAdd={(k) => {
                ed.setError(null);
                if (k === "text" || k === "image") {

                  setOrganizing(false);
                  setEditing(false);
                  setAdding2(true);
                  setPlacing(placing === k ? null : k);
                  return;
                }
                setAdding(k);
              }}
            />
          )}

          <div className="cms-viewer-preview">
            <div className="viewer-formatbar" ref={setBarHost} />
            {viewVersion != null && (
              <div className="cms-version-banner" role="status">
                <span>{t("正在查看历史版本 v{n}", { n: viewVersion })}</span>
                <button type="button" className="cms-btn small" onClick={() => applyVersion(null)}>
                  {t("返回当前版本")}
                </button>
              </div>
            )}
            {statusText && (
              <div className={"cms-edit-status" + (statusError ? " error" : "")} role="status">
                {statusText}
              </div>
            )}
            {gridShown ? (
              showSlideGrid ? (
                <PageGrid
                  st={{ session: dx.st!.session, revision: dx.st!.revision, pages: dx.st!.pages, hidden: dx.st!.hidden }}
                  render={pptxEdit.render}
                  sel={sel}
                  setSel={setSel}
                  busy={dx.busy}
                  onMove={slideMoveTo}
                  onOpen={(i) => {
                    setSlides(false);
                    go(i);
                  }}
                />
              ) : (
                <PageGrid
                  st={{ session: st!.session, revision: st!.revision, pages: st!.pages }}
                  sel={sel}
                  setSel={setSel}
                  busy={ed.busy}
                  onMove={movePages}
                  onOpen={(i) => {
                    setOrganizing(false);
                    go(i);
                  }}
                />
              )
            ) : (
              <div className="cms-preview-stage">
                <div
                  ref={viewportRef}
                  className={"cms-preview-canvas" + (canPan ? " pannable" : "") + (panning ? " panning" : "")}
                onMouseDown={(e) => {
                  const el = viewportRef.current;
                  if (e.button !== 0 || !el || !(el.scrollWidth > el.clientWidth || el.scrollHeight > el.clientHeight)) return;
                  if ((e.target as HTMLElement).closest(".pi-layer, .dxl, button, input, select, textarea")) return;
                  panFrom.current = { x: e.clientX, y: e.clientY, left: el.scrollLeft, top: el.scrollTop };
                  setPanning(true);
                  e.preventDefault();
                }}
                onWheel={(e) => {
                  if (isText || !(e.ctrlKey || e.metaKey)) return;
                  e.preventDefault();
                  zoomTo(pct + (e.deltaY < 0 ? ZOOM_STEP : -ZOOM_STEP), { x: e.clientX, y: e.clientY });
                }}
              >
                {isText && contentLoading && <div className="cms-viewer-loading"><span className="cms-spinner" /></div>}
                {isText && !contentLoading && content !== null && (
                  doc.ext.toLowerCase() === "md" ? (
                    <div className="cms-preview-page"><MarkdownContent text={content} /></div>
                  ) : (
                    <div className="cms-preview-page"><pre className="cms-text-preview">{content}</pre></div>
                  )
                )}
                {!isText && (imgLoading || waitingPdf || waitingDoc) && (
                  <div className="cms-preview-loading" role="status">
                    <div className="cms-viewer-loading"><span className="cms-spinner" /> {waitingPdf || waitingDoc ? t("正在打开…") : t("正在渲染预览…")}</div>
                  </div>
                )}
                {!isText && imgUrl && (
                  <div className="cms-pv-wrap">
                    <img
                      className="cms-preview-img"
                      src={imgUrl}
                      alt={doc.name}
                      style={imgStyle}
                      draggable={false}
                      onLoad={(e) => {
                        setImgScale(nextScale.current);
                        setNat({ w: e.currentTarget.naturalWidth, h: e.currentTarget.naturalHeight });
                      }}
                    />
                    {pdfEnabled && (editing || placing || adding2) && st && !organizing && (
                      <PageItemsLayer
                        ed={ed}
                        session={st.session}
                        revision={st.revision}
                        page={page}
                        scale={pct / 100}
                        placing={placing}
                        onPlaced={() => setPlacing(null)}
                        barHost={barHost}
                        all={editing}
                      />
                    )}
                    {textEnabled && dx.st && base && <DocxEditLayer dx={dx} page={page} scale={pct / 100} />}
                  </div>
                )}
                {!isText && !imgLoading && !waitingPdf && !waitingDoc && !imgUrl && viewVersion == null && doc.status === "protected" && (
                  <UnlockForm
                    id={doc.id}
                    onUnlocked={() => {
                      api.getDocument(doc.id).then((d) => {
                        if (d) setDoc(d);
                        setImgError(null);
                      });
                      onDocumentChanged?.();
                    }}
                  />
                )}
                {!isText && !imgLoading && !waitingPdf && !waitingDoc && !imgUrl && (viewVersion != null || doc.status !== "protected") && (
                  <div className="cms-preview-fallback">
                    <DocumentIcon ext={doc.ext} size={56} />
                    <strong>{doc.name}</strong>
                    <span className="cms-muted">{imgError || statusError ? t("当前无法渲染预览：{m}", { m: imgError || statusError || "" }) : t("暂不支持预览此格式，可下载后查看。")}</span>
                  </div>
                )}
                </div>
              </div>
            )}
            <div className="cms-preview-toolbar">
              {gridShown ? (
                showSlideGrid ? (
                  <>
                    <div className="cms-edit-group">
                      <button type="button" className="cms-btn small" disabled={slideWork || !sel.length} onClick={() => void slideCopy()} title={t("复制所选幻灯片")}>
                        {t("复制")}
                      </button>
                      <button type="button" className="cms-btn small" disabled={slideWork || !sel.length} onClick={() => void slideRemove()} title={t("删除所选幻灯片 (Delete)")}>
                        {t("删除")}
                      </button>
                      <button
                        type="button"
                        className="cms-btn small"
                        disabled={slideWork || !sel.length}
                        onClick={slideToggleHide}
                        title={t("放映时跳过所选幻灯片；都已隐藏时则取消隐藏")}
                      >
                        {sel.length && sel.every((i) => dx.st?.hidden?.includes(i)) ? t("取消隐藏") : t("隐藏")}
                      </button>
                    </div>
                    <div className="cms-edit-group" role="group" aria-label={t("移动所选页面")}>
                      <button type="button" className="cms-btn small" disabled={slideWork || !sel.length} onClick={() => slideMoveBy("first")} title={t("移到最前")}>
                        ⇤
                      </button>
                      <button type="button" className="cms-btn small" disabled={slideWork || !sel.length} onClick={() => slideMoveBy("earlier")} title={t("前移一位 (Alt+←)")}>
                        ←
                      </button>
                      <button type="button" className="cms-btn small" disabled={slideWork || !sel.length} onClick={() => slideMoveBy("later")} title={t("后移一位 (Alt+→)")}>
                        →
                      </button>
                      <button type="button" className="cms-btn small" disabled={slideWork || !sel.length} onClick={() => slideMoveBy("last")} title={t("移到最后")}>
                        ⇥
                      </button>
                    </div>
                    <div className="cms-edit-group">
                      <button type="button" className="cms-btn small" disabled={!dx.st?.canUndo || dx.busy} onClick={() => void dx.undo()} title={t("撤销 (Ctrl+Z)")}>
                        {t("撤销")}
                      </button>
                      <button type="button" className="cms-btn small" disabled={!dx.st?.canRedo || dx.busy} onClick={() => void dx.redo()} title={t("重做 (Ctrl+Y)")}>
                        {t("重做")}
                      </button>
                    </div>
                    <span className="cms-muted cms-small">
                      {dx.st ? `${t("共 {n} 页", { n: dx.st.pages })} · ${sel.length ? t("已选 {n} 页", { n: sel.length }) : t("点击选择，Shift 连选，Ctrl 多选，拖动调整顺序")}` : ""}
                    </span>
                  </>
                ) : (
                  <>
                    <div className="cms-edit-group" role="group" aria-label={t("移动所选页面")}>
                      <button type="button" className="cms-btn small" disabled={!hasTarget || ed.busy} onClick={() => moveBy("first")} title={t("移到最前")}>
                        ⇤
                      </button>
                      <button type="button" className="cms-btn small" disabled={!hasTarget || ed.busy} onClick={() => moveBy("earlier")} title={t("前移一位 (Alt+←)")}>
                        ←
                      </button>
                      <button type="button" className="cms-btn small" disabled={!hasTarget || ed.busy} onClick={() => moveBy("later")} title={t("后移一位 (Alt+→)")}>
                        →
                      </button>
                      <button type="button" className="cms-btn small" disabled={!hasTarget || ed.busy} onClick={() => moveBy("last")} title={t("移到最后")}>
                        ⇥
                      </button>
                    </div>
                    <span className="cms-muted cms-small">
                      {st ? `${t("共 {n} 页", { n: st.pages })} · ${sel.length ? t("已选 {n} 页", { n: sel.length }) : t("点击选择，Shift 连选，Ctrl 多选，拖动调整顺序")}` : ""}
                    </span>
                  </>
                )
              ) : isText ? (
                <span className="cms-muted">{t("文本预览")}</span>
              ) : (
                <>
                  <div className="cms-pager">
                    <button type="button" className="cms-iconbtn" disabled={!canPrev || working} onClick={() => go(page - 1)} title={t("上一页")} aria-label={t("上一页")}>
                      <Icon name="chevronLeft" size={16} />
                    </button>
                    <span className="cms-page-jump">
                      <input
                        value={draft}
                        inputMode="numeric"
                        aria-label={t("页码")}
                        onChange={(e) => setDraft(e.target.value.replace(/\D/g, ""))}
                        onKeyDown={(e) => {
                          if (e.key === "Enter") {
                            const n = parseInt(draft, 10);
                            if (n >= 1) go(n - 1);
                            else setDraft(String(page + 1));
                          } else if (e.key === "Escape") {
                            setDraft(String(page + 1));
                            e.currentTarget.blur();
                          }
                        }}
                        onBlur={() => setDraft(String(page + 1))}
                      />
                      <span>/ {last != null ? last + 1 : "?"}</span>
                    </span>
                    <button type="button" className="cms-iconbtn" disabled={!canNext || working} onClick={() => go(page + 1)} title={t("下一页")} aria-label={t("下一页")}>
                      <Icon name="chevronRight" size={16} />
                    </button>
                  </div>
                  <div className="cms-zoom">
                    <button type="button" className="cms-iconbtn" title={t("缩小 (-)")} aria-label={t("缩小")} disabled={pct <= MIN_ZOOM} onClick={() => zoomTo(pct - ZOOM_STEP)}>
                      −
                    </button>
                    <span className="cms-zoom-pct">{Math.round(pct)}%</span>
                    <button type="button" className="cms-iconbtn" title={t("放大 (+)")} aria-label={t("放大")} disabled={pct >= MAX_ZOOM} onClick={() => zoomTo(pct + ZOOM_STEP)}>
                      +
                    </button>
                    <button type="button" className="cms-btn small" title={t("适应窗口 (0)")} disabled={zoom === "fit"} onClick={() => setZoom("fit")}>
                      {t("适应窗口")}
                    </button>
                  </div>
                </>
              )}
            </div>
          </div>

          {!pdfEnabled && (
            <aside className="cms-viewer-side">
              <div className="cms-side-tabs">
                <button type="button" className={sideTab === "details" ? "on" : ""} onClick={() => setSideTab("details")}>
                  {t("详情")}
                </button>
                <button type="button" className={sideTab === "chat" ? "on" : ""} onClick={() => setSideTab("chat")}>
                  <Icon name="spark" size={15} /> {t("AI 对话")}
                </button>
              </div>
              {note && <p className="cms-inline-note">{note}</p>}
              <div className="cms-side-panel" hidden={sideTab !== "details"}>
                <div className="cms-side-drawers">
                  <section className={"cms-drawer" + (openSections.has("info") ? " open" : "")}>
                    <button type="button" className="cms-drawer-head" onClick={() => toggleSection("info")} aria-expanded={openSections.has("info")}>
                      <span className="cms-drawer-ico"><Icon name="file" size={16} /></span>
                      <span className="cms-drawer-title">{t("文档信息")}</span>
                      <Icon name="chevronDown" size={16} className={"cms-drawer-chevron" + (openSections.has("info") ? " open" : "")} />
                    </button>
                    {openSections.has("info") && (
                      <div className="cms-drawer-body cms-viewer-info">
                        <section>
                          <h3>{t("标签")}</h3>
                          <div className="cms-tag-editor">
                            {doc.tags.map((tag) => (
                              <span key={tag} className="cms-tag-chip">
                                {tag}
                                <button type="button" onClick={() => removeTag(tag)} aria-label={t("移除标签")}>
                                  ×
                                </button>
                              </span>
                            ))}
                          </div>
                          <input
                            className="cms-tag-input"
                            value={newTag}
                            onChange={(e) => setNewTag(e.target.value)}
                            onKeyDown={(e) => {
                              if (e.key === "Enter") {
                                e.preventDefault();
                                void addTag();
                              }
                            }}
                            placeholder={t("添加标签，按回车确认")}
                          />
                        </section>
                        <section>
                          <h3>{t("详情")}</h3>
                          <dl className="cms-meta-list">
                            <div><dt>{t("类型")}</dt><dd>{doc.ext.toUpperCase()}</dd></div>
                            <div><dt>{t("大小")}</dt><dd>{totalBytesLabel(doc.size)}</dd></div>
                            <div><dt>{t("工作区")}</dt><dd>{col?.name ?? t("默认工作区")}</dd></div>
                            {doc.pages != null && <div><dt>{t("页数")}</dt><dd>{doc.pages}</dd></div>}
                            <div><dt>{t("作者")}</dt><dd>{doc.author || "—"}</dd></div>
                            <div><dt>{t("修改时间")}</dt><dd>{formatDate(doc.mtime)}</dd></div>
                            <div><dt>{t("索引时间")}</dt><dd>{formatDate(doc.indexedAt)}</dd></div>
                          </dl>
                        </section>
                      </div>
                    )}
                  </section>
                  <section className={"cms-drawer" + (openSections.has("versions") ? " open" : "")}>
                    <button type="button" className="cms-drawer-head" onClick={() => toggleSection("versions")} aria-expanded={openSections.has("versions")}>
                      <span className="cms-drawer-ico"><Icon name="clock" size={16} /></span>
                      <span className="cms-drawer-title">{t("版本历史")}</span>
                      {versions && versions.length > 0 && <span className="cms-drawer-count">{versions.length}</span>}
                      <Icon name="chevronDown" size={16} className={"cms-drawer-chevron" + (openSections.has("versions") ? " open" : "")} />
                    </button>
                    {openSections.has("versions") && (
                      <div className="cms-drawer-body cms-viewer-versions">
                        {versionsLoading ? (
                          <div className="cms-viewer-loading"><span className="cms-spinner" /></div>
                        ) : versions && versions.length > 0 ? (
                          versions.map((v) => {
                            const selected = viewVersion == null ? v.current : viewVersion === v.version;
                            return (
                              <div key={v.version} className={"cms-version-row" + (v.current ? " current" : "") + (selected ? " selected" : "")}>
                                <button type="button" className="cms-version-main" onClick={() => void showVersion(v)} title={t("查看此版本")}>
                                  <span className="cms-version-badge">v{v.version}</span>
                                  <div className="cms-version-info">
                                    <strong>{v.name}</strong>
                                    <span className="cms-muted">{totalBytesLabel(v.size)} · {formatDate(v.createdAt)}</span>
                                  </div>
                                  {selected && !v.current ? <span className="cms-pill-tag">{t("正在查看")}</span> : v.current ? <span className="cms-pill-tag">{t("当前版本")}</span> : null}
                                </button>
                                <button type="button" className="cms-iconbtn" title={t("下载")} aria-label={t("下载")} onClick={() => api.openDocumentVersion(doc.id, v.version)}>
                                  <Icon name="download" size={16} />
                                </button>
                              </div>
                            );
                          })
                        ) : (
                          <p className="cms-muted cms-small">{t("暂无版本记录")}</p>
                        )}
                      </div>
                    )}
                  </section>
                  <section className={"cms-drawer" + (openSections.has("activity") ? " open" : "")}>
                    <button type="button" className="cms-drawer-head" onClick={() => toggleSection("activity")} aria-expanded={openSections.has("activity")}>
                      <span className="cms-drawer-ico"><Icon name="activity" size={16} /></span>
                      <span className="cms-drawer-title">{t("动态")}</span>
                      <Icon name="chevronDown" size={16} className={"cms-drawer-chevron" + (openSections.has("activity") ? " open" : "")} />
                    </button>
                    {openSections.has("activity") && (
                      <div className="cms-drawer-body cms-viewer-activity">
                        <div className="cms-timeline-item">
                          <span className="cms-timeline-dot blue" />
                          <div>
                            <strong>{t("文档已索引")}</strong>
                            <span className="cms-muted">{formatDate(doc.indexedAt)}</span>
                          </div>
                        </div>
                        <div className="cms-timeline-item">
                          <span className="cms-timeline-dot green" />
                          <div>
                            <strong>{t("文件最后修改")}</strong>
                            <span className="cms-muted">{formatDate(doc.mtime)}</span>
                          </div>
                        </div>
                      </div>
                    )}
                  </section>
                </div>
              </div>
              <div className="cms-side-panel" hidden={sideTab !== "chat"}>
                <DocumentChat docId={doc.id} docName={doc.name} onJumpPage={(p) => go(p)} />
              </div>
            </aside>
          )}
        </div>
      )}

      {showing && doc && isPptxDoc && (
        <SlideShow
          docId={doc.id}
          edit={editMode ? (dsession ?? null) : null}
          start={page}
          onExit={(p) => {
            setShowing(false);
            go(p);
          }}
        />
      )}

      {encryptOpen && st && (
        <EncryptDialog
          busy={ed.busy}
          error={ed.error}
          onCancel={() => setEncryptOpen(false)}
          onApply={async (open, owner, print, copy, edit) => {
            if (!(await ed.protect(open, owner, print, copy, edit))) return false;
            setEncryptOpen(false);
            ed.setNote(t("已设置密码保护。请保存为新版本，使其生效。"));
            return true;
          }}
        />
      )}

      {forensicOpen && st && (
        <ForensicDialog
          busy={ed.busy}
          error={ed.error}
          onCancel={() => setForensicOpen(false)}
          onBatch={(recipients, note, strength) => ed.forensicBatch(recipients, note, strength)}
          onApply={async (recipient, note, strength) => {
            const id = await ed.forensic(recipient, note, strength);
            if (id == null) return false;
            setForensicOpen(false);
            ed.setNote(t("已为 {who} 加上隐形水印（编号 {id}）。保存为新版本后生效。", { who: recipient, id: String(id) }));
            return true;
          }}
        />
      )}

      {adding && st && (
        <AddContentDialog
          kind={adding}
          selected={targets}
          pageCount={st.pages}
          busy={ed.busy}
          error={ed.error}
          onApply={addContent}
          onCancel={() => setAdding(null)}
        />
      )}
    </div>
  );
}
