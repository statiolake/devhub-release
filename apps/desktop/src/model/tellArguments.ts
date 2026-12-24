/**
 * What a `devhub --tell` verb takes, as its card declares it
 * (`verbCards.ts`): a signature of the command line's reader
 * (`commandLine.ts`), each of whose arguments also says what its text is.
 *
 * Every argument is one text to the reader. What the text is — a count, a
 * task, a `KEY=VALUE` — its declared type says: it reads the text, or
 * refuses it in the words an Agent is given, naming the argument
 * (`Refusal`). Pure.
 */

import { parseInterval } from "./interval.js";
import {
  type GateId,
  type TaskId,
  type EscalationId,
  type TroubleId,
  parseGateId,
  parseTaskId,
} from "./orchestrationIds.js";
import { parseMetaPair } from "./agentMeta.js";
import { modelProblem } from "./agentModel.js";
import { AGENT_NAME_PROBLEMS, agentNameProblem } from "./agentName.js";
import type { FlagParameter, Parameter, Signature } from "./commandLine.js";
import { readRaised } from "./raised.js";
import { GateTermError, parseGateTerm, type GateTerm } from "./gateTerms.js";
import { parseNodeRef, type NodeRef } from "./plan.js";
import type { Schema } from "./schema.js";
import { Refusal } from "./refusal.js";

/** What an argument's text is: `named` is how the line names the argument (`--last`). */
export interface ReadsText<T> {
  (text: string, named: string): T;
  /** The words it takes, where it takes some words only: `--help` shows them. */
  readonly allowed?: readonly string[];
}

/** What the texts of an argument given any number of times are, together. */
export type GathersTexts<T> = (texts: readonly string[], named: string) => T;

/** A verb's positional. */
export interface TellPositional extends Parameter {
  /** How a refusal names it; none: `<name>`. */
  readonly shown?: string;
  /** How a form of the verb shows it, where that is shorter; none: as a refusal names it. */
  readonly brief?: string;
  /** The words it may be, where what reads them says a refusal of its own. */
  readonly values?: readonly string[];
  /** What its text is; none: the text, as it is written. */
  readonly reads?: ReadsText<unknown>;
  /** The field's value where it is not given; none: no field. */
  readonly absent?: unknown;
}

/**
 * Why `--help` does not say a flag:
 *
 * - `gone`: taken to be refused with where what it did went;
 * - `wrong turn`: taken to be answered with what to do instead;
 * - `DevHub's ssh gives it`: the ssh DevHub starts itself, nobody else.
 */
export type Unsaid = "gone" | "wrong turn" | "DevHub's ssh gives it";

/** A verb's flag. */
export interface TellFlag extends FlagParameter {
  /** What its value is called in a form of the verb; none: the words it may be, else `<name>`. */
  readonly shown?: string;
  /** The words it may be, where what reads them says a refusal of its own. */
  readonly values?: readonly string[];
  /** The command's field it fills; none: its name in camel case. */
  readonly key?: string;
  /** What its text is; none: the text, as it is written. */
  readonly reads?: ReadsText<unknown>;
  /** What its texts are together: it may be given any number of times. */
  readonly gathers?: GathersTexts<unknown>;
  /** Given as `-`, its text is what is piped in. */
  readonly stdin?: true;
  /** The field's value where the flag is not given; none: no field. */
  readonly absent?: unknown;
  /** The line is refused with this where the flag is not given. */
  readonly required?: Said;
  /** Why `--help` does not say it of this verb; none: it says it. */
  readonly unsaid?: Unsaid;
}

/** What a refusal says; a function: made with how the verb is typed (`synopsisOf`, `verbForms.ts`). */
export type Said = string | ((synopsis: string) => string);

/** What a verb takes. */
export interface TellSignature extends Signature {
  readonly positionals?: readonly TellPositional[];
  readonly flags?: readonly TellFlag[];
  /**
   * Set on a verb that takes text: a word left over is refused as text given
   * in a positional place, with how the verb is typed (`TEXT_RULE`).
   */
  readonly text?: true;
  /** Said where the positionals are not as declared, in place of which one. */
  readonly wants?: Said;
  /** Its words are the `:` line's, read by its own reader (`pane`, `term`). */
  readonly own?: true;
}

