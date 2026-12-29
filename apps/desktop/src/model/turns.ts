/**
 * What a turn of an agent's conversation is, for the orchestrator: whose
 * turns DevHub can read at all (`turnReadable`, why a terminal is refused
 * the orchestrator, and why nothing is told to one nor waits for it).
 * A turn ends only by a turn's end that answers what was written, or by a
 * message dropped, by name (`Transcript.dropped`): the transcript is the
 * account.
 */
import { UNKNOWN_REASON } from "./failure.js";
import { type AgentPresentation, TERMINAL_KINDS } from "./agentProfile.js";
import {
  type Transcript,
  type TranscriptEntry,
  brokenWords,
  type TurnOutcome,
  isTold,
  ownWords,
  type UserEntry,
  isMessage,
} from "./conversation.js";
import { accountAfter } from "./devhubEscalation.js";
import { firstSaid } from "./cutText.js";
import type { Reason } from "./refusal.js";

/**
 * Whether DevHub can read an agent's turns: a GUI agent's conversation says
 * what became of every word; a terminal's screen says nothing DevHub can
 * hold a turn to. Only such an agent is the orchestrator's to manage or a
 * task's to bind (`docs/orchestrator.md`).
 */
export function turnReadable(agent: {
  readonly presentation: AgentPresentation;
}): boolean {
  return agent.presentation === "gui";
}

/** Whether `agent`, if it is open at all, has a conversation (`turnReadable`). */
export function hasConversation(
  agent: Parameters<typeof turnReadable>[0] | undefined,
): boolean {
  return agent !== undefined && turnReadable(agent);
}

/**
 * Why a terminal agent is refused the orchestrator, for `what` (what was
 * refused, a noun phrase): said the same by the CLI and DevHub's own UI.
 */
export function terminalAgentRefusal(what: string): string {
  return `${what}: ターミナル (TUI) のエージェントは Orchestrator の管理下に置けません — DevHub はそのターンの内容を読めないため、いつ動いているかも、渡した言葉がどうなったかもわかりません。代わりに、GUI のあるプロファイル (${TERMINAL_KINDS} 以外) で新しいエージェントを始めてください。新しい GUI エージェントにはターミナルの会話は引き継がれません。`;
}

/**
 * Why DevHub neither tells a terminal agent anything nor waits for it, for
 * `what` (what was refused): its state is never known (`turnReadable`), so
 * words queued for it would wait for good, and so would whoever waits. Said
 * the same wherever it is asked, before anything is made for it; what was
 * left undone is the caller's to add.
 */
export function unfollowedRefusal(what: string): string {
  return `${what}: 自分で指定したコマンドを動かすターミナルのエージェントで、いつ言葉を受け付けるか、いつ作業を終えたかが DevHub には分かりません。伝えることは、マスターがそのエージェントのターミナルに直接入力します。DevHub から伝えたり、終わるのを待ったりするには、GUI のあるプロファイル (${TERMINAL_KINDS} 以外) で新しいエージェントを始めてください。`;
}

/**
 * The turn that answered the message at `asked` (a top-level message:
 * words, or a command line), as the transcript says it: over once a turn
 * ended after it, with how the last such turn ended, and its words — the
 * last top-level assistant text after it, up to the next top-level message
 * (a turn of someone else's). Tool calls, their output, thinking and
 * subagents are not its words. A fork's turn (`forkTurnOf`) and a group
 * turn (`main/group/`) are read so.
 */
export interface TurnWords {
  readonly over: boolean;
  /** Its last words after the message so far (undefined: none). */
  readonly text: string | undefined;
  /** How the last turn after it ended; undefined while none has. */
  readonly outcome?: TurnOutcome;
  /**
   * What the agent did after the message, to the end of its conversation
   * as read (`accountAfter`: what it was told since, its words, its
   * calls) — not cut at the next message, unlike `text`. Read where a
   * report quotes it (`wordsAfterTold`, a fork's turn); absent elsewhere.
   */
  readonly did?: string;
}

/** Whether it is a message of the conversation itself: words, or a command line; not a subagent's. */
export function isTopMessage(entry: TranscriptEntry): boolean {
  return isMessage(entry) && entry.parent === null;
}

export function turnWordsAfter(
  entries: readonly TranscriptEntry[],
  asked: number,
): TurnWords {
  const rest = entries.slice(asked + 1);
  const next = rest.findIndex(isTopMessage);
  const after = next < 0 ? rest : rest.slice(0, next);
  let text: string | undefined;
  let end: TranscriptEntry | undefined;
  for (const entry of after) {
    if (entry.kind === "turn-end") end = entry;
    text = ownWords(entry) ?? text;
  }
  return {
    over: end !== undefined,
    text,
    ...(end?.kind === "turn-end" ? { outcome: end.outcome } : {}),
  };
}

/** Whether `entry` is something told the Agent that carries `line`. */
export function isToldLine(
  entry: TranscriptEntry,
  line: string,
): entry is UserEntry {
  return isTold(entry) && entry.text.includes(line);
}

/** `turnWordsAfter`, with the account the turn gave of itself if it gave one. */
export function turnAfter(
  entries: readonly TranscriptEntry[],
  asked: number,
): TurnWords {
  const did = accountAfter(entries, asked);
  return {
    ...turnWordsAfter(entries, asked),
    ...(did === undefined ? {} : { did }),
  };
}

/**
 * The turn that took words `told` an agent was written (a rung of the
 * ladder): `turnWordsAfter` the last
 * top-level message that carries them — matched by their first line, as
 * a delivery may wrap them. Undefined: no message of the conversation
 * carries them.
 */
export function wordsAfterTold(
  entries: readonly TranscriptEntry[],
  told: string,
): TurnWords | undefined {
  const line = toldLine(told);
  if (line === "") return undefined;
  for (let asked = entries.length - 1; asked >= 0; asked -= 1) {
    const entry = entries[asked]!;
    if (isToldLine(entry, line)) return turnAfter(entries, asked);
  }
  return undefined;
}

/** What words told an agent are found by (`wordsAfterTold`): their first line. */
export function toldLine(told: string): string {
  return firstSaid(told);
}

/**
 * Why words a conversation was told will have no answer, for everything of
 * DevHub's that waits for one (a quick question, a child, a group's member):
 * it broke, its CLI dropped them, or the turn that took them, `turn`, did
 * not complete. `told` is the message; absent, whatever was dropped was it.
 * Undefined: answered (a break after that takes nothing back), or yet to be.
 */
export function noAnswer(
  { state, dropped }: Pick<Transcript, "state" | "dropped">,
  told: Pick<UserEntry, "send"> | undefined,
  turn: TurnWords | undefined,
): Reason | undefined {
  if (turn?.outcome === "completed") return undefined;
  if (state.phase === "broken") {
    const why = brokenWords(state.failure);
    return {
      message: `its session broke (${why})`,
      shown: `CLI の会話が止まりました（${why}）`,
    };
  }
  const lost = dropped.find(
    (one) => told === undefined || one.send === told.send,
  );
  if (lost !== undefined)
    return {
      message: `its CLI dropped the message (${lost.reason})`,
      shown: `CLI がメッセージに答えませんでした（${lost.reason}）`,
    };
  return turn?.over === true
    ? {
        message: `its turn ended ${turn.outcome ?? "without an outcome"}`,
        shown: `ターンが最後まで進みませんでした（${turn.outcome ?? UNKNOWN_REASON}）`,
      }
    : undefined;
}
