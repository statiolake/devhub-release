/**
 * What git says is changed in a checkout, as `git status` has it: which
 * files, and how each stands. One reading for whoever shows it (the
 * Sidebar's row, the file tree, an Editor's tab and the marks beside its
 * lines).
 */

import { isWithin } from "./pathWithin.js";
import { joinPath, parentPath } from "./pathNames.js";

/**
 * How a file stands against the last commit and the index:
 * - `conflict`: a merge left it for the person to settle;
 * - `changed`, `added` (staged and new), `deleted`, `renamed`;
 * - `untracked`: git does not follow it. A folder of such files is one entry.
 */
export type GitFileState =
  | "conflict"
  | "changed"
  | "added"
  | "deleted"
  | "renamed"
  | "untracked";

export interface GitFileChange {
  /** From the checkout's root, `/` between names; a folder's without one at its end. */
  readonly path: string;
  readonly state: GitFileState;
  /** What the index has of it (a blob's id), where it has one. */
  readonly index?: string;
}

/** A checkout's changes. */
export interface GitChanges {
  /** The checkout's root, spelt as the Workspace's folder is. */
  readonly top: string;
  /** The commit checked out; none in a repository without one. */
  readonly head?: string;
  readonly files: readonly GitFileChange[];
}

/** What is known of a Workspace's changes. */
export type GitReading =
  | ({ readonly kind: "changes" } & GitChanges)
  /** The folder is in no repository. */
  | { readonly kind: "none" }
  /** They could not be read: why, as it is shown. */
  | { readonly kind: "unread"; readonly reason: string };

/** Which state a folder shows for what is under it: the first of these there is. */
const FOLDER_ORDER: readonly GitFileState[] = [
  "conflict",
  "changed",
  "renamed",
  "deleted",
  "added",
  "untracked",
];

/** A reading by path: how a file or a folder stands. */
export class GitStates {
  readonly #top: string;
  readonly #files = new Map<string, GitFileChange>();
  readonly #folders = new Map<string, GitFileState>();
  /** The untracked folders, whose files are not listed. */
  readonly #untracked: string[] = [];

  constructor(reading: GitReading | undefined) {
    this.#top = reading?.kind === "changes" ? reading.top : "";
    if (reading?.kind !== "changes") return;
    for (const file of reading.files) {
      const path = joinPath(this.#top, file.path);
      this.#files.set(path, file);
      if (file.state === "untracked") this.#untracked.push(path);
      for (
        let folder = parentPath(path);
        folder.length > this.#top.length;
        folder = parentPath(folder)
      ) {
        const known = this.#folders.get(folder);
        if (
          known !== undefined &&
          FOLDER_ORDER.indexOf(known) <= FOLDER_ORDER.indexOf(file.state)
        )
          // What is above it knows as much already.
          break;
        this.#folders.set(folder, file.state);
      }
    }
  }

  /** The file's own entry (or, of an untracked folder, the folder's). */
  file(path: string): GitFileChange | undefined {
    const own = this.#files.get(path);
    if (own !== undefined) return own;
    const under = this.#untracked.find((one) => isWithin(path, one));
    return under === undefined ? undefined : this.#files.get(under);
  }

  /** How a file or a folder stands; none: nothing is changed there. */
  of(path: string): GitFileState | undefined {
    return this.#folders.get(path) ?? this.file(path)?.state;
  }
}

/** Each state in the person's words. */
export const GIT_STATE_WORDS: Readonly<Record<GitFileState, string>> = {
  conflict: "マージが衝突",
  changed: "変更あり（Git）",
  added: "追加（Git）",
  deleted: "削除（Git）",
  renamed: "名前を変更（Git）",
  untracked: "Git の管理外",
};
