import { Check, Copy } from "lucide-react";
import { useEffect, useState } from "react";
import { type CodeLine, highlight, languageOf } from "@/lib/highlight.ts";
import { cn } from "@/lib/utils.ts";
import { IconButton } from "./ui/basics.tsx";

/** Tokens of one line, coloured when the colours have arrived. */
export function CodeTokens({ text, line }: { text: string; line?: CodeLine | undefined }) {
  if (!line) return text;
  return line.map((token, i) =>
    token.color ? (
      <span key={i} style={{ color: token.color }}>
        {token.content}
      </span>
    ) : (
      token.content
    ),
  );
}

export function CopyButton({ text, label = "Copy", className }: { text: string; label?: string; className?: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <IconButton
      label={copied ? "Copied" : label}
      className={className}
      onClick={async () => {
        try {
          await navigator.clipboard.writeText(text);
          setCopied(true);
          setTimeout(() => setCopied(false), 1400);
        } catch {
          // Clipboard access was refused. The text can still be selected.
        }
      }}
    >
      {copied ? <Check className="size-3.5! text-good" /> : <Copy className="size-3.5!" />}
    </IconButton>
  );
}

export function CodeBlock({
  code,
  language,
  className,
}: {
  code: string;
  language?: string | undefined;
  className?: string;
}) {
  const known = languageOf(language);
  const [result, setResult] = useState<{ code: string; lines: CodeLine[] } | null>(null);
  useEffect(() => {
    let current = true;
    void highlight(code, known).then((lines) => current && lines && setResult({ code, lines }));
    return () => {
      current = false;
    };
  }, [code, known]);
  const lines = result?.code === code ? result.lines : null;
  return (
    <div
      className={cn("group/code relative my-2 rounded-lg bg-sunken shadow-[inset_0_0_0_1px_var(--hx-line)]", className)}
    >
      <CopyButton
        text={code}
        className="absolute top-1 right-1 opacity-0 group-hover/code:opacity-100 focus-visible:opacity-100 pointer-coarse:opacity-100"
      />
      <pre className="hx-scroll overflow-x-auto p-3 font-mono text-xs leading-[1.6]">
        <code>
          {code.split("\n").map((text, i) => (
            <span key={i} className="block min-h-[1.6em]">
              <CodeTokens text={text} line={lines?.[i]} />
            </span>
          ))}
        </code>
      </pre>
    </div>
  );
}
