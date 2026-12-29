/**
 * The bridge this page was loaded with.
 *
 * `window.devhub` is `unknown` here on purpose. Its shape is decided by which
 * preload main loaded, and main loads a different one per page
 * (`preload/<page>.ts`, and `ipc/contract.ts` for what each of them is), so
 * there is no one type it could be declared as without declaring that every
 * page can reach every member, which none can.
 * A page names its own bridge once, in its own `client.ts`, and everything on
 * that page reads it from there.
 *
 * The contract is the preload: nothing stands between it and a component, and
 * a test stubs `window.devhub` the way the preload fills it.
 */

declare global {
  interface Window {
    /**
     * Not `readonly`, and not typed: the terminal and agent surfaces augment
     * this same global, a test assigns it, and every page gets a different
     * shape of it. `pageBridge` is where it becomes something with members.
     */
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
 * The bridge, as this page's own interface.
 *
 * Its absence means the page was loaded without its preload, which is not a
 * state any page can work around: every one of them exists to draw something
 * main knows and it has just been told it cannot ask.
 */
export function pageBridge<Api>(page: string): Api {
  return preloaded(window.devhub, `the ${page} page`, "devhub") as Api;
}
