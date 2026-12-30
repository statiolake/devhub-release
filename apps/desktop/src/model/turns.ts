/**
 * What a turn of an agent's conversation is, for the orchestrator.
 *
 * A turn ends only by a turn's end that answers what was written, or by a
 * message dropped, by name (`Transcript.dropped`): the transcript is the
 * account.
 */
import { UNKNOWN_REASON } from "./failure.js";
import {
  type AgentPresentation,
  TERMINAL_KINDS,
  GUI_PROFILE,
} from "./agentProfile.js";
import {
  type Transcript,
  type TranscriptEntry,
  brokenWords,
  type TurnOutcome,
  isTold,
  ownWords,
  type UserEntry,
  isMessage,
  isOwnEntry,
} from "./conversation.js";
import { accountAfter } from "./devhubEscalation.js";
import { firstSaid } from "./cutText.js";
import type { Reason } from "./refusal.js";
import { START_ANEW } from "./resumeObstacle.js";

/**
 * Whether DevHub can read an agent's turns (`docs/orchestrator.md`, "The
 * orchestrator's side starts GUI agents only").
 */
export function turnReadable(agent: {
  readonly presentation: AgentPresentation;
}): boolean {
  return agent.presentation === "gui";
}

export function hasConversation(
  agent: Parameters<typeof turnReadable>[0] | undefined,
): boolean {
  return agent !== undefined && turnReadable(agent);
}

/** Of a terminal Agent. */
export const TURNS_UNREAD = "DevHub はそのターンの内容を読めないため";

const startAGuiOne = (): string =>
  `${GUI_PROFILE} (${TERMINAL_KINDS} 以外) で${START_ANEW}。`;

/** Why a terminal agent is refused the orchestrator, for `what`, a noun phrase. */
export function terminalAgentRefusal(what: string): string {
  return `${what}: ターミナル (TUI) のエージェントは Orchestrator の管理下に置けません — ${TURNS_UNREAD}、いつ動いているかも、渡した言葉がどうなったかもわかりません。代わりに、${startAGuiOne()}新しい GUI エージェントにはターミナルの会話は引き継がれません。`;
}

/**
 * Why DevHub neither tells a terminal agent anything nor waits for it, for
 * `what`: its state is never known, so words queued for it would wait for good,
 * and so would whoever waits. Asked before anything is made for it; what was
 * left undone is the caller's to add.
 */
export function unfollowedRefusal(what: string): string {
  return `${what}: 自分で指定したコマンドを動かすターミナルのエージェントで、いつ言葉を受け付けるか、いつ作業を終えたかが DevHub には分かりません。伝えることは、マスターがそのエージェントのターミナルに直接入力します。DevHub から伝えたり、終わるのを待ったりするには、${startAGuiOne()}`;
}

/** The turn that answered a top-level message, as the transcript says it. */
export interface TurnWords {
  readonly over: boolean;
  /**
   * Its last top-level assistant text, up to the next top-level message (a turn
   * of someone else's); undefined: none so far.
   */
  readonly text: string | undefined;
  /** How the last turn after the message ended; undefined while none has. */
  readonly outcome?: TurnOutcome;
  /**
   * What the agent did after the message, to the end of its conversation as
   * read (`accountAfter`), unlike `text`. Absent where no report quotes it.
   */
  readonly did?: string;
}

export function isTopMessage(entry: TranscriptEntry): boolean {
  return isMessage(entry) && isOwnEntry(entry);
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

export function isToldLine(
  entry: TranscriptEntry,
  line: string,
): entry is UserEntry {
  return isTold(entry) && entry.text.includes(line);
}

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
 * `turnAfter` the last message that carries words `told`, matched by their
 * first line, as a delivery may wrap them. Undefined: none does.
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
  if (state.kind === "broken") {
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
