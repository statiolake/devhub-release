/**
 * Where a clone goes: the rows the question is asked with, by the picker's
 * "Clone Project…" sheet and the Issue assignment wizard.
 *
 * Somebody who has configured no sources at all gets no rows, only the typed
 * one.
 */

import type { PickerChoice, PickerItem } from "./Picker";
import { typedIn } from "../../../model/projects";

/** The way to a folder no source knows about. */
const CLONE_INTO_TYPED = "devhub:clone-into-typed";

interface CloneRow extends PickerItem {
  /** The folder it clones into; undefined: the one typed. */
  readonly parent: string | undefined;
}

function landing(parent: string, name: string | undefined): string {
  return name === undefined
    ? "このフォルダにクローン"
    : `${typedIn(parent, name)} として配置`;
}

/**
 * Each says where *this* clone would land rather than repeating the folder it
 * already names. The order is the one main gave them, which is the order of
 * `workspace_sources`.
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

function cloneTypedItem(repositoryName: string | undefined): CloneRow {
  return {
    id: CLONE_INTO_TYPED,
    parent: undefined,
    needsQuery: true,
    label: "上に入力したフォルダにクローン",
    english: "Clone into the Folder Typed Above",
    detail:
      repositoryName === undefined
        ? "入力欄の内容をそのまま使用"
        : `クローンはその中に ${repositoryName} として配置`,
  };
}

export const cloneTitle = (repository: string | undefined): string =>
  `${repository ?? "リポジトリ"} をクローン`;
export const CHOOSE_THE_PARENT = "クローン先のフォルダを選んでください。";

export const TYPE_THE_PARENT = "クローン先のフォルダを入力してください。";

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

export function cloneParentOf({ row, query }: PickerChoice<CloneRow>): string {
  return row.parent ?? query;
}
