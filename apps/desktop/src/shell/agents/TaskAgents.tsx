/**
 * A task's Agents as the board draws them, with the Workspaces they work in:
 * a chip each, and the end of a direct talk beside its Agent's.
 */

import { busyMarks } from "../components/busyMarks";
import type { AgentId, WorkspaceId } from "../../model/ids";
import { TASK_WORKSPACE_KEY } from "../../model/extensions/manifest";
import type { TaskAgentWire, TaskWire } from "../../ipc/orchestratorBoard";
import { useAgentsPart } from "./AgentsContext";
import { shownAgents } from "../../ipc/taskPlaces";
import type { TaskWorkspace } from "./taskPlaces";
import { createContext, Fragment, useContext, useState } from "react";
import {
  DIRECT_TALK,
  DIRECT_TALK_END,
  DIRECT_TALK_STATE,
  HOLDS_THE_REST,
} from "../../model/directTalk";
import { shellBridge } from "../window/bridge";
import { BusyGlyph } from "../components/BusyGlyph";
import { agentStatusWord } from "../../model/agentStatus";
import { TASK_MEMBER } from "../../model/taskMember";
import { PlaceChip, PlaceChipFacts } from "../components/PlaceChip";
import { CLOSING_WORD, stoppedSaid } from "../../model/stoppedAgent";

export interface TaskPlaceChipsProps {
  readonly task: TaskWire;
  /** `useTaskWorkspaces`. */
  readonly workspaces: readonly TaskWorkspace[];
  /** An open question's agent. */
  readonly contact: AgentId | undefined;
  /** `TASK_WORKSPACE_KEY` selects the first Workspace (the task's popover's own key). */
  readonly shortcut?: boolean;
  readonly onFocusAgent: (agentId: AgentId) => void;
  readonly onFocusWorkspace: (workspaceId: WorkspaceId) => void;
}

/**
 * Where a task is worked, as chips for its page and its popover: its agents
 * (`shownAgents`), beside each the end of a direct talk with it and the
 * Workspace it is in, which is selected as the sidebar does. A Workspace no
 * agent of it is in comes first.
 */
export function TaskPlaceChips({
  task,
  workspaces,
  contact,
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
            member={agent.agentId === task.memberAgentId}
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
 * The person talks with a task's agent directly (`TaskAgentWire.directTalk`):
 * said beside its pill, with the end of it — the switch on its conversation's
 * status bar turned off (`DirectTalk.setDirectTalk`), after which
 * the held deliveries go and the leader catches up (`direct_talk`). Unlike
 * the switch, it does not send the composer's words, which are not in view
 * here: they stay, and main says so in a notice (`endDirectTalk`).
 */
function EndDirectTalk({ agent }: { readonly agent: TaskAgentWire }) {
  const reportFailure = useAgentsPart("reportFailure");
  const [ending, setEnding] = useState(false);
  return (
    <button
      type="button"
      className="mac-button"
      data-size="small"
      disabled={ending}
      {...busyMarks(ending)}
      title={`${agent.name} と${DIRECT_TALK_STATE}: ${HOLDS_THE_REST}。終了しても入力欄の文は送らない。`}
      onClick={() => {
        setEnding(true);
        shellBridge()
          .endDirectTalk(agent.agentId)
          .catch((error: unknown) => {
            reportFailure(error);
          })
          .finally(() => {
            setEnding(false);
          });
      }}
    >
      <BusyGlyph>{DIRECT_TALK_END}</BusyGlyph>
    </button>
  );
}

/**
 * The model and the effort an Agent runs on, as its pill's facts, in the
 * words its conversation's pickers show (`TaskAgentWire.runs`): the model
 * first, so the effort gives way first. A CLI with no effort says the
 * model alone; nothing known says nothing.
 */
export function runsFacts(runs: TaskAgentWire["runs"]): readonly string[] {
  return RUNS_ON.flatMap(([, part]) => runs?.[part] ?? []);
}

const RUNS_ON = [
  ["モデル", "model"],
  ["Effort", "effort"],
] as const;

/** The same, named, for a tooltip: where the pill is too small or cut. */
function runsTold(runs: TaskAgentWire["runs"]): string {
  return RUNS_ON.map(([name, part]) =>
    runs?.[part] === undefined ? "" : ` · ${name} ${runs[part]}`,
  ).join("");
}

/** How a task's Agent is over, or going: undefined while neither. */
function endWord(agent: TaskAgentWire): string | undefined {
  if (!agent.live) return stoppedSaid(agent.name, agent).brief;
  return agent.closing === true ? CLOSING_WORD : undefined;
}

/**
 * A task's agent on its node in the plan: the pill with room for its name
 * alone, and not pressed (the node is). The rest is its tooltip's.
 */
export function AgentMark({
  agent,
  status,
}: {
  readonly agent: TaskAgentWire;
  /** The mark its node draws of its status (`nodeAgentStatus`). */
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

/**
 * What opens a task's ended agent's conversation over the board
 * (`EndedConversation`): the board's, given to every pill under it.
 */
export const OpenEnded = createContext<(agent: TaskAgentWire) => void>(() => {
  throw new Error("a task's agent pill is drawn outside the board");
});

/**
 * A task's agent, as a pill: open, it jumps to it; stopped, it opens its
 * conversation as it ended, read without starting its CLI
 * (`EndedConversation`), where it can be resumed — `agent resume <id>`'s
 * path, the person's own act.
 */
export function AgentPill({
  agent,
  member,
  onFocusAgent,
}: {
  readonly agent: TaskAgentWire;
  /** The task's member (`TaskWire.memberAgentId`): marked 担当. */
  readonly member: boolean;
  readonly onFocusAgent: (agentId: AgentId) => void;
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
