/**
 * The bridge this page was loaded with.
 *
 * `window.devhub` is `unknown` here on purpose: main loads a different preload
 * per page (`ipc/contract.ts`), so there is no one type it could be declared as
 * without declaring that every page can reach every member, which none can. A
 * page names its own bridge once, in its own `client.ts`, and everything on
 * that page reads it from there.
 *
 * Nothing stands between the preload and a component, and a test stubs
 * `window.devhub` the way the preload fills it.
 */

declare global {
  interface Window {
    /** Not `readonly`: a test assigns it. */
    devhub?: unknown;
  }
}

/** `api`, which the preload of `page` puts at `window.<member>`. */
export function preloaded<Api>(
  api: Api | undefined,
  page: string,
  member: string,
): Api {
  if (!api) {
    throw new Error(
      `${page} was loaded without its preload: window.${member} is missing`,
    );
  }
  return api;
}

/**
 * The bridge, as this page's own interface. Its absence means the page was
 * loaded without its preload, which is not a state any page can work around.
 */
export function pageBridge<Api>(page: string): Api {
  return preloaded(window.devhub, `the ${page} page`, "devhub") as Api;
}
