/** Agents, for tests that are not about launching one. */

import { aPromptCache } from "./usage.testKit.js";
import { NO_META, type AgentMeta } from "./agentMeta.js";
import type { AppModel } from "./appModel.js";
import { Agent } from "./agent.js";
import {
  AgentProfile,
  type AgentPresentation,
  type AgentProfileKind,
} from "./agentProfile.js";
import type { AgentFailure } from "./agentFailure.js";
import {
  agentProfileId,
  type AgentId,
  type AgentProfileId,
  type WorkspaceId,
  type SessionId,
} from "./ids.js";
import type {
  AgentInjection,
  AgentRoundReading,
  AgentStanding,
  AgentStop,
  TurnFor,
} from "./agentReading.js";
import type { AgentStatus, UnreadReason } from "./agentStatus.js";
import type { Close } from "./close.js";
import type { PermissionAsk, QuestionAsk } from "./conversationReadings.js";
import type { PromptCache } from "./usage.js";

/** Profiles as a person has them: Claude Code, Codex, and a program of their own. */
export const claude = AgentProfile.create(
  agentProfileId("claude"),
  "Claude",
  "claude",
  "claude",
);
export const codex = AgentProfile.create(
  agentProfileId("codex"),
  "Codex",
  "codex",
  "codex",
);
export const mine = AgentProfile.create(
  agentProfileId("mine"),
  "Mine",
  "custom",
  "my-agent",
);

/** An Agent that has started, added as `AppModel.addAgent` adds one. */
export function addRunningAgent(
  model: AppModel,
  ...added: Parameters<AppModel["addAgent"]>
): void {
  model.addAgent(...added);
  const [, id, profile] = added;
  model.agentLaunched(id, profile);
}

/**
 * What a test says of an Agent (`agentAs`); what it leaves out is a managed
 * Claude Agent's at its prompt, named by a person. Ids are any words.
 */
export interface AgentSaid
  extends Partial<Omit<AgentRoundReading, "injection">>,
    Partial<Omit<AgentInjection, "coming">> {
  readonly id: AgentId;
  readonly name?: string;
  /** False: the name is DevHub's own. */
  readonly named?: boolean;
  readonly workspaceId?: WorkspaceId;
  readonly kind?: AgentProfileKind;
  /** `tui`: the person's own command, where no `kind` is said. */
  readonly presentation?: AgentPresentation;
  readonly args?: readonly string[];
  /** The model its start chose (`AgentProfile.chosenModel`). */
  readonly chosenModel?: string;
  readonly profileId?: string;
  readonly managed?: boolean;
  readonly meta?: AgentMeta;
  readonly status?: AgentStatus;
  readonly close?: Close["kind"];
  readonly session?: SessionId;
  readonly unread?: UnreadReason;
  readonly failure?: AgentFailure;
  /** What it stands at (`standing`) where the test says no more than one of these. */
  readonly notRead?: boolean;
  readonly permission?: PermissionAsk;
  readonly question?: QuestionAsk;
  readonly stop?: AgentStop;
  readonly turnFor?: TurnFor;
  /** Words are on their way to it (`Agent.sending`): so where some are queued, unless the test says not. */
  readonly sending?: boolean;
  /** When its prompt cache was last written (`promptCacheWrittenAt`). */
  readonly cacheWrittenAt?: number;
}

/** A prompt cache last written at `at`. */
function cacheWritten(at: number): PromptCache {
  return aPromptCache({
    ttlSeconds: 300,
    ttlKnown: true,
    expiresAt: at + 300_000,
    requests: 1,
  });
}

/** The Agent a test says, standing in no model. */
export function agentAs(said: AgentSaid): Agent {
  const {
    id,
    name = `agent ${id.slice(0, 2)}`,
    named = true,
    workspaceId = "w",
    presentation = "gui",
    kind = presentation === "gui" ? "claude" : "custom",
    args = [],
    chosenModel,
    profileId = kind,
    managed = true,
    meta = NO_META,
    unread,
  } = said;
  const agent = Agent.restore({
    id: id,
    workspaceId: workspaceId as WorkspaceId,
    profile: AgentProfile.create(
      profileId as AgentProfileId,
      // Not a person's name, it is its profile's.
      named ? kind : name,
      kind,
      kind,
      args,
      new Map(),
      chosenModel,
    ),
    ordinal: 1,
    ...(named ? { givenName: name } : {}),
    meta,
    // A terminal kept managed from before one was refused is restored so.
    managed,
    ...(unread === undefined ? {} : { unread }),
  });
  if (said.close === "running" || said.close === "failed") agent.beginClose();
  if (said.close === "failed")
    agent.closeFailed({ step: "agents", diagnostic: "cleanup_failed" });
  readAs(agent, said);
  return agent;
}

