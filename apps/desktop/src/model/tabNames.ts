/**
 * What a Workspace's tabs are called (`docs/design-language.md`, "Tab strip and
 * tab"): in `ToldName`, `lead` is what its neighbours say too and gives way
 * first, and `tell` is what tells it from them.
 */

import { hasLetter } from "./letters.js";
import { sharedEnds } from "./lineDiff.js";
import type { PageId } from "./ids.js";
import { keysIn } from "./record.js";
import type { PageFace } from "./page.js";
import { type LayoutTab, panesOfTab } from "./layoutShape.js";

export type PageFaces = Readonly<Partial<Record<PageId, PageFace>>>;

export function sameFaces(a: PageFaces, b: PageFaces): boolean {
  const ids = keysIn(a);
  return (
    ids.length === Object.keys(b).length &&
    ids.every(
      (id) => a[id]?.label === b[id]?.label && a[id]?.glyph === b[id]?.glyph,
    )
  );
}

/** What a tab is called; "" while nothing in it has a name yet. */
export function tabName(tab: LayoutTab, faces: PageFaces): string {
  if (tab.name !== undefined) return tab.name;
  const panes = panesOfTab(tab);
  const focused = panes.filter((one) => one.id === tab.focusedId);
  return (
    [...focused, ...panes]
      .map(({ pageId }) => faces[pageId]?.label ?? "")
      .find((each) => each !== "") ?? ""
  );
}

export const tabPlace = (index: number) => `タブ ${String(tabNumber(index))}`;

/** The place of a tab there is none of yet, for what is to open or move there. */
export const NEW_TAB_PLACE = "新しいタブ";

export const actedTab = (index: number | undefined): string =>
  index === undefined ? "画面のタブ" : tabPlace(index);

/** A tab as a command line names it, by its index: 1 is the first. */
export const tabNumber = (index: number): number => index + 1;

export const tabTyped = (number: unknown): number => Number(number) - 1;

/** `tabName`, or its place while it has no name. */
export function tabTitle(
  tab: LayoutTab,
  faces: PageFaces,
  index: number,
): string {
  return tabName(tab, faces) || tabPlace(index);
}

export interface ToldName {
  readonly lead: string;
  readonly tell: string;
  /** Which of the tabs of this very name it is, 1 first; absent: the only one. */
  readonly number?: number;
}

/** A path: names parted by `/` with no blank beside it. */
const PATH = /[^\s/]\/[^\s/]/u;

/** Where the word at `at` starts, `at` itself between two words. */
function wordStart(text: string, at: number): number {
  let from = at;
  while (
    from > 0 &&
    from < text.length &&
    hasLetter(text[from]!) &&
    hasLetter(text[from - 1]!)
  )
    from--;
  return from;
}

/** Where `name` parts from `other`, at the start of a word; its last word where it does not. */
function partsAt(name: string, other: string): number {
  let at = sharedEnds(name, other).head;
  if (at < name.length) return wordStart(name, at);
  // `other` goes on where it ends: its last word tells it.
  while (at > 0 && !hasLetter(name[at - 1]!)) at--;
  return at === 0 ? 0 : wordStart(name, at - 1);
}

const fileOf = (name: string) => name.lastIndexOf("/") + 1;

export function toldApart(names: readonly string[]): readonly ToldName[] {
  return names.map((name, index) => {
    const others = names.filter((one) => one !== name && one !== "");
    let at = 0;
    if (PATH.test(name)) {
      const file = fileOf(name);
      const sameFile = others.filter(
        (one) => one.slice(fileOf(one)) === name.slice(file),
      );
      at = Math.min(file, ...sameFile.map((one) => partsAt(name, one)));
    } else at = Math.max(0, ...others.map((one) => partsAt(name, one)));
    const same = names.filter((one) => one === name).length;
    return {
      lead: name.slice(0, at),
      tell: name.slice(at),
      ...(same < 2 || name === ""
        ? {}
        : {
            number: names.slice(0, index + 1).filter((one) => one === name)
              .length,
          }),
    };
  });
}
