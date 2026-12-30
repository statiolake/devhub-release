/** The rows of the sheet that opens a Workspace (`WorkspacePicker.tsx`). */

import type { WorkspaceId } from "../../../model/ids.js";
import { FOLDER_SIGN, PLUS_SIGN } from "../signs";
import {
  sshHostWords,
  onThisMac,
  type RequestedLocation,
} from "../../../model/location";
import { useEffect, useState } from "react";
import type { SshConfigHost } from "../../../model/sshConfig";
import type { PickerItem } from "./Picker";
import { PathLabel } from "./PathLabel";
import { sshHostItems, HostGlyph, type SshDestination } from "./SshSheets";
import { workspacesAsListed } from "../../../model/sidebarOrder";
import { type AppSnapshotWire } from "../../../ipc/appShell";
import { searchNames } from "../../../model/fuzzy";
import { canNameBranch } from "../../../model/worktrees";
import type {
  BranchListWire,
  WorkspacePickerCandidate,
} from "../../../ipc/workspaceOpening";
import { agoWords } from "../../../model/clockTime";
import { joinPath } from "../../../model/pathNames.js";

export const CLONE_A_PROJECT = "プロジェクトをクローン";

export const NEW_PROJECT = "新しいプロジェクト";

const IS_OPEN = "開いている";

export interface PoolItem
  extends PlaceRow,
    Pick<WorkspacePickerCandidate, "sourceRank" | "missing"> {
  readonly forQuery: string | undefined;
}

/** A question of the machine's, not an act this sheet can name. */
export const OTHER_FOLDER = Symbol("other-folder");

export interface PlaceRow extends PickerItem {
  /** What taking it does, `query` being what was typed. */
  readonly leadsTo: ((query: string) => ChosenAct) | typeof OTHER_FOLDER;
}

export const sshHostRows = (
  hosts: readonly SshConfigHost[],
): readonly PlaceRow[] =>
  sshHostItems(hosts).map((row) => ({
    ...row,
    leadsTo: () => ({ kind: "ssh", host: row.alias }),
  }));

type SidebarEntries = Pick<
  AppSnapshotWire,
  "workspaces" | "scratchWorkspaceId" | "orchestratorWorkspaceId"
>;

/**
 * Every Workspace the Sidebar lists, in its order, as rows that select it: the
 * Sidebar is the one account of what is open, so choosing a row goes to it, on
 * whatever machine it is, rather than opening its path again on this Mac.
 * Today's daily folder is found by "scratch" and by its date.
 */
export function sidebarEntryItems(
  snapshot: SidebarEntries,
): readonly PlaceRow[] {
  return workspacesAsListed(snapshot).map((workspace) => {
    return {
      id: `devhub:workspace:${workspace.id}`,
      leadsTo: () => ({ kind: "select", workspaceId: workspace.id }),
      label: workspace.label,
      detail:
        workspace.location.kind === "ssh"
          ? `${sshHostWords(workspace.location.host)} · ${workspace.displayRoot}`
          : workspace.displayRoot,
      names: searchNames([
        workspace.root,
        workspace.displayRoot,
        workspace.label,
        // Typed with its slash too (`main/shell/workspacePicker.ts`).
        ...(onThisMac(workspace) ? [`${workspace.displayRoot}/`] : []),
      ]),
      ...(onThisMac(workspace)
        ? { completes: `${workspace.displayRoot}/` }
        : {}),
      glyph: onThisMac(workspace) ? <FolderGlyph /> : <HostGlyph />,
      accessory: () => IS_OPEN,
      open: true,
    };
  });
}

/**
 * The folders on this Mac that are already Sidebar entries: a source naming one
 * of them names that entry. A folder of the same path on another machine is
 * another folder.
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
 * The branches of the selection's repository, newest commit first, as git
 * sorted them: a branch is somewhere work can happen as much as a folder is, so
 * they are one list. Choosing one that is not checked out gives it a worktree
 * of its own first; one only a remote has becomes a local branch tracking it.
 */
