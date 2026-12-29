/**
 * What a Workspace's tabs are called (`docs/design-language.md`, "Tab strip
 * and tab"), so that each can be told from the others beside it.
 *
 * A name the person gave is the tab's. Without one it is called as its
 * focused pane is, and, while that one is called nothing yet, as the panes
 * beside it.
 *
 * Side by side, what counts is what the others do not say: a name is parted
 * into what comes before (`lead`, the first to give way where there is no
 * room, cut at its start) and what tells it (`tell`, the last to be cut).
 * - A path is told by its file's name; two files of one name by their paths
 *   from where they part (`a/index.ts`, `b/index.ts`).
 * - Any other name (`bash · api`, `bash · web`) by its words from where it
 *   parts from the one it is most like.
 * - Equal names are numbered in the tabs' order.
 */

import { hasLetter } from "./letters.js";
import { sharedEnds } from "./lineDiff.js";
import type { PageId } from "./pageId.js";
import { type LayoutTab, panesOfTab } from "./layoutShape.js";

/** What a tab is called; "" while nothing in it has a name yet. */
export function tabName(
  tab: LayoutTab,
  labels: Readonly<Record<PageId, string>> | undefined,
): string {
  if (tab.name !== undefined) return tab.name;
  const panes = panesOfTab(tab).map((one) => one.id);
  return (
    [tab.focused, ...panes]
      .map((id) => labels?.[id] ?? "")
      .find((each) => each !== "") ?? ""
  );
}

/** A tab by its place in the row, `index` from 0. */
export const tabPlace = (index: number) => `タブ ${String(tabNumber(index))}`;

/** The place of a tab there is none of yet, for what is to open or move there. */
export const NEW_TAB_PLACE = "新しいタブ";

/** The tab an act is on: `index`, or with none the one on screen. */
export const actedTab = (index: number | undefined): string =>
  index === undefined ? "画面のタブ" : tabPlace(index);

/** A tab as a command line names it, by its index: 1 is the first. */
export const tabNumber = (index: number): number => index + 1;

/** The index of the tab a command line names by its number. */
export const tabTyped = (number: unknown): number => Number(number) - 1;

/** The same in words: a tab with no name yet is called by its place, `index` from 0. */
export function tabTitle(
  tab: LayoutTab,
  labels: Readonly<Record<PageId, string>> | undefined,
  index: number,
): string {
  return tabName(tab, labels) || tabPlace(index);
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

/** Each name as it is told from the others, in their order. */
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
