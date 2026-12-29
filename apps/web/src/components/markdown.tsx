import { type FileLink, fileLinks, OBJECT_TYPES, type ObjectRef } from "@helix/contracts";
import { Marked, type Token, type Tokens } from "marked";
import { createContext, Fragment, type ReactNode, use } from "react";
import { useDerived } from "@/data/hooks.ts";
import { findIssue, refKey } from "@/data/objects.ts";
import { cn } from "@/lib/utils.ts";
import { Link } from "@/nav/link.tsx";
import { CodeBlock } from "./code.tsx";
import { FileGroup, FileMention, PictureButton } from "./files.tsx";
import { Checkbox } from "./ui/basics.tsx";
import { ObjectLink } from "./ui/object-link.tsx";

// Its own instance: the editor adds rules to the shared one.
const parser = new Marked({ gfm: true, breaks: true });

/**
 * Markdown as React elements. Nothing in it is ever treated as HTML, so text written by customers and agents cannot
 * run anything, and pictures load only from this HELIX: a remote image would tell its owner who read the text.
 */
export function Markdown({
  source,
  className,
  onToggleTask,
}: {
  source: string;
  className?: string;
  /** Makes task boxes work. Gets the whole text with that box changed. */
  onToggleTask?: (next: string) => void;
}) {
  const tokens = parser.lexer(source);
  const tasks = { next: 0 };
  return (
    <Pictures value={fileLinks(source).filter((file) => file.isImage)}>
      <div className={cn("hx-prose min-w-0", className)}>
        <Blocks
          tokens={tokens}
          tasks={tasks}
          toggle={onToggleTask ? (at) => onToggleTask(toggleTask(source, at)) : null}
        />
      </div>
    </Pictures>
  );
}
/** All pictures of the text, to go from one to the next. */
const Pictures = createContext<readonly FileLink[]>([]);

/** The file a link or a picture in the text stands for. Null for every other address. */
const fileIn = (token: Token): FileLink | null =>
  token.type === "link" || token.type === "image" ? (fileLinks(token.raw)[0] ?? null) : null;
/** A paragraph of nothing but files, which is how attachments are written below a text. */
function filesOnly(tokens: Token[]): FileLink[] {
  const words = tokens.filter((token) => token.type !== "br" && token.raw.trim() !== "");
  const files = words.flatMap((token) => fileIn(token) ?? []);
  return files.length === words.length ? files : [];
}
function Files({ files }: { files: FileLink[] }) {
  return <FileGroup files={files} among={use(Pictures)} />;
}
function Picture({ file }: { file: FileLink }) {
  return <PictureButton file={file} among={use(Pictures)} />;
}

