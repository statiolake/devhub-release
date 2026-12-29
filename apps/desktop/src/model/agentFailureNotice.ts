/**
 * A failure about one Agent (`AgentWire.failure`), as its page's notice says
 * it (`docs/page-notices.md`): the trouble of that Agent's page, said as
 * DevHub's notice naming the page, with what can be done about it. One
 * description, read by the page that declares it
 * (`shell/agents/AgentPane.tsx`) and by main, which carries a remedy out
 * when it is pressed (`answerAgentFailure`) and checks it is one the
 * failure offers now.
 *
 * The fact is the Agent's (the next reading of the Agent retires it and
 * nothing else); this is only how it is said, and which remedies go with it.
 * Its Sidebar row marks the failure too (`agentNote`). One that only has not
 * started (`onlyNotStarted`) is said in these words by the page alone, and is
 * no notice.
 *
 * A machine waiting on its Tailscale sign-in offers no remedy here: that is
 * the machine's notice (`main/shell/tailscaleSignInNotice.ts`), one per
 * machine whatever Agents wait on it, and their starts go on once it is
 * answered.
 */

import { isOneOf } from "./oneOf.js";
import type { AgentId } from "./ids.js";
import {
  RETRY_LABEL,
  RESTART_SESSION_LABEL,
  OPEN_CLI_LABEL,
  CLOSE_AGENT_LABEL,
} from "./noticeWords.js";
import {
  agentFailureSentences,
  agentFailureTitle,
} from "./agentFailureWords.js";
import { signInArguments } from "./providerWords.js";
import { because, type Wording } from "./notice.js";
import {
  type AgentFailureCode,
  type AgentFailure,
  onlyNotStarted,
} from "./agentFailure.js";
import { agentRestart, type AgentToRestart } from "./agent.js";
import { isFollowedKind } from "./agentProfile.js";

/**
 * What can be done about a failure, carried out in main
 * (`FailureAnswers.answer`):
 *
 * - `start_again`: sign in again and start again (`FailureAnswers.startAgain`);
 * - `close`: the Agent that did not start is closed, leaving nothing;
 * - `follow_again`: the conversation followed again (`followAgain`);
 * - `restart`: Restart Session, the Sidebar's (`restart_agent`);
 * - `sign_in_terminal`: a terminal on the Agent's machine running its CLI's
 *   own sign-in (`main/shell/agentCliTerminal.ts`);
 * - `open_cli_in_terminal`: a terminal with the CLI's own command for going
 *   on with the conversation typed, for the person to run (the same file).
 */
export const AGENT_FAILURE_REMEDIES = [
  "start_again",
  "close",
  "follow_again",
  "restart",
  "sign_in_terminal",
  "open_cli_in_terminal",
] as const;

export type AgentFailureRemedy = (typeof AGENT_FAILURE_REMEDIES)[number];

export function isAgentFailureRemedy(
  value: unknown,
): value is AgentFailureRemedy {
  return isOneOf(AGENT_FAILURE_REMEDIES, value);
}

/** The failures of a conversation DevHub cannot follow: its CLI still can. */
const CLI_GOES_ON: ReadonlySet<AgentFailureCode> = new Set([
  "conversation_host_lost",
  "conversation_protocol_mismatch",
  "conversation_refused",
  "conversation_failed",
  "conversation_not_moved",
]);

/** What the failure's notice says, and its buttons. */
export interface AgentFailureNotice extends Wording {
  /** In reading order: the primary one first, the way out last. */
  readonly remedies: readonly {
    readonly remedy: AgentFailureRemedy;
    readonly label: string;
  }[];
}

/** The key of one Agent's failure notice: one per Agent, its words moving with the failure. */
export function agentFailureKey(agentId: AgentId): string {
  return `agent-failure:${agentId}`;
}

/** What 「再試行」 is: at most one of these is offered at a time. */
export type AgentRetry = Extract<
  AgentFailureRemedy,
  "start_again" | "follow_again" | "restart"
>;

/**
 * What 「再試行」 does for `agent` as `failure` has it, whoever presses it: the
 * failure's notice, or the Orchestrator's report of a member that stopped
 * (whose failed turn is no failure of the Agent's: `failure` is absent then).
 * Undefined: nothing DevHub does gets it going (`retryRefusal` says why).
 *
 * Followed again or restarted, never both: `agentRestart` refuses a
 * conversation that stopped, the only failure following again is for.
 */
export function agentRetry(
  agent: AgentToRestart,
  failure: AgentFailure | undefined,
): AgentRetry | undefined {
  // The machine's notice answers it.
  if (failure?.signIn?.kind === "waiting") return undefined;
  if (
    failure?.code === "machine_sign_in" ||
    failure?.code === "conversation_not_moved" ||
    agent.launch?.kind === "failed"
  )
    return "start_again";
  if (failure?.retryable === true) return "follow_again";
  // The failure of the terminal the person's own command runs in is
  // DevHub's with that terminal: the command runs on, and starting it from
  // the beginning is no answer to it. Restart Session is in its menu.
  return agent.profile.kind !== "custom" &&
    agentRestart(agent).kind === "available"
    ? "restart"
    : undefined;
}

/** The CLI's own sign-in, in a terminal. */
export const SIGN_IN_TERMINAL_LABEL = "ターミナルを開いてサインイン";

/** Why `agentRetry` has nothing for `agent`, and what to do instead. */
export function retryRefusal(
  agent: AgentToRestart,
  failure: AgentFailure | undefined,
): string {
  if (failure?.signIn?.kind === "waiting")
    return `「${agent.name}」のマシンがサインインを待っているため、再試行しませんでした。マシンの通知からサインインすると続きます。`;
  const restart = agentRestart(agent);
  return restart.kind === "refused"
    ? restart.reason
    : `「${agent.name}」はターミナルで動くコマンドなので、再試行では始め直しません。始め直すなら、サイドバーのメニューの「${RESTART_SESSION_LABEL}」を選んでください。`;
}

/** The notice of `agent`'s failure. */
export function agentFailureNotice(
  agent: AgentToRestart,
  failure: AgentFailure,
): AgentFailureNotice {
  const remedies: AgentFailureNotice["remedies"][number][] = [];
  const retry = agentRetry(agent, failure);
  // The primary remedy, first.
  if (retry !== undefined) remedies.push({ remedy: retry, label: RETRY_LABEL });
  // The way out (design §6.1): the CLI's own sign-in in a terminal, where
  // DevHub knows its command (`signInArguments`).
  if (
    failure.code === "conversation_not_signed_in" &&
    signInArguments(agent.profile.kind) !== undefined
  )
    remedies.push({
      remedy: "sign_in_terminal",
      label: SIGN_IN_TERMINAL_LABEL,
    });
  else if (CLI_GOES_ON.has(failure.code) && isFollowedKind(agent.profile.kind))
    remedies.push({
      remedy: "open_cli_in_terminal",
      label: OPEN_CLI_LABEL,
    });
  // The Agent's, not the notice's: the notice's own × is 「閉じる」.
  if (agent.launch?.kind === "failed")
    remedies.push({ remedy: "close", label: CLOSE_AGENT_LABEL });
  const summary = agentFailureTitle(failure.code);
  return {
    // What an Agent reads of the reason; the person's words of it are below.
    ...(failure.reason === undefined
      ? { summary }
      : because(summary, failure.reason)),
    detail: agentFailureSentences(failure).join("\n"),
    ...(onlyNotStarted(failure) ? { level: "info" as const } : {}),
    remedies,
  };
}
