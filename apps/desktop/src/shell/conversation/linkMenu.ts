/**
 * The right-click menu of a link the conversation's renderer draws, in a GUI
 * Agent's conversation and on the Orchestrator's board alike
 * (docs/agent-gui.md, "A link's right-click menu"), and what puts up every
 * other menu of a page's own items: a drawing's, a row's (`openLinkMenu`).
 *
 * A native menu, put up by main (`showContextMenu`): only ids and labels cross;
 * the id that comes back says which of the items here to run.
 */

import type { FilePlace } from "../../model/editorFileAt";
import { COPY_PATH } from "../../model/fileTreeCommands";
import { platformChord } from "../../model/keyPress";
import { wordsSelected } from "../selection";
import type { Point } from "../../model/geometry";
import { commandTitle } from "../../model/commands";
import type { KeyboardEvent, MouseEvent } from "react";
import type { ContextMenu, ContextMenuItem } from "../../ipc/contextMenu";
import { formatDevhubLink } from "../../model/devhubLink";
import {
  BROWSER_OPENER_LABELS,
  BROWSER_OPENERS,
  browserOpeners,
  OPEN_IN_EDITOR_LABEL,
  type BrowserOpener,
} from "../../model/fileOpeners";
import type { ConversationActions } from "./ConversationContext";
import type { DevhubLinkActs } from "./DevhubLink";
import { columnSaid } from "./textLinks";

export const COPY_IMAGE = "画像をコピー";

const COPY_LINK = commandTitle("copy_link");

export interface LinkMenuItem
  extends Pick<
    ContextMenuItem,
    "id" | "label" | "separatorBefore" | "enabled"
  > {
  readonly run: () => unknown;
  /** What ⌘C on the focused link does (one item per menu). */
  readonly copyKey?: true;
}

export type ShowMenu = (request: ContextMenu) => Promise<string | undefined>;

export interface MenuActs {
  readonly showContextMenu: ShowMenu;
  readonly reportFailure: (error: unknown) => void;
}

export function openLinkMenu(
  items: readonly LinkMenuItem[],
  at: Point,
  { showContextMenu, reportFailure }: MenuActs,
): void {
  void showContextMenu({
    items: items.map(({ id, label, separatorBefore, enabled }) => ({
      id,
      label,
      ...(separatorBefore === true ? { separatorBefore } : {}),
      ...(enabled === false ? { enabled } : {}),
    })),
    at: { x: at.x, y: at.y },
  })
    .then((chosen) => items.find((item) => item.id === chosen)?.run())
    .catch(reportFailure);
}

function isMenuKey(event: Pick<KeyboardEvent, "key" | "shiftKey">): boolean {
  return event.key === "ContextMenu" || (event.shiftKey && event.key === "F10");
}

export interface MenuHandlers {
  readonly onContextMenu: (event: MouseEvent<HTMLElement>) => void;
  readonly onKeyDown: (event: KeyboardEvent<HTMLElement>) => void;
}

/**
 * A part's own menu, by a right-click and by the keyboard's: `open` puts it
 * up at the pointer, or under the part.
 */
export function menuHandlers(open: (at: Point) => void): MenuHandlers {
  return {
    onContextMenu: (event) => {
      if (wordsSelected(event.currentTarget)) return;
      event.preventDefault();
      event.stopPropagation();
      const keyboard = event.clientX === 0 && event.clientY === 0;
      open(
        keyboard
          ? under(event.currentTarget)
          : { x: event.clientX, y: event.clientY },
      );
    },
    onKeyDown: (event) => {
      if (!isMenuKey(event)) return;
      event.preventDefault();
      event.stopPropagation();
      open(under(event.currentTarget));
    },
  };
}

/**
 * A link's handlers: its menu's, and ⌘C, which runs the item marked `copyKey`.
 * `items` is asked for when the menu opens, so a link that is never
 * right-clicked builds nothing.
 */
export function linkMenuHandlers(
  items: () => readonly LinkMenuItem[],
  acts: MenuActs,
): MenuHandlers {
  const menu = menuHandlers((at) => {
    openLinkMenu(items(), at, acts);
  });
  return {
    onContextMenu: menu.onContextMenu,
    onKeyDown: (event) => {
      menu.onKeyDown(event);
      if (!platformChord(event.nativeEvent, "c") || wordsSelected()) return;
      const copy = items().find((item) => item.copyKey === true);
      if (copy === undefined) return;
      event.preventDefault();
      event.stopPropagation();
      void Promise.resolve()
        .then(() => copy.run())
        .catch(acts.reportFailure);
    },
  };
}

/** Under the element's start, where a menu opens that a key or a button brings. */
export function under(element: Element): Point {
  const box = element.getBoundingClientRect();
  return { x: box.left, y: box.bottom };
}

// --- what each kind of link offers --------------------------------------------

