/**
 * An Agent's own key/value pairs: `role=reviewer`, `issue=123`,
 * `parent=<agent id>`.
 *
 * Whatever a person or an agent wants to say about an Agent that DevHub has
 * no field for — most of all an orchestrating agent tagging the agents it
 * started, so that `devhub --tell agent list --meta parent=<its id>` finds them
 * again. DevHub reads none of it but the mark of its own sessions
 * (`ownSessions.ts`): it is kept with the Agent (`state.json`, across a
 * restart), shown quietly in the Agent row's tooltip, and listed by
 * `--tell agent list --json` / `agent show --json`.
 *
 * Small on purpose, and checked in one place for every door it comes in by —
 * the command line, the socket, the state file: a key is a short identifier,
 * a value one line of text, and an Agent carries a bounded number of them.
 */

import { hasControlCharacter } from "./controlCharacters.js";
import { Refusal } from "./refusal.js";

/** The longest key, in characters. */
export const META_KEY_LIMIT = 32;
/** A key: a letter, then letters, digits, `_`, `.` or `-`. */
const META_KEY = new RegExp(
  `^[A-Za-z][A-Za-z0-9_.-]{0,${String(META_KEY_LIMIT - 1)}}$`,
  "u",
);
/** The longest value, in characters. */
export const META_VALUE_LIMIT = 256;
/** The most pairs one Agent carries. */
export const META_PAIR_LIMIT = 32;

export type AgentMeta = Readonly<Record<string, string>>;

export const NO_META: AgentMeta = Object.freeze({});

/** Why `key` cannot be a key, in a sentence; undefined when it can. */
export function metaKeyProblem(key: string): string | undefined {
  return META_KEY.test(key)
    ? undefined
    : `${JSON.stringify(key)} はメタデータのキーにできません。キーは英字で始め、英数字・'_'・'.'・'-' で ${String(META_KEY_LIMIT)} 文字までです。`;
}

/** Why `value` cannot be a value, in a sentence; undefined when it can. */
export function metaValueProblem(value: string): string | undefined {
  if ([...value].length > META_VALUE_LIMIT)
    return `メタデータの値は ${String(META_VALUE_LIMIT)} 文字までにしてください。`;
  // One line: it is drawn as a line of a tooltip and printed as one by --tell.
  if (hasControlCharacter(value))
    return "メタデータの値は制御文字のない 1 行にしてください。";
  return undefined;
}

/**
 * `meta` with `key` set to `value`, or removed when `value` is undefined.
 * The same object back when nothing changes; throws the sentence when the
 * pair, or one pair too many, is refused.
 */
export function withMeta(
  meta: AgentMeta,
  key: string,
  value: string | undefined,
): AgentMeta {
  const keyProblem = metaKeyProblem(key);
  if (keyProblem !== undefined) throw new Refusal(keyProblem);
  if (value === undefined) {
    if (!(key in meta)) return meta;
    const { [key]: _removed, ...rest } = meta;
    return Object.freeze(rest);
  }
  const valueProblem = metaValueProblem(value);
  if (valueProblem !== undefined) throw new Refusal(valueProblem);
  if (meta[key] === value) return meta;
  if (!(key in meta) && Object.keys(meta).length >= META_PAIR_LIMIT)
    throw new Refusal(
      `エージェントのメタデータのキーは ${String(META_PAIR_LIMIT)} 個までです。先にどれかを外してください。`,
    );
  return Object.freeze({ ...meta, [key]: value });
}

/** A whole set of pairs, checked as `withMeta` checks each (for a state file). */
export function checkedMeta(
  record: Readonly<Record<string, string>>,
): AgentMeta {
  let meta: AgentMeta = NO_META;
  for (const [key, value] of Object.entries(record))
    meta = withMeta(meta, key, value);
  return meta;
}

/** One `--meta KEY=VALUE`, checked (`checkMetaKey`, `checkMetaValue`). */
export interface AgentMetaPair {
  readonly key: string;
  readonly value: string;
}

/** `KEY=VALUE`, as `--meta` takes it: the first `=` splits. */
export function parseMetaPair(text: string): AgentMetaPair | string {
  const at = text.indexOf("=");
  if (at <= 0)
    return `--meta には KEY=VALUE を渡してください (${JSON.stringify(text)} ではなく)。`;
  const key = text.slice(0, at);
  const value = text.slice(at + 1);
  return metaKeyProblem(key) ?? metaValueProblem(value) ?? { key, value };
}
