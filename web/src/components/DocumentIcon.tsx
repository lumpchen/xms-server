export type FileGroup = "pdf" | "word" | "excel" | "ppt" | "image" | "text" | "other";

export function fileGroup(ext: string): FileGroup {
  const e = ext.toLowerCase().replace(/^\./, "");
  if (e === "pdf") return "pdf";
  if (["doc", "docx", "odt", "rtf"].includes(e)) return "word";
  if (["xls", "xlsx", "xlsm", "csv", "ods"].includes(e)) return "excel";
  if (["ppt", "pptx", "odp"].includes(e)) return "ppt";
  if (["png", "jpg", "jpeg", "gif", "bmp", "webp", "tif", "tiff"].includes(e)) return "image";
  if (["txt", "md", "log", "json", "xml", "yaml", "yml"].includes(e)) return "text";
  return "other";
}

export function groupLabel(g: FileGroup): string {
  return g === "pdf" ? "PDF" : g === "word" ? "Word" : g === "excel" ? "Excel" : g === "ppt" ? "PPT" : g === "image" ? "Image" : g === "text" ? "Text" : "File";
}

export function DocumentIcon({ ext, size = 34 }: { ext: string; size?: number }) {
  const g = fileGroup(ext);
  const label = g === "pdf" ? "PDF" : g === "word" ? "W" : g === "excel" ? "X" : g === "ppt" ? "P" : g === "text" ? "T" : "";
  return (
    <span className={`cms-file-icon cms-file-${g}`} style={{ width: size, height: size, fontSize: Math.round(size * (g === "pdf" ? 0.26 : 0.42)) }} aria-hidden="true">
      {g === "image" ? (
        <svg width={Math.round(size * 0.55)} height={Math.round(size * 0.55)} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
          <rect x="3" y="4" width="18" height="16" rx="2" />
          <circle cx="9" cy="10" r="1.6" />
          <path d="m21 16-5-5-8 8" />
        </svg>
      ) : g === "other" ? (
        <svg width={Math.round(size * 0.55)} height={Math.round(size * 0.55)} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
          <path d="M14 3H6a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V9z" />
          <path d="M14 3v6h6" />
        </svg>
      ) : (
        <span className="cms-file-letter">{label}</span>
      )}
    </span>
  );
}
