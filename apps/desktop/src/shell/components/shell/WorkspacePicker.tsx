/**
 * Open Quickly, for workspaces.
 *
 * The control is `Picker`; this is the source behind it. It answers one
 * question — a Sidebar entry, or a new one — Sidebar first. Every Workspace the
 * Sidebar lists is a row, whatever machine it is on, and choosing it selects
 * it; it never opens anything. Below them are the new ones: the folders the
 * sources in `config.toml` find, streamed as each one answers (less the ones
 * that are already Sidebar entries), and "Other…", the native folder chooser
 * for a folder no source knows about.
 *
 * **What arrives is kept.** A query cannot be answered locally — a source can
 * only be asked, and a narrower query may reach rows the last one never
 * returned — so typing re-runs the search. But the rows already on screen are
 * still true, and clearing them for the length of a round trip is what made the
 * list blink out on every keystroke. So the pool here only ever grows for as
 * long as the sheet stands, the sheet filters it locally in the same frame as
 * the keystroke, and a search that comes back late can only add to it.
 *
 * **Command means "with an agent".** Return opens the workspace; Command-Return
 * — and Command-click, which is the same gesture with the other hand — asks
 * which agent profile to start in it first. It means that on every row, and
 * that is the whole reason it is decided here rather than per row: an existing
 * folder, a folder a source is offering to make, a project being created, a
 * repository being cloned. What differs between them is only *when* there is a
 * workspace to start the agent in, and none of them decides that here — the
 * profile travels with the opening as `withAgent`, and main starts the agent on
 * the far side of whatever had to happen first.
 */

import { useCallback, useEffect, useMemo, useState } from "react";
import { usePicker } from "../../picker/PickerContext";
import { AgentProfilePicker } from "./AgentProfilePicker";
import { Picker, type PickerItem } from "./Picker";
import { PathLabel } from "./PathLabel";
import { CloneProjectSheet, NewProjectSheet } from "./ProjectSheets";
import {
  aliasFromRowId,
  SshDestinationSheet,
  SshFolderSheet,
  sshHostItems,
  useSshHosts,
} from "./SshSheets";
import {
  sidebarOrder,
  sidebarWorkspaces,
  type AgentLaunchWire,
  type AppSnapshotWire,
} from "../../../ipc/appShell";
import { searchText } from "../../../model/fuzzy";
import type { BranchListWire, WorkspacePlaceWire } from "../../../ipc/contract";
import { relativeTime } from "./sessionRows";
import { placeKeys } from "../../../editor/page/personKeymap";

/** What the alternate choice (`picker:alternate`) does here, under its keys. */
function withAgentNote(): string | undefined {
  const keys = placeKeys("picker", "alternate");
  return keys === undefined ? undefined : `${keys} エージェント付きで開く`;
}

export interface WorkspacePickerProps {
  readonly onDismiss: () => void;
}