/** How its conversation stands, for its status and what the test says it stands at. */
function standingAs({
  presentation,
  status = "idle",
  notRead,
  permission,
  question,
  stop,
  turnFor,
}: AgentSaid): AgentStanding | undefined {
  const stopped = stop === undefined ? {} : { stop };
  const turn = turnFor === undefined ? {} : { turnFor };
  if (notRead === true) return { at: "unread", ...stopped };
  if (presentation === "tui" || (status === "unknown" && stop === undefined))
    return undefined;
  if (permission !== undefined || question !== undefined)
    return {
      at: "asked",
      ...(permission === undefined ? {} : { permission }),
      ...(question === undefined ? {} : { question }),
      ...turn,
    };
  if (stop !== undefined) return { at: "rest", stop };
  if (turnFor !== undefined || status === "working")
    return { at: "turn", ...turn };
  if (status === "waiting") return { at: "asked" };
  return { at: status === "background" ? "background" : "rest" };
}

/** A round reads `agent` as the test says it now. */
function readAs(agent: Agent, said: AgentSaid): void {
  const {
    id: _id,
    name: _name,
    named: _named,
    workspaceId: _workspaceId,
    presentation: _presentation,
    kind: _kind,
    args: _args,
    chosenModel: _chosenModel,
    profileId: _profileId,
    managed: _managed,
    meta: _meta,
    close: _close,
    unread: _unread,
    status = "idle",
    session,
    failure,
    cacheWrittenAt,
    queued = 0,
    sending = queued > 0,
    failed,
    written,
    silentSince,
    loopAt,
    notRead: _notRead,
    permission: _permission,
    question: _question,
    stop: _stop,
    turnFor: _turnFor,
    standing = standingAs(said),
    ...reading
  } = said;
  agent.setStatus(status);
  if (session !== undefined) agent.setSession(session);
  agent.observe({
    activity: undefined,
    ...(cacheWrittenAt === undefined
      ? {}
      : { promptCache: cacheWritten(cacheWrittenAt) }),
    ...reading,
    ...(standing === undefined ? {} : { standing }),
    injection: {
      queued,
      ...(failed === undefined ? {} : { failed }),
      ...(written === undefined ? {} : { written }),
      ...(silentSince === undefined ? {} : { silentSince }),
      ...(sending ? { coming: true as const } : {}),
      ...(loopAt === undefined ? {} : { loopAt }),
    },
  });
  if (failure !== undefined) agent.fail(failure);
}

/**
 * The open Agents a test says, each the same Agent for as long as it is said:
 * a round reads it as it is said now. One said to be somewhere else, of
 * another CLI or name, or closing, is another.
 */
export class SaidAgents {
  readonly #open = new Map<string, { is: string; agent: Agent }>();

  as(said: readonly AgentSaid[]): readonly Agent[] {
    const agents = said.map((one) => this.one(one));
    for (const id of [...this.#open.keys()])
      if (!said.some((one) => one.id === id)) this.#open.delete(id);
    return agents;
  }

  /** The Agent said to be `one`, as it is said now. */
  one(one: AgentSaid): Agent {
    const is = JSON.stringify([
      one.name,
      one.workspaceId,
      one.kind,
      one.presentation,
      one.managed,
      one.meta,
      one.args,
      one.close,
    ]);
    const was = this.#open.get(one.id);
    if (was?.is === is) {
      readAs(was.agent, one);
      return was.agent;
    }
    const agent = agentAs(one);
    this.#open.set(one.id, { is, agent });
    return agent;
  }

  agent(id: string): Agent | undefined {
    return this.#open.get(id)?.agent;
  }
}
