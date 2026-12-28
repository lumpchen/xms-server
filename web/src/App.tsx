import { useCallback, useEffect, useRef, useState } from "react";
import { api, onScan } from "./api";
import { t, useLang } from "./i18n";
import type { Collection, LibraryStats, Tag } from "./types";
import { AppSidebar, type PageKey } from "./components/AppSidebar";
import { TopBar } from "./components/TopBar";
import { DashboardPage } from "./components/DashboardPage";
import { SearchPage } from "./components/SearchPage";
import { DocumentsPage } from "./components/DocumentsPage";
import { WorkspacesPage } from "./components/WorkspacesPage";
import { ActivityPage } from "./components/ActivityPage";
import { SettingsPage } from "./components/SettingsPage";
import { PlaceholderPage } from "./components/PlaceholderPage";
import { CollectionModal } from "./components/CollectionModal";
import { DocumentViewer } from "./components/DocumentViewer";
import "./cms.css";

interface Toast {
  id: number;
  kind: "info" | "error";
  text: string;
}

export default function App() {
  useLang();
  const [page, setPage] = useState<PageKey>("documents");
  const [query, setQuery] = useState("");
  const [collections, setCollections] = useState<Collection[]>([]);
  const [tags, setTags] = useState<Tag[]>([]);
  const [stats, setStats] = useState<LibraryStats>({ documents: 0, bytes: 0, collections: 0 });
  const [version, setVersion] = useState(0);
  const [selectedCollectionId, setSelectedCollectionId] = useState<number | null>(null);
  const [viewerId, setViewerId] = useState<number | null>(null);
  const [sidebarCollapsed, setSidebarCollapsed] = useState<boolean>(() => {
    try {
      const saved = localStorage.getItem("xms.sidebar.collapsed");
      if (saved === "1") return true;
      if (saved === "0") return false;
    } catch {}
    return typeof window !== "undefined" && window.innerWidth < 900;
  });
  const [collectionModal, setCollectionModal] = useState<{ collection: Collection | null } | null>(null);
  const [toast, setToast] = useState<Toast | null>(null);
  const toastTimer = useRef<number | null>(null);

  const showToast = useCallback((kind: "info" | "error", text: string) => {
    const id = Date.now();
    setToast({ id, kind, text });
    if (toastTimer.current) window.clearTimeout(toastTimer.current);
    toastTimer.current = window.setTimeout(() => setToast((cur) => (cur?.id === id ? null : cur)), 4200);
  }, []);

  const refreshGlobal = useCallback(async () => {
    const [cs, ts, st] = await Promise.all([api.listCollections(), api.listTags(), api.stats()]);
    setCollections(cs);
    setTags(ts);
    setStats(st);
  }, []);

  const onDataChanged = useCallback(async () => {
    await refreshGlobal();
    setVersion((v) => v + 1);
  }, [refreshGlobal]);

  useEffect(() => {
    refreshGlobal().catch((e) => showToast("error", String(e)));
  }, [refreshGlobal, showToast]);

  useEffect(() => {
    const un = onScan({
      finished: (r) => {
        refreshGlobal().catch(() => {});
        setVersion((v) => v + 1);
        if (r.added || r.updated || r.removed) {
          showToast("info", t("新增 {added}，更新 {updated}，移除 {removed}", { ...r }));
        }
      },
      error: (m) => showToast("error", t("扫描失败：{m}", { m })),
    });
    return () => {
      un.then((fns) => fns.forEach((f) => f()));
    };
  }, [refreshGlobal, showToast]);

  const toggleSidebar = useCallback(() => {
    setSidebarCollapsed((v) => {
      const next = !v;
      try {
        localStorage.setItem("xms.sidebar.collapsed", next ? "1" : "0");
      } catch {}
      return next;
    });
  }, []);

  const navigate = useCallback((p: PageKey) => {
    setViewerId(null);
    setPage(p);
  }, []);

  const openSearch = useCallback((q: string) => {
    setViewerId(null);
    setQuery(q);
    setPage("search");
  }, []);

  function renderPage() {
    switch (page) {
      case "home":
        return (
          <DashboardPage
            stats={stats}
            collections={collections}
            tags={tags}
            version={version}
            onOpenDocument={setViewerId}
            onNavigate={navigate}
            onOpenWorkspace={(id) => {
              setSelectedCollectionId(id);
              setViewerId(null);
              setPage("documents");
            }}
            onNewCollection={() => setCollectionModal({ collection: null })}
            onDataChanged={onDataChanged}
            onToast={showToast}
          />
        );
      case "search":
        return <SearchPage query={query} setQuery={setQuery} collections={collections} tags={tags} onOpenDocument={setViewerId} />;
      case "documents":
        return (
          <DocumentsPage
            collections={collections}
            tags={tags}
            version={version}
            selectedCollectionId={selectedCollectionId}
            onSelectCollection={setSelectedCollectionId}
            onOpenDocument={setViewerId}
            onNewCollection={() => setCollectionModal({ collection: null })}
            onDataChanged={onDataChanged}
            onToast={showToast}
          />
        );
      case "workspaces":
        return (
          <WorkspacesPage
            collections={collections}
            onOpenWorkspace={(id) => {
              setSelectedCollectionId(id);
              setViewerId(null);
              setPage("documents");
            }}
            onNewCollection={() => setCollectionModal({ collection: null })}
            onEditCollection={(c) => setCollectionModal({ collection: c })}
            onDataChanged={onDataChanged}
            onToast={showToast}
          />
        );
      case "activity":
        return <ActivityPage collections={collections} version={version} onOpenDocument={setViewerId} />;
      case "settings":
        return <SettingsPage stats={stats} onToast={showToast} />;
      case "shared":
        return <PlaceholderPage title="共享" description="与团队共享文档与工作区" icon="shared" />;
      case "tasks":
        return <PlaceholderPage title="任务" description="待办与文档处理任务" icon="tasks" />;
      case "users":
        return <PlaceholderPage title="用户与分组" description="用户、角色与权限管理" icon="users" />;
    }
  }

  return (
    <div className="cms-shell">
      <AppSidebar page={page} onNavigate={navigate} stats={stats} collapsed={sidebarCollapsed} onToggleCollapse={toggleSidebar} />
      <div className="cms-main">
        <TopBar query={query} setQuery={setQuery} onSearch={openSearch} />
        <main className="cms-content">
          {viewerId != null ? (
            <DocumentViewer
              docId={viewerId}
              collections={collections}
              onBack={() => setViewerId(null)}
              onDeleted={() => {
                onDataChanged().catch(() => {});
              }}
              onTagsChanged={() => {
                refreshGlobal().catch(() => {});
                setVersion((v) => v + 1);
              }}
              onDocumentChanged={() => {
                onDataChanged().catch(() => {});
              }}
              onToast={showToast}
            />
          ) : (
            renderPage()
          )}
        </main>
      </div>
      {collectionModal && (
        <CollectionModal
          key={collectionModal.collection?.id ?? "new"}
          collection={collectionModal.collection}
          onClose={() => setCollectionModal(null)}
          onSaved={async (c) => {
            await onDataChanged();
            showToast("info", collectionModal.collection ? t("已保存工作区“{name}”", { name: c.name }) : t("已创建内容库“{name}”", { name: c.name }));
          }}
        />
      )}
      {toast && (
        <div className={"cms-toast " + toast.kind} role="status">
          {toast.text}
        </div>
      )}
    </div>
  );
}