/**
 * How every verb takes text, said once —
 * in `--help` and in each refusal of text given another way: always as a
 * named flag's value, never as positional words; a flag of a text that
 * may be long (`TellFlag.stdin`) reads it from stdin with `-`. The
 * words someone is told are `--text` wherever they go (`agent send`,
 * `agent answer`, `escalation screen … answer`, `notify`, `browser ask`,
 * `orchestrator emit`).
 */
export const TEXT_RULE =
  "文はどのコマンドでもフラグの値で渡す (位置引数では渡さない)。相手に伝える言葉は --text、題は --title、本文は --body、始めのメッセージは --prompt、理由は --reason、記録は --note。空白を含むならクォートし、長い文は - で標準入力から読む (1 コマンドに 1 つ)";

// --- declaring them --------------------------------------------------------

type Options<A> = Partial<Omit<A, "name" | "schema">>;

/** An argument named `N` that is a text, declared with `O`. */
type Text<N extends string, O = unknown> = {
  readonly name: N;
  readonly schema: Schema;
} & NoInfer<O>;

const TEXT: Schema = { type: "string" };

/** A positional. */
export function positional<const N extends string>(name: N): Text<N>;
export function positional<
  const N extends string,
  const O extends Options<TellPositional>,
>(name: N, options: O): Text<N, O>;
export function positional(name: string, options?: object): unknown {
  return { name, schema: TEXT, ...options };
}

/** A flag that takes a value. */
export function flag<const N extends string>(name: N): Text<N>;
export function flag<const N extends string, const O extends Options<TellFlag>>(
  name: N,
  options: O,
): Text<N, O>;
export function flag(name: string, options?: Options<TellFlag>): unknown {
  const many = options?.gathers !== undefined;
  return { name, schema: TEXT, ...(many ? { many } : {}), ...options };
}

/** A flag that stands alone. */
export function toggle<const N extends string>(name: N): { readonly name: N };
export function toggle<
  const N extends string,
  const O extends Options<TellFlag>,
>(name: N, options: O): { readonly name: N } & NoInfer<O>;
export function toggle(name: string, options?: object): unknown {
  return { name, ...options };
}

// --- what a text is --------------------------------------------------------

/** One of `allowed`, or refused naming them. */
export function oneOf<const T extends string>(
  allowed: readonly T[],
): ReadsText<T> {
  const reads = (text: string, named: string) => {
    if (!(allowed as readonly string[]).includes(text))
      throw new Refusal(
        `${named} には ${allowed.join("、")} のどれかを渡してください。`,
      );
    return text as T;
  };
  return Object.assign(reads, { allowed });
}

/** Every text, in order. */
export const list: GathersTexts<readonly string[]> = (texts) => texts;

/** A whole number from `min` to `max`. */
export function count(min: number, max: number): ReadsText<number> {
  return (text, named) => {
    if (!/^\d+$/.test(text))
      throw new Refusal(`${named} には整数を渡してください。`);
    const number = Number(text);
    if (number < min || number > max)
      throw new Refusal(
        `${named} には ${String(min)} から ${String(max)} の数を渡してください。`,
      );
    return number;
  };
}

/** A task: `#12`, `12`, `T12` or `%12`. */
export function typedTaskId(text: string): TaskId {
  const id = parseTaskId(text);
  if (id === undefined)
    throw new Refusal(
      `${JSON.stringify(text)} はタスクの id ではありません (12、#12、%12 のように)。`,
    );
  return id;
}

/** An escalation: `#12`, `12`, `E12` or `!12`. */
export function typedEscalationId(text: string): EscalationId {
  const id = readRaised(text, "escalation")?.id;
  if (id === undefined)
    throw new Refusal(
      `${JSON.stringify(text)} はエスカレーションの id ではありません (12 や #12 のように)。`,
    );
  return id;
}

