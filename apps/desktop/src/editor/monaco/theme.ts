/**
 * The Editor's theme and font worn by a page that draws Monaco: the Editor
 * page, and a page host drawing an extension's `codeView` or `diffView`
 * (`docs/extensions.md` "Code in a page"). Main tells both the
 * same `EditorThemeWire` (`onEditorTheme`); this
 * defines it as Monaco's theme (one per page: Monaco's theme is global), sets
 * the colours DevHub draws over Monaco on the page's root, and keeps the font
 * for the editors made later.
 */

import { Listeners } from "../../model/listeners";
import type { EditorThemeWire } from "../../ipc/editor";
import { monaco } from "./load";

export const THEME_NAME = "devhub-editor";

let worn: EditorThemeWire | undefined;
const listeners = new Listeners<() => void>();

/** Wear `wire` on this page: Monaco's theme, the root's properties, the font. */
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

/** The theme this page wears; none before main's first word. */
export function wornEditorTheme(): EditorThemeWire | undefined {
  return worn;
}

export function subscribeEditorTheme(listener: () => void): () => void {
  return listeners.add(listener);
}
