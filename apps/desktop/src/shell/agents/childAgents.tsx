/**
 * The Agents shown in a conversation as its subagents (`AgentWire.parent`):
 * an Agent's children (`agent child`), and the sessions DevHub starts for
 * itself on the orchestrator's behalf — a fork of it for one delivery, a gate
 * check, a text step.
 *
 * They have no row, no tab and no list of their own. This says of each what
 * a vendor's subagent says of itself (`ChildAgent`: its name, its state, its
 * conversation) and what its line among the background tasks says
 * (`BackgroundRow`), and `SubagentPanes` and `BackgroundTasks` draw them as
 * they draw a vendor's.
 *
 * A delivery that waits for a fork, one whose fork failed and one the main
 * leader carries itself have no Agent to open (`OrchestratorBoardWire.forks`):
 * a line each, with what can be done about it where Stop would be.
 */

import type { AgentId } from "../../model/ids";
import {
  NOT_STARTED_YET,
  whyNotStopped,
} from "../../model/conversationStanding";
import { useMemo, useRef, type ReactNode, type RefObject } from "react";
import type { AgentWire } from "../../ipc/appShell";
import type { OrchestratorBoardWire } from "../../ipc/orchestratorBoard";
import type { AgentFailureNotice } from "../../model/agentFailureNotice";
import { entryId, WORK_STATE_WORDS } from "../../model/conversation";
import { agentStatusWord, type AgentStatus } from "../../model/agentStatus";
import {
  agentOfFork,
  type FailedFork,
  forkWaitSaid,
  type Fork,
  type QueuedFork,
} from "../../model/forkWait";
import { ownMark } from "../components/sidebar/status";
import { workMark, type SaidStatus } from "../components/StatusMark";
import {
  PHASE_WORDS,
  TASK_KINDS,
  type BackgroundRow,
} from "../conversation/BackgroundTasks";
import type {
  NotStarted,
  ShownHere,
} from "../conversation/ConversationSurface";
import type { ChildAgent } from "../conversation/subagentLayout";
import { shellBridge } from "../window/bridge";
import { boardTitles, refText } from "./orchestratorTitles";

/**
 * What a conversation is drawn by: what of its Agent it draws, and what
 * `AgentPane` says of the Agent there. Nothing else of the Agent is in it, so
 * that nothing else of it draws the conversation again.
 */
export interface ConversationAgent
  extends Pick<
    AgentWire,
    | "id"
    | "workspaceId"
    | "name"
    | "billingVia"
    | "apiAsk"
    | "credentialQuestions"
  > {
  /** The CLI's name, for what `/resume` says about its sessions. */
  readonly cli: string;
  /** It has not started; undefined: it has. The same object while it says the same. */
  readonly notStarted: NotStarted | undefined;
  /** Its failure, as its page's notice says it. The same object while it says the same. */
  readonly notice: AgentFailureNotice | undefined;
  /**
   * Its Workspace is on this Mac, so a link to an HTML file it writes also
   * opens in a browser (`model/fileOpeners.ts`); on another machine, not.
   */
  readonly filesHere: boolean;
}

/**
 * An Agent shown in another's conversation: all that its place there is made
 * of (`childAgent`). What it is doing moment by moment is its line's alone
 * (`ShownWork`): every tool call of the conversation is drawn again when a
 * subagent of it changes.
 */
export interface ShownAgent
  extends ConversationAgent,
    Pick<AgentWire, "drawn" | "standing" | "launch" | "failure"> {
  /** Its name, what it names said by its title. */
  readonly title: string;
  /** Its delivery failed: it is here to be read, until somebody acts on it. */
  readonly failed: boolean;
}

/**
 * What is shown in a conversation besides its transcript: plain data, each
 * part of it the same object while it says the same (`useModel`).
 */
export interface ShownWork {
  /** The Agents, each with the delivery it handles, when it is a fork. */
  readonly agents: readonly {
    readonly agent: ShownAgent;
    readonly fork: Fork | undefined;
  }[];
  /** The deliveries no Agent of those handles. */
  readonly deliveries: readonly Fork[];
}

