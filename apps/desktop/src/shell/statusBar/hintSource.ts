import type { BrowserTabRef } from "../../ipc/browser";

export type HintSource =
  /** The document's own links, under the pointer or the keys. */
  | { readonly kind: "pointer" }
  | { readonly kind: "keys" }
  | { readonly kind: "terminal"; readonly surfaceKey: string }
  | { readonly kind: "tab"; readonly tab: BrowserTabRef };

export const POINTER: HintSource = { kind: "pointer" };
export const KEYS: HintSource = { kind: "keys" };

export function terminalHintSource(surfaceKey: string): HintSource {
  return { kind: "terminal", surfaceKey };
}

export function tabHintSource(tab: BrowserTabRef): HintSource {
  return { kind: "tab", tab };
}

export function hintKey(source: HintSource): string {
  switch (source.kind) {
    case "pointer":
    case "keys":
      return source.kind;
    case "terminal":
      return `terminal ${source.surfaceKey}`;
    case "tab":
      return `tab ${source.tab.workspaceId} ${source.tab.pageId}`;
  }
}
