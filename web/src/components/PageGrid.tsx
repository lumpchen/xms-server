import { useEffect, useRef, useState } from "react";
import { pdfEdit, pngToUrl } from "../api";
import { t } from "../i18n";

const THUMB_SCALE = 0.35;

export const range = (a: number, n: number) => Array.from({ length: n }, (_, i) => a + i);

type Render = (session: number, page: number, scale: number) => Promise<ArrayBuffer>;

export interface GridState {
  session: number;
  revision: number;
  pages: number;

  hidden?: number[];
}

function PageThumb({ session, revision, page, render }: { session: number; revision: number; page: number; render: Render }) {
  const ref = useRef<HTMLDivElement>(null);
  const [shown, setShown] = useState<{ url: string; key: string } | null>(null);
  const [visible, setVisible] = useState(false);
  const key = `${revision}:${page}`;

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const io = new IntersectionObserver((e) => setVisible(e[0].isIntersecting), { rootMargin: "300px" });
    io.observe(el);
    return () => io.disconnect();
  }, []);

  useEffect(() => {
    if (!visible || shown?.key === key) return;
    let live = true;
    let url: string | null = null;
    render(session, page, THUMB_SCALE)
      .then((buf) => {
        url = pngToUrl(buf);
        if (live && url) setShown({ url, key });
        else if (url) URL.revokeObjectURL(url);
      })
      .catch(() => {});
    return () => {
      live = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [visible, key, session, page]);

  useEffect(() => {
    const url = shown?.url;
    return () => {
      if (url) URL.revokeObjectURL(url);
    };
  }, [shown?.url]);

  const loading = shown?.key !== key;
  return (
    <div className="pe-thumb" ref={ref}>
      {shown && <img src={shown.url} alt="" draggable={false} className={loading ? "loading" : ""} />}
      {loading && (
        <div className="pv-loading" role="status" aria-label={t("渲染中")}>
          <span className="spinner" />
        </div>
      )}
    </div>
  );
}

interface Props {
  st: GridState;

  render?: Render;
  sel: number[];
  setSel: (s: number[]) => void;
  busy: boolean;

  onMove: (pages: number[], to: number) => void;

  onOpen: (page: number) => void;
}

export function PageGrid({ st, sel, setSel, busy, onMove, onOpen, render = pdfEdit.render }: Props) {
  const [anchor, setAnchor] = useState<number | null>(null);
  const [drop, setDrop] = useState<number | null>(null);

  function click(i: number, e: React.MouseEvent) {
    if (e.shiftKey && anchor != null) {
      const [a, b] = anchor < i ? [anchor, i] : [i, anchor];
      setSel(range(a, b - a + 1));
      return;
    }
    setAnchor(i);
    if (e.ctrlKey || e.metaKey) {
      setSel(sel.includes(i) ? sel.filter((x) => x !== i) : [...sel, i].sort((x, y) => x - y));
    } else {
      setSel([i]);
    }
  }

  function dragStart(i: number, e: React.DragEvent) {
    if (!sel.includes(i)) {
      setSel([i]);
      setAnchor(i);
    }
    e.dataTransfer.effectAllowed = "move";
    e.dataTransfer.setData("text/plain", String(i));
  }
  function dragOver(i: number, e: React.DragEvent) {
    e.preventDefault();
    const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
    setDrop(e.clientX < r.left + r.width / 2 ? i : i + 1);
  }
  function dropHere(e: React.DragEvent) {
    e.preventDefault();
    const at = drop;
    setDrop(null);
    if (at == null || !sel.length) return;

    const to = at - sel.filter((p) => p < at).length;
    if (sel.every((p, k) => p === to + k)) return;
    onMove(sel, to);
  }

  return (
    <div className="pe-body" onClick={(e) => e.target === e.currentTarget && setSel([])}>
      <div className="pe-grid" onDrop={dropHere} onDragLeave={(e) => e.currentTarget === e.target && setDrop(null)}>
        {range(0, st.pages).map((i) => (
          <div
            key={i}
            className={"pe-card" + (sel.includes(i) ? " selected" : "") + (st.hidden?.includes(i) ? " hidden-slide" : "") + (drop === i ? " drop-before" : "") + (drop === i + 1 && i === st.pages - 1 ? " drop-after" : "")}
            draggable={!busy}
            onClick={(e) => click(i, e)}
            onDoubleClick={() => onOpen(i)}
            onDragStart={(e) => dragStart(i, e)}
            onDragOver={(e) => dragOver(i, e)}
            onDragEnd={() => setDrop(null)}
          >
            <PageThumb session={st.session} revision={st.revision} page={i} render={render} />
            <div className="pe-num">{i + 1}{st.hidden?.includes(i) ? ` · ${t("已隐藏")}` : ""}</div>
          </div>
        ))}
      </div>
    </div>
  );
}