/**
 * What is shown in Agent `parent`'s conversation: `agents`, the ones whose
 * parent it is, and the board's deliveries, which are the main leader's. The
 * names say what they name by its title. Undefined: nothing.
 */
export function shownIn(
  parent: AgentId,
  agents: readonly Omit<ShownAgent, "title" | "failed">[],
  board: OrchestratorBoardWire | undefined,
): ShownWork | undefined {
  const titles = boardTitles(board);
  const forks = board?.orchestratorAgentId === parent ? board.forks : [];
  if (agents.length === 0 && forks.length === 0) return undefined;
  return {
    agents: agents.map((agent) => {
      const fork = forks.find((one) => agentOfFork(one) === agent.id);
      return {
        agent: {
          ...agent,
          title: refText(agent.name, titles),
          failed: fork?.state === "failed",
        },
        fork,
      };
    }),
    deliveries: forks
      .filter((fork) => !agents.some((one) => one.id === agentOfFork(fork)))
      .map((fork) => ({ ...fork, label: refText(fork.label, titles) })),
  };
}

/** How far a subagent is, by an Agent's status: it has not ended while it is there. */
const STATE: Readonly<Record<AgentStatus, ChildAgent["spawns"]["state"]>> = {
  working: "running",
  background: "running",
  waiting: "running",
  idle: "idle",
  unknown: "idle",
  error: "failed",
};

/** Its mark: a failure first (its delivery's, then its own), then that it asks the person. */
function childMark(
  agent: ShownAgent,
  own: SaidStatus,
  asking: boolean,
): SaidStatus {
  if (agent.failed) return workMark("failed");
  if (agent.drawn.status === "error")
    return { status: "failed", word: agentStatusWord("error") };
  return asking ? { status: "asking", word: agentStatusWord("waiting") } : own;
}

/** What an Agent shown here says of itself. */
export function childAgent(
  agent: ShownAgent,
  conversation: ChildAgent["conversation"],
  showRequest: ChildAgent["showRequest"],
): ChildAgent {
  const { status } = agent.drawn;
  // Nothing of it is unread: its parent says what is to be seen.
  const own = ownMark({
    launch: agent.launch,
    failure: agent.failure,
    drawn: { status, unread: undefined },
  });
  const asking =
    status === "waiting" || agent.credentialQuestions !== undefined;
  const state = agent.failed ? "failed" : STATE[status];
  const mark = childMark(agent, own, asking);
  return {
    kind: "agent",
    id: entryId(agent.id),
    spawns: { label: agent.title, state },
    mark,
    note: asking
      ? agentStatusWord("waiting")
      : state === "failed" ||
          (agent.launch === undefined && status === "working")
        ? undefined
        : own.word,
    asking,
    ended: false,
    conversation,
    showRequest,
  };
}

/** What a delivery that failed, or waits, can be told: where Stop would be. */
function deliveryActs(fork: QueuedFork | FailedFork): BackgroundRow["acts"] {
  const drop = {
    label: "取り消し",
    tip:
      fork.person === true
        ? "この配信を取り下げる: あなたの言葉なので、取り下げる前に確認する"
        : "この配信を取り下げる: どこにも送らず、取り下げとして記録する",
    run: () => shellBridge().dropOrchestratorFork(fork.key),
  };
  return fork.state === "queued"
    ? [drop]
    : [
        {
          label: "メインリーダーに渡す",
          tip: "このリーダーが処理していたものを今すぐメインリーダーに送る",
          run: () => shellBridge().routeOrchestratorFork(fork.key),
        },
        drop,
      ];
}

