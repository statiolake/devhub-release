/**
 * What the composer offers after a `/` or a `$`, and what it walks with ↑ and ↓.
 *
 * Both are readings of what the page already has. The commands are the
 * Agent's own (`SessionFacts.commands`), each with the character it is typed
 * after (`trigger`), ranked by the scorer every picker in
 * DevHub uses; the history is the person's own messages in this Agent's
 * transcript. Neither is stored anywhere else, so neither can disagree with
 * the conversation it belongs to.
 */

import { bestFirst, matching } from "../../model/picker";
import {
  mayStandInside,
  type SlashCommand,
  type Transcript,
  type TranscriptEntry,
} from "../../model/conversation";

/** A run of the text that is a command's or a skill's name after its trigger, known or not. */
export interface NameToken {
  readonly trigger: SlashCommand["trigger"];
  readonly name: string;
  readonly start: number;
  /** Where the name ends. */
  readonly end: number;
  /** Whether the trigger is the message's first word. */
  readonly leading: boolean;
}

/** The name being typed: it ends at the caret. */
export type CompletionQuery = NameToken;

const JAPANESE =
  "\\p{Script=Han}\\p{Script=Hiragana}\\p{Script=Katakana}\\u3000-\\u303f\\uff00-\\uffef";
const JAPANESE_CHAR = new RegExp(`[${JAPANESE}]`, "u");
const NAME_END = new RegExp(`[\\s/$]|[${JAPANESE}]`, "u");

/**
 * Whether a `/` after `before` begins a command: at the start, after
 * whitespace, an opening bracket, or Japanese text (written without spaces),
 * and not after what makes a path or URL (`src/foo`, `a/b`, `~/x`, `./x`,
 * `https://x`).
 */
export function opensCommand(before: string): boolean {
  if (before === "") return true;
  const last = [...before].pop()!;
  return /[\s([{]/u.test(last) || JAPANESE_CHAR.test(last);
}

/**
 * Every name in `text`, in order: a `/` where a command can start
 * (`opensCommand`), a `$` at the start or after whitespace, and what follows it
 * up to whitespace, a `/` or `$`, or Japanese text.
 */
export function nameTokens(text: string): readonly NameToken[] {
  return [...text.matchAll(/[/$]/gu)].flatMap(({ 0: found, index: start }) => {
    const trigger = found as SlashCommand["trigger"];
    const opens =
      trigger === "/"
        ? opensCommand(text.slice(Math.max(0, start - 2), start))
        : start === 0 || /\s/u.test(text[start - 1]!);
    if (!opens) return [];
    const rest = text.slice(start + 1);
    const length = rest.search(NAME_END);
    const name = length === -1 ? rest : rest.slice(0, length);
    const end = start + 1 + name.length;
    return [{ trigger, name, start, end, leading: start === 0 }];
  });
}

/** Whether `command` may be where the name is: inside a message, only one that may stand there. */
export function mayStandAt(
  command: SlashCommand,
  { leading }: Pick<NameToken, "leading">,
): boolean {
  return leading || mayStandInside(command);
}

/**
 * The name being typed at the caret (default: the end), or `undefined` when
 * the composer is not typing one.
 */
export function completionQuery(
  text: string,
  caret: number = text.length,
): CompletionQuery | undefined {
  const last = nameTokens(text.slice(0, caret)).at(-1);
  return last?.end === caret ? last : undefined;
}

/**
 * The text with the name being typed replaced by the chosen one and a space
 * after it (unless one follows), so the next word can follow; and where the
 * caret goes. Only the token at the caret is replaced.
 */
export function completed(
  text: string,
  query: CompletionQuery,
  command: SlashCommand,
): { readonly text: string; readonly caret: number } {
  const rest = text.slice(query.end);
  const word = `${command.trigger}${command.name}`;
  const space = /^\s/u.test(rest) ? "" : " ";
  const head = `${text.slice(0, query.start)}${word}${space}`;
  return {
    text: `${head}${rest}`,
    caret: head.length + (space === "" ? 1 : 0),
  };
}

/** The commands typed after `query`'s trigger that match its name, best first (`bestFirst`); all in the Agent's order while no name is typed. */
export function completions(
  commands: readonly SlashCommand[],
  query: CompletionQuery,
): readonly SlashCommand[] {
  const offered = commands.filter(
    (command) =>
      command.trigger === query.trigger && mayStandAt(command, query),
  );
  return bestFirst(
    matching(query.name, offered, { text: (command) => command.name }),
  ).map((one) => one.item);
}

function personText(entry: TranscriptEntry): string | undefined {
  return entry.kind === "user" &&
    entry.parent === null &&
    entry.origin === "person"
    ? entry.text
    : undefined;
}

/**
 * What the person has said to this Agent, newest first, each message once
 * however often it was repeated in a row. A template's injection and a
 * subagent's prompt are not the person's, and are not here.
 */
export function inputHistory(transcript: Transcript): readonly string[] {
  const history: string[] = [];
  for (let index = transcript.entries.length - 1; index >= 0; index -= 1) {
    const text = personText(transcript.entries[index]!);
    if (text === undefined || text === history[history.length - 1]) continue;
    history.push(text);
  }
  return history;
}
