/**
 * The Editor's theme and font (`onEditorTheme`), worn by every page that draws
 * Monaco: the Editor page, and a page host drawing an extension's `codeView` or
 * `diffView` (`docs/extensions.md` "Code in a page"). One a page, as Monaco's
 * theme is global.
 */

import { Listeners } from "../../model/listeners";
import type { EditorThemeWire } from "../../ipc/editor";
import { monaco } from "./load";

export const THEME_NAME = "devhub-editor";

let worn: EditorThemeWire | undefined;
const listeners = new Listeners<() => void>();

export function wearEditorTheme(wire: EditorThemeWire, doc: Document): void {
  worn = wire;
  monaco.editor.defineTheme(
    THEME_NAME,
    wire.theme.monaco as monaco.editor.IStandaloneThemeData,
  );
  monaco.editor.setTheme(THEME_NAME);
  const root = doc.documentElement;
  for (const [name, value] of Object.entries(wire.theme.properties)) {
    root.style.setProperty(name, value);
  }
  root.style.setProperty("--devhub-editor-font", wire.font.family);
  listeners.tell();
}

/** None before main's first word. */
export function wornEditorTheme(): EditorThemeWire | undefined {
  return worn;
}

export function subscribeEditorTheme(listener: () => void): () => void {
  return listeners.add(listener);
}
