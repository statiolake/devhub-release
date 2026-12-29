/**
 * Open Quickly, for workspaces.
 *
 * The control is `Picker`; this is the source behind it. It answers one
 * question — a Sidebar entry, or a new one — Sidebar first. Every Workspace the
 * Sidebar lists is a row, whatever machine it is on, and choosing it selects
 * it; it never opens anything. Below them are the new ones: the folders the
 * sources in `settings.toml` find, streamed as each one answers (less the ones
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

import { goTo } from "../../../model/intents";
import { grouped } from "../../../model/amounts";
import { NO_WORKSPACE_SOURCES } from "../../../model/settingsSections";
import { NEW_AGENT_LABEL } from "../../../model/agentProfile";
import { snapshotIn, workspaceById } from "../../../ipc/snapshotReading";
import { onThisMac } from "../../../model/location";
import { useReading } from "../../useReading";
import { useCallback, useMemo, useState } from "react";
import { usePicker } from "../../picker/PickerContext";
import { AgentProfilePicker } from "./AgentProfilePicker";
import { Picker, type PickerItem } from "./Picker";
import { CloneProjectSheet, NewProjectSheet } from "./ProjectSheets";
import { SshDestinationSheet, SshFolderSheet, useSshHosts } from "./SshSheets";
import type {
  BranchListWire,
  AgentToStart,
} from "../../../ipc/workspaceOpening";
import { isHomeOrAbsolutePath } from "../../../model/homePath";
import { placeKeys } from "../../../editor/page/personKeymap";
import {
  ACTIONS,
  type ChosenAct,
  OTHER_FOLDER,
  branchItems,
  sshHostRows,
  newBranchItem,
  openLocalRoots,
  sidebarEntryItems,
  useCandidatePool,
} from "./workspacePickerRows";

/** What the alternate choice and the completion do here, under their keys. */
function keysNote(): string | undefined {
  const said = (
    [
      ["alternate", "エージェント付きで開く"],
      ["complete", "パスを入力欄に入れて中へ進む"],
    ] as const
  ).flatMap(([id, does]) => {
    const keys = placeKeys("picker", id);
    return keys === undefined ? [] : [`${keys} ${does}`];
  });
  return said.length === 0 ? undefined : said.join("　");
}

