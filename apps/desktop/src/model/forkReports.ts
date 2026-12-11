/**
 * The main leader's conversation without DevHub's own messages
 * (statiolake/project-items#130, #187): what its pane leaves out while the
 * person has 「Hide the leaders' reports」 on, so that their own talk with
 * the main leader is not lost between them. Display only — the transcript,
 * the leader's context and the notifications are what they were.
 *
 * **What is hidden is told by one fact: the origin** DevHub wrote the
 * message with (`UserEntry.origin`, `SendingMessage.origin`), recorded at the
 * injection and written into the line itself — never by its words: a person
 * who pastes the same words is not hidden. `HIDDEN_BY_BAND` says it for
 * every origin, and is a `Record` over them all, so an origin added later
 * is classified or does not compile. Hidden: what DevHub writes on its own
 * account — the delivery leaders' reports and every one-line record in
 * their shape (`fork-summary`), the orchestrator loop's events, notices and
 * follow-ups (`event`: 「!12 への回答の続き: …」 among them — every
 * `INJECTED_TEXTS` entry DevHub's loop writes goes as `event` unless it says
 * otherwise, so a text added later is hidden by construction), what it
 * writes at the orchestrator's request (`orchestrator`), its usage-limit
 * resume (`after-limit`) and its keep-warm compact (`auto-compact`). Shown:
 * the person's own words — typed here (`person`), or carried by DevHub for
 * the main leader to act on (`person-words`: an answer, an instruction, a
 * request) — and what the person or another program asked for: a template,
 * a `devhub --tell` command, an extension, the Review tab, page comments,
 * the group chat, and what DevHub did not write (`other`).
 *
 * **An acknowledgement** is the main leader's reply to a hidden message
 * when it is nothing more than one of `BARE_ACKS`: the answers that follow
 * it, up to the end of the turn (no other message in between, no tool call,
 * the turn completed), whose words together are one of them — trailing
 * punctuation and spaces aside, thinking aside. Anything written beyond it
 * (「了解。!12 は …」, a call, a question) shows the reply whole.
 *
 * A turn's end is left out with them when everything in its turn was.
 *
 * **Wherever the pane draws one** (statiolake/project-items#169), by the
 * same origin: a message written while the leader's turn runs is drawn as
 * sending (`Transcript.sending`) until the CLI takes it, and hidden there
 * too; a resumed session's past says it by the uuid DevHub gave the message
 * (`originUuid` in the Claude adapter, Codex's `devhub-<origin>-N`).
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

/**
 * Whether the band hides a message written with each origin: the one
 * statement of it (see the head of this file), total over the origins.
 */
export const HIDDEN_BY_BAND: Readonly<Record<UserOrigin, boolean>> = {
  "fork-summary": true,
  event: true,
  orchestrator: true,
  "after-limit": true,
  "after-stop": true,
  "auto-compact": true,
  person: false,
  "person-words": false,
  injection: false,
  command: false,
  review: false,
  extension: false,
  "browser-comments": false,
  group: false,
  other: false,
};

/** Whether a message written with `origin` is hidden: the one fact the pane hides by. */
export function isReportOrigin(origin: UserOrigin): boolean {
  return HIDDEN_BY_BAND[origin];
}

/** Whether `entry` is one DevHub wrote on its own account, by origin. */
export function isForkReport(entry: TranscriptEntry): boolean {
  return (
    entry.kind === "user" &&
    entry.parent === null &&
    isReportOrigin(entry.origin)
  );
}

export interface ForkReportFolding {
  /** Every entry left out: DevHub's messages, acknowledgements, turn ends of nothing else. */
  readonly hidden: ReadonlySet<EntryId>;
  /** The messages sending that are left out: DevHub's, the CLI has not taken yet. */
  readonly hiddenSends: ReadonlySet<string>;
  /** How many of DevHub's messages are among them, entries and sending alike. */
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
