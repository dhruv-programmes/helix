// Entry of dist/widget.js, the file behind <script src=".../widget/widget.js" data-key="..." async>.
import { createHelix } from "./helix.ts";
import type { Helix, HelixCall, HelixGlobal, HelixOptions } from "./types.ts";

/** Changes with the content of the lazily loaded files, so a browser never mixes two releases. */
declare const __CHUNK_VERSION__: string;

const page = window as Window & { Helix?: HelixGlobal | HelixCall[] };

/** Reads the settings from the script tag's data attributes. */
export function readOptions(script: HTMLScriptElement): HelixOptions | null {
  const { key, host, environment, release, userId, userEmail, userName, trigger, errorSampleRate } = script.dataset;
  if (!key) return null;
  return {
    key,
    host: host || new URL(script.src, location.href).origin,
    environment,
    release,
    user: userId || userEmail || userName ? { id: userId, email: userEmail, name: userName } : null,
    trigger: trigger === "hidden" ? "hidden" : "launcher",
    errorSampleRate: errorSampleRate ? Number(errorSampleRate) : undefined,
    nonce: script.nonce || undefined,
  };
}

function start(script: HTMLScriptElement): HelixGlobal {
  const chunk = (name: string) => import(new URL(`${name}.js?v=${__CHUNK_VERSION__}`, script.src).href);
  const helix = createHelix({ capture: () => chunk("capture"), recorder: () => chunk("recorder") });
  const { init } = helix;
  helix.init = (options: HelixOptions) => init({ ...options, host: options.host ?? new URL(script.src).origin });
  return Object.assign(helix, {
    push(...calls: HelixCall[]) {
      for (const [method, ...args] of calls) (helix[method as keyof Helix] as (...args: unknown[]) => void)?.(...args);
    },
  });
}

// Empty when a tag manager runs the code instead of inserting the tag, so look for the tag itself.
const script =
  (document.currentScript as HTMLScriptElement | null) ??
  document.querySelector<HTMLScriptElement>('script[data-key][src*="widget.js"]');
const existing = page.Helix;

// A second copy of the tag must not start a second widget.
if (script?.src && (!existing || Array.isArray(existing))) {
  const helix = start(script);
  page.Helix = helix;
  const options = readOptions(script);
  if (options) helix.init(options);
  if (existing) helix.push(...existing);
}
