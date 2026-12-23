/**
 * What a delivery waiting for its leader turn waits for (`ForkPool`), and how
 * it is said: in English where `orchestrator forks` prints it, in Japanese to
 * the person, on its line among the main leader's background tasks.
 */

import { clockTime } from "./clockTime.js";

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

/** Under its line. `now`: ms since the epoch (`clockTime`). */
export function forkWaitSaid(wait: ForkWait, now: number): string {
  switch (wait.kind) {
    case "no_profile":
      return `使えるプロファイルがありません（${clockTime(wait.until, now)} まで）`;
    case "mode_off":
      return "Orchestrator がオフです。オンにすると始まります";
    case "no_network":
      return "ネットワーク待ち";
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
