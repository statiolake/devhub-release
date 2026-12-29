/**
 * A fork of the main leader's session, as it is told outside the pool that
 * runs it (`ForkPool`), and what a delivery waiting for its leader turn waits
 * for, in words: in English where `orchestrator forks` prints it, in Japanese
 * to the person, on its line among the main leader's background tasks.
 */

import type { TaskId } from "./orchestrationIds.js";
import { clockTime } from "./clockTime.js";
import type { AgentId } from "./ids.js";
import type { Reason } from "./refusal.js";

/**
 * A fork DevHub made of the orchestrator's session for one delivery
 * (`main/orchestrator/forks.ts`). Made anew from the pool at each reading and
 * never kept: the pool alone says how a fork stands.
 */
export interface Fork {
  /** `fork-N`: what `routeOrchestratorFork` names it by. */
  readonly key: string;
  /** Its agent, while it has one: its transcript is shown in the leader's conversation. */
  readonly agentId?: AgentId;
  /** 「!12 の対応」. */
  readonly label: string;
  readonly state: "queued" | "starting" | "working" | "done" | "failed";
  /** The tasks it is about. */
  readonly tasks: readonly TaskId[];
  readonly queuedAt: number;
  readonly startedAt?: number;
  readonly endedAt?: number;
  /** Working: the tool it runs or the last line it wrote. */
  readonly activity?: string;
  /** Done: its summary, as the orchestrator is told it. */
  readonly summary?: string;
  /** Failed: why. */
  readonly failure?: Reason;
  /** Failed: whether the orchestrator itself has its delivery now. */
  readonly routed?: boolean;
  /** Failed or waiting: the person dropped it (取り消し), and it went nowhere. */
  readonly dropped?: boolean;
  /** The person's own words: dropped only when they confirm it. */
  readonly person?: boolean;
  /** The purpose it runs on, when one chose its profile (`gate_checker`). */
  readonly model?: string;
  /** Queued: why it does not start now (the pump's own reason). */
  readonly held?: ForkWait;
}

export type ForkWait =
  /** No profile can run a leader before `until` (ms since the epoch). */
  | { readonly kind: "no_profile"; readonly until: number }
  /** The Orchestrator's mode is off, and it goes only while it is on. */
  | { readonly kind: "mode_off" }
  /** This computer has no network, and a leader cannot run without one. */
  | { readonly kind: "no_network" }
  /** `running` leaders are all that may run at once: `cap`. */
  | {
      readonly kind: "slots_taken";
      readonly running: number;
      readonly cap: number;
    }
  /** A delivery about the same subject runs, or waits before it. */
  | { readonly kind: "same_subject" }
  /**
   * The first leader of the same conversation is writing its prompt cache:
   * it goes once that one's first response is in.
   */
  | { readonly kind: "prompt_cache" }
  /** The main leader's init turn, whose session it is forked from. */
  | { readonly kind: "leader_init" }
  /** Nothing: it starts now. */
  | { readonly kind: "starting" };

export function forkWaitEnglish(wait: ForkWait): string {
  switch (wait.kind) {
    case "no_profile":
      return `no profile can run a leader until ${new Date(wait.until).toISOString()}`;
    case "mode_off":
      return "the mode is off: it goes once the mode is on";
    case "no_network":
      return "this computer has no network: it goes once that is back";
    case "slots_taken":
      return `every leader slot is taken (${String(wait.running)}/${String(wait.cap)})`;
    case "same_subject":
      return "a delivery about the same subject is ahead of it";
    case "prompt_cache":
      return "the first leader of the same conversation is writing its prompt cache: it starts once that leader's first response is in";
    case "leader_init":
      return "the main leader's init turn is on its way: its session is forked once that turn is over";
    case "starting":
      return "starting";
  }
}

/** What a turn or a task waits for while the network is away. */
export const NETWORK_WAITED_FOR = "ネットワーク待ち";

/** Under its line. `now`: ms since the epoch (`clockTime`). */
export function forkWaitSaid(wait: ForkWait, now: number): string {
  switch (wait.kind) {
    case "no_profile":
      return `使えるプロファイルがありません（${clockTime(wait.until, now)} まで）`;
    case "mode_off":
      return "Orchestrator がオフです。オンにすると始まります";
    case "no_network":
      return NETWORK_WAITED_FOR;
    case "slots_taken":
      return `リーダーの空きがありません（${String(wait.running)}/${String(wait.cap)}）`;
    case "same_subject":
      return "同じ対象についての処理が先にあります";
    case "prompt_cache":
      return "先に始めたリーダーの最初の応答を待っています";
    case "leader_init":
      return "メインリーダーの準備を待っています";
    case "starting":
      return "まもなく始まります";
  }
}
