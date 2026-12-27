import Markdown from "react-markdown";
import remarkGfm from "remark-gfm";
import rehypeRaw from "rehype-raw";
import rehypeSanitize from "rehype-sanitize";

export function MarkdownContent({ text, className }: { text: string; className?: string }) {
  return (
    <div className={"cms-markdown " + (className ?? "")}>
      <Markdown remarkPlugins={[remarkGfm]} rehypePlugins={[rehypeRaw, rehypeSanitize]} components={{ a: ({ ...props }) => <a {...props} target="_blank" rel="noreferrer noopener" /> }}>
        {text}
      </Markdown>
    </div>
  );
}
