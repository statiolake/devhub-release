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
 * Its Sidebar row marks the failure too (`agentNote`).
 *
 * A machine waiting on its Tailscale sign-in offers no remedy here: that is
 * the machine's notice (`main/shell/tailscaleSignInNotice.ts`), one per
 * machine whatever Agents wait on it, and their starts go on once it is
 * answered.
 */

import type { AgentFailureStateWire, AgentWire } from "../ipc/appShell.js";
import { agentFailureSummary, agentFailureTitle } from "./agentFailureWords.js";
import { agentRestart, presentationsFor } from "./domain.js";

/**
 * Why a Claude Agent on its Agent SDK backend cannot continue in the
 * terminal: Claude Code's terminal runs on the subscription, which is out
 * while the Agent is on the API key (`docs/claude-billing.md`).
 */
export const ON_SDK_TERMINAL =
  "このエージェントが API キーで動いている間はできません: Claude Code のターミナルはサブスクリプションで動き、それはリセットまで上限に達しています。";

/**
 * What can be done about a failure, carried out in main
 * (`AppController.answerAgentFailure`):
 *
 * - `start_again`: sign in again and start again (`startAgentAgain`);
 * - `follow_again`: the conversation followed again (`followAgain`);
 * - `restart`: Restart Session, the Sidebar's (`restart_agent`);
 * - `open_terminal`: a terminal Agent from the same profile, where the CLI
 *   signs in;
 * - `continue_in_terminal`: the conversation carried on in a terminal,
 *   resuming its session.
 */
export const AGENT_FAILURE_REMEDIES = [
  "start_again",
  "follow_again",
  "restart",
  "open_terminal",
  "continue_in_terminal",
] as const;

export type AgentFailureRemedy = (typeof AGENT_FAILURE_REMEDIES)[number];

export function isAgentFailureRemedy(
  value: unknown,
): value is AgentFailureRemedy {
  return (AGENT_FAILURE_REMEDIES as readonly unknown[]).includes(value);
}

/** The failures of a conversation DevHub cannot follow: carried on in a terminal. */
const CONTINUED_IN_TERMINAL: ReadonlySet<AgentFailureStateWire["code"]> =
  new Set([
    "conversation_host_lost",
    "conversation_protocol_mismatch",
    "conversation_refused",
    "conversation_failed",
  ]);

/** What the failure's notice says, and its buttons. */
export interface AgentFailureNoticeWords {
  /** The failure's name (`agentFailureTitle`). */
  readonly summary: string;
  /** What happened and what to do: the sentence, the CLI's words, the way out not offered. */
  readonly detail: string;
  /** In reading order: the primary one first, the way out last. */
  readonly remedies: readonly {
    readonly remedy: AgentFailureRemedy;
    readonly label: string;
  }[];
}

/** The key of one Agent's failure notice: one per Agent, its words moving with the failure. */
export function agentFailureKey(agentId: string): string {
  return `agent-failure:${agentId}`;
}

/** The notice of `agent`'s failure. */
export function agentFailureNotice(
  agent: AgentWire,
  failure: AgentFailureStateWire,
): AgentFailureNoticeWords {
  const remedies: { remedy: AgentFailureRemedy; label: string }[] = [];
  const waiting =
    failure.code === "machine_sign_in" && failure.signIn?.state !== "failed";
  // The primary remedy first: Retry or Try again, never both
  // (`agentRestart` refuses a conversation that stopped, the only failure
  // following again is offered for).
  if (waiting) {
    // The machine's notice answers it.
  } else if (failure.code === "machine_sign_in" || failure.notStarted === true)
    remedies.push({ remedy: "start_again", label: "再試行" });
  else if (failure.retryable === true)
    remedies.push({ remedy: "follow_again", label: "再試行" });
  else if (
    agent.presentation === "gui" &&
    agent.controlState.kind === "running" &&
    agentRestart(agent).kind === "available"
  )
    // A terminal Agent's failures are DevHub's with its tmux pane, not its
    // CLI's: starting the CLI again in the pane is no answer to them.
    remedies.push({ remedy: "restart", label: "再試行" });
  // The way out (design §6.1): the Agent's own CLI in a terminal — where
  // its profile can be one (an `acp` profile's command is the agent's
  // protocol server, which draws no screen to sign in on).
  if (
    failure.code === "conversation_not_signed_in" &&
    presentationsFor(agent.profileKind).includes("tui")
  )
    remedies.push({
      remedy: "open_terminal",
      label: "ターミナルを開いてサインイン",
    });
  else if (
    CONTINUED_IN_TERMINAL.has(failure.code) &&
    agent.billingVia !== "api_switch"
  )
    remedies.push({
      remedy: "continue_in_terminal",
      label: "ターミナルで続ける",
    });
  const said = failure.detail?.trim();
  const why =
    failure.signIn?.state === "failed" ? failure.signIn.reason : undefined;
  // The way out it would have, and why it is not offered.
  const noWayOut =
    agent.billingVia !== "api_switch" ||
    !CONTINUED_IN_TERMINAL.has(failure.code)
      ? undefined
      : `ターミナルで続ける: ${ON_SDK_TERMINAL}`;
  return {
    summary: agentFailureTitle(failure.code),
    detail: [agentFailureSummary(failure.code), said, why, noWayOut]
      .filter((part): part is string => part !== undefined && part.length > 0)
      .join("\n"),
    remedies,
  };
}
