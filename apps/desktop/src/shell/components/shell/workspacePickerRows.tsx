/**
 * The rows of the sheet that opens a Workspace (`WorkspacePicker.tsx`): what
 * each says, and what choosing it leads to. A row's id is made and read here
 * alone.
 */

import { workspaceIdWritten, type WorkspaceId } from "../../../model/ids";
import { FOLDER_SIGN, PLUS_SIGN } from "../signs";
import {
  sshHostWords,
  onThisMac,
  type RequestedLocation,
} from "../../../model/location";
import { useEffect, useState } from "react";
import type { PickerChoice, PickerItem } from "./Picker";
import { PathLabel } from "./PathLabel";
import { aliasFromRowId, HostGlyph } from "./SshSheets";
import { workspacesAsListed } from "../../../model/sidebarOrder";
import { type AppSnapshotWire } from "../../../ipc/appShell";
import { searchText } from "../../../model/fuzzy";
import { canNameBranch } from "../../../model/worktrees";
import type {
  BranchListWire,
  WorkspacePickerCandidate,
} from "../../../ipc/workspaceOpening";
import { agoWords } from "../../../model/clockTime";
import { joinPath } from "../../../model/pathNames.js";

/** The row that clones, and the title of what it opens. */
export const CLONE_A_PROJECT = "プロジェクトをクローン";

const IS_OPEN = "開いている";

/** A candidate row, and which source in Settings it came from. */
interface PoolItem
  extends PickerItem,
    Pick<WorkspacePickerCandidate, "sourceRank" | "missing"> {
  /** The query it is a row for alone (`WorkspacePickerCandidate.forQuery`). */
  readonly forQuery: string | undefined;
}

/**
 * The rows that are not workspaces.
 *
 * A path can never be one of these ids — a candidate's id is its absolute path
 * — so the answer the picker gives back says which of the things happened
 * without anything having to be tagged.
 */
const NEW_PROJECT = "devhub:new-project";

const CLONE_PROJECT = "devhub:clone-project";

const SSH_CONNECT = "devhub:ssh-connect";

export const OTHER_FOLDER = "devhub:other-folder";

/** A branch row's id: the prefix, then the branch's name. */
const BRANCH_ROW = "devhub:branch:";

/** The New Branch row's id: the prefix, then the name typed. */
const NEW_BRANCH_ROW = "devhub:new-branch:";

/** A Sidebar entry's row: the prefix, then the Workspace's id. */
const SIDEBAR_ROW = "devhub:workspace:";

type SidebarEntries = Pick<
  AppSnapshotWire,
  "workspaces" | "scratchWorkspaceId" | "orchestratorWorkspaceId"
>;

/**
 * Every Workspace the Sidebar lists, in its order, as rows that select it.
 *
 * The Sidebar is the one account of what is open, so it is the one source of
 * these rows: a Workspace on another machine is here as much as a local one,
 * and choosing either goes to it rather than opening its path again on this
 * Mac. A row shows the name the Sidebar has for it (`AppModel.labels`), and
 * says where it is under it — `SSH: host` first when that is not this Mac, as
 * the Sidebar says it — and "開いている" at its right end, as a branch that is
 * checked out somewhere says it. It is found by that name, its folder's name
 * or its path (`searchText`): today's daily folder by "scratch" and by its date.
 */
export function sidebarEntryItems(
  snapshot: SidebarEntries,
): readonly PickerItem[] {
  return workspacesAsListed(snapshot).map((workspace) => {
    return {
      id: `${SIDEBAR_ROW}${workspace.id}`,
      label: workspace.label,
      detail:
        workspace.location.kind === "ssh"
          ? `${sshHostWords(workspace.location.host)} · ${workspace.displayRoot}`
          : workspace.displayRoot,
      searchText: searchText([
        workspace.root,
        workspace.displayRoot,
        workspace.label,
        // Typed with its slash too (`main/shell/workspacePicker.ts`).
        ...(onThisMac(workspace) ? [`${workspace.displayRoot}/`] : []),
      ]),
      ...(onThisMac(workspace)
        ? { completes: `${workspace.displayRoot}/` }
        : {}),
      glyph:
        workspace.location.kind === "ssh" ? <HostGlyph /> : <FolderGlyph />,
      accessory: () => IS_OPEN,
      open: true,
    };
  });
}