/** A gate: `g3`, `gate=3`, `3`. */
export function gateId(text: string): GateId {
  const id = parseGateId(text);
  if (id === undefined)
    throw new Refusal(
      `${JSON.stringify(text)} はゲートではありません (g3、gate=3 のように)。`,
    );
  return id;
}

/** A trouble's number, as `trouble <verb>` takes it. */
export function typedTroubleId(verb: string): ReadsText<TroubleId> {
  return (text) => {
    const id = readRaised(text, "trouble")?.id;
    if (id === undefined)
      throw new Refusal(
        `trouble ${verb} には困りごとの番号を渡してください (${JSON.stringify(text)} ではなく。番号は trouble list で見られます)。`,
      );
    return id;
  };
}

/** A line of the leader's memory, as `memory <verb>` takes it. */
export function memoryLine(verb: string): ReadsText<number> {
  return (text) => {
    const n = Number(text);
    if (!Number.isInteger(n) || n < 1)
      throw new Refusal(
        `memory ${verb} には記憶の行の番号を渡してください (${JSON.stringify(text)} ではなく。番号は memory show で見られます)。`,
      );
    return n;
  };
}

/** The whole of an ISO date, or date and time: `Date.parse` passes over words after one. */
const ISO_TIME =
  /^\d{4}-\d{2}-\d{2}(?:[T ]\d{1,2}:\d{2}(?::\d{2}(?:\.\d+)?)? ?(?:Z|UTC|GMT|[+-]\d{2}:?\d{2})?)?$/iu;

/** An ISO date and time (local unless it says otherwise), as ms. */
export const isoTime: ReadsText<number> = (text, named) => {
  const trimmed = text.trim();
  const ms = ISO_TIME.test(trimmed) ? Date.parse(trimmed) : Number.NaN;
  if (!Number.isFinite(ms))
    throw new Refusal(
      `${named} には 2026-11-10T09:00 や 2026-11-10 のような ISO の日時を渡してください (${JSON.stringify(text)} ではなく)。`,
    );
  return ms;
};

/** A node of the plan: `12`/`t12` a task, `g3` a gate. */
export const nodeRef: ReadsText<NodeRef> = (text, named) => {
  const ref = parseNodeRef(text);
  if (ref === undefined)
    throw new Refusal(
      `${named} には計画のノードを渡してください: タスク (12、%12) かゲート (g3、gate=3) (${JSON.stringify(text)} ではなく)。`,
    );
  return ref;
};

/** The plan's nodes, `A,B` and again; a text that names none is refused. */
export const nodeRefs: GathersTexts<readonly NodeRef[]> = (texts, named) =>
  texts.flatMap((text) => {
    const refs = text
      .split(",")
      .map((one) => one.trim())
      .filter((one) => one !== "");
    return (refs.length === 0 ? [text] : refs).map((one) =>
      nodeRef(one, named),
    );
  });

/** A priority: a finite number. */
export function priorityValue(text: string): number {
  const value = Number(text);
  if (text.trim() === "" || !Number.isFinite(value))
    throw new Refusal(
      `優先度は数です (大きいほど先)。${JSON.stringify(text)} は使えません。`,
    );
  return value;
}

/** `3d` (from when the gate is armed) or `2026-11-20T09:00`. */
export function expectation(
  text: string,
): { readonly expectMs: number } | { readonly expectAt: number } {
  const ms = parseInterval(text);
  if (ms !== undefined) return { expectMs: ms };
  try {
    return { expectAt: isoTime(text, "--expect") };
  } catch (error) {
    if (!(error instanceof Refusal)) throw error;
    throw new Refusal(
      `--expect には期間 (整数と単位 s・m・h・d: 90m、2h、3d) か日時 (2026-12-20T18:00、2026-12-20) を渡してください。${JSON.stringify(text)} はどちらの形でもありません。期間はゲートが有効になったときから数え、日時はそのまま予定の時刻です。`,
    );
  }
}

