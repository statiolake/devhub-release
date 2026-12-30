/**
 * Automatic actions: a Smart Button an Agent presses for itself
 * (`docs/agent-gui.md`, "Automatic actions", says when each is sent).
 *
 * Which are on is the Agent's (`Agent.automaticActions`) and not the settings
 * file's: it is a standing instruction to one Agent about one piece of work.
 *
 * Each is sent once per event, not once per poll, because the condition goes on
 * holding: the review threads stay unresolved after the Agent has answered
 * them, CI stays red until the next run has finished. Firing whenever it held
 * and the Agent was idle would send the same sentence after every turn, for
 * ever.
 */

import type { ConfiguredAgentAction } from "./configTables/agentActions.js";
import { agentTurnDone } from "./agentStatus.js";
import type { AgentId } from "./ids.js";
import type { Agent } from "./agent.js";
import {
  smartButtonTriggers,
  type AgentActionTrigger,
  type SmartButtonRepository,
} from "./agentActions.js";
import { isOneOf } from "./oneOf.js";

/**
 * Only the triggers that stand for something happening to the work from
 * outside, or for a step that follows every turn the same way. Opening a pull
 * request and readying a draft are decisions about when the work is done, and a
 * branch is without a pull request from its first commit, so firing those on
 * their condition would make the decision for the person the moment it could be
 * made.
 */
export const AUTOMATIC_TRIGGERS = [
  "commit",
  "push",
  "unresolved_review_comments",
  "ci_failing",
] as const satisfies readonly AgentActionTrigger[];

export type AutomaticTrigger = (typeof AUTOMATIC_TRIGGERS)[number];

export function isAutomaticTrigger(
  trigger: AgentActionTrigger,
): trigger is AutomaticTrigger {
  return isOneOf(AUTOMATIC_TRIGGERS, trigger);
}

export interface AgentAtRepository {
  readonly agent: Agent;
  readonly repository: SmartButtonRepository | undefined;
}

export type AutomaticActionChoice = Pick<
  ConfiguredAgentAction,
  "id" | "trigger"
>;

export interface AutomaticFiring {
  readonly agentId: AgentId;
  readonly actionId: string;
  readonly trigger: AgentActionTrigger;
}

interface TriggerState {
  holding: boolean;
  episode: number;
  /** The most unresolved review threads seen in this episode. */
  count: number;
  /** The pull request the condition is about, for the two that are. */
  pullRequest: number | undefined;
  /** The event last sent or answered, by `eventKey`. */
  handled: string | undefined;
}

export class AutomaticActions {
  readonly #states = new Map<AgentId, Map<AgentActionTrigger, TriggerState>>();
  readonly #ticked = new Map<AgentId, ReadonlySet<string>>();

  /**
   * Read every Agent's repository again, and say what to send. Cheap enough to
   * be called more often than what it reads has moved: it remembers, and says
   * each event once.
   */
  observe(
    agents: readonly AgentAtRepository[],
    actions: readonly AutomaticActionChoice[],
  ): readonly AutomaticFiring[] {
    const firings: AutomaticFiring[] = [];
    const present = new Set<AgentId>(agents.map(({ agent }) => agent.id));
    for (const id of [...this.#states.keys()]) {
      if (!present.has(id)) {
        this.#states.delete(id);
        this.#ticked.delete(id);
      }
    }
    for (const one of agents) {
      const { agent } = one;
      const keys = this.#advance(one);
      const ticked = new Set(agent.automaticActions);
      const before = this.#ticked.get(agent.id) ?? new Set<string>();
      this.#ticked.set(agent.id, ticked);
      // A box ticked just now: the event standing at this moment, if any,
      // is news to it and is sent once, like any other.
      for (const actionId of ticked) {
        if (before.has(actionId)) continue;
        const trigger = actions.find(
          (action) => action.id === actionId,
        )?.trigger;
        if (trigger === undefined || !isAutomaticTrigger(trigger)) continue;
        this.#state(agent.id, trigger).handled = undefined;
      }
      if (!agentTurnDone(agent.status) || agent.reading.injection.queued > 0)
        continue;
      for (const trigger of AUTOMATIC_TRIGGERS) {
        const key = keys.get(trigger);
        const state = this.#state(agent.id, trigger);
        if (key === undefined || key === state.handled) continue;
        const chosen = actions.filter(
          (action) => action.trigger === trigger && ticked.has(action.id),
        );
        if (chosen.length === 0) continue;
        state.handled = key;
        for (const action of chosen) {
          firings.push({
            agentId: agent.id,
            actionId: action.id,
            trigger,
          });
        }
        break;
      }
    }
    return firings;
  }

  /**
   * A person sent this trigger's action themselves: the event standing now has
   * been answered.
   */
  answered(agentId: AgentId, trigger: AgentActionTrigger): void {
    if (!isAutomaticTrigger(trigger)) return;
    const state = this.#state(agentId, trigger);
    if (state.holding) state.handled = eventKey(trigger, state);
  }

  /**
   * Each automatic trigger's current event for this Agent (`eventKey`), if it
   * holds.
   */
  #advance({
    agent,
    repository,
  }: AgentAtRepository): ReadonlyMap<AgentActionTrigger, string> {
    const keys = new Map<AgentActionTrigger, string>();
    // Nothing read about the repository yet, or not any more. Reading it as
    // "nothing holds" would end each episode, and the next reading would begin
    // another and send its action again.
    if (repository === undefined) {
      for (const trigger of AUTOMATIC_TRIGGERS) {
        const state = this.#state(agent.id, trigger);
        if (state.holding) keys.set(trigger, eventKey(trigger, state));
      }
      return keys;
    }
    // "idle" whatever the Agent is doing: an event that happens while it works
    // is sent once it is idle.
    const holding = new Set(smartButtonTriggers("idle", repository));
    const pullRequest = repository.pullRequest?.number;
    for (const trigger of AUTOMATIC_TRIGGERS) {
      const state = this.#state(agent.id, trigger);
      // Another pull request is another event, even with no reading between
      // the two in which the condition did not hold.
      const about =
        trigger === "unresolved_review_comments" || trigger === "ci_failing"
          ? pullRequest
          : undefined;
      if (state.holding && state.pullRequest !== about) state.holding = false;
      state.pullRequest = about;
      if (!holding.has(trigger)) {
        state.holding = false;
        state.count = 0;
        continue;
      }
      if (!state.holding) {
        state.holding = true;
        state.episode += 1;
        state.count = 0;
      }
      if (trigger === "unresolved_review_comments") {
        const conversations = repository.pullRequest?.pull?.conversations;
        const count =
          (conversations?.unresolved ?? 0) + (conversations?.uncounted ?? 0);
        state.count = Math.max(state.count, count);
      }
      keys.set(trigger, eventKey(trigger, state));
    }
    return keys;
  }

  #state(agentId: AgentId, trigger: AgentActionTrigger): TriggerState {
    let states = this.#states.get(agentId);
    if (states === undefined) {
      states = new Map();
      this.#states.set(agentId, states);
    }
    let state = states.get(trigger);
    if (state === undefined) {
      state = {
        holding: false,
        episode: 0,
        count: 0,
        pullRequest: undefined,
        handled: undefined,
      };
      states.set(trigger, state);
    }
    return state;
  }
}

/**
 * Which event a holding condition is: its episode, and for review comments the
 * most threads that were unresolved in it, so threads being resolved is no
 * news.
 */
function eventKey(trigger: AgentActionTrigger, state: TriggerState): string {
  return trigger === "unresolved_review_comments"
    ? `${String(state.episode)}:${String(state.count)}`
    : String(state.episode);
}