/**
 * The folders on this Mac that are already Sidebar entries, by path.
 *
 * A source naming one of them is naming that entry, so its row is the entry's
 * and not a second one. Only local ones: the sources walk this Mac, and a
 * folder of the same path on another machine is another folder.
 */
export function openLocalRoots(snapshot: SidebarEntries): ReadonlySet<string> {
  return new Set(
    workspacesAsListed(snapshot).flatMap((workspace) =>
      onThisMac(workspace) ? [workspace.root] : [],
    ),
  );
}

function BranchGlyph() {
  return (
    <svg viewBox="0 0 16 16" aria-hidden="true" focusable="false">
      <path d="M5 3.2v9.6M11 3.2v2.6a2.4 2.4 0 0 1-2.4 2.4H5" />
      <path d="M5 3.2h0.01M11 3.2h0.01M5 12.8h0.01" />
    </svg>
  );
}

/**
 * The branches of the selection's repository, as rows beside the folders.
 *
 * A branch is somewhere work can happen as much as a folder is, and the two
 * are one question — "where do I want to be" — so they are one list: searched
 * by the branch's name, drawn with a branch where a folder row has a folder.
 * Newest commit first, as git sorted them. Each says what choosing it does: a
 * branch already checked out opens (or goes to) the folder it is in; one that
 * is not gets a worktree of its own first, and one only a remote has becomes
 * a local branch tracking it. The right end says which of those it is.
 */
export function branchItems(
  list: BranchListWire | undefined,
  now: number,
): readonly PickerItem[] {
  if (list === undefined) return [];
  return list.branches.map((branch) => {
    const when = agoWords(now - branch.committedAt);
    const where =
      branch.worktree !== undefined ? (
        <span className="mac-path-with">
          {`${list.repository} · ${when} · `}
          <PathLabel
            path={branch.written ?? branch.worktree}
            whole={branch.worktree}
          />
        </span>
      ) : branch.remote !== undefined ? (
        `${list.repository} · ${when} · ${branch.remote} にのみ存在 — 追跡するワークツリーを作成`
      ) : (
        `${list.repository} · ${when} · ワークツリーを作成`
      );
    const state = branch.open
      ? IS_OPEN
      : branch.worktree !== undefined
        ? "ワークツリー"
        : branch.remote !== undefined
          ? branch.remote
          : "ブランチ";
    return {
      id: `${BRANCH_ROW}${branch.name}`,
      label: branch.name,
      detail: where,
      searchText: branch.name,
      glyph: <BranchGlyph />,
      accessory: () => state,
      worktree: true,
    };
  });
}

/**
 * The New Branch row: what was typed, as a branch of the selection's
 * repository that is not there yet, made in a worktree of its own.
 *
 * Work does not always start from an Issue — the investigation an Issue is
 * written from has none to assign — and a worktree is where work happens, so
 * the name typed is enough to make one: a branch started from the remote's
 * default, in `{repo}_{branch}` (or the Issue's folder, when the name carries
 * an Issue number). Offered only when the name is not a branch already (that
 * one is its own row) and could be one (`canNameBranch`: a path typed to open
 * a folder is no branch).
 *
 * It is the last row of the sheet — after the branches, the folders and the
 * pinned actions — and never the one the selection starts on
 * (`PickerItem.creates`). Being the name typed, it is what the scorer ranks
 * first, and first is what Return takes: typing part of a branch's name and
 * pressing Return used to cut a new branch named for the fragment.
 */
export function newBranchItem(
  list: BranchListWire | undefined,
  query: string,
): PickerItem | undefined {
  const name = query.trim();
  if (
    list === undefined ||
    !canNameBranch(name) ||
    list.branches.some((branch) => branch.name === name)
  )
    return undefined;
  return {
    id: `${NEW_BRANCH_ROW}${name}`,
    label: name,
    detail: `${list.repository} · デフォルトブランチから専用のワークツリーに作成`,
    searchText: name,
    glyph: <BranchGlyph />,
    accessory: () => "新しいブランチ",
    worktree: true,
    creates: true,
  };
}

