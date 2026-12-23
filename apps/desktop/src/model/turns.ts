/**
 * What a turn of an agent's conversation is, for the orchestrator: whose
 * turns DevHub can read at all (`turnReadable`, why a terminal is refused
 * the orchestrator, and why nothing is told to one nor waits for it).
 * A turn ends only by a turn's end that answers what was written, or by a
 * message dropped, by name (`Transcript.dropped`): the transcript is the
 * account.
 */
import type { AgentPresentation } from "./agentProfile.js";
import type { TranscriptEntry, TurnOutcome } from "./conversation.js";
import { accountAfter } from "./devhubEscalation.js";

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

/**
 * Why a terminal agent is refused the orchestrator, for `what` (what was
 * refused, a noun phrase): said the same by the CLI and DevHub's own UI.
 */
export function terminalAgentRefusal(what: string): string {
  return `${what}: ターミナル (TUI) のエージェントは Orchestrator の管理下に置けません — DevHub はそのターンの内容を読めないため、いつ動いているかも、渡した言葉がどうなったかもわかりません。代わりに、GUI のあるプロファイル (custom 以外) で新しいエージェントを始めてください。新しい GUI エージェントにはターミナルの会話は引き継がれません。`;
}

/**
 * Why DevHub neither tells a terminal agent anything nor waits for it, for
 * `what` (what was refused): its state is never known (`turnReadable`), so
 * words queued for it would wait for good, and so would whoever waits. Said
 * the same wherever it is asked, before anything is made for it; what was
 * left undone is the caller's to add.
 */
export function unfollowedRefusal(what: string): string {
  return `${what}: 自分で指定したコマンドを動かすターミナルのエージェントで、いつ言葉を受け付けるか、いつ作業を終えたかが DevHub には分かりません。伝えることは、マスターがそのエージェントのターミナルに直接入力します。DevHub から伝えたり、終わるのを待ったりするには、GUI のあるプロファイル (custom 以外) で新しいエージェントを始めてください。`;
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

/** What words told an agent are found by (`wordsAfterTold`): their first line. */
export function toldLine(told: string): string {
  return (
    told
      .split("\n")
      .map((one) => one.trim())
      .find((one) => one !== "") ?? ""
  );
}