/** Flips the nth task box of a text. Boxes inside code are not boxes. */
export function toggleTask(source: string, at: number): string {
  let seen = -1;
  let fence: string | null = null;
  return source
    .split("\n")
    .map((line) => {
      const mark = /^\s*(```|~~~)/.exec(line)?.[1] ?? null;
      if (mark) fence = fence === null ? mark : fence === mark ? null : fence;
      if (fence || mark) return line;
      return line.replace(
        /^(\s*(?:>\s*)*(?:[-*+]|\d+[.)])\s+\[)([ xX])(\]\s)/,
        (match, before: string, box: string, after: string) => {
          seen++;
          return seen === at ? `${before}${box === " " ? "x" : " "}${after}` : match;
        },
      );
    })
    .join("\n");
}

interface BlocksProps {
  tokens: Token[];
  tasks: { next: number };
  toggle: ((at: number) => void) | null;
}
function Blocks(props: BlocksProps): ReactNode {
  return renderBlocks(props);
}
function renderBlocks({ tokens, tasks, toggle }: BlocksProps): ReactNode {
  return tokens.map((token, i) => {
    return <Fragment key={i}>{renderBlock(token, tasks, toggle)}</Fragment>;
  });
}
function renderBlock(token: Token, tasks: BlocksProps["tasks"], toggle: BlocksProps["toggle"]): ReactNode {
  switch (token.type) {
    case "space":
    case "def":
      return null;
    case "hr":
      return <hr />;
    case "heading": {
      const { depth, tokens } = token as Tokens.Heading;
      // The page has its own h1 and h2.
      const Tag = (["h3", "h4", "h5", "h6", "h6", "h6"] as const)[depth - 1] ?? "h6";
      return <Tag data-depth={depth}>{inline(tokens)}</Tag>;
    }
    case "code": {
      const { text, lang } = token as Tokens.Code;
      return <CodeBlock code={text} language={lang?.split(/\s/)[0]} />;
    }
    case "blockquote":
      return <blockquote>{renderBlocks({ tokens: (token as Tokens.Blockquote).tokens, tasks, toggle })}</blockquote>;
    case "list": {
      const { ordered, start, items } = token as Tokens.List;
      const children = items.map((item, i) => {
        if (!item.task) return <li key={i}>{renderBlocks({ tokens: item.tokens, tasks, toggle })}</li>;
        const at = tasks.next++;
        const content = item.tokens.filter((child) => child.type !== "checkbox");
        return (
          <li key={i} data-task={item.checked ? "done" : "open"}>
            <Checkbox checked={item.checked ?? false} label="Done" disabled={!toggle} onChange={() => toggle?.(at)} />
            <div className="min-w-0 flex-1">{renderBlocks({ tokens: content, tasks, toggle })}</div>
          </li>
        );
      });
      // The bullets stand on the side where the text starts.
      return ordered ? (
        <ol dir="auto" start={start === "" ? 1 : start}>
          {children}
        </ol>
      ) : (
        <ul dir="auto">{children}</ul>
      );
    }
    case "table": {
      const { header, rows, align } = token as Tokens.Table;
      return (
        <div className="hx-scroll my-2 overflow-x-auto">
          <table>
            <thead>
              <tr>
                {header.map((cell, i) => (
                  <th key={i} style={{ textAlign: align[i] ?? undefined }}>
                    {inline(cell.tokens)}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {rows.map((row, i) => (
                <tr key={i}>
                  {row.map((cell, j) => (
                    <td key={j} style={{ textAlign: align[j] ?? undefined }}>
                      {inline(cell.tokens)}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      );
    }
    case "paragraph": {
      const { tokens } = token as Tokens.Paragraph;
      const files = filesOnly(tokens);
      return files.length > 0 ? <Files files={files} /> : <p>{inline(tokens)}</p>;
    }
    // Text directly in a list item.
    case "text": {
      const { tokens, text } = token as Tokens.Text;
      return tokens ? inline(tokens) : withIdentifiers(text);
    }
    // HTML and anything unknown is shown as the text it is.
    default:
      return <p>{token.raw.trimEnd()}</p>;
  }
}

function inline(tokens: Token[] = []): ReactNode {
  return tokens.map((token, i) => <Fragment key={i}>{renderInline(token)}</Fragment>);
}
function renderInline(token: Token): ReactNode {
  switch (token.type) {
    case "strong":
      return <strong>{inline((token as Tokens.Strong).tokens)}</strong>;
    case "em":
      return <em>{inline((token as Tokens.Em).tokens)}</em>;
    case "del":
      return <del>{inline((token as Tokens.Del).tokens)}</del>;
    case "codespan":
      return <code>{(token as Tokens.Codespan).text}</code>;
    case "br":
      return <br />;
    case "escape":
      return (token as Tokens.Escape).text;
    case "link": {
      const { href, tokens, text } = token as Tokens.Link;
      const file = fileIn(token);
      if (file) return <FileMention file={file} />;
      return (
        <TextLink href={href} label={text}>
          {inline(tokens)}
        </TextLink>
      );
    }
    case "image": {
      const { href, text } = token as Tokens.Image;
      const file = fileIn(token);
      if (file) return <Picture file={file} />;
      return (
        <TextLink href={href} label={text}>
          {text || "Image"}
        </TextLink>
      );
    }
    case "text": {
      const { tokens, text } = token as Tokens.Text;
      return tokens ? inline(tokens) : withIdentifiers(text);
    }
    default:
      return token.raw;
  }
}

function TextLink({ href, label, children }: { href: string; label: string; children: ReactNode }) {
  const [, type, id] = /^helix:([a-z_]+)\/([a-z]{3}_[0-9a-z]+)$/.exec(href) ?? [];
  if (type && id && (OBJECT_TYPES as readonly string[]).includes(type)) {
    const ref = { type, id } as ObjectRef;
    if (type === "user" || type === "agent") return <Mention target={ref} label={label} />;
    return <ObjectLink target={ref} />;
  }
  if (/^\/(?!\/)/.test(href)) return <Link href={href}>{children}</Link>;
  if (/^(https?:|mailto:)/i.test(href))
    return (
      <a href={href} target="_blank" rel="noreferrer noopener nofollow">
        {children}
      </a>
    );
  // javascript:, data: and the like: keep the words, drop the link.
  return children;
}
export const Mention = ({ target, label }: { target: ObjectRef; label: string }) => (
  <span data-obj={refKey(target)} className="hx-mention">
    {label}
  </span>
);

const IDENTIFIER = /(?<![\w/-])([A-Z][A-Z0-9]{1,5}-[1-9][0-9]{0,8})(?![\w-])/;
/** "HEL-42" becomes a link when that issue exists. UTF-8 and SHA-256 stay text. */
function withIdentifiers(text: string): ReactNode {
  const parts = decode(text).split(IDENTIFIER);
  if (parts.length === 1) return parts[0];
  return parts.map((part, i) => (i % 2 ? <IssueMention key={i} identifier={part} /> : part));
}
function IssueMention({ identifier }: { identifier: string }) {
  const id = useDerived(["issues"], () => findIssue(identifier)?.id, [identifier]);
  return id ? (
    <ObjectLink target={{ type: "issue", id }} mark={false}>
      {identifier}
    </ObjectLink>
  ) : (
    identifier
  );
}
/** The parser escapes for HTML; React escapes again. Undo the first. */
const ENTITIES: Record<string, string> = {
  "&amp;": "&",
  "&lt;": "<",
  "&gt;": ">",
  "&quot;": '"',
  "&#39;": "'",
  "&nbsp;": " ",
};
const decode = (text: string) => text.replace(/&(?:amp|lt|gt|quot|#39|nbsp);/g, (entity) => ENTITIES[entity] ?? entity);
