/**
 * Where a clone goes: the rows the question is asked with.
 *
 * Two places ask it — the picker's "Clone Project…" sheet and the Issue
 * assignment wizard. They are the same question, so the rows are built once,
 * here, and both draw the same list in the same order with the same escape
 * hatch at the bottom of it.
 *
 * The candidates are the parents of everything the workspace sources find, and
 * they are derived rather than configured for a reason worth stating: the
 * folders a person keeps projects in are exactly the folders their projects are
 * already in. Nobody writes that list down twice, so it cannot go stale, and
 * somebody who has configured no sources at all simply gets no rows — which is
 * what the typed row below is for.
 */

import type { PickerChoice, PickerItem } from "./Picker";
import { typedIn } from "../../../model/projects";

/**
 * The row that means "the folder I just typed".
 *
 * Never filtered out and always last, which is `Picker`'s own rule for pinned
 * rows once something has been typed. It is the whole of the escape hatch: a
 * person cloning into a folder no source knows about types the path and takes
 * this row, which is the same thing the field it replaced did.
 */
const CLONE_INTO_TYPED = "devhub:clone-into-typed";

interface CloneRow extends PickerItem {
  /** The folder it clones into; undefined: the one typed. */
  readonly parent: string | undefined;
}

/** Where a clone of `name` would land under `parent`, as a row's second line. */
function landing(parent: string, name: string | undefined): string {
  return name === undefined
    ? "このフォルダにクローン"
    : `${typedIn(parent, name)} として配置`;
}

/**
 * The parents, as rows.
 *
 * Each says where *this* clone would land rather than repeating the folder it
 * already names, so the list answers "which of these?" without the person
 * composing the path in their head. The order is the one main gave them, which
 * is the order of `workspace_sources` — the same order every other list of
 * candidates in DevHub is in.
 */
function cloneParentItems(
  parents: readonly string[],
  repositoryName: string | undefined,
): readonly CloneRow[] {
  return parents.map((parent) => ({
    id: parent,
    parent,
    label: parent,
    names: [parent],
    detail: landing(parent, repositoryName),
  }));
}

/** The typed-path row, described in terms of what was typed. */
function cloneTypedItem(repositoryName: string | undefined): CloneRow {
  return {
    id: CLONE_INTO_TYPED,
    parent: undefined,
    // Not offered until the field has something in it: with an empty field
    // this row can only fail, and a pinned row leads the list.
    needsQuery: true,
    label: "上に入力したフォルダにクローン",
    english: "Clone into the Folder Typed Above",
    detail:
      repositoryName === undefined
        ? "入力欄の内容をそのまま使用"
        : `クローンはその中に ${repositoryName} として配置`,
  };
}

/** The picker that asks where a repository is cloned: its title and its question. */
export const cloneTitle = (repository: string | undefined): string =>
  `${repository ?? "リポジトリ"} をクローン`;
export const CHOOSE_THE_PARENT = "クローン先のフォルダを選んでください。";

/** What to do where no folder is offered to clone into. */
export const TYPE_THE_PARENT = "クローン先のフォルダを入力してください。";

/** The list of the step that asks where to clone `repositoryName`, of the `parents` main offers. */
export function cloneParentList(
  parents: readonly string[],
  repositoryName: string | undefined,
) {
  return {
    items: cloneParentItems(parents, repositoryName),
    pinned: [cloneTypedItem(repositoryName)],
    emptyNoItems: TYPE_THE_PARENT,
    emptyNoMatch: "一致するフォルダはありません。直接入力してください。",
  };
}

/** The folder a row of that list stands for: its own, or the one typed. */
export function cloneParentOf({ row, query }: PickerChoice<CloneRow>): string {
  return row.parent ?? query;
}
