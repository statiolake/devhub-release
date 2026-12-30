/**
 * What a link to a file can be opened with besides the Editor
 * (`docs/browser.md`, "A local HTML file").
 *
 * One place for which files those are, what each opener is called, and which
 * command each is: the link menus (`shell/conversation/linkMenu.ts`), the
 * command line (`model/commands.ts`) and main's check before it opens one all
 * read it.
 *
 * Pure.
 */

import { isOneOf } from "./oneOf.js";
import { withoutQuery } from "./urlText.js";
import type { CommandId } from "./commands.js";
import { TEXT_FILES, hasExtension } from "./figures.js";

export const ONLY_HTML = `のは ${TEXT_FILES.html.join(" / ")} のファイルだけです`;

export type BrowserOpener = (typeof BROWSER_OPENERS)[number];

export const BROWSER_OPENERS = ["builtin", "system"] as const;

/** Beside the browsers': the default, what a click does. */
export const OPEN_IN_EDITOR_LABEL = "エディタで開く";

export const BROWSER_OPENER_LABELS: Readonly<Record<BrowserOpener, string>> = {
  builtin: "内蔵ブラウザで開く",
  system: "システムブラウザで開く",
};

/** On the command line, each acts on the Editor's file. */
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
 * The path as a link names it, the line suffix (`:12`, `#L12`) already apart
 * (`textLinks.ts`); a `file://` URL is read as its path.
 */
export function isHtmlFile(path: string): boolean {
  return hasExtension(
    withoutQuery(path.replace(/^file:\/\//iu, "")),
    TEXT_FILES.html,
  );
}

/**
 * A file on another machine (an SSH Workspace's) is not DevHub's browser's to
 * load nor the system's to open, so neither is offered there rather than
 * offered and refused.
 */
export function browserOpeners(
  path: string,
  onThisMachine: boolean,
): readonly BrowserOpener[] {
  return onThisMachine && isHtmlFile(path) ? BROWSER_OPENERS : [];
}
