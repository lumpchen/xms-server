import { t } from "../i18n";
import type { LibraryStats } from "../types";
import { totalBytesLabel } from "../cmsFormat";
import { Icon, type IconName } from "./icons";

export type PageKey = "home" | "search" | "documents" | "workspaces" | "shared" | "tasks" | "activity" | "users" | "settings";

const NAV: { key: PageKey; label: string; icon: IconName }[] = [
  { key: "home", label: "首页", icon: "home" },
  { key: "search", label: "搜索", icon: "search" },
  { key: "documents", label: "文档", icon: "documents" },
  { key: "workspaces", label: "工作区", icon: "workspaces" },
  { key: "shared", label: "共享", icon: "shared" },
  { key: "tasks", label: "任务", icon: "tasks" },
  { key: "activity", label: "动态", icon: "activity" },
  { key: "users", label: "用户与分组", icon: "users" },
  { key: "settings", label: "设置", icon: "settings" },
];

const QUOTA = 50 * 1024 * 1024 * 1024;

interface Props {
  page: PageKey;
  onNavigate: (page: PageKey) => void;
  stats: LibraryStats;
  collapsed: boolean;
  onToggleCollapse: () => void;
}

export function AppSidebar({ page, onNavigate, stats, collapsed, onToggleCollapse }: Props) {
  const pct = Math.min(100, Math.max(0.5, (stats.bytes / QUOTA) * 100));
  return (
    <aside className={"cms-sidebar" + (collapsed ? " collapsed" : "")}>
      <div className="cms-brand">
        <img className="cms-logo" src="/icon.png" alt="XMS" width={30} height={30} />
        {!collapsed && <span className="cms-brandname">XMS</span>}
        <button
          type="button"
          className="cms-collapse-btn"
          onClick={onToggleCollapse}
          title={collapsed ? t("展开侧栏") : t("收起侧栏")}
          aria-label={collapsed ? t("展开侧栏") : t("收起侧栏")}
          aria-expanded={!collapsed}
        >
          <Icon name={collapsed ? "chevronRight" : "chevronLeft"} size={17} />
        </button>
      </div>
      <nav className="cms-nav" aria-label={t("主导航")}>
        {NAV.map((n) => (
          <button
            key={n.key}
            type="button"
            className={"cms-nav-item" + (page === n.key ? " on" : "")}
            aria-current={page === n.key ? "page" : undefined}
            title={t(n.label)}
            onClick={() => onNavigate(n.key)}
          >
            <Icon name={n.icon} size={18} />
            <span>{t(n.label)}</span>
          </button>
        ))}
      </nav>
      {!collapsed && (
        <div className="cms-storage">
          <div className="cms-storage-text">
            {totalBytesLabel(stats.bytes)} / 50 GB
          </div>
          <div className="cms-storage-bar">
            <span style={{ width: `${pct}%` }} />
          </div>
        </div>
      )}
    </aside>
  );
}