/** A candidate row, and which source in Settings it came from. */
interface PoolItem extends PickerItem {
  readonly sourceRank: number;
  /** The folder is not there yet, and choosing this row makes it. */
  readonly missing: boolean;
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
const OTHER_FOLDER = "devhub:other-folder";
/** A branch row's id: the prefix, then the branch's name. */
const BRANCH_ROW = "devhub:branch:";
/** The New Branch row's id: the prefix, then the name typed. */
const NEW_BRANCH_ROW = "devhub:new-branch:";
/** The row that opens a typed path: the prefix, then the path as typed. */
const TYPED_PATH_ROW = "devhub:typed-path:";
/** A Sidebar entry's row: the prefix, then the Workspace's id. */
const SIDEBAR_ROW = "devhub:workspace:";

type SidebarSnapshot = Pick<
  AppSnapshotWire,
  "workspaces" | "scratchWorkspaceId" | "orchestratorWorkspaceId"
>;

/**
 * Every Workspace the Sidebar lists, in its order, as rows that select it.
 *
 * The Sidebar is the one account of what is open, so it is the one source of
 * these rows: a Workspace on another machine is here as much as a local one,
 * and choosing either goes to it rather than opening its path again on this
 * Mac. A row shows its folder's name, as every row in this sheet does, and
 * says where it is under it — `SSH: host` first when that is not this Mac, as
 * the Sidebar says it — and "開いている" at its right end, as a branch that is
 * checked out somewhere says it. It is found by its folder name, its path, or
 * what the Sidebar calls it (`searchText`): today's daily folder by
 * "scratch".
 */
export function sidebarEntryItems(
  snapshot: SidebarSnapshot,
): readonly PickerItem[] {
  return sidebarOrder(sidebarWorkspaces(snapshot)).map((workspace) => {
    const cut = workspace.root.lastIndexOf("/");
    const folder = workspace.root.slice(cut + 1) || workspace.root;
    return {
      id: `${SIDEBAR_ROW}${workspace.id}`,
      label: folder,
      detail:
        workspace.location.kind === "ssh"
          ? `SSH: ${workspace.location.host} · ${workspace.displayRoot}`
          : workspace.displayRoot,
      searchText: searchText([workspace.root, workspace.label]),
      glyph:
        workspace.location.kind === "ssh" ? <HostGlyph /> : <FolderGlyph />,
      accessory: () => "開いている",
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
function openLocalRoots(snapshot: SidebarSnapshot): ReadonlySet<string> {
  return new Set(
    sidebarOrder(sidebarWorkspaces(snapshot)).flatMap((workspace) =>
      workspace.location.kind === "local" ? [workspace.root] : [],
    ),
  );
}

/**
 * The row for a path typed into the field: `/srv/app`, `~/work/calc`. The
 * sources only know the folders they cover, so a path outside them — or one
 * written with `~`, which no source lists — matched nothing and the sheet said
 * so; a path is a complete answer, and is offered as one. Main expands the `~`
 * and says so if the folder is not there.
 */
export function typedPathItem(
  query: string,
  known: (path: string) => boolean,
): PickerItem | undefined {
  const typed = query.trim();
  if (!/^(~|\/)/u.test(typed)) return undefined;
  const path = typed.length > 1 ? typed.replace(/\/+$/u, "") : typed;
  if (known(path)) return undefined;
  return {
    id: `${TYPED_PATH_ROW}${path}`,
    label: `${path} を開く`,
    english: "Open This Folder as a Workspace",
    detail: "このフォルダをワークスペースとして開く",
    searchText: typed,
    glyph: <FolderGlyph />,
  };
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
    const when = relativeTime(branch.committedAt, now);
    const where =
      branch.worktree !== undefined ? (
        <>
          {list.repository} · {when} · <PathLabel path={branch.worktree} />
        </>
      ) : branch.remote !== undefined ? (
        `${list.repository} · ${when} · ${branch.remote} にのみ存在 — 追跡するワークツリーを作成`
      ) : (
        `${list.repository} · ${when} · ワークツリーを作成`
      );
    const state = branch.open
      ? "開いている"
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
 * one is its own row) and could be one (no spaces).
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
    name.length === 0 ||
    /\s/u.test(name) ||
    list.branches.some((branch) => branch.name === name)
  )
    return undefined;
  return {
    id: `${NEW_BRANCH_ROW}${name}`,
    label: name,
    detail: `${list.repository} · 新規、デフォルトブランチから専用のワークツリーに作成`,
    searchText: name,
    glyph: <BranchGlyph />,
    accessory: () => "新規ブランチ",
    worktree: true,
    creates: true,
  };
}

function PlusGlyph() {
  return (
    <svg viewBox="0 0 16 16" aria-hidden="true" focusable="false">
      <path d="M8 3.6v8.8M3.6 8h8.8" />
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

function HostGlyph() {
  return (
    <svg viewBox="0 0 16 16" aria-hidden="true" focusable="false">
      <path d="M2.4 3.4h11.2a1 1 0 0 1 1 1v3.2a1 1 0 0 1-1 1H2.4a1 1 0 0 1-1-1V4.4a1 1 0 0 1 1-1z" />
      <path d="M2.4 10.4h11.2a1 1 0 0 1 1 1v0.2a1 1 0 0 1-1 1H2.4a1 1 0 0 1-1-1v-0.2a1 1 0 0 1 1-1z" />
      <path d="M4 6h0.01" />
    </svg>
  );
}

const ACTIONS: readonly PickerItem[] = [
  {
    id: NEW_PROJECT,
    label: "新規プロジェクト…",
    english: "New Project…",
    detail: "フォルダを作成して開く",
    glyph: <PlusGlyph />,
  },
  {
    id: CLONE_PROJECT,
    label: "プロジェクトをクローン…",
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
      <path d="M1.8 4.2a1 1 0 0 1 1-1h3l1.4 1.6h5a1 1 0 0 1 1 1v6a1 1 0 0 1-1 1h-9.4a1 1 0 0 1-1-1z" />
    </svg>
  );
}

/**
 * A row taken, held until everything it needs has been asked.
 *
 * The Command gesture puts a question *between* the row and the act, so the act
 * has to survive being asked something else. It is one value with the shape of
 * the three things this sheet can lead to, so the code that runs it reads the
 * same whether an agent was asked for or not.
 */
type Chosen =
  /** A Sidebar entry: selected, wherever it is. */
  | { readonly kind: "select"; readonly workspaceId: string }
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
      readonly place: WorkspacePlaceWire;
      readonly branch: string;
      readonly create: boolean;
    }
  /** No machine named yet: the destination is the next question. */
  | { readonly kind: "ssh-connect" };

export function WorkspacePicker({ onDismiss }: WorkspacePickerProps) {
  // What this sheet is at the moment: the list, the agent question Command
  // adds in front of the act, or one of the two things the list can start. One
  // state, because they are one modal — the picker is not still standing
  // behind a form it opened.
  const [asking, setAsking] = useState<
    "pick" | "agent" | "new" | "clone" | "ssh-destination" | "ssh-folder"
  >("pick");
  /** The machine an SSH row named, while its folder is being asked for. */
  const [sshHost, setSshHost] = useState<string>();
  /** What was typed here, for whichever sheet is asked for next. */
  const [typedQuery, setTypedQuery] = useState("");
  /** The row Command took, waiting on the agent question. */
  const [chosen, setChosen] = useState<Chosen>();
  /** The Agent the answer to that question named, once there is one. */
  const [withAgent, setWithAgent] = useState<AgentLaunchWire>();
  const {
    pickerCandidates,
    pickerBusy,
    pickerSourceCount,
    startWorkspacePicker,
    cancelWorkspacePicker,
    selectWorkspacePicker,
    chooseWorkspaceFolder,
    openSshWorkspace,
    listSelectionBranches,
    openBranchWorkspace,
    reportFailure,
    state,
    dispatch,
  } = usePicker();

  // The Sidebar's entries, from the projection this page already has; none
  // before the first one arrives.
  const snapshot = state?.status === "ready" ? state.snapshot : undefined;
  const sidebarItems = useMemo(
    () => (snapshot === undefined ? [] : sidebarEntryItems(snapshot)),
    [snapshot],
  );
  const openRoots = useMemo(
    () =>
      snapshot === undefined ? new Set<string>() : openLocalRoots(snapshot),
    [snapshot],
  );

  // The selection's repository's branches, read once as the sheet opens:
  // the folders come from the sources as they are typed for, the branches
  // are one short local list, filtered here like the rest.
  const [branchList, setBranchList] = useState<BranchListWire>();
  useEffect(() => {
    let live = true;
    void Promise.resolve()
      .then(() => listSelectionBranches())
      .then(
        (list) => {
          if (live) setBranchList(list);
        },
        // Not a swallow: a repository git cannot list is a sheet of folders,
        // which is what it was before branches were offered.
        () => undefined,
      );
    return () => {
      live = false;
    };
  }, [listSelectionBranches]);
  const branches = useMemo(
    () => branchItems(branchList, Date.now()),
    [branchList],
  );
  // What is typed, for the New Branch row it may name.
  const [query, setQuery] = useState("");
  const newBranch = useMemo(
    () => newBranchItem(branchList, query),
    [branchList, query],
  );

  // The machines `~/.ssh/config` names, as rows in the same list as the
  // folders the local sources found — because to the person opening one they
  // are the same question, and two lists would be two places to look.
  const { hosts: sshHosts } = useSshHosts();

  /**
   * Everything any round of this sheet has found, in the order Settings put
   * its sources in.
   *
   * Not derived from `pickerCandidates`, which is one round's answer and is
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
  const [pool, setPool] = useState<readonly PoolItem[]>([]);
  useEffect(() => {
    if (pickerCandidates.length === 0) return;
    setPool((current) => {
      const byPath = new Map(current.map((item) => [item.id, item]));
      let changed = false;
      for (const candidate of pickerCandidates) {
        const known = byPath.get(candidate.path);
        if (known === undefined) {
          byPath.set(candidate.path, {
            id: candidate.path,
            label: candidate.label,
            // Main's, so the sheet ranks by what main matched: the path, and
            // the Sidebar's name for a folder that is open ("Scratch"). The
            // row still shows the folder's name (`label`).
            searchText: candidate.searchText,
            detail: candidate.missing ? (
              // The row is an offer to make it, so it says so where every
              // other row says where it is. A path that is not there yet,
              // shown as though it were, is a row that fails when chosen.
              <>
                <PathLabel path={candidate.path} /> — 未作成
              </>
            ) : (
              <PathLabel path={candidate.path} />
            ),
            glyph: <FolderGlyph />,
            sourceRank: candidate.sourceRank,
            missing: candidate.missing,
            worktree: candidate.worktree,
          });
          changed = true;
        } else if (candidate.sourceRank < known.sourceRank) {
          byPath.set(candidate.path, {
            ...known,
            sourceRank: candidate.sourceRank,
          });
          changed = true;
        }
      }
      return changed
        ? [...byPath.values()].sort(
            (left, right) => left.sourceRank - right.sourceRank,
          )
        : current;
    });
  }, [pickerCandidates]);

  const search = useCallback(
    (typed: string) => {
      setQuery(typed);
      void cancelWorkspacePicker().then(() => startWorkspacePicker(typed));
    },
    [cancelWorkspacePicker, startWorkspacePicker],
  );

  // An open that fails is said: main has drawn most of them already, and
  // `reportFailure` passes those over and raises the rest. Left unhandled,
  // the refusal was only an "Uncaught (in promise)" in the console.
  const finish = useCallback(
    (action?: () => Promise<unknown>) => {
      void cancelWorkspacePicker()
        .then(() => action?.())
        .catch(reportFailure)
        .finally(onDismiss);
    },
    [cancelWorkspacePicker, onDismiss, reportFailure],
  );

  // Leaving the list for a form ends the search behind it: nothing is going to
  // read its results, and a source left running would answer into nowhere.
  // What was typed travels with the question. Somebody who typed a name and
  // found no workspace by it, then took "Clone Project…", has already said
  // what they want — and the row they took is the one that said their typing
  // meant something. Handing the next sheet an empty field would ask them for
  // it twice.
  const ask = useCallback(
    (next: "new" | "clone", query: string) => {
      void cancelWorkspacePicker();
      setTypedQuery(query);
      setAsking(next);
    },
    [cancelWorkspacePicker],
  );

  /**
   * Do what the row said, now that nothing else is going to be asked.
   *
   * The profile is passed on rather than acted on: an agent needs a workspace,
   * and for two of these three the workspace does not exist yet. Handing it to
   * the call that opens is what makes "open it with this agent" one act, and
   * one that cannot half-happen.
   */
  const run = useCallback(
    (row: Chosen, agent: AgentLaunchWire | undefined) => {
      switch (row.kind) {
        case "select":
          // Going there, and starting the Agent in it when one was asked for:
          // it is open already, so there is nothing to wait on first.
          finish(async () => {
            await dispatch({
              type: "select_context",
              context: { kind: "workspace", workspaceId: row.workspaceId },
              reason: "explicit",
            });
            if (agent !== undefined)
              await dispatch({
                type: "request_create_agent",
                workspaceId: row.workspaceId,
                profileId: agent.profileId,
              });
          });
          return;
        case "open":
          finish(() => selectWorkspacePicker(row.path, row.create, agent));
          return;
        case "branch":
          finish(() =>
            openBranchWorkspace(row.place, row.branch, row.create, agent),
          );
          return;
        case "ssh-connect":
          void cancelWorkspacePicker();
          setAsking("ssh-destination");
          return;
        case "ssh": {
          // A destination with a folder in it is answered; one without still
          // needs the second question, which is a question and not an act, so
          // it is asked rather than finished.
          const { host, path } = row;
          if (path === undefined) {
            void cancelWorkspacePicker();
            setSshHost(host);
            setAsking("ssh-folder");
            return;
          }
          finish(() => openSshWorkspace(host, path, agent));
          return;
        }
        case "new":
        case "clone":
          ask(row.kind, row.query);
      }
    },
    [
      ask,
      cancelWorkspacePicker,
      dispatch,
      finish,
      openBranchWorkspace,
      openSshWorkspace,
      selectWorkspacePicker,
    ],
  );

  // The questions the Command gesture adds are questions, so they are counted:
  // the list is the first, the agent is the second, and the project sheets come
  // after whichever of those were asked.
  const projectStep = withAgent === undefined ? 2 : 3;
  if (asking === "new")
    return (
      <NewProjectSheet
        initialQuery={typedQuery}
        step={projectStep}
        withAgent={withAgent}
        onDismiss={onDismiss}
      />
    );
  if (asking === "clone")
    return (
      <CloneProjectSheet
        initialQuery={typedQuery}
        step={projectStep}
        withAgent={withAgent}
        onDismiss={onDismiss}
      />
    );
  if (asking === "ssh-destination")
    return (
      <SshDestinationSheet
        step={2}
        onChoose={(host, path) => {
          if (path !== undefined) {
            run({ kind: "ssh", host, path }, withAgent);
            return;
          }
          setSshHost(host);
          setAsking("ssh-folder");
        }}
        onCancel={() => {
          setAsking("pick");
        }}
      />
    );
  if (asking === "ssh-folder" && sshHost !== undefined)
    return (
      <SshFolderSheet
        host={sshHost}
        configured={sshHosts.find((host) => host.alias === sshHost)}
        step={projectStep}
        onChoose={(path) => {
          finish(() => openSshWorkspace(sshHost, path, withAgent));
        }}
        onCancel={() => {
          setSshHost(undefined);
          setAsking("pick");
        }}
      />
    );
  if (asking === "agent")
    return (
      <AgentProfilePicker
        title="新規エージェント"
        question={undefined}
        step={2}
        hint="エージェントはワークスペースを開いた後、そのルートで起動します。"
        // The Agent starts with the Workspace this opens, and that opening
        // starts one afresh: only the New rows, and no session to preview.
        sessionsIn={undefined}
        preview="none"
        onChoose={({ profileId }) => {
          if (chosen === undefined) {
            // This question is only ever asked with a row behind it. Standing
            // here without one means the two states disagree, and going on
            // would start an agent in a workspace nobody named.
            throw new Error("the agent question was asked with no row taken");
          }
          const launch = { profileId };
          setWithAgent(launch);
          run(chosen, launch);
        }}
        // One question back, which is the list — and the same list, because
        // the pool it is drawn from outlives the sheet that draws it.
        onCancel={() => {
          setChosen(undefined);
          setAsking("pick");
        }}
      />
    );

  const typedPath = typedPathItem(
    query,
    (path) => openRoots.has(path) || pool.some((item) => item.id === path),
  );
  // A folder a source names that is already a Sidebar entry is that entry.
  const newFolders = pool.filter((item) => !openRoots.has(item.id));

  return (
    <Picker
      preview="none"
      title="ワークスペースを開く"
      question={undefined}
      items={[
        ...sidebarItems,
        ...(typedPath === undefined ? [] : [typedPath]),
        ...newFolders,
        ...branches,
        ...(newBranch === undefined ? [] : [newBranch]),
        ...sshHostItems(sshHosts),
      ]}
      pinned={ACTIONS}
      busy={pickerBusy}
      emptyNoMatch="一致するワークスペースはありません。"
      // Two different things to say, and an empty list cannot tell them apart.
      // Somebody with no sources has not searched an empty machine — they have
      // not said where to look, which is the one thing DevHub cannot work out
      // for them, and the default configuration deliberately does not guess.
      emptyNoItems={
        pickerSourceCount === 0
          ? "ワークスペースのソースがありません。設定で追加できます。"
          : "設定したソースにワークスペースが見つかりません。"
      }
      onQueryChange={search}
      step={1}
      // The alternate choice's keys as the person bound them; no keys, no hint.
      note={withAgentNote()}
      onChoose={(choice) => {
        // What the row means, in the same terms whichever row it was — so the
        // modifier is read once, here, rather than by each of the three things
        // a row can lead to.
        if (choice.id === OTHER_FOLDER) {
          // The native chooser is a question of its own, asked by the machine
          // rather than by DevHub, so the sheet gets out of its way first.
          finish(async () => {
            const path = await chooseWorkspaceFolder();
            // A folder the person picked in the native chooser is one that
            // exists; there is nothing to make.
            if (path) await selectWorkspacePicker(path, false);
          });
          return;
        }
        const alias = aliasFromRowId(choice.id);
        const create = choice.id.startsWith(NEW_BRANCH_ROW);
        const branch =
          branchList === undefined
            ? undefined
            : create
              ? choice.id.slice(NEW_BRANCH_ROW.length)
              : choice.id.startsWith(BRANCH_ROW)
                ? choice.id.slice(BRANCH_ROW.length)
                : undefined;
        const row: Chosen =
          branch !== undefined && branchList !== undefined
            ? { kind: "branch", place: branchList.place, branch, create }
            : choice.id === NEW_PROJECT
              ? { kind: "new", query: choice.query }
              : choice.id === CLONE_PROJECT
                ? { kind: "clone", query: choice.query }
                : choice.id === SSH_CONNECT
                  ? { kind: "ssh-connect" }
                  : choice.id.startsWith(SIDEBAR_ROW)
                    ? {
                        kind: "select",
                        workspaceId: choice.id.slice(SIDEBAR_ROW.length),
                      }
                    : alias !== undefined
                      ? { kind: "ssh", host: alias }
                      : {
                          kind: "open",
                          path: choice.id.startsWith(TYPED_PATH_ROW)
                            ? choice.id.slice(TYPED_PATH_ROW.length)
                            : choice.id,
                          // Only a row that said it is missing may make a folder, and
                          // the row said it because the source it came from said so.
                          // Nothing here decides it, and nothing here looks at the disk
                          // to second-guess it.
                          create:
                            pool.find((item) => item.id === choice.id)
                              ?.missing ?? false,
                        };
        if (choice.alternate) {
          void cancelWorkspacePicker();
          setChosen(row);
          setAsking("agent");
          return;
        }
        run(row, undefined);
      }}
      onCancel={() => {
        finish();
      }}
    />
  );
}
