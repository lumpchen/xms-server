import { useEffect, useRef, useState } from "react";
import { api } from "../api";
import { getLang, t } from "../i18n";
import type { AskPassage, LlmStatus } from "../types";
import { Icon } from "./icons";

interface Msg {
  role: "user" | "assistant";
  text: string;
  passages?: AskPassage[];
}

interface Props {
  docId: number;
  docName: string;
  onJumpPage: (page: number) => void;
}

function citedPages(text: string, passages: AskPassage[]): number[] {
  const out: number[] = [];
  for (const m of text.matchAll(/\[(\d+)\]/g)) {
    const p = passages[Number(m[1]) - 1];
    if (p && p.page != null && !out.includes(p.page)) out.push(p.page);
  }
  return out;
}

function CitedText({
  text,
  passages,
  onJumpPage,
}: {
  text: string;
  passages: AskPassage[];
  onJumpPage: (page: number) => void;
}) {
  const parts = text.split(/(\[\d+\])/g);
  return (
    <>
      {parts.map((part, i) => {
        const m = /^\[(\d+)\]$/.exec(part);
        const p = m ? passages[Number(m[1]) - 1] : undefined;
        return p && p.page != null ? (
          <button
            key={i}
            type="button"
            className="cms-chat-inline-cite"
            title={t("跳到第 {n} 页", { n: p.page + 1 })}
            onClick={() => onJumpPage(p.page!)}
          >
            {t("第 {n} 页", { n: p.page + 1 })}
          </button>
        ) : (
          <span key={i}>{part}</span>
        );
      })}
    </>
  );
}

export function DocumentChat({ docId, docName, onJumpPage }: Props) {
  const [msgs, setMsgs] = useState<Msg[]>([]);
  const [input, setInput] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [status, setStatus] = useState<LlmStatus | null>(null);
  const endRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    setMsgs([]);
    setInput("");
    setError(null);
    setBusy(false);
    setStatus(null);
    let live = true;
    api
      .llmStatus()
      .then((s) => live && setStatus(s))
      .catch(() => {});
    return () => {
      live = false;
    };
  }, [docId]);

  useEffect(() => {
    endRef.current?.scrollIntoView({ block: "end" });
  }, [msgs, busy, error]);

  const notReady = status != null && !status.ready;

  async function ask(override?: string) {
    const q = (override ?? input).trim();
    if (!q || busy) return;
    setInput("");
    setError(null);
    setMsgs((m) => [...m, { role: "user", text: q }]);
    setBusy(true);
    try {
      const res = await api.askDocument(docId, q, getLang());
      const text = res.text.trim() || t("文档中没有找到相关内容。");
      setMsgs((m) => [...m, { role: "assistant", text, passages: res.passages }]);
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(false);
    }
  }

  const suggestions = [t("总结这份文档"), t("列出文档的主要要点"), t("这份文档适合谁看？")];

  return (
    <div className="cms-chat">
      <div className="cms-chat-head">
        <span className="cms-chat-head-ico"><Icon name="spark" size={16} /></span>
        <div>
          <strong>{t("AI 对话")}</strong>
          <small>{docName}</small>
        </div>
        {status?.ready && <span className="cms-chat-ready" title={status.host ? `${status.label} · ${status.host}` : status.label} />}
      </div>
      {notReady && (
        <div className="cms-chat-notice">
          {t("请先在 设置 → 文档 AI 对话模型 中配置本地模型或在线接口。")}
        </div>
      )}
      <div className="cms-chat-msgs">
        {msgs.length === 0 && (
          <div className="cms-chat-empty">
            <span className="cms-chat-empty-ico"><Icon name="spark" size={22} /></span>
            <strong>{t("针对当前文档提问")}</strong>
            <p>{t("回答会基于这份文档的内容，并标注引用页码。")}</p>
            <div className="cms-chat-suggest">
              {suggestions.map((s) => (
                <button key={s} type="button" disabled={busy || notReady} onClick={() => void ask(s)}>
                  {s}
                </button>
              ))}
            </div>
          </div>
        )}
        {msgs.map((m, i) => {
          const pages = m.role === "assistant" && m.passages ? citedPages(m.text, m.passages) : [];
          return (
            <div key={i} className={"cms-chat-msg " + m.role}>
              <div className="cms-chat-bubble">
                <div className="cms-chat-text">
                  {m.role === "assistant" && m.passages ? <CitedText text={m.text} passages={m.passages} onJumpPage={onJumpPage} /> : m.text}
                </div>
                {pages.length > 0 && (
                  <div className="cms-chat-cites">
                    {pages.map((p) => (
                      <button key={p} type="button" className="cms-chat-cite" onClick={() => onJumpPage(p)} title={t("跳到第 {n} 页", { n: p + 1 })}>
                        {t("第 {n} 页", { n: p + 1 })}
                      </button>
                    ))}
                  </div>
                )}
              </div>
            </div>
          );
        })}
        {busy && (
          <div className="cms-chat-msg assistant">
            <div className="cms-chat-bubble cms-chat-thinking">
              <span className="cms-spinner" /> {t("思考中…")}
            </div>
          </div>
        )}
        {error && <div className="cms-chat-error" role="alert">{error}</div>}
        <div ref={endRef} />
      </div>
      <form
        className="cms-chat-form"
        onSubmit={(e) => {
          e.preventDefault();
          void ask();
        }}
      >
        <textarea
          value={input}
          rows={2}
          disabled={busy || notReady}
          placeholder={notReady ? t("请先配置对话模型") : t("针对这份文档提问…")}
          aria-label={t("针对这份文档提问")}
          onChange={(e) => setInput(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
              e.preventDefault();
              void ask();
            }
          }}
        />
        <button type="submit" className="cms-btn primary" disabled={busy || notReady || !input.trim()}>
          <Icon name="chevronRight" size={15} /> {t("发送")}
        </button>
      </form>
    </div>
  );
}
