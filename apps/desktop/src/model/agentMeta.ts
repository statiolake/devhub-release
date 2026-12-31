/**
 * An Agent's own key/value pairs (`docs/devhub-cli.md`, "An Agent's metadata").
 *
 * Small on purpose, and checked in one place for every door it comes in by —
 * the command line, the socket, the state file: a key is a short identifier, a
 * value one line of text, and an Agent carries a bounded number of them.
 */

import { ok, refused, type Result } from "./result.js";
import { Refusal } from "./refusal.js";
import { lineProblem } from "./textLimits.js";

export const META_KEY_LIMIT = 32;
export const META_KEY_CHARACTERS = "[A-Za-z0-9_.-]";
const META_KEY = new RegExp(
  `^[A-Za-z]${META_KEY_CHARACTERS}{0,${String(META_KEY_LIMIT - 1)}}$`,
  "u",
);
export const META_VALUE_LIMIT = 256;
export const META_PAIR_LIMIT = 32;

export type AgentMeta = Readonly<Record<string, string>>;

export const NO_META: AgentMeta = Object.freeze({});

export function metaKeyProblem(key: string): string | undefined {
  return META_KEY.test(key)
    ? undefined
    : `${JSON.stringify(key)} はメタデータのキーにできません。キーは英字で始め、英数字・'_'・'.'・'-' で ${String(META_KEY_LIMIT)} 文字までです。`;
}

export function metaValueProblem(value: string): string | undefined {
  // One line: it is drawn as a line of a tooltip and printed as one by --tell.
  return lineProblem("メタデータの値", value, META_VALUE_LIMIT);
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
    if (!Object.hasOwn(meta, key)) return meta;
    const { [key]: _removed, ...rest } = meta;
    return Object.freeze(rest);
  }
  const valueProblem = metaValueProblem(value);
  if (valueProblem !== undefined) throw new Refusal(valueProblem);
  if (meta[key] === value) return meta;
  if (!Object.hasOwn(meta, key) && Object.keys(meta).length >= META_PAIR_LIMIT)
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

export interface AgentMetaPair {
  readonly key: string;
  readonly value: string;
}

export const pairsOf = (meta: AgentMeta): readonly AgentMetaPair[] =>
  Object.entries(meta).map(([key, value]) => ({ key, value }));

/** `KEY=VALUE`, as `--meta` takes it: the first `=` splits. */
export function parseMetaPair(text: string): Result<AgentMetaPair> {
  const at = text.indexOf("=");
  if (at <= 0)
    return refused(
      `--meta には KEY=VALUE を渡してください (${JSON.stringify(text)} ではなく)。`,
    );
  const key = text.slice(0, at);
  const value = text.slice(at + 1);
  const problem = metaKeyProblem(key) ?? metaValueProblem(value);
  return problem === undefined ? ok({ key, value }) : refused(problem);
}
