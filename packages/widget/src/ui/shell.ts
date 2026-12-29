import { WIDGET_ATTRIBUTE } from "../constants.ts";
import { cleanups, listen, type Report } from "../guard.ts";
import type { HelixStrings } from "../strings.ts";
import type { PublicConfig } from "../types.ts";
import { addStyles, createDom, icon } from "./dom.ts";
import { CSS } from "./styles.ts";
import { textOn } from "./theme.ts";

/**
 * Events that must not reach the page. To the page they seem to come from a plain <div>, so its shortcuts would
 * fire while someone types here, its "click outside" handlers would close the very dialog being reported, and
 * its focus traps would steal the cursor.
 */
const PRIVATE_EVENTS =
  "keydown keyup keypress beforeinput input paste copy cut click pointerdown pointerup mousedown mouseup touchstart touchend focusin focusout dragenter dragover drop";

const SPEECH = "M4 4h12a1 1 0 0 1 1 1v8a1 1 0 0 1-1 1H9l-4 3v-3H4a1 1 0 0 1-1-1V5a1 1 0 0 1 1-1Z";
const MAX_REATTACH = 20;

interface ShellOptions {
  config: PublicConfig;
  strings: HelixStrings;
  /** True while the default English texts are in use, so screen readers pronounce them right on any site. */
  english: boolean;
  hidden: boolean;
  nonce: string | undefined;
  onLaunch: (byKeyboard: boolean) => void;
  report: Report;
}

/** The host element, its shadow root and the launcher button. */
export function createShell({ config, strings, english, hidden, nonce, onLaunch, report }: ShellOptions) {
  const h = createDom(report);
  const stop = cleanups(report);
  const host = h("div", { [WIDGET_ATTRIBUTE]: "" });
  const root = host.attachShadow({ mode: "open" });
  const left = config.position === "bottom-left";
  const frame = h("div", { class: "frame", [WIDGET_ATTRIBUTE]: "", lang: english ? "en" : null });
  const label = h("span", { class: "name" }, config.launcherLabel);
  const launcher = h(
    "button",
    {
      type: "button",
      class: `primary launcher${left ? " left" : ""}`,
      "aria-haspopup": "dialog",
      "aria-expanded": "false",
      hidden,
      // A click made with the keyboard has no click count. Those open without animation.
      onclick: (event: MouseEvent) => onLaunch(event.detail === 0),
    },
    icon(SPEECH),
    config.launcherLabel && label,
  );
  launcher.setAttribute("aria-label", config.launcherLabel || strings.launcher);

  addStyles(root, CSS, nonce);
  frame.append(launcher);
  root.append(frame);
  const accent = /^#[0-9a-f]{6}$/i.test(config.accent) ? config.accent : "#2563eb";
  frame.style.setProperty("--accent", accent);
  frame.style.setProperty("--on-accent", textOn(accent));
  for (const type of PRIVATE_EVENTS.split(" ")) frame.addEventListener(type, (event) => event.stopPropagation());

  const prefersDark = window.matchMedia("(prefers-color-scheme: dark)");
  /** The page may change its direction or the system its theme at any time. */
  const sync = () => {
    const dark = config.theme === "auto" ? prefersDark.matches : config.theme === "dark";
    frame.dataset.theme = dark ? "dark" : "light";
    frame.dir = getComputedStyle(document.documentElement).direction === "rtl" ? "rtl" : "ltr";
  };
  stop.add(listen(prefersDark, "change", report, sync));

  // Some frameworks replace <body> on navigation and take the widget with it. Put it back, but give up on a
  // page that keeps removing it.
  let reattached = 0;
  const observer = new MutationObserver(() => {
    if (host.isConnected || !document.body || reattached >= MAX_REATTACH) return;
    reattached++;
    attach();
  });
  const attach = () => {
    document.body.append(host);
    sync();
    observer.disconnect();
    observer.observe(document.documentElement, { childList: true });
    observer.observe(document.body, { childList: true });
  };
  if (document.body) attach();
  else stop.add(listen(document, "DOMContentLoaded", report, attach, { once: true }));
  stop.add(() => host.remove());
  stop.add(() => observer.disconnect());

  // On iOS the on-screen keyboard covers fixed elements. The sheet moves up by the covered height.
  const viewport = window.visualViewport;
  if (viewport) {
    const lift = () => {
      const covered = Math.max(0, window.innerHeight - viewport.height - viewport.offsetTop);
      frame.style.setProperty("--keyboard", `${Math.round(covered)}px`);
    };
    stop.add(listen(viewport, "resize", report, lift));
    stop.add(listen(viewport, "scroll", report, lift));
  }

  return {
    root,
    frame,
    launcher,
    left,
    sync,
    /** Hidden from a screenshot, including its shadow and focus ring. */
    setCapturing: (capturing: boolean) => host.toggleAttribute("data-capturing", capturing),
    /** While recording, the launcher shows it and stays reachable even where it is normally hidden. */
    setRecording(recording: boolean) {
      launcher.toggleAttribute("data-recording", recording);
      launcher.hidden = hidden && !recording;
      label.textContent = recording ? strings.launcherRecording : config.launcherLabel;
      launcher.setAttribute("aria-label", label.textContent || strings.launcher);
      if (label.textContent) launcher.append(label);
      else label.remove();
    },
    destroy: stop.run,
  };
}
export type Shell = ReturnType<typeof createShell>;
