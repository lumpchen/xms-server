import { useCallback, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { showApi, type ShowInfo } from "../api";
import { t } from "../i18n";
import { startBuild, startTransition } from "./transitionGl";

function fitScale(w: number, h: number, slideW: number, slideH: number): number {
  const dpr = window.devicePixelRatio || 1;
  const k = Math.min((w * dpr) / Math.max(slideW, 1), (h * dpr) / Math.max(slideH, 1));
  return Math.min(4, Math.max(0.3, k));
}

function clock(sec: number): string {
  const m = Math.floor(sec / 60);
  return `${m}:${String(sec % 60).padStart(2, "0")}`;
}

export function SlideShow({ docId, edit, start, onExit }: { docId: number; edit: number | null; start: number; onExit: (page: number) => void }) {
  const root = useRef<HTMLDivElement>(null);
  const [info, setInfo] = useState<ShowInfo | null>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const glCanvas = useRef<HTMLCanvasElement>(null);
  const [gl, setGl] = useState(false);
  const glOwner = useRef(0);
  const [drawn, setDrawn] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [blank, setBlank] = useState(false);
  const [notes, setNotes] = useState(false);
  const [hud, setHud] = useState(true);
  const [secs, setSecs] = useState(0);
  const session = useRef<number | null>(null);
  const infoRef = useRef<ShowInfo | null>(null);

  const turn = useRef(0);

  const inTransition = useRef(false);
  const stage = useRef<HTMLDivElement>(null);
  const exited = useRef(false);
  const fail = (e: unknown) => setErr(String(e));

  const show = useCallback((buf: ArrayBuffer) => {
    const c = canvas.current;
    if (!c || buf.byteLength < 8) return;
    const head = new DataView(buf);
    const w = head.getUint32(0, true);
    const h = head.getUint32(4, true);
    if (!w || !h || buf.byteLength < 8 + w * h * 4) return;
    if (c.width !== w || c.height !== h) {
      c.width = w;
      c.height = h;
    }
    c.getContext("2d")?.putImageData(new ImageData(new Uint8ClampedArray(buf, 8, w * h * 4), w, h), 0, 0);
    setDrawn(true);
  }, []);

  const accept = useCallback((i: ShowInfo) => {
    infoRef.current = i;
    setInfo(i);
  }, []);

  const onExitRef = useRef(onExit);
  onExitRef.current = onExit;
  const exit = useCallback(() => {
    if (exited.current) return;
    exited.current = true;
    if (document.fullscreenElement) document.exitFullscreen().catch(() => {});
    onExitRef.current(infoRef.current?.slide ?? start);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const play = useCallback(
    async (first: ShowInfo) => {
      const id = session.current;
      if (id == null) return;
      const mine = ++turn.current;
      const alive = () => turn.current === mine && !exited.current;
      let cur = first;
      accept(cur);
      if (cur.ended) return exit();

      const box = stage.current;
      const full = fitScale(box?.clientWidth || window.innerWidth, box?.clientHeight || window.innerHeight, cur.slideW, cur.slideH);

      const cap = Math.sqrt(2_000_000 / Math.max(cur.slideW * cur.slideH, 1));
      const live = Math.min(full * 0.75, cap);

      const buildCap = Math.sqrt(2_500_000 / Math.max(cur.slideW * cur.slideH, 1));
      const glCap = Math.sqrt(3_500_000 / Math.max(cur.slideW * cur.slideH, 1));
      try {
        if (cur.transition > 0) {
          inTransition.current = true;

          let played = false;
          const g = glCanvas.current;
          if (g) {
            const frames = Math.ceil(cur.transition * 60) + 1;
            const pack = await showApi.transitionPack(id, Math.min(full, glCap), frames);
            if (!alive()) return;
            const player = pack.byteLength > 0 ? startTransition(g, pack) : null;
            if (player) {
              played = true;
              try {
                player.draw(0);
                glOwner.current = mine;
                setGl(true);
                const began = performance.now();
                await new Promise<void>((done) => {
                  const tick = () => {
                    const p = (performance.now() - began) / 1000 / cur.transition;
                    if (p >= 1 || !alive()) return done();
                    player.draw(p);
                    requestAnimationFrame(tick);
                  };
                  requestAnimationFrame(tick);
                });
                if (alive()) player.draw(1);
                if (alive()) {

                  show(await showApi.frame(id, "static", 0, full));
                }
              } finally {
                if (glOwner.current === mine) setGl(false);
                player.dispose();
              }
            }
          }
          if (!played) {

            show(await showApi.frame(id, "transition", 0, live));
            const began = performance.now();
            for (;;) {
              const p = (performance.now() - began) / 1000 / cur.transition;
              if (p >= 1 || !alive()) break;
              show(await showApi.frame(id, "transition", p, live));
            }
          }
          inTransition.current = false;
          if (!alive()) return;
        }
        if (cur.playing) {

          let played = false;
          const g = glCanvas.current;
          if (g) {
            const frames = Math.ceil(cur.stepDuration * 60) + 1;
            const pack = await showApi.stepPack(id, Math.min(full, buildCap), frames);
            if (!alive()) return;
            const player = pack.byteLength > 0 ? startBuild(g, pack, cur.stepDuration) : null;
            if (player) {
              played = true;
              try {
                player.draw(0);
                glOwner.current = mine;
                setGl(true);
                const began = performance.now();
                await new Promise<void>((done) => {
                  const tick = () => {
                    const sec = (performance.now() - began) / 1000;
                    if (sec >= cur.stepDuration || !alive()) return done();
                    player.draw(sec);
                    requestAnimationFrame(tick);
                  };
                  requestAnimationFrame(tick);
                });
                if (alive()) player.draw(cur.stepDuration);
              } finally {

                player.dispose();
              }
            }
          }
          if (!played) {
            const began = performance.now();
            for (;;) {
              const s = (performance.now() - began) / 1000;
              if (s >= cur.stepDuration || !alive()) break;
              show(await showApi.frame(id, "step", s, live));
            }
          }
          if (!alive()) return;
          cur = await showApi.stepDone(id);
          if (!alive()) return;
          accept(cur);
        }
        const rest = await showApi.frame(id, "static", 0, full);
        if (!alive()) return;
        show(rest);
        setGl(false);

        if (alive()) void showApi.prefetch(id, full).catch(() => {});
      } catch (e) {
        inTransition.current = false;
        if (alive()) fail(e);
      }
    },
    [accept, exit, show],
  );

  const move = useCallback(
    async (dir: "next" | "prev" | "first" | "last") => {
      const id = session.current;
      if (id == null || exited.current) return;
      setBlank(false);

      if (inTransition.current && dir === "next") {
        const mine = ++turn.current;
        inTransition.current = false;
        try {
          const cur = infoRef.current;
          if (cur?.playing) return void play({ ...cur, transition: 0 });
          const box = stage.current;
          const buf = await showApi.frame(id, "static", 0, fitScale(box?.clientWidth || window.innerWidth, box?.clientHeight || window.innerHeight, cur?.slideW ?? 960, cur?.slideH ?? 540));
          if (turn.current === mine) show(buf);
        } catch (e) {
          fail(e);
        }
        return;
      }
      try {
        const cur = infoRef.current;
        const next =
          dir === "next" ? await showApi.next(id) : dir === "prev" ? await showApi.prev(id) : await showApi.goto(id, dir === "first" ? 0 : (cur?.slides ?? 1) - 1);
        void play(next);
      } catch (e) {
        fail(e);
      }
    },
    [play, show],
  );

  useEffect(() => {
    let live = true;
    showApi
      .open(docId, edit, start)
      .then((o) => {
        if (!live) {
          showApi.close(o.session);
          return;
        }
        session.current = o.session;
        void play({ ...o, transition: 0 });
      })
      .catch((e) => live && fail(e));
    return () => {
      live = false;
      turn.current++;
      if (session.current != null) showApi.close(session.current);
      session.current = null;
    };

    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    let entered = false;
    root.current?.requestFullscreen?.().catch(() => {});
    const onFs = () => {
      if (document.fullscreenElement) entered = true;
      else if (entered) exit();
    };
    document.addEventListener("fullscreenchange", onFs);
    return () => {
      document.removeEventListener("fullscreenchange", onFs);
      if (document.fullscreenElement) document.exitFullscreen().catch(() => {});
    };
  }, [exit]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const k = e.key;
      if (k === "Escape") exit();
      else if (["ArrowRight", "ArrowDown", "PageDown", " ", "Enter", "n", "N"].includes(k)) void move("next");
      else if (["ArrowLeft", "ArrowUp", "PageUp", "Backspace", "p", "P"].includes(k)) void move("prev");
      else if (k === "Home") void move("first");
      else if (k === "End") void move("last");
      else if (k === "b" || k === "B" || k === ".") setBlank((v) => !v);
      else if (k === "s" || k === "S") setNotes((v) => !v);
      e.preventDefault();
      e.stopImmediatePropagation();
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [exit, move]);

  const idle = useRef<number | undefined>(undefined);
  const wake = useCallback(() => {
    setHud(true);
    window.clearTimeout(idle.current);
    idle.current = window.setTimeout(() => setHud(false), 2500);
  }, []);
  useEffect(() => {
    wake();
    return () => window.clearTimeout(idle.current);
  }, [wake]);

  useEffect(() => {
    const began = Date.now();
    const h = window.setInterval(() => setSecs(Math.floor((Date.now() - began) / 1000)), 1000);
    return () => window.clearInterval(h);
  }, []);

  return createPortal(
    <div
      ref={root}
      className={"slideshow" + (hud ? "" : " idle")}
      role="dialog"
      aria-label={t("幻灯片放映")}
      onMouseMove={wake}
      onMouseDown={(e) => e.stopPropagation()}
      onClick={(e) => {

        e.stopPropagation();
        void move("next");
      }}
      onContextMenu={(e) => {
        e.preventDefault();
        void move("prev");
      }}
    >
      <div ref={stage} className="slideshow-stage">
        <canvas ref={glCanvas} className="slideshow-gl" aria-hidden style={{ visibility: gl && !blank ? "visible" : "hidden" }} />
        <canvas ref={canvas} role="img" aria-label={t("第 {n} 页", { n: info?.position ?? 1 })} style={{ visibility: blank || !drawn ? "hidden" : "visible" }} />
      </div>
      {notes && (
        <aside className="slideshow-notes" onClick={(e) => e.stopPropagation()} onContextMenu={(e) => e.stopPropagation()}>
          <div className="slideshow-notes-head">
            <span>{t("演讲者备注")}</span>
            <span className="slideshow-time">{clock(secs)}</span>
          </div>
          <div className="slideshow-notes-body">{info?.notes ? info.notes : <span className="slideshow-none">{t("这一页没有备注")}</span>}</div>
        </aside>
      )}
      {err && <div className="slideshow-err">{err}</div>}
      <div className="slideshow-hud" onClick={(e) => e.stopPropagation()} onContextMenu={(e) => e.stopPropagation()}>
        <span>{info ? `${info.position || info.slide + 1} / ${info.total || info.slides}` : ""}</span>
        <button className={notes ? "on" : ""} onClick={() => setNotes((v) => !v)} title={t("演讲者备注 (S)")}>
          ✎
        </button>
        <button onClick={exit} title={t("结束放映 (Esc)")}>
          ✕
        </button>
      </div>
    </div>,
    document.body,
  );
}
