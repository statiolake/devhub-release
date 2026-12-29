/**
 * What a link to a file can be opened with besides the Editor
 * (`docs/browser.md`, "A local HTML file"): an HTML file — the report an
 * Agent wrote — in DevHub's built-in browser, or in the system browser.
 * The Editor stays the default (a click), and every file has it.
 *
 * One place for which files those are, what each is called, and which
 * command each is: the link menus (`shell/conversation/linkMenu.ts`), the
 * command line (`model/commands.ts`) and main's check before it opens one
 * all read it.
 *
 * Pure.
 */

import { isOneOf } from "./oneOf.js";
import { withoutQuery } from "./urlText.js";
import type { CommandId } from "./commands.js";
import { TEXT_FILES, hasExtension } from "./figures.js";

/** Where a file opens other than the Editor. */
export type BrowserOpener = (typeof BROWSER_OPENERS)[number];

export const BROWSER_OPENERS = ["builtin", "system"] as const;

/** The Editor's item, beside the browsers': the default a click does. */
export const OPEN_IN_EDITOR_LABEL = "エディタで開く";

/** Each opener's words: the menu item and the command line's row. */
export const BROWSER_OPENER_LABELS: Readonly<Record<BrowserOpener, string>> = {
  builtin: "内蔵ブラウザで開く",
  system: "システムブラウザで開く",
};

/** Each opener as a DevHub command (the command line's: the Editor's file). */
export const BROWSER_OPENER_COMMANDS: Readonly<
  Record<BrowserOpener, CommandId>
> = {
  builtin: "open_in_builtin_browser",
  system: "open_in_system_browser",
};

export function isBrowserOpener(value: unknown): value is BrowserOpener {
  return isOneOf(BROWSER_OPENERS, value);
}

/**
 * Whether `path` names an HTML file: `.html` or `.htm`, in any case. The
 * path as a link names it, the line suffix (`:12`, `#L12`) already apart
 * (`textLinks.ts`); a `file://` URL is read as its path.
 */
export function isHtmlFile(path: string): boolean {
  return hasExtension(
    withoutQuery(path.replace(/^file:\/\//iu, "")),
    TEXT_FILES.html,
  );
}

/**
 * The browsers a file link offers: both for an HTML file on this machine,
 * none otherwise. A file on another machine (an SSH Workspace's) is not
 * DevHub's browser's to load nor the system's to open, so neither is
 * offered there rather than offered and refused.
 */
export function browserOpeners(
  path: string,
  onThisMachine: boolean,
): readonly BrowserOpener[] {
  return onThisMachine && isHtmlFile(path) ? BROWSER_OPENERS : [];
}
