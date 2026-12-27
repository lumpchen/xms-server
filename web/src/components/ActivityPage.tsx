import { useEffect, useState } from "react";
import { api } from "../api";
import { t } from "../i18n";
import type { Collection, SearchHit } from "../types";
import { timeAgo } from "../cmsFormat";
import { DocumentIcon } from "./DocumentIcon";
import { Icon } from "./icons";

interface Props {
  collections: Collection[];
  version: number;
  onOpenDocument: (id: number) => void;
}

export function ActivityPage({ collections, version, onOpenDocument }: Props) {
  const [hits, setHits] = useState<SearchHit[]>([]);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    let live = true;
    setLoading(true);
    api
      .search("", [], null, null, 30, 0, "added", true)
      .then((r) => live && setHits(r))
      .finally(() => live && setLoading(false));
    return () => {
      live = false;
    };
  }, [version]);

  const col = (id: number | null) => collections.find((c) => c.id === id)?.name ?? t("默认工作区");

  return (
    <div className="cms-page">
      <div className="cms-page-head">
        <div>
          <h1>{t("动态")}</h1>
          <p className="cms-subtitle">{t("最近添加与索引的文档")}</p>
        </div>
      </div>
      <div className="cms-card cms-list-card">
        {loading && <div className="cms-empty"><span className="cms-spinner" /></div>}
        {!loading && hits.length === 0 && <div className="cms-empty"><p className="cms-muted">{t("还没有动态记录。")}</p></div>}
        <ul className="cms-activity-list">
          {hits.map(({ doc }) => (
            <li key={doc.id}>
              <button type="button" className="cms-activity-row" onClick={() => onOpenDocument(doc.id)}>
                <DocumentIcon ext={doc.ext} size={36} />
                <div className="cms-activity-info">
                  <strong>{t("已索引 {name}", { name: doc.name })}</strong>
                  <span className="cms-muted">
                    {col(doc.collectionId)} · {timeAgo(doc.indexedAt)}
                  </span>
                </div>
                <Icon name="chevronRight" size={16} />
              </button>
            </li>
          ))}
        </ul>
      </div>
    </div>
  );
}
