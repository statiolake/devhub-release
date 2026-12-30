/**
 * Asking DevHub, as the page of its build (`docs/web-ui.md`, "When DevHub is
 * another build").
 */

import { PAGE_BUILD, PAGE_SECRET } from "../ipc/webWire";
import { keptSecret } from "./pageSecret";

function askedAt(
  path: string,
  more: Readonly<Record<string, string>> = {},
): string {
  const build =
    document
      .querySelector(`meta[name="${PAGE_BUILD}"]`)
      ?.getAttribute("content") ?? "";
  return `${path}?${new URLSearchParams({ [PAGE_BUILD]: build, ...more }).toString()}`;
}

/** `more`: what else the address says. */
export type Fetch = (
  path: string,
  init: RequestInit,
  more?: Readonly<Record<string, string>>,
) => Promise<Response>;

/**
 * The one way DevHub is asked: with the page's build and its half of the
 * sign-in.
 */
export const askDevHub: Fetch = (path, init, more) => {
  const headers = new Headers(init.headers);
  const secret = keptSecret();
  if (secret !== undefined) headers.set(PAGE_SECRET, secret);
  return fetch(askedAt(path, more), { ...init, headers });
};

/**
 * Whether the page was loaded by asking for it again. One that does not say how
 * it was loaded counts as that: no page may load itself again without end.
 */
export function loadedAgain(): boolean {
  const [loaded] = performance.getEntriesByType(
    "navigation",
  ) as PerformanceNavigationTiming[];
  return loaded === undefined || loaded.type === "reload";
}
