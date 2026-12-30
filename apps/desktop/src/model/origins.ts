/** The scheme of DevHub's own documents. */
export const PAGE_SCHEME = "devhub-app";

/** Registered before `ready` (`main/main.ts`). */
export const PAGE_SCHEME_PRIVILEGES = {
  scheme: PAGE_SCHEME,
  privileges: {
    secure: true,
    standard: true,
    supportFetchAPI: true,
    corsEnabled: true,
    codeCache: true,
  },
} as const;

/**
 * `SHELL_ORIGIN`: the window's document, and the Settings, Task Manager and
 * Token Manager windows.
 *
 * `DIAGRAMS_ORIGIN`: the conversations' diagrams frame, another site so that it
 * runs in a process of its own; the one frame of DevHub's own the window's
 * document loads.
 */
export const SHELL_ORIGIN = `${PAGE_SCHEME}://shell`;
export const isDevhubPage = (url: string): boolean =>
  url.startsWith(`${SHELL_ORIGIN}/`);
export const SHELL_DOCUMENT = `${SHELL_ORIGIN}/index.html`;
export const DIAGRAMS_ORIGIN = `${PAGE_SCHEME}://diagrams`;
/** The one address a frame of the window's document loads at that origin. */
export const DIAGRAMS_PAGE = `${DIAGRAMS_ORIGIN}/mermaid-frame.html`;
