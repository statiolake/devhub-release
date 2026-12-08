/**
 * The main leader's conversation without the delivery leaders' reports
 * (statiolake/project-items#130): what its pane leaves out while the person
 * has 「Hide the leaders' reports」 on, so that their own talk with the main
 * leader is not lost between them. Display only — the transcript, the
 * leader's context and the notifications are what they were.
 *
 * **A report** is the message DevHub wrote with the origin `fork-summary`
 * (`routerSummaryMessage`, `SUMMARY_ORIGIN`): 「[リーダー] DevHub が配信ごとの
 * リーダーで処理した結果の要約です…」. Told by that origin, which DevHub
 * writes into the line itself, never by its words: a person who pastes the
 * same words is not hidden. A report sent before the origin existed was
 * written as `event` and stays shown.
 *
 * **An acknowledgement** is the main leader's reply to a report when it is
 * nothing more than one of `BARE_ACKS`: the answers that follow the report,
 * up to the end of the turn (no other message in between, no tool call, the
 * turn completed), whose words together are one of them — trailing
 * punctuation and spaces aside, thinking aside. Anything written beyond it
 * (「了解。!12 は …」, a call, a question) shows the reply whole.
 *
 * A turn's end is left out with them when everything in its turn was.
 *
 * **Wherever the pane draws one** (statiolake/project-items#169), by the
 * same origin: a report written while the leader's turn runs is drawn as
 * sending (`Transcript.sending`) until the CLI takes it, and hidden there
 * too; a resumed session's past says it by the uuid DevHub gave the message
 * (`originUuid` in the Claude adapter, Codex's `devhub-<origin>-N`); and
 * every message DevHub writes to the main leader in the reports' shape is
 * written with it (`routerSummaryMessage` makes the words and the origin
 * together).
 */

import type {
  EntryId,
  SendingMessage,
  Transcript,
  TranscriptEntry,
  UserOrigin,
} from "./conversation.js";

/**
 * The whole replies that are a bare acknowledgement: the one place this set
 * is. Compared after `bareAckWords`; `OK` in any case.
 */
export const BARE_ACKS: readonly string[] = [
  "了解",
  "了解です",
  "了解しました",
  "承知",
  "承知です",
  "承知しました",
  "ok",
];

/** Punctuation and spaces that may end a bare acknowledgement. */
const TRAILING = /[\s。．.、，,!！~〜ー]+$/u;

/** `text` as `BARE_ACKS` is compared: trimmed, its trailing punctuation off, in lower case. */
function bareAckWords(text: string): string {
  return text.trim().replace(TRAILING, "").trim().toLowerCase();
}

/** Whether `text`, a whole reply, is a bare acknowledgement and nothing more. */
export function isBareAck(text: string): boolean {
  return BARE_ACKS.includes(bareAckWords(text));
}

/** Whether a message written with `origin` is a report: the one fact the pane hides by. */
export function isReportOrigin(origin: UserOrigin): boolean {
  return origin === "fork-summary";
}

/** Whether `entry` is a report: the delivery leaders' summaries, by origin. */
export function isForkReport(entry: TranscriptEntry): boolean {
  return (
    entry.kind === "user" &&
    entry.parent === null &&
    isReportOrigin(entry.origin)
  );
}

export interface ForkReportFolding {
  /** Every entry left out: reports, acknowledgements, turn ends of nothing else. */
  readonly hidden: ReadonlySet<EntryId>;
  /** The messages sending that are left out: reports the CLI has not taken yet. */
  readonly hiddenSends: ReadonlySet<string>;
  /** How many reports are among them, entries and sending alike. */
  readonly reports: number;
  /** How many acknowledgements (a reply each). */
  readonly acks: number;
}

/** An answer's text, or undefined when it holds something other than words and thinking. */
function replyText(entry: TranscriptEntry): string | undefined {
  if (entry.kind !== "assistant" || entry.parent !== null || entry.streaming)
    return undefined;
  let text = "";
  for (const block of entry.blocks) {
    if (block.kind === "thinking") continue;
    if (block.kind !== "text") return undefined;
    text += block.markdown;
  }
  return text;
}

/** What the pane leaves out of `entries` and `sending` while reports are hidden. */
export function foldForkReports(
  entries: readonly TranscriptEntry[],
  sending: readonly SendingMessage[] = [],
): ForkReportFolding {
  const hidden = new Set<EntryId>();
  const hiddenSends = new Set(
    sending.filter((one) => isReportOrigin(one.origin)).map((one) => one.id),
  );
  let reports = hiddenSends.size;
  let acks = 0;
  /** The turn so far (since the last turn's end): whether all of it is hidden. */
  let turnSeen = false;
  let turnHidden = true;
  for (let index = 0; index < entries.length; index += 1) {
    const entry = entries[index]!;
    if (entry.kind === "turn-end") {
      if (turnSeen && turnHidden) hidden.add(entry.id);
      turnSeen = false;
      turnHidden = true;
      continue;
    }
    turnSeen = true;
    if (!isForkReport(entry)) {
      turnHidden = false;
      continue;
    }
    hidden.add(entry.id);
    reports += 1;
    // The answers to it, up to what comes next.
    let next = index + 1;
    const reply: TranscriptEntry[] = [];
    let words = "";
    let plain = true;
    for (; next < entries.length; next += 1) {
      const answer = entries[next]!;
      if (answer.kind !== "assistant") break;
      reply.push(answer);
      const text = replyText(answer);
      if (text === undefined) plain = false;
      else words += text;
    }
    const end = entries[next];
    if (
      reply.length > 0 &&
      plain &&
      end?.kind === "turn-end" &&
      end.outcome === "completed" &&
      isBareAck(words)
    ) {
      for (const answer of reply) hidden.add(answer.id);
      acks += 1;
      index = next - 1;
    }
  }
  return { hidden, hiddenSends, reports, acks };
}

/** `transcript` without what `folding` leaves out; itself when that is nothing. */
export function withoutForkReports(
  transcript: Transcript,
  folding: ForkReportFolding,
): Transcript {
  if (folding.hidden.size === 0 && folding.hiddenSends.size === 0)
    return transcript;
  return {
    ...transcript,
    entries: transcript.entries.filter(
      (entry) => !folding.hidden.has(entry.id),
    ),
    sending: transcript.sending.filter(
      (message) => !folding.hiddenSends.has(message.id),
    ),
  };
}
