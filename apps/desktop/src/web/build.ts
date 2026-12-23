/**
 * The build this page is of (`main/web/pageBuild.ts`), said with everything
 * it asks of DevHub: a DevHub of another build answers that and nothing else
 * (`ANOTHER_BUILD`, `docs/web-ui.md`, "When DevHub is another build").
 */

import { PAGE_BUILD, PAGE_SECRET } from "../ipc/webWire";
import { keptSecret } from "./pageSecret";

/** The address `path` of DevHub's, with the build of the page that asks and `more`. */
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

/** Asks DevHub, as the page of its build and with its half of the sign-in: the one way it is asked. */
export const askDevHub: Fetch = (path, init, more) => {
  const headers = new Headers(init.headers);
  const secret = keptSecret();
  if (secret !== undefined) headers.set(PAGE_SECRET, secret);
  return fetch(askedAt(path, more), { ...init, headers });
};

/**
 * Whether the page was loaded by asking for it again: what DevHub serves
 * now, then, and not a copy the browser kept and brought back. One that does
 * not say how it was loaded is not loaded again for it: no page may do so
 * without end.
 */
export function loadedAgain(): boolean {
  const [loaded] = performance.getEntriesByType(
    "navigation",
  ) as PerformanceNavigationTiming[];
  return loaded === undefined || loaded.type === "reload";
}
