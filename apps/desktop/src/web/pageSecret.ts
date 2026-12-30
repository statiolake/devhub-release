/**
 * The half of the sign-in the page keeps itself (`docs/web-ui.md`,
 * "Authentication and exposure"): in `localStorage`, its own origin's, and sent
 * in a header alone (`PAGE_SECRET`), never an address.
 */

const KEPT_AS = "devhub.sign-in";

/** None as well where the browser keeps nothing for pages: signing in says that (`keepSecret`). */
export function keptSecret(): string | undefined {
  try {
    return window.localStorage.getItem(KEPT_AS) ?? undefined;
  } catch {
    return undefined;
  }
}

/** Throws where the browser keeps nothing for pages. */
export function keepSecret(secret: string): void {
  window.localStorage.setItem(KEPT_AS, secret);
}

export function forgetSecret(): void {
  window.localStorage.removeItem(KEPT_AS);
}
