import { type KeyboardEvent, useLayoutEffect, useRef, useState } from "react";
import { wasSaved } from "@/lib/saved.ts";
import { cn } from "@/lib/utils.ts";

/**
 * Text you edit where it stands. Enter or leaving the field saves, Escape puts the old text back. When `onSave` gives a
 * promise and the server refuses, the text that was typed comes back, marked as not saved.
 */
export function InlineText({
  value,
  onSave,
  label,
  className,
  placeholder,
  multiline = false,
  disabled,
}: {
  value: string;
  onSave: (value: string) => unknown;
  label: string;
  className?: string;
  placeholder?: string;
  multiline?: boolean;
  disabled?: boolean;
}) {
  const [draft, setDraft] = useState<string | null>(null);
  const [isRefused, setRefused] = useState(false);
  /** The text when typing began. Whoever ends up with the same words changed nothing, whatever others did meanwhile. */
  const start = useRef(value);
  /** Leaving the field saves, and Escape leaves it too. */
  const isGivingUp = useRef(false);
  const field = useRef<HTMLTextAreaElement>(null);
  const shown = draft ?? value;

  // biome-ignore lint/correctness/useExhaustiveDependencies: fits the height to the text
  useLayoutEffect(() => {
    const element = field.current;
    if (!element || CSS.supports("field-sizing", "content")) return;
    element.style.height = "auto";
    element.style.height = `${element.scrollHeight}px`;
  }, [shown]);

  const save = async () => {
    const next = draft?.trim();
    const isChanged = !isGivingUp.current && next && next !== start.current;
    isGivingUp.current = false;
    setDraft(null);
    setRefused(false);
    if (!isChanged || (await wasSaved(onSave(next)))) return;
    // Something new may have been started meanwhile.
    setDraft((current) => current ?? next);
    setRefused(true);
    if (!document.activeElement || document.activeElement === document.body) field.current?.focus();
  };
  return (
    <textarea
      ref={field}
      rows={1}
      dir="auto"
      aria-label={label}
      placeholder={placeholder}
      disabled={disabled}
      spellCheck={draft !== null}
      aria-invalid={isRefused || undefined}
      data-tip={isRefused ? "Not saved" : undefined}
      value={shown}
      onChange={(event) => {
        if (draft === null) start.current = value;
        setDraft(multiline ? event.target.value : event.target.value.replace(/\n/g, " "));
      }}
      onBlur={() => void save()}
      onKeyDown={(event: KeyboardEvent<HTMLTextAreaElement>) => {
        if (event.key === "Escape") {
          event.preventDefault();
          isGivingUp.current = true;
          event.currentTarget.blur();
        } else if (
          event.key === "Enter" &&
          !event.nativeEvent.isComposing &&
          (!multiline || event.metaKey || event.ctrlKey)
        ) {
          event.preventDefault();
          event.currentTarget.blur();
        }
      }}
      className={cn(
        "-mx-1.5 block w-[calc(100%+12px)] resize-none overflow-hidden rounded-md bg-transparent px-1.5 outline-none transition-colors field-sizing-content hover:bg-hover focus:bg-hover disabled:hover:bg-transparent aria-invalid:shadow-[inset_0_0_0_1px_var(--hx-bad)]",
        className,
      )}
    />
  );
}