/** The line of an Agent shown here: a subagent's, that opens it. */
export function childRow(
  { agent, fork }: ShownWork["agents"][number],
  child: ChildAgent,
): BackgroundRow {
  const failed = child.spawns.state === "failed";
  const line = {
    id: agent.id,
    title: child.spawns.label,
    kind:
      child.note ??
      (failed
        ? child.mark.word
        : ((fork?.state === "working" ? fork.activity : undefined) ??
          TASK_KINDS.subagent.word)),
    phase: failed ? ("failed" as const) : ("running" as const),
    mark: child.mark,
    since:
      fork === undefined || fork.state === "queued"
        ? undefined
        : fork.startedAt,
    until: fork?.state === "failed" ? fork.endedAt : undefined,
    call: child.id,
  };
  if (fork?.state === "failed")
    return { ...line, detail: fork.failure.shown, acts: deliveryActs(fork) };
  const refused = whyNotStopped(agent);
  return {
    ...line,
    stop: {
      stoppable: refused === undefined ? true : { reason: refused },
      question: TASK_KINDS.subagent.stop,
      run: () => shellBridge().conversation.interrupt(agent.id),
    },
  };
}

/**
 * The line of a delivery to Agent `leader` that no Agent shown there handles:
 * nowhere to go.
 */
export function deliveryRow(fork: Fork, leader: AgentId): BackgroundRow {
  const line = {
    id: fork.key,
    title: fork.label,
    call: undefined,
  };
  switch (fork.state) {
    case "queued":
      return {
        ...line,
        kind: PHASE_WORDS.queued,
        phase: "queued",
        mark: { status: "idle", word: PHASE_WORDS.queued },
        since: fork.queuedAt,
        detail: forkWaitSaid(fork.held, Date.now()),
        acts: deliveryActs(fork),
      };
    case "failed":
      return {
        ...line,
        kind: WORK_STATE_WORDS.failed,
        phase: "failed",
        mark: workMark("failed"),
        since: fork.startedAt,
        until: fork.endedAt,
        detail: fork.failure.shown,
        acts: deliveryActs(fork),
      };
    case "starting":
    case "working":
      return {
        ...line,
        kind:
          fork.state === "starting"
            ? "開始中"
            : (fork.activity ?? WORK_STATE_WORDS.running),
        phase: "running",
        mark: workMark("running"),
        since: fork.startedAt,
        stop: {
          stoppable: {
            reason:
              fork.state === "working" && fork.agentId === leader
                ? "メインリーダー自身のターンです。入力欄の停止ボタンで停止します。"
                : NOT_STARTED_YET,
          },
          question: TASK_KINDS.subagent.stop,
          run: () => Promise.resolve(),
        },
      };
  }
}

/**
 * `shown`, as Agent `parent`'s conversation draws it: the same object while
 * `shown` is, and each Agent's part the same while its own is. `draw` is an
 * Agent's own conversation, in a subagent's place.
 */
export function useShownHere(
  parent: AgentId,
  shown: ShownWork | undefined,
  draw: (
    child: ShownAgent,
    hidden: boolean,
    ended: boolean,
    showRequest: RefObject<(() => void) | undefined>,
  ) => ReactNode,
): ShownHere | undefined {
  const held = useRef(
    new Map<
      string,
      {
        readonly agent: ShownAgent;
        readonly draw: typeof draw;
        readonly child: ChildAgent;
      }
    >(),
  );
  return useMemo(() => {
    const before = held.current;
    held.current = new Map(
      (shown?.agents ?? []).map(({ agent }) => {
        const last = before.get(agent.id);
        if (last?.agent === agent && last.draw === draw)
          return [agent.id, last];
        // The one its conversation, still drawn, has filled.
        const showRequest = last?.child.showRequest ?? { current: undefined };
        const child = childAgent(
          agent,
          (hidden, ended) => draw(agent, hidden, ended, showRequest),
          showRequest,
        );
        return [agent.id, { agent, draw, child }];
      }),
    );
    if (shown === undefined) return undefined;
    const children = [...held.current.values()].map((one) => one.child);
    return {
      agents: children,
      rows: [
        ...shown.agents.map((one, index) => childRow(one, children[index]!)),
        ...shown.deliveries.map((fork) => deliveryRow(fork, parent)),
      ],
    };
  }, [parent, shown, draw]);
}
