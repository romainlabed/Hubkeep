import { openUrl } from "@tauri-apps/plugin-opener";
import { useEffect, useState } from "react";
import ReactMarkdown from "react-markdown";
import rehypeRaw from "rehype-raw";
import rehypeSanitize, { defaultSchema } from "rehype-sanitize";
import remarkGfm from "remark-gfm";
import { api } from "../lib/api";

// GitHub's sanitizer plus the layout attributes READMEs use for centered logos and badges
const schema = {
  ...defaultSchema,
  attributes: {
    ...defaultSchema.attributes,
    "*": [...(defaultSchema.attributes?.["*"] ?? []), "align"],
    img: [...(defaultSchema.attributes?.img ?? []), "width", "height"],
  },
};

const external = (src: string) => /^(https?:|data:)/i.test(src);

/** README image: remote URLs load as is, relative paths are read from the project folder. */
function ProjectImg({ projectId, src, alt, ...rest }: { projectId?: number; src?: string; alt?: string; width?: string; height?: string }) {
  const [url, setUrl] = useState<string | null>(src && external(src) ? src : null);
  useEffect(() => {
    if (!src || external(src) || projectId === undefined) return;
    api.projectImage(projectId, decodeURI(src.split(/[?#]/)[0])).then(setUrl, () => setUrl(null));
  }, [src, projectId]);
  return url ? <img src={url} alt={alt ?? ""} loading="lazy" {...rest} /> : <span className="md-missing-img">{alt}</span>;
}

/** GitHub-flavored markdown: tables, task lists, images, safe HTML. Links open in the browser. */
export function RichMarkdown({ text, projectId }: { text: string; projectId?: number }) {
  return (
    <div className="markdown-body">
      <ReactMarkdown
        remarkPlugins={[remarkGfm]}
        rehypePlugins={[rehypeRaw, [rehypeSanitize, schema]]}
        components={{
          img: ({ src, alt, width, height }) => <ProjectImg projectId={projectId} src={typeof src === "string" ? src : undefined} alt={alt} width={width as string} height={height as string} />,
          a: ({ href, children }) => (
            <a href={href} onClick={(e) => { if (href && /^https?:/i.test(href)) { e.preventDefault(); openUrl(href); } else if (!href?.startsWith("#")) e.preventDefault(); }}>{children}</a>
          ),
        }}
      >
        {text}
      </ReactMarkdown>
    </div>
  );
}
