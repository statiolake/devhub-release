/**
 * What the composer offers after a `/` or a `$`, and what it walks with ↑ and
 * ↓: both read off what the page already has and stored nowhere else, so
 * neither can disagree with the conversation it belongs to.
 */

import type { TextSpan } from "../../model/textParts";
import { isJapanese, JAPANESE } from "../../model/japaneseText";
import { bestFirst, matching } from "../../model/picker";
import {
  mayStandInside,
  type SlashCommand,
  type Transcript,
  personText,
} from "../../model/conversation";
import type { CaretText } from "../../model/draft";

export interface NameToken extends TextSpan {
  readonly trigger: SlashCommand["trigger"];
  readonly name: string;
  /** Whether the trigger is the message's first word. */
  readonly leading: boolean;
}

const NAME_END = new RegExp(`[\\s/$]|[${JAPANESE}]`, "u");

/**
 * Whether a `/` after `before` begins a command: at the start, after
 * whitespace, an opening bracket, or Japanese text (written without spaces),
 * and not after what makes a path or URL (`src/foo`, `a/b`, `~/x`, `./x`,
 * `https://x`).
 */
function opensCommand(before: string): boolean {
  if (before === "") return true;
  const last = [...before].pop()!;
  return /[\s([{]/u.test(last) || isJapanese(last);
}

/**
 * Every name in `text`, in order. A `$` begins one at the start or after
 * whitespace only.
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
 * The name being typed at the caret, or `undefined` when the composer is not
 * typing one.
 */
export function completionQuery(
  text: string,
  caret: number = text.length,
): NameToken | undefined {
  const last = nameTokens(text.slice(0, caret)).at(-1);
  return last?.end === caret ? last : undefined;
}

/**
 * The name being typed (a command's, a member's) replaced by the chosen `word`,
 * with a space after it so the next word can follow, and where the caret goes.
 */
export function completed(
  text: string,
  query: Pick<NameToken, "start" | "end">,
  word: string,
): CaretText {
  const rest = text.slice(query.end);
  const space = /^\s/u.test(rest) ? "" : " ";
  const head = `${text.slice(0, query.start)}${word}${space}`;
  return {
    text: `${head}${rest}`,
    caret: head.length + (space === "" ? 1 : 0),
  };
}

/** All in the Agent's order while no name is typed. */
export function completions(
  commands: readonly SlashCommand[],
  query: NameToken,
): readonly SlashCommand[] {
  const offered = commands.filter(
    (command) =>
      command.trigger === query.trigger && mayStandAt(command, query),
  );
  return bestFirst(
    matching(query.name, offered, { names: (command) => [command.name] }),
  ).map((one) => one.item);
}

/**
 * What the person has said to this Agent, oldest first, each message once
 * however often it was repeated in a row.
 */
export function inputHistory(transcript: Transcript): readonly string[] {
  const history: string[] = [];
  for (const entry of transcript.entries) {
    const text = personText(entry);
    if (text === undefined || text === history[history.length - 1]) continue;
    history.push(text);
  }
  return history;
}