function browserItems(
  openers: readonly BrowserOpener[],
  run: (where: BrowserOpener) => Promise<unknown>,
): readonly LinkMenuItem[] {
  return openers.map((where) => ({
    id: `open-in-${where}-browser`,
    label: BROWSER_OPENER_LABELS[where],
    run: () => run(where),
  }));
}

export function urlMenu(
  url: string,
  ports: {
    readonly openLink: ConversationActions["openLink"];
    readonly copyText: ConversationActions["copyText"];
  },
): readonly LinkMenuItem[] {
  return [
    ...browserItems(BROWSER_OPENERS, (where) => ports.openLink(url, where)),
    {
      id: "copy-link",
      label: COPY_LINK,
      run: () => ports.copyText(url),
      copyKey: true,
    },
  ];
}

export function fileDevhubLink(
  path: string,
  range: FilePlace | undefined,
): string {
  return formatDevhubLink({
    kind: "file",
    path,
    ...(range === undefined
      ? {}
      : { line: range.line, column: columnSaid(range) }),
  });
}

/**
 * `file` is its absolute path. Given only where the file is on this Mac — the
 * one place either browser can load it.
 */
export type OpenFileIn = (file: string, where: BrowserOpener) => Promise<void>;

/**
 * What a link to a file opens it with: the one place that says so for every
 * file link DevHub draws (docs/browser.md, "A local HTML file"). `named` is the
 * path as the link names it (what says it is HTML); `find` the file it is.
 */
export function fileOpenItems(
  named: string,
  find: () => Promise<string>,
  ports: {
    readonly open: () => Promise<unknown>;
    readonly openIn?: OpenFileIn;
  },
): readonly LinkMenuItem[] {
  const { openIn } = ports;
  const browsers = openIn === undefined ? [] : browserOpeners(named, true);
  if (openIn === undefined || browsers.length === 0)
    return [{ id: "open", label: "開く", run: ports.open }];
  return [
    { id: "open", label: OPEN_IN_EDITOR_LABEL, run: ports.open },
    ...browserItems(browsers, async (where) => openIn(await find(), where)),
  ];
}

/**
 * `path` is the file's absolute path, or how to find it (a Markdown link's
 * target, asked of main when chosen; what it is refused with is what is said)
 * with `named` the target as written. A copy begins when it is chosen and is
 * given the file once it is found.
 */
export function fileMenu(
  path: string | (() => Promise<string>),
  range: FilePlace | undefined,
  ports: {
    readonly open: () => Promise<void>;
    readonly copyText: ConversationActions["copyText"];
    readonly openIn?: OpenFileIn;
    readonly named?: string;
  },
): readonly LinkMenuItem[] {
  const find = () =>
    typeof path === "string" ? Promise.resolve(path) : path();
  const copy = (text: (file: string) => string) =>
    ports.copyText(typeof path === "string" ? text(path) : path().then(text));
  return [
    ...fileOpenItems(
      ports.named ?? (typeof path === "string" ? path : ""),
      find,
      ports,
    ),
    {
      id: "copy-path",
      label: COPY_PATH,
      run: () => copy((file) => file),
      copyKey: true,
    },
    {
      id: "copy-link",
      label: COPY_LINK,
      run: () => copy((file) => fileDevhubLink(file, range)),
    },
  ];
}

/** `file`: the path of a `devhub:file` link. */
export function devhubMenu(
  link: string,
  ports: {
    readonly open: () => Promise<void>;
    readonly copyLink: DevhubLinkActs["copyLink"];
    readonly file?: string;
    readonly openIn?: OpenFileIn;
  },
): readonly LinkMenuItem[] {
  const { file } = ports;
  return [
    ...(file === undefined
      ? [{ id: "open", label: "開く", run: ports.open }]
      : fileOpenItems(file, () => Promise.resolve(file), ports)),
    ...copyLinkItems(link, ports.copyLink),
  ];
}

/** Copy Link and Copy Markdown Link, of a `devhub:` link or the row of the place one names. */
export function copyLinkItems(
  link: string,
  copyLink: (link: string, markdown: boolean) => unknown,
): readonly LinkMenuItem[] {
  return [
    {
      id: "copy_link",
      label: COPY_LINK,
      run: () => copyLink(link, false),
      copyKey: true,
    },
    {
      id: "copy_markdown_link",
      label: commandTitle("copy_markdown_link"),
      run: () => copyLink(link, true),
    },
  ];
}

export function imageMenu(ports: {
  readonly open: () => void;
  readonly copyImage: () => Promise<void>;
  readonly saveImage?: () => Promise<unknown>;
}): readonly LinkMenuItem[] {
  return [
    { id: "open", label: "開く", run: ports.open },
    {
      id: "copy-image",
      label: COPY_IMAGE,
      run: ports.copyImage,
      copyKey: true,
    },
    ...(ports.saveImage === undefined
      ? []
      : [{ id: "save-image", label: "画像を保存…", run: ports.saveImage }]),
  ];
}