function PlusGlyph() {
  return (
    <svg viewBox="0 0 16 16" aria-hidden="true" focusable="false">
      {PLUS_SIGN}
    </svg>
  );
}

function CloneGlyph() {
  return (
    <svg viewBox="0 0 16 16" aria-hidden="true" focusable="false">
      <path d="M5.6 2.6h5.2a1 1 0 0 1 1 1v6.2a1 1 0 0 1-1 1H5.6a1 1 0 0 1-1-1V3.6a1 1 0 0 1 1-1z" />
      <path d="M3 5.2v7.2a1 1 0 0 0 1 1h5.4" />
    </svg>
  );
}

export const ACTIONS: readonly PickerItem[] = [
  {
    id: NEW_PROJECT,
    label: "新しいプロジェクト…",
    english: "New Project…",
    detail: "フォルダを作成して開く",
    glyph: <PlusGlyph />,
  },
  {
    id: CLONE_PROJECT,
    label: `${CLONE_A_PROJECT}…`,
    english: "Clone Project…",
    detail: "Git リポジトリをクローンして開く",
    glyph: <CloneGlyph />,
  },
  {
    id: SSH_CONNECT,
    label: "SSH: 接続…",
    english: "SSH: Connect…",
    detail: "別のマシンのフォルダを開く",
    glyph: <HostGlyph />,
  },
  /**
   * The answer no source covers, and so the answer no list can hold.
   *
   * A row and not a button in the footer. It was a footer button, and a footer
   * button in this control is `tabIndex={-1}` — focus stays in the field — so
   * the one answer for a folder DevHub does not know about was the one answer
   * only a mouse could give. Every other answer here is a row; so is this.
   *
   * It goes last of the four because it is the last resort: the three above it
   * are what a person means most of the time, and this is what they mean when
   * none of those is it.
   */
  {
    id: OTHER_FOLDER,
    label: "その他…",
    english: "Other…",
    detail: "DevHub が把握していないフォルダを選択",
    glyph: <EllipsisGlyph />,
  },
];

function EllipsisGlyph() {
  return (
    <svg viewBox="0 0 16 16" aria-hidden="true" focusable="false">
      <path d="M4 8h0.01M8 8h0.01M12 8h0.01" />
    </svg>
  );
}

function FolderGlyph() {
  return (
    <svg viewBox="0 0 16 16" aria-hidden="true" focusable="false">
      {FOLDER_SIGN}
    </svg>
  );
}

/** The row of a folder main found, or offers to make. */
function poolItem(candidate: WorkspacePickerCandidate): PoolItem {
  const { path, written, missing, forQuery } = candidate;
  return {
    id: path,
    label:
      forQuery === undefined
        ? candidate.label
        : `「${candidate.label}」を作成して開く`,
    // Main's, so the sheet ranks by what main matched: the path, however it
    // is written. The row still shows the folder's name (`label`).
    searchText: candidate.searchText,
    detail:
      missing && forQuery === undefined ? (
        // The row is an offer to make it, so it says so where every
        // other row says where it is. A path that is not there yet,
        // shown as though it were, is a row that fails when chosen.
        <span className="mac-path-with">
          <PathLabel path={written} whole={path} />
          {" — 未作成"}
        </span>
      ) : (
        <PathLabel path={written} whole={path} />
      ),
    glyph: <FolderGlyph />,
    completes: joinPath(written, ""),
    sourceRank: candidate.sourceRank,
    missing,
    forQuery,
    worktree: candidate.worktree,
  };
}

/**
 * Everything any round of this sheet has found, in the order Settings put
 * its sources in.
 *
 * `candidates` is one round's answer, and is
 * emptied when the next round starts — the pool only ever grows for as long
 * as the sheet stands.
 *
 * The order is the source's rank and nothing else. Sources run concurrently
 * in main, so what arrives first is a race between a command that answers in
 * a millisecond and a directory walk that takes a second, and a list in
 * arrival order is a list whose top row changes between two identical runs.
 * Sorting by rank alone — and letting the sort's own stability keep each
 * source's rows in the order that source produced them — is the whole rule:
 * the list reads down `workspace_sources` from the top, exactly as it is
 * written in Settings, and `Picker` then re-ranks it by the query without
 * disturbing rows the query scores the same.
 *
 * A path two sources both name belongs to the earlier one, which is why the
 * rank is lowered rather than a second row being added.
 */
