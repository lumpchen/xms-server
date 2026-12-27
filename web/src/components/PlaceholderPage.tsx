import { t } from "../i18n";
import { Icon, type IconName } from "./icons";

export function PlaceholderPage({ title, description, icon }: { title: string; description: string; icon: IconName }) {
  return (
    <div className="cms-page">
      <div className="cms-page-head">
        <div>
          <h1>{t(title)}</h1>
          <p className="cms-subtitle">{t(description)}</p>
        </div>
      </div>
      <div className="cms-card cms-empty">
        <span className="cms-empty-icon">
          <Icon name={icon} size={30} />
        </span>
        <h2>{t("即将推出")}</h2>
        <p className="cms-muted">{t("该模块正在设计中，将在后续版本开放。")}</p>
      </div>
    </div>
  );
}
