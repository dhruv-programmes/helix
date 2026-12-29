import type { FeedbackKind } from "@helix/contracts";

export interface Draft {
  kind: FeedbackKind;
  message: string;
  email: string;
  fields: Record<string, string | boolean>;
}

/**
 * Unsent text, kept for this tab only. Storage can be blocked, full or edited by the page, so reading and
 * writing never fail: the draft then simply lives as long as the page.
 */
export function createDraftStore(key: string) {
  const name = `helix:draft:${key}`;
  return {
    read(): Draft | null {
      try {
        const { kind, message, email, fields } = JSON.parse(sessionStorage.getItem(name) ?? "") as Draft;
        return { kind, message: String(message), email: String(email), fields: Object(fields) };
      } catch {
        return null;
      }
    },
    write(draft: Draft) {
      try {
        sessionStorage.setItem(name, JSON.stringify(draft));
      } catch {
        // Blocked or full storage: see above.
      }
    },
    clear() {
      try {
        sessionStorage.removeItem(name);
      } catch {
        // Nothing was stored either.
      }
    },
  };
}
