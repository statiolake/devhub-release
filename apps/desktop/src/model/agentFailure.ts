import type { Reason } from "./refusal.js";

/**
 * Why an operation on one Agent was refused.
 *
 * A closed set, and deliberately separate from
 * the app-wide alert vocabulary: these are failures with a *subject*. They are
 * drawn where that subject is drawn — in the Agent's own pane and on its own
 * row — so the sentence sits next to the thing it is about, and the person is
 * not shown an application-wide banner about one pane.
 *
 * The tmux codes are distinct because what to do next differs: a tmux that
 * cannot be reached, a command that failed, a command that ran out of time
 * and a session somebody else already holds are four different things.
 */
export const AGENT_FAILURE_CODES = [
  /** tmux itself cannot be reached — the binary, or the socket. */
  "agent_runtime_unavailable",
  /** tmux ran DevHub's command and refused it. */
  "tmux_command_failed",
  /** tmux did not answer DevHub's command inside its bound. */
  "tmux_command_timed_out",
  /** The session this Agent needs is not the session that is there. */
  "tmux_session_conflict",
  /** The profile this Agent would start from is not usable. */
  "agent_profile_unavailable",
  /** The Workspace this Agent belongs to is not open any more. */
  "workspace_unavailable",
  /** DevHub declined it: the reason is all there is to say (`Refusal`). */
  "request_refused",
  /**
   * The person did not let it: their own no to a question of its start (a
   * folder they did not trust). No error (`onlyNotStarted`), and the reason is
   * all there is to say (`Declined`).
   */
  "declined",
  /**
   * A GUI Agent's host cannot be read: its journal stream stopped, or never
   * started, or its machine failed a command DevHub ran for it (did not
   * answer in time, could not be reached). The conversation is intact in the
   * host; DevHub attaches again once a round, and this stands until it has.
   */
  "conversation_host_lost",
  /**
   * A GUI Agent's CLI printed something of a kind DevHub knows in a shape it
   * does not (version skew). The conversation takes no more input.
   */
  "conversation_protocol_mismatch",
  /** A GUI Agent's CLI is not signed in. */
  "conversation_not_signed_in",
  /** A GUI Agent's CLI refused to start. */
  "conversation_refused",
  /**
   * DevHub stopped following a GUI Agent's conversation: its machine failed
   * it by a way other than the host's link, which is `conversation_host_lost`
   * instead — then it is `retryable` — or DevHub failed on what it read.
   */
  "conversation_failed",
  /**
   * A GUI Agent's idle CLI could not be stopped to free its memory, or a stop
   * of its CLI left something it started running. The conversation goes on.
   */
  "conversation_release_failed",
  /**
   * An Agent an earlier DevHub ran as its CLI's own screen in a terminal
   * could not be started again as a conversation on its session. Its CLI
   * runs on as it was, and nothing follows it.
   */
  "conversation_not_moved",
  /**
   * The Agent's machine is held for a Tailscale sign-in (`AgentFailure.signIn`
   * says which, and where): its connection waits on the person, or the
   * sign-in did not finish. Nothing about the Agent is wrong; nothing of it
   * can run there until the machine is signed in.
   */
  "machine_sign_in",
  /**
   * The Agent had not started when DevHub last ended: its launch was under
   * way, or had failed for a reason of that time. Nothing of it runs, and it
   * is launched when the person tries again. No error (`onlyNotStarted`).
   */
  "not_started",
] as const;

export type AgentFailureCode = (typeof AGENT_FAILURE_CODES)[number];

/**
 * Whether an Agent only has not started, nothing of it having failed in this
 * run of DevHub: the person did not let it (`declined`), or it had not when
 * DevHub last ended and nothing was tried since (`not_started`). It is said
 * where the Agent is, calmly and with what starts it, and never as a notice.
 */
export function onlyNotStarted(
  failure: Pick<AgentFailure, "code"> | undefined,
): boolean {
  return failure?.code === "declined" || failure?.code === "not_started";
}

/**
 * Whether a GUI Agent's failure is its CLI's own word that it stopped: it is
 * not signed in, or it refused to start. DevHub still reads the journal, the
 * CLI takes no turn, and a CLI started again (Restart Session) is the fix —
 * once the person has signed in, or changed what it refused.
 */
export function cliStoppedItself(
  failure: Pick<AgentFailure, "code"> | undefined,
): boolean {
  return (
    failure?.code === "conversation_not_signed_in" ||
    failure?.code === "conversation_refused"
  );
}

/**
 * The last refusal this Agent is still showing, and why, to each of the two
 * who read it: its row and its page draw the person's words, on the desktop
 * and on the phone, and `devhub --tell` prints whoever asked's.
 */
export interface AgentFailure {
  readonly code: AgentFailureCode;
  /**
   * What is known of the failure beyond the code, to each of its readers;
   * never what the person or an Agent wrote, only the runtime's own refusal.
   */
  readonly reason?: Reason;
  /**
   * Following the conversation again can get past it: Retry is offered
   * (`followsAgain` in `main/agent/conversation/reading.ts`, the one rule).
   */
  readonly retryable?: true;
  /** `machine_sign_in`'s machine, and where its sign-in stands. */
  readonly signIn?: AgentSignIn;
}

/** Whether two readings of a machine's sign-in say the same. */
export function sameSignIn(
  a: AgentSignIn | undefined,
  b: AgentSignIn | undefined,
): boolean {
  if (a === undefined || b === undefined) return a === b;
  if (a.kind === "waiting")
    return b.kind === "waiting" && a.host === b.host && a.url === b.url;
  return b.kind === "failed" && a.host === b.host;
}

/**
 * A machine's Tailscale sign-in, as an Agent's pane says it: the link to sign
 * in at while it waits (a one-time credential, shown only on the pane of the
 * person it is for), or that it did not finish (`AgentFailure.reason`).
 */
export type AgentSignIn =
  | {
      readonly kind: "waiting";
      readonly host: string;
      /** Where to sign in: an `https:` URL, when one could be read. */
      readonly url?: string;
    }
  | {
      readonly kind: "failed";
      readonly host: string;
    };
