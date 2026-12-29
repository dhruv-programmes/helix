/**
 * A random name for something that exists in this browser only, such as a request or a line of a form.
 * `crypto.randomUUID` is missing on pages opened over plain HTTP, which is how HELIX runs in many home networks.
 */
export function randomId(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(12));
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
}