export function branchItems(
  list: BranchListWire | undefined,
  now: number,
): readonly PlaceRow[] {
  if (list === undefined) return [];
  return list.branches.map((branch) => {
    const at = `${list.repository} · ${agoWords(now - branch.committedAt)} · `;
    const where =
      branch.worktree !== undefined ? (
        <span className="mac-path-with">
          {at}
          <PathLabel
            path={branch.written ?? branch.worktree}
            whole={branch.worktree}
          />
        </span>
      ) : branch.remote !== undefined ? (
        `${at}${branch.remote} にのみ存在 — 追跡するワークツリーを作成`
      ) : (
        `${at}ワークツリーを作成`
      );
    const state = branch.open
      ? IS_OPEN
      : branch.worktree !== undefined
        ? "ワークツリー"
        : branch.remote !== undefined
          ? branch.remote
          : "ブランチ";
    return {
      id: `devhub:branch:${branch.name}`,
      leadsTo: () => ({
        kind: "branch",
        place: list.place,
        branch: branch.name,
        create: false,
        listed: branch.worktree,
      }),
      label: branch.name,
      detail: where,
      names: [branch.name],
      glyph: <BranchGlyph />,
      accessory: () => state,
      worktree: true,
    };
  });
}

/**
 * The New Branch row: work does not always start from an Issue, and a worktree
 * is where work happens, so the name typed is enough to make one, from the
 * remote's default branch, in `{repo}_{branch}` (or the Issue's folder, when
 * the name carries an Issue number).
 */
export function newBranchItem(
  list: BranchListWire | undefined,
  query: string,
): PlaceRow | undefined {
  const name = query.trim();
  if (
    list === undefined ||
    !canNameBranch(name) ||
    list.branches.some((branch) => branch.name === name)
  )
    return undefined;
  return {
    id: `devhub:new-branch:${name}`,
    leadsTo: () => ({
      kind: "branch",
      place: list.place,
      branch: name,
      create: true,
      listed: undefined,
    }),
    label: name,
    detail: `${list.repository} · デフォルトブランチから専用のワークツリーに作成`,
    names: [name],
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

export const ACTIONS: readonly PlaceRow[] = [
  {
    id: "devhub:new-project",
    leadsTo: (query) => ({ kind: "new", query }),
    label: `${NEW_PROJECT}…`,
    english: "New Project…",
    detail: "フォルダを作成して開く",
    glyph: <PlusGlyph />,
  },
  {
    id: "devhub:clone-project",
    leadsTo: (query) => ({ kind: "clone", query }),
    label: `${CLONE_A_PROJECT}…`,
    english: "Clone Project…",
    detail: "Git リポジトリをクローンして開く",
    glyph: <CloneGlyph />,
  },
  {
    id: "devhub:ssh-connect",
    leadsTo: () => ({ kind: "ssh-connect" }),
    label: "SSH: 接続…",
    english: "SSH: Connect…",
    detail: "別のマシンのフォルダを開く",
    glyph: <HostGlyph />,
  },
  /**
   * The answer no source covers. Last of the four because it is the last
   * resort: the three above it are what a person means most of the time.
   */
  {
    id: "devhub:other-folder",
    leadsTo: OTHER_FOLDER,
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

function poolItem(candidate: WorkspacePickerCandidate): PoolItem {
  const { path, written, missing, forQuery } = candidate;
  return {
    id: path,
    leadsTo: () => ({ kind: "open", path, create: missing }),
    label:
      forQuery === undefined
        ? candidate.label
        : `「${candidate.label}」を作成して開く`,
    // Main's, so the sheet ranks by what main matched.
    names: candidate.names,
    detail:
      missing && forQuery === undefined ? (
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
 * Everything any round of this sheet has found: `candidates` is one round's
 * answer, and is emptied when the next starts.
 *
 * In the order of the sources' ranks, and within one in the order its source
 * gave: sources run concurrently in main, and a list in arrival order would
 * change its top row between two identical runs. A path two sources name
 * belongs to the earlier one.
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
        if (known === undefined || candidate.sourceRank < known.sourceRank) {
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
 * What a row leads to, held until everything it needs has been asked: the
 * Command gesture puts a question (which agent) *between* the row and the act.
 */
export type ChosenAct =
  | { readonly kind: "select"; readonly workspaceId: WorkspaceId }
  | { readonly kind: "open"; readonly path: string; readonly create: boolean }
  | { readonly kind: "new"; readonly query: string }
  | { readonly kind: "clone"; readonly query: string }
  /** The folder on it is still to ask for. */
  | (SshDestination & { readonly kind: "ssh" })
  /**
   * Its worktree is made if need be; `create`, the New Branch row's, makes the
   * branch too.
   */
  | {
      readonly kind: "branch";
      readonly place: RequestedLocation;
      readonly branch: string;
      readonly create: boolean;
      /** The folder it is checked out in, as the list had it. */
      readonly listed: string | undefined;
    }
  | { readonly kind: "ssh-connect" };
