/** A task's Agents as the board draws them, with the Workspaces they work in. */

import { isTaskMember } from "../../ipc/boardReading";
import { RUNS_ON } from "../../model/conversation";
import { AskButton } from "../components/AskButton";
import type { AgentId, WorkspaceId } from "../../model/ids";
import { TASK_WORKSPACE_KEY } from "../../model/extensions/manifest";
import type { TaskAgentWire, TaskWire } from "../../ipc/orchestratorBoard";
import { useAgentsPart } from "./AgentsContext";
import { shownAgents } from "../../ipc/taskPlaces";
import type { TaskWorkspace } from "./taskPlaces";
import { createContext, Fragment, useContext } from "react";
import {
  DIRECT_TALK,
  DIRECT_TALK_END,
  DIRECT_TALK_STATE,
  HOLDING_THE_REST,
} from "../../model/directTalk";
import { shellBridge } from "../window/bridge";
import { agentStatusWord } from "../../model/agentStatus";
import { TASK_MEMBER } from "../../model/taskMember";
import { PlaceChip, PlaceChipFacts } from "../components/PlaceChip";
import { CLOSING_WORD, stoppedSaid } from "../../model/stoppedAgent";
import { SETTING_LABELS } from "../conversation/SettingPicker";

export interface TaskPlacePresses {
  /** A deliberate move. */
  readonly onFocusAgent: (agentId: AgentId) => void;
  readonly onFocusWorkspace: (workspaceId: WorkspaceId) => void;
}

export interface TaskPlaceChipsProps extends TaskPlacePresses {
  readonly task: TaskWire;
  /** `useTaskWorkspaces`. */
  readonly workspaces: readonly TaskWorkspace[];
  /** An open question's agent. */
  readonly contactId: AgentId | undefined;
  /** `TASK_WORKSPACE_KEY` selects the first Workspace (the task's popover's own key). */
  readonly shortcut?: boolean;
}

/**
 * Beside each Agent the Workspace it is in; a Workspace no agent of it is in
 * comes first.
 */
export function TaskPlaceChips({
  task,
  workspaces,
  contactId: contact,
  shortcut = false,
  onFocusAgent,
  onFocusWorkspace,
}: TaskPlaceChipsProps) {
  const workspaceChip = (workspace: TaskWorkspace) => {
    const key =
      shortcut && workspace === workspaces[0]
        ? `（${TASK_WORKSPACE_KEY}）`
        : "";
    return (
      <PlaceChip
        key={workspace.id}
        kind="workspace"
        label={`ワークスペース ${workspace.label}${key}`}
        keyshortcuts={key === "" ? undefined : TASK_WORKSPACE_KEY}
        title={`このワークスペースを選択（サイドバーと同じ）${key}`}
        onPress={() => {
          onFocusWorkspace(workspace.id);
        }}
      >
        <span className="mac-place-chip-name">{workspace.label}</span>
      </PlaceChip>
    );
  };
  return (
    <>
      {workspaces.filter((one) => one.beside === undefined).map(workspaceChip)}
      {shownAgents(task.agents, contact).map((agent) => (
        <Fragment key={agent.agentId}>
          <AgentPill
            agent={agent}
            member={isTaskMember(task, agent)}
            onFocusAgent={onFocusAgent}
          />
          {agent.directTalk === undefined ? null : (
            <EndDirectTalk agent={agent} />
          )}
          {workspaces
            .filter((one) => one.beside === agent.agentId)
            .map(workspaceChip)}
        </Fragment>
      ))}
    </>
  );
}

/**
 * The end of a direct talk, beside the pill of the agent it is with. Unlike the
 * switch of its conversation, it does not send the composer's words, which are
 * not in view here (`endDirectTalk`).
 */
function EndDirectTalk({ agent }: { readonly agent: TaskAgentWire }) {
  const reportFailure = useAgentsPart("reportFailure");
  return (
    <AskButton
      data-size="small"
      title={`${agent.name} と${DIRECT_TALK_STATE}: ${HOLDING_THE_REST}。終了しても入力欄の文は送らない。`}
      ask={() => shellBridge().endDirectTalk(agent.agentId)}
      failed={reportFailure}
    >
      {DIRECT_TALK_END}
    </AskButton>
  );
}

/**
 * In the words its conversation's pickers show (`TaskAgentWire.runs`): the
 * model first, so the effort gives way first.
 */
export function runsFacts(runs: TaskAgentWire["runs"]): readonly string[] {
  return RUNS_ON.flatMap((part) => runs?.[part] ?? []);
}

/** For a tooltip: where the pill is too small or cut. */
function runsTold(runs: TaskAgentWire["runs"]): string {
  return RUNS_ON.map((part) =>
    runs?.[part] === undefined
      ? ""
      : ` · ${SETTING_LABELS[part]} ${runs[part]}`,
  ).join("");
}

/** How a task's Agent is over, or going: undefined while neither. */
function endWord(agent: TaskAgentWire): string | undefined {
  if (!agent.live) return stoppedSaid(agent.name, agent).brief;
  return agent.closing === true ? CLOSING_WORD : undefined;
}

/**
 * On its node in the plan: the pill with room for its name alone, and not
 * pressed (the node is).
 */
export function AgentMark({
  agent,
  status,
}: {
  readonly agent: TaskAgentWire;
  /** `nodeAgentStatus`'s. */
  readonly status: TaskAgentWire["status"];
}) {
  const word =
    endWord(agent) ??
    (agent.status === undefined ? undefined : agentStatusWord(agent.status));
  return (
    <PlaceChip
      kind="agent"
      size="small"
      status={status}
      title={`${agent.name}${word === undefined ? "" : `: ${word}`}${runsTold(agent.runs)}`}
    >
      <span className="mac-place-chip-name">{agent.name}</span>
    </PlaceChip>
  );
}

/** The board's, given to every pill under it. */
export const OpenEnded = createContext<(agent: TaskAgentWire) => void>(() => {
  throw new Error("a task's agent pill is drawn outside the board");
});

/** `docs/orchestrator.md`, "A task's agent pill". */
export function AgentPill({
  agent,
  member,
  onFocusAgent,
}: {
  readonly agent: TaskAgentWire;
  readonly member: boolean;
  readonly onFocusAgent: TaskPlacePresses["onFocusAgent"];
}) {
  const openEnded = useContext(OpenEnded);
  const stopped = agent.live ? undefined : stoppedSaid(agent.name, agent);
  const sub = [member ? TASK_MEMBER : undefined, endWord(agent)]
    .filter((part) => part !== undefined)
    .join(" · ");
  return (
    <PlaceChip
      kind="agent"
      status={agent.status}
      title={`${member ? `${TASK_MEMBER}: ` : ""}${
        stopped === undefined
          ? `${agent.name} を表示 — ${DIRECT_TALK}する`
          : `会話を表示 — ${stopped.sentence}`
      }${runsTold(agent.runs)}`}
      onPress={() => {
        if (agent.live) onFocusAgent(agent.agentId);
        else openEnded(agent);
      }}
    >
      <span className="mac-place-chip-name">{agent.name}</span>
      <PlaceChipFacts facts={runsFacts(agent.runs)} />
      {sub === "" ? null : (
        <span
          className="mac-place-chip-sub"
          data-member={member ? "" : undefined}
        >
          {sub}
        </span>
      )}
    </PlaceChip>
  );
}