export interface WorkspacePickerProps {
  readonly onDismiss: () => void;
}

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
  const [chosen, setChosen] = useState<ChosenAct>();
  /** The Agent the answer to that question named, once there is one. */
  const [withAgent, setWithAgent] = useState<AgentToStart>();
  const {
    workspaceSearch,
    selectWorkspacePicker,
    chooseWorkspaceFolder,
    openSshWorkspace,
    listSelectionBranches,
    openBranchWorkspace,
    reportFailure,
    state,
    dispatch,
  } = usePicker();
  const { start: startSearch, cancel: cancelSearch } = workspaceSearch;

  // The Sidebar's entries, from the projection this page already has; none
  // before the first one arrives.
  const snapshot = snapshotIn(state);
  const sidebarItems = useMemo(
    () => (snapshot === undefined ? [] : sidebarEntryItems(snapshot)),
    [snapshot],
  );
  const chosenWorkspace =
    chosen?.kind === "select"
      ? workspaceById(snapshot, chosen.workspaceId)
      : undefined;
  /** The Agent asked about would run on this machine. */
  const runsHere =
    chosen !== undefined &&
    (chosen.kind === "branch"
      ? chosen.place.kind === "local"
      : chosen.kind === "select"
        ? chosenWorkspace !== undefined && onThisMac(chosenWorkspace)
        : chosen.kind !== "ssh" && chosen.kind !== "ssh-connect");
  const openRoots = useMemo(
    () =>
      snapshot === undefined ? new Set<string>() : openLocalRoots(snapshot),
    [snapshot],
  );

  // The selection's repository's branches, read once as the sheet opens:
  // the folders come from the sources as they are typed for, the branches
  // are one short local list, filtered here like the rest.
  const [branchList, setBranchList] = useState<BranchListWire>();
  const branchReading = useReading(listSelectionBranches, setBranchList);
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
  const { hosts: sshHosts, failure: sshUnread } = useSshHosts();

  const pool = useCandidatePool(workspaceSearch.candidates);

  const search = useCallback(
    (typed: string) => {
      setQuery(typed);
      void cancelSearch().then(() => startSearch(typed));
    },
    [cancelSearch, startSearch],
  );

  // An open that fails is said: main has drawn most of them already, and
  // `reportFailure` passes those over and raises the rest. Left unhandled,
  // the refusal was only an "Uncaught (in promise)" in the console.
  const finish = useCallback(
    (action?: () => Promise<unknown>) => {
      void cancelSearch()
        .then(() => action?.())
        .catch(reportFailure)
        .finally(onDismiss);
    },
    [cancelSearch, onDismiss, reportFailure],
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
      void cancelSearch();
      setTypedQuery(query);
      setAsking(next);
    },
    [cancelSearch],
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
    (row: ChosenAct, agent: AgentToStart | undefined) => {
      switch (row.kind) {
        case "select":
          // Going there, and starting the Agent in it when one was asked for:
          // it is open already, so there is nothing to wait on first.
          finish(async () => {
            await dispatch(
              goTo({ kind: "workspace", workspaceId: row.workspaceId }),
            );
            // Its start is its pane's to say, and nothing here waits for it.
            if (agent !== undefined)
              void dispatch({
                type: "create_agent",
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
            openBranchWorkspace(
              row.place,
              row.branch,
              row.create,
              agent,
              row.listed,
            ),
          );
          return;
        case "ssh-connect":
          void cancelSearch();
          setAsking("ssh-destination");
          return;
        case "ssh": {
          // A destination with a folder in it is answered; one without still
          // needs the second question, which is a question and not an act, so
          // it is asked rather than finished.
          const { host, path } = row;
          if (path === undefined) {
            void cancelSearch();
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
      cancelSearch,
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
        onChoose={({ host, path }) => {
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
        title={NEW_AGENT_LABEL}
        question={undefined}
        step={2}
        hint="エージェントはワークスペースを開いた後、そのルートで起動します。"
        // The Agent starts with the Workspace this opens, and that opening
        // starts one afresh: only the New rows, and no session to preview.
        sessionsIn={undefined}
        onThisMachine={runsHere}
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

  // A folder found that is already a Sidebar entry is that entry; one to be
  // made is offered for the path that was typed, not for a part of it.
  // While what is typed may still become a folder that is there, making one
  // comes last (`PickerItem.creates`): Return never makes a fragment.
  const typed = query.trim().toLowerCase();
  const becomes = (item: PickerItem) =>
    item.names?.some((name) => name.toLowerCase().includes(typed)) === true;
  const found = pool.filter(
    (item) => item.forQuery === undefined && !openRoots.has(item.id),
  );
  const creates = found.some(becomes) || sidebarItems.some(becomes);
  const newFolders = [
    ...found,
    ...pool
      .filter((item) => item.forQuery === query.trim())
      .map((item) => ({ ...item, creates })),
  ];

  return (
    <Picker
      preview="none"
      title="ワークスペースを開く"
      question={undefined}
      items={[
        ...sidebarItems,
        ...newFolders,
        ...branches,
        ...(newBranch === undefined ? [] : [newBranch]),
        ...sshHostRows(sshHosts),
      ]}
      pinned={
        chooseWorkspaceFolder === undefined
          ? ACTIONS.filter(({ leadsTo }) => leadsTo !== OTHER_FOLDER)
          : ACTIONS
      }
      waiting={workspaceSearch.busy ? "ワークスペースを検索中…" : undefined}
      emptyNoMatch={
        isHomeOrAbsolutePath(query.trim())
          ? "このパスにフォルダはありません。"
          : "一致するワークスペースはありません。"
      }
      // Two different things to say, and an empty list cannot tell them apart.
      // Somebody with no sources has not searched an empty machine — they have
      // not said where to look, which is the one thing DevHub cannot work out
      // for them, and the default configuration deliberately does not guess.
      emptyNoItems={
        workspaceSearch.sourceCount === 0
          ? `${NO_WORKSPACE_SOURCES}。設定で追加できます。`
          : "設定したソースにワークスペースが見つかりません。"
      }
      onQueryChange={search}
      step={1}
      // Why the list is short comes before the alternate choice's keys (as the
      // person bound them; no keys, no hint).
      note={
        [
          workspaceSearch.unanswered,
          branchReading.failure === undefined
            ? undefined
            : `ブランチを読めませんでした: ${branchReading.failure}`,
          sshUnread === undefined
            ? undefined
            : `SSH の設定を読めませんでした: ${sshUnread}`,
          workspaceSearch.leftOut > 0
            ? `ほかに ${grouped(workspaceSearch.leftOut)} 件あります。名前を入力して絞り込むと表示されます。`
            : undefined,
        ]
          .filter((one) => one !== undefined)
          .join(" ") || keysNote()
      }
      onChoose={(choice) => {
        // What the row means, in the same terms whichever row it was — so the
        // modifier is read once, here, rather than by each of the three things
        // a row can lead to.
        const { leadsTo } = choice.row;
        if (leadsTo === OTHER_FOLDER) {
          // The native chooser is a question of its own, asked by the machine
          // rather than by DevHub, so the sheet gets out of its way first.
          finish(async () => {
            const path = await chooseWorkspaceFolder?.();
            // A folder the person picked in the native chooser is one that
            // exists; there is nothing to make.
            if (path) await selectWorkspacePicker(path, false);
          });
          return;
        }
        const row = leadsTo(choice.query);
        if (choice.alternate) {
          void cancelSearch();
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
