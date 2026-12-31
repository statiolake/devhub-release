/**
 * Open Quickly, for workspaces: the source behind the `Picker`. The Sidebar's
 * entries come first.
 *
 * **What arrives is kept.** A query cannot be answered locally: a source can
 * only be asked, and a narrower query may reach rows the last one never
 * returned, so typing runs the search again. The rows already on screen are
 * still true, and clearing them for the length of a round trip would make the
 * list blink out on every keystroke, so the pool only ever grows for as long as
 * the sheet stands.
 *
 * **Command means "with an agent"**, on every row, so it is decided here rather
 * than per row. The profile travels with the opening as `withAgent`, and main
 * starts the agent on the far side of whatever had to happen first.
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
  // One state, because they are one modal: the picker is not still standing
  // behind a form it opened.
  const [asking, setAsking] = useState<
    "pick" | "agent" | "new" | "clone" | "ssh-destination" | "ssh-folder"
  >("pick");
  /** Set while its folder is being asked for. */
  const [sshHost, setSshHost] = useState<string>();
  const [typedQuery, setTypedQuery] = useState("");
  /** Set by Command, until the agent question is answered. */
  const [chosen, setChosen] = useState<ChosenAct>();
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

  const snapshot = snapshotIn(state);
  const sidebarItems = useMemo(
    () => (snapshot === undefined ? [] : sidebarEntryItems(snapshot)),
    [snapshot],
  );
  const chosenWorkspace =
    chosen?.kind === "select"
      ? workspaceById(snapshot, chosen.workspaceId)
      : undefined;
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

  // Read once as the sheet opens: the folders come from the sources as they are
  // typed for, the branches are one short local list, filtered here like the
  // rest.
  const [branchList, setBranchList] = useState<BranchListWire>();
  const branchReading = useReading(listSelectionBranches, setBranchList);
  const branches = useMemo(
    () => branchItems(branchList, Date.now()),
    [branchList],
  );
  const [query, setQuery] = useState("");
  const newBranch = useMemo(
    () => newBranchItem(branchList, query),
    [branchList, query],
  );

  // In the same list as the folders the local sources found: to the person
  // opening one they are the same question.
  const { hosts: sshHosts, failure: sshUnread } = useSshHosts();

  const pool = useCandidatePool(workspaceSearch.candidates);

  const search = useCallback(
    (typed: string) => {
      setQuery(typed);
      void cancelSearch().then(() => startSearch(typed));
    },
    [cancelSearch, startSearch],
  );

  // Main has said most failures already: `reportFailure` passes those over.
  const finish = useCallback(
    (action?: () => Promise<unknown>) => {
      void cancelSearch()
        .then(() => action?.())
        .catch(reportFailure)
        .finally(onDismiss);
    },
    [cancelSearch, onDismiss, reportFailure],
  );

  // Leaving the list for a form ends the search behind it: a source left
  // running would answer into nowhere.
  const ask = useCallback(
    (next: "new" | "clone", query: string) => {
      void cancelSearch();
      setTypedQuery(query);
      setAsking(next);
    },
    [cancelSearch],
  );

  const run = useCallback(
    (row: ChosenAct, agent: AgentToStart | undefined) => {
      switch (row.kind) {
        case "select":
          finish(async () => {
            await dispatch(
              goTo({ kind: "workspace", workspaceId: row.workspaceId }),
            );
            // Its start is its pane's to say, and nothing here waits for it.
            if (agent !== undefined)
              void dispatch({
                kind: "create_agent",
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

  // The questions the Command gesture adds are counted too.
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
        // The same list: the pool it is drawn from outlives the sheet that
        // draws it.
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
      preview={{ kind: "none" }}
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
      // Somebody with no sources has not searched an empty machine: they have
      // not said where to look, which the default configuration deliberately
      // does not guess.
      emptyNoItems={
        workspaceSearch.sourceCount === 0
          ? `${NO_WORKSPACE_SOURCES}。設定で追加できます。`
          : "設定したソースにワークスペースが見つかりません。"
      }
      onQueryChange={search}
      step={1}
      // Why the list is short comes before the keys.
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
        const { leadsTo } = choice.row;
        if (leadsTo === OTHER_FOLDER) {
          // The native chooser is asked by the machine rather than by DevHub,
          // so the sheet gets out of its way first.
          finish(async () => {
            const path = await chooseWorkspaceFolder?.();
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
