/**
 * What a turn of an agent's conversation is, for the orchestrator: whose
 * turns DevHub can read at all (`turnReadable`, and why a terminal is
 * refused), and which dropped messages are DevHub's bug (`droppedByBug`).
 * A turn ends only by a turn's end that answers what was written, or by a
 * message dropped, by name (`Transcript.dropped`): the transcript is the
 * account.
 */
import type {
  DropReason,
  TranscriptEntry,
  TurnOutcome,
} from "./conversation.js";
import { accountAfter } from "./devhubEscalation.js";

/**
 * Whether a message dropped for `reason` is DevHub's own failure (an アプリ内通知,
 * and a try counted), not the person's doing or the CLI's: the CLI refused a
 * turn DevHub started, or took a message written after it (`passed_over`).
 * A restart, a rewind, a resume or a reload is someone's choice, and a
 * refused steer is given again.
 */
export function droppedByBug(reason: DropReason): boolean {
  switch (reason) {
    case "passed_over":
    case "start_refused":
      return true;
    case "restart":
    case "rewind":
    case "resume":
    case "session_reloaded":
    case "steer_refused":
      return false;
  }
}

/**
 * Whether DevHub can read an agent's turns: a GUI agent's conversation says
 * what became of every word; a terminal's screen says nothing DevHub can
 * hold a turn to. Only such an agent is the orchestrator's to manage or a
 * task's to bind (`docs/orchestrator.md`).
 */
export function turnReadable(agent: {
  readonly presentation: "gui" | "tui";
}): boolean {
  return agent.presentation === "gui";
}

/** Why a terminal agent is refused the orchestrator, for `what` (a sentence's subject). */
export function terminalRefusal(what: string): string {
  return `${what}: a terminal (TUI) agent is never the orchestrator's — DevHub cannot read what its turns did, so it could neither tell when it works nor what became of the words it is given. Start it, or continue its session, as a GUI agent (--gui) instead; a new GUI agent does not carry over the terminal's conversation.`;
}

/** `terminalRefusal`'s words for DevHub's own UI (in Japanese, as the UI is). */
export function terminalRefusalInUi(what: string): string {
  return `${what}はできません: ターミナル (TUI) のエージェントは Orchestrator の管理下に置けません — DevHub はそのターンの内容を読めないため、いつ動いているかも、渡した言葉がどうなったかもわかりません。代わりに GUI エージェント (--gui) として開始するか、セッションを続けてください。新しい GUI エージェントにはターミナルの会話は引き継がれません。`;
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

export function turnWordsAfter(
  entries: readonly TranscriptEntry[],
  asked: number,
): TurnWords {
  const rest = entries.slice(asked + 1);
  const next = rest.findIndex(
    (entry) =>
      (entry.kind === "user" || entry.kind === "command") &&
      entry.parent === null,
  );
  const after = next < 0 ? rest : rest.slice(0, next);
  let last: TranscriptEntry | undefined;
  let end: TranscriptEntry | undefined;
  for (const entry of after) {
    if (entry.kind === "turn-end") end = entry;
    if (
      entry.kind === "assistant" &&
      entry.parent === null &&
      entry.blocks.some((block) => block.kind === "text")
    )
      last = entry;
  }
  return {
    over: end !== undefined,
    text:
      last?.kind === "assistant"
        ? last.blocks
            .flatMap((block) => (block.kind === "text" ? [block.markdown] : []))
            .join("\n")
        : undefined,
    ...(end?.kind === "turn-end" ? { outcome: end.outcome } : {}),
  };
}

/**
 * The turn that took words `told` an agent was written (a rung of the
 * ladder, statiolake/project-items#205): `turnWordsAfter` the last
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
    if (
      entry.kind === "user" &&
      entry.parent === null &&
      entry.text.includes(line)
    ) {
      const did = accountAfter(entries, asked);
      return {
        ...turnWordsAfter(entries, asked),
        ...(did === undefined ? {} : { did }),
      };
    }
  }
  return undefined;
}

/** What words told an agent are found by (`wordsAfterTold`): their first line, not DevHub's prefix. */
export function toldLine(told: string): string {
  return (
    told
      .split("\n")
      .map((one) => one.replace(/^システム通知: /u, "").trim())
      .find((one) => one !== "") ?? ""
  );
}