/** The conditions of a gate (any of them); refused with the kinds it takes. */
export const gateTerms: GathersTexts<readonly GateTerm[]> = (texts) =>
  texts.map((text) => {
    try {
      return parseGateTerm(text, (time) => isoTime(time, "--until time:"));
    } catch (error) {
      if (error instanceof GateTermError) throw new Refusal(error.message);
      throw error;
    }
  });

/**
 * `URL`, `URL=LABEL` and `'URL LABEL'`: a URL has no
 * space in it, so the first space ends it; an `=` before that ends it when
 * no `?` comes before it (a query's `=` is the URL's own: label such a URL
 * with a space). The label may hold spaces and `=` of its own.
 */
export function splitLink(value: string): {
  readonly url: string;
  readonly label?: string;
} {
  const trimmed = value.trim();
  const space = trimmed.search(/\s/u);
  const query = trimmed.indexOf("?");
  const equals = trimmed.indexOf("=");
  // The URL ends at the first space, or at an `=` before that with no `?`
  // before it, whichever comes first: a label may have spaces of its own.
  const url = space < 0 ? trimmed : trimmed.slice(0, space);
  const at =
    equals > 0 &&
    (space < 0 || equals < space) &&
    (query < 0 || query > url.length || equals < query)
      ? equals
      : space;
  if (at < 0) return { url: trimmed };
  const label = trimmed
    .slice(at + 1)
    .trim()
    .replace(/^=\s*/u, "");
  return label === ""
    ? { url: trimmed.slice(0, at) }
    : { url: trimmed.slice(0, at), label };
}

/** An escalation's links, and the labels of those that have one. */
export const links: GathersTexts<{
  readonly links: readonly string[];
  readonly linkLabels?: Readonly<Record<string, string>>;
}> = (texts) => {
  const split = texts.map(splitLink);
  const labels = split.flatMap(({ url, label }) =>
    label === undefined ? [] : [[url, label] as const],
  );
  return {
    links: split.map(({ url }) => url),
    ...(labels.length === 0 ? {} : { linkLabels: Object.fromEntries(labels) }),
  };
};

/** Files, each `PATH[=CAPTION]`, as typed (made absolute later). */
export const attachments: GathersTexts<
  readonly {
    readonly kind: "path";
    readonly path: string;
    readonly caption?: string;
  }[]
> = (texts) =>
  texts.map((text) => {
    const equals = text.indexOf("=");
    const path = equals < 0 ? text : text.slice(0, equals);
    const caption = equals < 0 ? "" : text.slice(equals + 1).trim();
    if (path.trim() === "")
      throw new Refusal(
        "--attach にはファイルを渡してください: --attach shot.png[=caption]",
      );
    if (/^att-[0-9a-f]{8}$/u.test(path))
      throw new Refusal(
        `${path}: 添付の id はなくなりました。ファイルそのものを添付してください: --attach FILE[=CAPTION]`,
      );
    return { kind: "path", path, ...(caption === "" ? {} : { caption }) };
  });

/** A model's name (`agentModel.ts`). */
export function typedModelName(text: string): string {
  const name = text.trim();
  const problem = modelProblem(name);
  if (problem !== undefined) throw new Refusal(`${problem}.`);
  return name;
}

/** What an Agent is to be called (`agentNameProblem`). */
export function typedAgentName(text: string): string {
  const name = text.trim();
  const problem = agentNameProblem(name);
  if (problem !== undefined) throw new Refusal(AGENT_NAME_PROBLEMS[problem]);
  return name;
}

/** `KEY=VALUE`s, checked (`agentMeta.ts`); a key given twice is refused. */
export const metaPairs: GathersTexts<
  readonly { readonly key: string; readonly value: string }[]
> = (texts) => {
  const pairs: { readonly key: string; readonly value: string }[] = [];
  for (const text of texts) {
    const pair = parseMetaPair(text);
    if (typeof pair === "string") throw new Refusal(pair);
    if (pairs.some((one) => one.key === pair.key))
      throw new Refusal(
        `--meta ${pair.key} が 2 回以上あります。1 回にしてください。`,
      );
    pairs.push(pair);
  }
  return pairs;
};
