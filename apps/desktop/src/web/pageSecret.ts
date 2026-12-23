/**
 * The half of the sign-in the page keeps itself (`docs/web-ui.md`,
 * "Authentication and exposure"). A browser sends the other half, the cookie,
 * to every server on the machine, whichever its port; what a page keeps in
 * `localStorage` is its own origin's, port included, and is sent only where
 * the page sends it: in a header (`PAGE_SECRET`), never an address.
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
