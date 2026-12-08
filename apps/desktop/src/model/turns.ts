/**
 * What a turn of an agent's conversation is, for the orchestrator: whose
 * turns DevHub can read at all (`turnReadable`, and why a terminal is
 * refused), and which dropped messages are DevHub's bug (`droppedByBug`).
 * A turn ends only by a turn's end that answers what was written, or by a
 * message dropped, by name (`Transcript.dropped`): the transcript is the
 * account.
 */
import type { DropReason } from "./conversation.js";

/**
 * Whether a message dropped for `reason` is DevHub's bug (`devhub_bug`, and
 * a try counted), not the person's doing or the CLI's: the CLI refused a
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
