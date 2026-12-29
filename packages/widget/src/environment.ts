import type { EnvironmentInfo } from "@helix/contracts";
import { stripUrl } from "./redact.ts";

interface UserAgentData {
  brands: { brand: string; version: string }[];
  platform: string;
  mobile: boolean;
}

/** Most specific first: Edge and Opera also say "Chrome", and Chrome also says "Safari". */
const BROWSERS: [RegExp, string][] = [
  [/Edg(?:A|iOS)?\/(\d+)/, "Edge"],
  [/OPR\/(\d+)/, "Opera"],
  [/SamsungBrowser\/(\d+)/, "Samsung Internet"],
  [/(?:Firefox|FxiOS)\/(\d+)/, "Firefox"],
  [/(?:Chrome|CriOS)\/(\d+)/, "Chrome"],
  [/Version\/(\d+(?:\.\d+)?).*Safari/, "Safari"],
];

export function parseBrowser(userAgent: string, data?: UserAgentData): string | null {
  // Brave only tells its name here; its user agent claims to be Chrome.
  const brave = data?.brands.find(({ brand }) => brand === "Brave");
  if (brave) return `Brave ${brave.version}`;
  for (const [pattern, name] of BROWSERS) {
    const version = pattern.exec(userAgent)?.[1];
    if (version) return `${name} ${version}`;
  }
  return null;
}

/** touchPoints tells an iPad apart from a Mac: iPadOS claims to be macOS in its user agent. */
export function parseSystem(
  userAgent: string,
  data?: UserAgentData,
  touchPoints = 0,
): { os: string | null; device: string } {
  const ios = /(iPhone|iPad|iPod).*? OS (\d+)(?:_(\d+))?/.exec(userAgent);
  if (ios) {
    const version = ios[3] ? `${ios[2]}.${ios[3]}` : ios[2];
    return ios[1] === "iPad"
      ? { os: `iPadOS ${version}`, device: "iPad" }
      : { os: `iOS ${version}`, device: ios[1] ?? "iPhone" };
  }
  const android = /Android (\d+(?:\.\d+)?)/.exec(userAgent);
  if (android) return { os: `Android ${android[1]}`, device: /Mobile/.test(userAgent) ? "Phone" : "Tablet" };
  if (/Macintosh/.test(userAgent)) {
    return touchPoints > 1 ? { os: "iPadOS", device: "iPad" } : { os: "macOS", device: "Computer" };
  }
  const os = /Windows|CrOS|Linux/.exec(userAgent)?.[0].replace("CrOS", "ChromeOS");
  return { os: os ?? data?.platform ?? null, device: data?.mobile ? "Phone" : "Computer" };
}

export function readEnvironment(
  options: { environment?: string | undefined; release?: string | undefined },
  keepQueryParams: readonly string[],
): EnvironmentInfo {
  const data = (navigator as Navigator & { userAgentData?: UserAgentData }).userAgentData;
  const { os, device } = parseSystem(navigator.userAgent, data, navigator.maxTouchPoints);
  return {
    environment: options.environment ?? null,
    release: options.release ?? null,
    url: stripUrl(location.href, keepQueryParams),
    browser: parseBrowser(navigator.userAgent, data),
    os,
    device,
    viewport: `${window.innerWidth}x${window.innerHeight}`,
    locale: navigator.language || null,
  };
}