export function useCandidatePool(
  candidates: readonly WorkspacePickerCandidate[],
): readonly PoolItem[] {
  const [pool, setPool] = useState<readonly PoolItem[]>([]);
  useEffect(() => {
    if (candidates.length === 0) return;
    setPool((current) => {
      const byPath = new Map(current.map((item) => [item.id, item]));
      let changed = false;
      for (const candidate of candidates) {
        const known = byPath.get(candidate.path);
        if (known === undefined) {
          byPath.set(candidate.path, poolItem(candidate));
          changed = true;
        } else if (candidate.sourceRank < known.sourceRank) {
          byPath.set(candidate.path, poolItem(candidate));
          changed = true;
        }
      }
      return changed
        ? [...byPath.values()].sort(
            (left, right) => left.sourceRank - right.sourceRank,
          )
        : current;
    });
  }, [candidates]);
  return pool;
}

/**
 * A row taken, held until everything it needs has been asked.
 *
 * The Command gesture puts a question *between* the row and the act, so the act
 * has to survive being asked something else. It is one value with the shape of
 * the three things this sheet can lead to, so the code that runs it reads the
 * same whether an agent was asked for or not.
 */
export type Chosen =
  /** A Sidebar entry: selected, wherever it is. */
  | { readonly kind: "select"; readonly workspaceId: WorkspaceId }
  | { readonly kind: "open"; readonly path: string; readonly create: boolean }
  | { readonly kind: "new"; readonly query: string }
  | { readonly kind: "clone"; readonly query: string }
  /**
   * A machine named, with the folder on it still to ask for. It is a `Chosen`
   * like the rest so that the Command gesture means the same thing on it: the
   * agent question goes in front of the act, and the act is still one call.
   */
  | { readonly kind: "ssh"; readonly host: string; readonly path?: string }
  /**
   * A branch of the selection's repository: its worktree, made if need be;
   * `create`, the New Branch row's: the branch too.
   */
  | {
      readonly kind: "branch";
      readonly place: RequestedLocation;
      readonly branch: string;
      readonly create: boolean;
      /** The folder it is checked out in, as the list had it. */
      readonly listed: string | undefined;
    }
  /** No machine named yet: the destination is the next question. */
  | { readonly kind: "ssh-connect" };

/**
 * What a row of the sheet leads to, read off its id: every row's but
 * "Other…", which asks the machine rather than names anything.
 */
export function chosenBy(
  choice: PickerChoice,
  branchList: BranchListWire | undefined,
  pool: readonly PoolItem[],
): Chosen {
  const { id, query } = choice;
  const after = (prefix: string): string | undefined =>
    id.startsWith(prefix) ? id.slice(prefix.length) : undefined;
  if (branchList !== undefined) {
    const made = after(NEW_BRANCH_ROW);
    const branch = made ?? after(BRANCH_ROW);
    if (branch !== undefined)
      return {
        kind: "branch",
        place: branchList.place,
        branch,
        create: made !== undefined,
        listed: branchList.branches.find((one) => one.name === branch)
          ?.worktree,
      };
  }
  if (id === NEW_PROJECT) return { kind: "new", query };
  if (id === CLONE_PROJECT) return { kind: "clone", query };
  if (id === SSH_CONNECT) return { kind: "ssh-connect" };
  const workspaceId = workspaceIdWritten(after(SIDEBAR_ROW));
  if (workspaceId !== undefined) return { kind: "select", workspaceId };
  const host = aliasFromRowId(id);
  if (host !== undefined) return { kind: "ssh", host };
  return {
    kind: "open",
    path: id,
    // Only a row that said it is missing may make a folder, and the row said
    // it because the source it came from said so. Nothing here decides it,
    // and nothing here looks at the disk to second-guess it.
    create: pool.find((item) => item.id === id)?.missing ?? false,
  };
}
