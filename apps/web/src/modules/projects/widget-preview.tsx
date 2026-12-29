import type { WidgetConfig } from "@helix/contracts";
import { Camera, MessageSquare, Paperclip } from "lucide-react";
import { useState } from "react";
import { Parts, Segmented } from "@/components/obsidian/analytics/parts.tsx";
import { cn } from "@/lib/utils.ts";
import { textOn } from "./facts.ts";

/* The colours and words of packages/widget (src/ui/styles.ts and src/strings.ts), because this shows the widget, not HELIX. */
const LOOK = {
  light: { bg: "#fff", soft: "#eff0f2", fg: "#1b1e22", muted: "#59606a", line: "#c9cdd3", page: "#f6f7f8" },
  dark: { bg: "#212429", soft: "#30343b", fg: "#eceef1", muted: "#a9b0ba", line: "#4a5059", page: "#14161a" },
};
const KIND = {
  bug: { label: "Problem", question: "What went wrong?", example: "I pressed Save and nothing happened…" },
  feature: { label: "Idea", question: "What would you like to see?", example: "It would help if I could…" },
  general: { label: "Other", question: "What would you like to tell us?", example: "Something I noticed…" },
};
/** What visitors will see with the current choices: the button closed, or the form it opens. */
export function WidgetPreview({ widget }: { widget: WidgetConfig }) {
  const [view, setView] = useState<"button" | "form">("form");
  const [system, setSystem] = useState<"light" | "dark">("light");
  const theme = widget.theme === "auto" ? system : widget.theme;
  const look = LOOK[theme];
  const accent = { background: widget.accent, color: textOn(widget.accent) };
  const first = KIND[widget.kinds[0] ?? "general"];
  const left = widget.position === "bottom-left";
  const field = { border: `1px solid ${look.line}`, background: look.bg };
  return (
    <figure className="flex flex-col gap-2">
      <figcaption className="flex flex-wrap items-center justify-between gap-2">
        <span className="text-xs font-medium">Preview</span>
        <Parts className="flex gap-2">
          {widget.theme === "auto" && (
            <Segmented
              label="The visitor's system"
              value={system}
              options={[
                { id: "light", label: "Light" },
                { id: "dark", label: "Dark" },
              ]}
              onChange={setSystem}
            />
          )}
          <Segmented
            label="What to show"
            value={view}
            options={[
              { id: "form", label: "Form" },
              { id: "button", label: "Button" },
            ]}
            onChange={setView}
          />
        </Parts>
      </figcaption>
      <div
        aria-hidden="true"
        inert
        className={cn(
          "flex min-h-56 flex-col justify-end gap-3 rounded-[10px] p-4 text-[13px] leading-[1.45] shadow-control select-none",
          left ? "items-start" : "items-end",
        )}
        style={{ background: look.page, color: look.fg, fontFamily: "system-ui, sans-serif" }}
      >
        {view === "form" && (
          <div
            className="flex w-full max-w-[340px] flex-col overflow-hidden rounded-[14px] shadow-[0_0_0_1px_rgb(127_127_127/0.25),0_8px_24px_rgb(0_0_0/0.18)]"
            style={{ background: look.bg }}
          >
            <span className="px-4 pt-3.5 pb-2 text-[15px] font-bold">Send feedback</span>
            <span className="flex flex-col gap-3 px-4 pb-3.5">
              {widget.kinds.length > 1 && (
                <span className="flex rounded-[10px] p-[3px]" style={{ background: look.soft }}>
                  {widget.kinds.map((kind, i) => (
                    <span
                      key={kind}
                      className="grid h-8 min-w-0 flex-1 place-items-center rounded-lg"
                      style={i === 0 ? { background: look.bg, fontWeight: 600 } : { color: look.muted }}
                    >
                      {KIND[kind].label}
                    </span>
                  ))}
                </span>
              )}
              <span className="flex flex-col gap-1.5">
                <span className="font-semibold">{first.question}</span>
                <span className="flex flex-col rounded-[10px]" style={field}>
                  <span className="min-h-14 px-3 py-2.5" style={{ color: look.muted }}>
                    {first.example}
                  </span>
                  {(widget.screenshots || widget.attachments) && (
                    <span className="flex flex-wrap gap-x-4 gap-y-1 px-3 py-2.5 text-xs" style={{ color: look.muted }}>
                      {widget.screenshots && (
                        <span className="flex items-center gap-1.5">
                          <Camera className="size-4" /> Take a screenshot
                        </span>
                      )}
                      {widget.attachments && (
                        <span className="flex items-center gap-1.5">
                          <Paperclip className="size-4" /> Attach files
                        </span>
                      )}
                    </span>
                  )}
                </span>
              </span>
              {widget.customFields.map((item) =>
                item.type === "checkbox" ? (
                  <span key={item.key} className="flex items-center gap-2.5">
                    <span className="size-4 rounded-[4px]" style={field} />
                    <Question label={item.label} required={item.required} muted={look.muted} />
                  </span>
                ) : (
                  <span key={item.key} className="flex flex-col gap-1.5">
                    <Question label={item.label} required={item.required} muted={look.muted} />
                    <span className="h-9 rounded-[10px] px-3 py-2" style={{ ...field, color: look.muted }}>
                      {item.type === "select" ? "Choose…" : ""}
                    </span>
                  </span>
                ),
              )}
              {widget.askEmail !== "off" && (
                <span className="flex flex-col gap-1.5">
                  <Question label="Email" required={widget.askEmail === "required"} muted={look.muted} />
                  <span className="h-9 rounded-[10px]" style={field} />
                </span>
              )}
              {widget.recording !== "off" && (
                <span className="flex items-start gap-2.5">
                  <span
                    className="mt-0.5 size-4 shrink-0 rounded-[4px]"
                    style={widget.recording === "always" ? { background: widget.accent } : field}
                  />
                  <span className="flex flex-col">
                    {widget.recording === "always"
                      ? "Include a recording of the last minute"
                      : "Record this page from now on"}
                    <span className="text-xs" style={{ color: look.muted }}>
                      Keeps the last minute of what you see and click. What you type is not recorded.
                    </span>
                  </span>
                </span>
              )}
              {widget.privacy.notice && (
                <span className="text-xs [overflow-wrap:anywhere]" style={{ color: look.muted }}>
                  {widget.privacy.notice}
                </span>
              )}
              <span className="font-semibold">+ What will be sent</span>
            </span>
            <span className="flex flex-col px-4 py-3" style={{ borderTop: `1px solid ${look.line}` }}>
              <span className="grid h-10 place-items-center rounded-[10px] font-semibold" style={accent}>
                Send
              </span>
            </span>
          </div>
        )}
        <span
          className="flex h-11 max-w-full items-center gap-1.5 rounded-[22px] px-3.5 font-semibold shadow-[0_0_0_1px_rgb(127_127_127/0.25),0_8px_24px_rgb(0_0_0/0.18)]"
          style={accent}
        >
          <MessageSquare className="size-5 shrink-0" />
          {widget.launcherLabel && <span className="truncate">{widget.launcherLabel}</span>}
        </span>
      </div>
    </figure>
  );
}
const Question = ({ label, required, muted }: { label: string; required: boolean; muted: string }) => (
  <span className="font-semibold">
    {label}
    {!required && (
      <span className="font-normal" style={{ color: muted }}>
        {" "}
        optional
      </span>
    )}
  </span>
);
