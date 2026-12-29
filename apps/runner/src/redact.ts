const MASK = "[redacted]";

/** Credential shapes worth hiding even when HELIX does not know the value. The second element keeps the harmless part. */
const PATTERNS: readonly (readonly [RegExp, string])[] = [
  [/-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z ]*PRIVATE KEY-----|$)/g, MASK],
  [/\bhlx_[a-z]{2,8}_[A-Za-z0-9_-]{8,}/g, MASK],
  [/\b(?:gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|glpat-[A-Za-z0-9_-]{16,})/g, MASK],
  [/\b(?:sk|rk)[-_](?=[A-Za-z_-]*\d)[A-Za-z0-9_-]{20,}/g, MASK],
  [/\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/g, MASK],
  [/\bxox[abeoprs]-[A-Za-z0-9-]{10,}/g, MASK],
  [/\bAIza[0-9A-Za-z_-]{35}/g, MASK],
  [/\bnpm_[A-Za-z0-9]{36}\b/g, MASK],
  [/\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}/g, MASK],
  [/\b(authorization["']?\s*[:=]\s*["']?(?:basic|bearer|token)\s+)[^\s"']+/gi, `$1${MASK}`],
  [/\b(bearer\s+)[A-Za-z0-9._~+/-]{16,}=*/gi, `$1${MASK}`],
  [/([a-z][a-z0-9+.-]*:\/\/[^\s/:@]*:)[^\s/@]+@/gi, `$1${MASK}@`],
  [
    /\b((?:[A-Z][A-Z0-9_]*_)?(?:SECRET|TOKEN|PASSWORD|PASSWD|API_KEY|PRIVATE_KEY|ACCESS_KEY)(?:_[A-Z0-9_]+)?\s*=\s*["']?)[^\s"'$(){}]{8,}/g,
    `$1${MASK}`,
  ],
];

/**
 * Hides secrets in anything that leaves this process. `exact` hides only values HELIX knows, for diffs: a
 * reviewer has to see that a change adds a credential, and the API flags it by shape.
 */
export class Redactor {
  private readonly known: string[];

  constructor(private readonly secrets: readonly (string | null | undefined)[]) {
    const values = secrets.filter((value): value is string => typeof value === "string" && value.length >= 6);
    const encoded = values.flatMap((value) => [
      Buffer.from(value).toString("base64"),
      Buffer.from(`x-access-token:${value}`).toString("base64"),
      encodeURIComponent(value),
    ]);
    // Longest first, so a secret that contains another is hidden whole.
    this.known = [...new Set([...values, ...encoded])].sort((a, b) => b.length - a.length);
  }

  with(secrets: readonly (string | null | undefined)[]): Redactor {
    return new Redactor([...this.secrets, ...secrets]);
  }

  exact(text: string): string {
    return this.known.reduce((out, secret) => out.replaceAll(secret, MASK), text);
  }

  text(text: string): string {
    return PATTERNS.reduce((out, [pattern, replacement]) => out.replace(pattern, replacement), this.exact(text));
  }
}
