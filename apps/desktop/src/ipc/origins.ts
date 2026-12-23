/** The scheme of DevHub's own documents. */
export const PAGE_SCHEME = "devhub-app";

/**
 * The origins of DevHub's own documents, for main and the pages alike
 * (`main/shell/shellPageProtocol.ts` serves them).
 *
 * - `SHELL_ORIGIN`: the window's document, the Settings, Task Manager and
 *   Token Manager windows.
 * - `DIAGRAMS_ORIGIN`: the conversations' diagrams frame
 *   (`shell/conversation/mermaid.ts`), another site so that it runs in a
 *   process of its own; the one frame of DevHub's own the window's document
 *   loads (`main/shell/externalLinks.ts`).
 */
export const SHELL_ORIGIN = `${PAGE_SCHEME}://shell`;
export const DIAGRAMS_ORIGIN = `${PAGE_SCHEME}://diagrams`;
/** The diagrams frame's page: the one address a frame of the window's document loads at that origin. */
export const DIAGRAMS_PAGE = `${DIAGRAMS_ORIGIN}/mermaid-frame.html`;
