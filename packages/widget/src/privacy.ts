import type { WidgetConfig } from "@helix/contracts";

export interface Privacy {
  /** Hide all text, not just what the selectors match. */
  maskAll: boolean;
  maskSelector: string;
  blockSelector: string;
  keepQueryParams: readonly string[];
  /** False when a selector cannot be understood: we cannot know what it was meant to hide. */
  canRecord: boolean;
}

function isValidSelector(selector: string): boolean {
  try {
    document.createDocumentFragment().querySelector(selector);
    return true;
  } catch {
    return false;
  }
}

/** A mistyped selector must not expose what it was meant to hide, so it switches to the strictest behaviour. */
export function resolvePrivacy(config: WidgetConfig["privacy"]): Privacy {
  const configured = [...config.maskSelectors, ...config.blockSelectors].filter((selector) => selector.trim());
  const broken = configured.filter((selector) => !isValidSelector(selector));
  if (broken.length > 0) {
    console.warn(
      `[Helix] Not valid CSS in the privacy settings: ${broken.join(" | ")}. All text is masked and recording is off.`,
    );
  }
  const usable = (selectors: string[]) => selectors.filter((selector) => selector.trim() && !broken.includes(selector));
  return {
    maskAll: config.maskAllText || broken.length > 0,
    maskSelector: ["[data-helix-mask]", ...usable(config.maskSelectors)].join(","),
    blockSelector: ["[data-helix-block]", ...usable(config.blockSelectors)].join(","),
    keepQueryParams: config.keepQueryParams,
    canRecord: broken.length === 0,
  };
}

/** Do Not Track and Global Privacy Control both mean: do not record me. */
export function optedOutOfTracking(): boolean {
  const nav = navigator as Navigator & { globalPrivacyControl?: boolean };
  const legacy = (window as Window & { doNotTrack?: string }).doNotTrack;
  return nav.globalPrivacyControl === true || nav.doNotTrack === "1" || legacy === "1";
}
