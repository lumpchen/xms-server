import { useEffect, useRef } from "react";
import { t } from "../i18n";
import { Icon } from "./icons";

interface Props {
  query: string;
  setQuery: (q: string) => void;
  onSearch: (q: string) => void;
}

export function TopBar({ query, setQuery, onSearch }: Props) {
  const ref = useRef<HTMLInputElement>(null);
  useEffect(() => {
    const h = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        ref.current?.focus();
      }
    };
    window.addEventListener("keydown", h);
    return () => window.removeEventListener("keydown", h);
  }, []);
  return (
    <header className="cms-topbar">
      <div className="cms-topsearch">
        <Icon name="search" size={18} />
        <input
          ref={ref}
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && !e.nativeEvent.isComposing) onSearch(query);
          }}
          placeholder={t("搜索文档或提问... (Ctrl + K)")}
          aria-label={t("搜索文档或提问")}
        />
        {query && (
          <button type="button" className="cms-clear" onClick={() => setQuery("")} aria-label={t("清空")}>
            <Icon name="close" size={13} />
          </button>
        )}
      </div>
      <div className="cms-top-actions">
        <button type="button" className="cms-iconbtn cms-bell" title={t("通知")} aria-label={t("通知")}>
          <Icon name="bell" size={19} />
          <span className="cms-badge">3</span>
        </button>
        <button type="button" className="cms-avatar" title={t("账户")}>
          XS
        </button>
      </div>
    </header>
  );
}
