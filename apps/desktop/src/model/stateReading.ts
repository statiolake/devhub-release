/**
 * How a value out of `state.json` is read, and how one that is not what it
 * should be is refused: by the path of the field and what was in it.
 *
 * A shape is declared once, out of the readers below (`stateRecord.ts`): what
 * a declaration gives is the reader of the file, the check of a record made in
 * this process before it is written, and the static type of both (`ReadBy`).
 *
 * No field is taken with `as`: `memberOf` refuses everything that is not a
 * member, and `number` is asked before anybody compares it (`"300" < 200 ||
 * "300" > 400` is false both ways). A key no declaration names is ignored: a
 * field an earlier DevHub wrote must not make a file this build cannot open. A
 * key it names, and the file has, has to mean what the declaration says; `null`
 * is a key that is not there.
 *
 * One wrong value is not worth the file. Reading a file, the declaration says
 * where a refusal ends (`Mend`): a value that is the screen's, or is read again
 * once DevHub runs, takes its default (`defaulted`); an entry of a list is left
 * out and the others kept (`entriesOf`). What is in neither is the frame, and
 * refuses the file. A record made in this process is checked with neither: what
 * is wrong in it is a bug, and is not written.
 *
 * A refusal travels as the `cause` of a `STATE_INVALID`, which
 * `StateError.describe` renders beside the file's name.
 */

import type { Flat } from "./mutable.js";
import { keyUnder } from "./keyUnder.js";
import { isAbsolutePath } from "./pathNames.js";
import { jsonOrString } from "./jsonValue.js";
import { cutTo, named } from "./cutText.js";
import { isRecord } from "./record.js";
import { isMachineId, type MachineId } from "./machineId.js";
import {
  AGENT_NAME_MAX,
  AGENT_NAME_RULE,
  agentNameProblem,
  isAgentName,
} from "./agentName.js";
import { DomainError } from "./domainError.js";
import { failureText } from "./failure.js";
import { scrubSecrets } from "./secretShapes.js";
import { isAgentProfileId } from "./ids.js";
import { isModelName } from "./agentModel.js";

export type StateErrorCode =
  | "STATE_IO"
  | "STATE_PERMISSION_DENIED"
  | "STATE_UNSAFE_PATH"
  | "STATE_INVALID"
  | "STATE_NEWER_VERSION";

/** Whose a file is that this DevHub does not know the version of, before the noun. */
export const NEWER_WROTE = "この DevHub より新しい DevHub が書いた";

/** What each code means, in the words the person using DevHub gets to read. */
const STATE_ERROR_REASON: Readonly<Record<StateErrorCode, string>> = {
  STATE_IO: "ファイルを読み書きできませんでした",
  STATE_PERMISSION_DENIED: "アクセスする権限がありません",
  STATE_UNSAFE_PATH: "あなただけが読み書きできる通常のファイルではありません",
  STATE_INVALID: "DevHub が使える内容ではありません",
  STATE_NEWER_VERSION: `${NEWER_WROTE}ファイルです`,
};

/**
 * A failure of the state store, said in full.
 *
 * The code alone is what the app branches on; `describe()` is what a person
 * reads, and it names the file and what happened to it. A message that says
 * only "changes could not be saved" leaves the reader with nothing to check,
 * so the path and the operating system's own words travel with the failure
 * from here to the alert instead of being dropped at the boundary.
 */
export class StateError extends Error {
  readonly path: string | undefined;

  constructor(
    readonly code: StateErrorCode,
    options?: { readonly path?: string; readonly cause?: unknown },
  ) {
    super(
      code,
      options?.cause === undefined ? undefined : { cause: options.cause },
    );
    this.name = "StateError";
    this.path = options?.path;
  }

  /** What the error under it said; none when it said nothing. */
  under(): string | undefined {
    return this.cause instanceof Error && this.cause.message.length > 0
      ? this.cause.message
      : undefined;
  }

  /**
   * `fallbackPath` is for the failures raised before the store is reached —
   * validation of the record about to be written knows what is wrong but not
   * where it was going, and the caller that holds the store knows the file.
   */
  describe(fallbackPath?: string): string {
    const where = this.path ?? fallbackPath ?? "DevHub's state";
    const under = this.under();
    const cause = under === undefined ? "" : ` (${scrubSecrets(under)})`;
    return `${where}: ${STATE_ERROR_REASON[this.code]}${cause}`;
  }
}

export function fail(code: StateErrorCode, path?: string): never {
  throw new StateError(code, { path });
}

/** Refuse what a document says, in words. */
export function refuseState(why: string): never {
  throw new StateError("STATE_INVALID", { cause: new Error(why) });
}

/**
 * Refuse a record the *document* got wrong, and let a bug through.
 *
 * `DomainError` is the one that genuinely means "this record is not valid":
 * the domain looked at the value and said no. Everything else propagates,
 * because a bug is a crash with the cause attached and not a lost session.
 */
export function refuseRecord<T>(where: string, work: () => T): T {
  try {
    return work();
  } catch (error) {
    if (error instanceof DomainError) {
      throw new StateError("STATE_INVALID", {
        cause: new Error(`${where}: ${error.message}`, { cause: error }),
      });
    }
    throw error;
  }
}

/** The words a decode refusal contributes to what the person reads. */
export function detailOf(error: unknown): string {
  if (error instanceof StateError) {
    return error.under() ?? STATE_ERROR_REASON[error.code];
  }
  return failureText(error);
}

/** One thing of a file that did not read and that DevHub goes on without. */
export interface Mend {
  /** What it is, as the person is told. */
  readonly what: string;
  /** Which field it is and what was in it. */
  readonly reason: string;
  /**
   * What was done: an entry of a list is `out`, a value has its `default`, a
   * name longer than one may be is `cut`.
   */
  readonly how: "out" | "default" | "cut";
}

/** What of a file did not read, and where the file as it was is kept. */
export interface Mended {
  readonly file: string;
  readonly mends: readonly Mend[];
}

/**
 * The value at `where`, as what it has to be, or a refusal that names `where`.
 * With `mends`, a refusal ends where the declaration says so and is put there.
 */
export type Read<T> = (where: string, value: unknown, mends?: Mend[]) => T;

/** What `read` reads; where it refuses and may be mended, what `instead` gives. */
export function mending<T, I>(
  mends: Mend[] | undefined,
  mend: Omit<Mend, "reason">,
  read: () => T,
  instead: () => I,
): T | I {
  if (mends === undefined) return read();
  const before = mends.length;
  try {
    return read();
  } catch (error) {
    if (!(error instanceof StateError)) throw error;
    // What was mended inside it is gone with it.
    mends.splice(before, Infinity, { ...mend, reason: detailOf(error) });
    return instead();
  }
}

/** A `Read` of a key that may be absent. */
export interface OptionalRead<T> extends Read<T | undefined> {
  readonly optional: true;
}

/** What `R` reads: the declaration's static type. */
export type ReadBy<R> = R extends Read<infer T> ? T : never;

type Fields = Readonly<Record<string, Read<unknown>>>;

type RecordOf<F extends Fields> = Flat<
  {
    -readonly [K in keyof F as F[K] extends OptionalRead<unknown>
      ? never
      : K]: ReadBy<F[K]>;
  } & {
    -readonly [K in keyof F as F[K] extends OptionalRead<unknown>
      ? K
      : never]?: ReadBy<F[K]>;
  }
>;

/** The offending value, said back short enough to read in one line. */
function render(value: unknown): string {
  if (value === undefined) return "nothing";
  return named(jsonOrString(value));
}

function shouldBe(where: string, expected: string, value: unknown): string {
  return `${where} should be ${expected}, and the file has ${render(value)}`;
}

function refuse(where: string, expected: string, value: unknown): never {
  throw new StateError("STATE_INVALID", {
    cause: new Error(shouldBe(where, expected, value)),
  });
}

export function text(where: string, value: unknown): string {
  if (typeof value !== "string") refuse(where, "a string", value);
  return value;
}

/** A path from the root of its machine. */
export function absolutePath(where: string, value: unknown): string {
  const path = text(where, value);
  if (!isAbsolutePath(path)) refuse(where, "an absolute path", value);
  return path;
}

/** Which machine (`model/machineId.ts`). */
export function storedMachineId(where: string, value: unknown): MachineId {
  if (!isMachineId(value)) refuse(where, "a machine's id", value);
  return value;
}

export function number(where: string, value: unknown): number {
  if (typeof value !== "number" || !Number.isFinite(value)) {
    refuse(where, "a number", value);
  }
  return value;
}

export function yesOrNo(where: string, value: unknown): boolean {
  if (typeof value !== "boolean") refuse(where, "true or false", value);
  return value;
}

/** One of some words. */
export function memberOf<const T extends string>(
  allowed: readonly T[],
): Read<T> {
  return (where, value) => {
    const found = allowed.find((one) => one === value);
    if (found === undefined) {
      refuse(where, `one of ${allowed.join(", ")}`, value);
    }
    return found;
  };
}

export function object(where: string, value: unknown): Record<string, unknown> {
  if (!isRecord(value)) {
    refuse(where, "an object", value);
  }
  return value as Record<string, unknown>;
}

export function listOf<T>(read: Read<T>): Read<T[]> {
  return (where, value, mends) => {
    if (!Array.isArray(value)) refuse(where, "an array", value);
    return value.map((entry: unknown, index) =>
      read(`${where}[${String(index)}]`, entry, mends),
    );
  };
}

/** `listOf`, whose entries stand each for itself: one that does not read is left out, and called `what`. */
export function entriesOf<T>(
  read: Read<T>,
  what: (entry: unknown) => string,
): Read<T[]> {
  return (where, value, mends) => {
    if (!Array.isArray(value)) refuse(where, "an array", value);
    return value.flatMap((entry: unknown, index) =>
      mending(
        mends,
        { what: what(entry), how: "out" },
        () => [read(`${where}[${String(index)}]`, entry, mends)],
        () => [],
      ),
    );
  };
}

/** An entry as `word` and the first of `keys` it has a text under. */
export function called(
  word: string,
  ...keys: readonly string[]
): (entry: unknown) => string {
  return (entry) => {
    const from = (entry ?? {}) as Readonly<Record<string, unknown>>;
    const name = keys
      .map((key) => from[key])
      .find((one) => typeof one === "string");
    return name === undefined ? word : `${word}「${name}」`;
  };
}

/** A history of `what`, newest first, of at most `limit`: absent is empty. */
export function notesOf<T>(
  read: Read<T>,
  limit: number,
  what: string,
): Read<T[]> {
  const entries = or(
    entriesOf(read, () => `${what}の 1 件`),
    [],
  );
  // Mended in this process too: a history must not keep the work beside it
  // from being saved. One that is no list has lost its entries, and has not
  // taken a default.
  return (where, value, mends = []) =>
    mending(
      mends,
      { what, how: "out" },
      () => entries(where, value, mends),
      () => [],
    ).slice(0, limit);
}

/** An object whose keys are the file's own: a process's environment. */
export function mapOf<T>(read: Read<T>): Read<Record<string, T>> {
  return (where, value, mends) =>
    Object.fromEntries(
      Object.entries(object(where, value)).map(([key, entry]) => [
        key,
        read(`${where}.${key}`, entry, mends),
      ]),
    );
}

/**
 * An object of declared keys, in the order they are declared. One that is
 * absent is there as `undefined`, which no file is given: set later, it is
 * written in its own place.
 */
export function record<F extends Fields>(fields: F): Read<RecordOf<F>> {
  return (where, value, mends) => {
    const found = object(where, value);
    const out: Record<string, unknown> = {};
    for (const [key, read] of Object.entries(fields)) {
      out[key] = read(keyUnder(where, key), found[key], mends);
    }
    return out as RecordOf<F>;
  };
}

/** One of some records, told apart by the word under `tag`. */
export function tagged<
  K extends string,
  const V extends Readonly<Record<string, Fields>>,
>(
  tag: K,
  variants: V,
): Read<
  {
    [T in keyof V & string]: Flat<{ [P in K]: T } & RecordOf<V[T]>>;
  }[keyof V & string]
> {
  const word = memberOf(Object.keys(variants));
  const reads = new Map(
    Object.entries(variants).map(([name, fields]) => [name, record(fields)]),
  );
  return (where, value, mends) => {
    const name = word(`${where}.${tag}`, object(where, value)[tag]);
    return { [tag]: name, ...reads.get(name)!(where, value, mends) } as never;
  };
}

/** A key that may be absent. */
export function optional<T>(read: Read<T>): OptionalRead<T> {
  return Object.assign(
    (where: string, value: unknown, mends?: Mend[]) =>
      value === undefined || value === null
        ? undefined
        : read(where, value, mends),
    { optional: true as const },
  );
}

/** A key that, absent, is read as if the file had `otherwise`. */
export function or<T>(
  read: Read<T>,
  otherwise: NonNullable<unknown>,
  /** With this, one that does not read is `otherwise` too (`defaulted`). */
  what?: string,
): Read<T> {
  const present: Read<T> = (where, value, mends) =>
    read(where, value ?? otherwise, mends);
  return what === undefined ? present : defaulted(present, otherwise, what);
}

/**
 * A value that is not worth the file: where a thing is on the screen, or what
 * is read again once DevHub runs. One that does not read is `otherwise`, and
 * called `what`; with no `otherwise`, it is not there.
 */
export function defaulted<T>(
  read: Read<T>,
  otherwise: NonNullable<unknown>,
  what: string,
): Read<T>;
export function defaulted<T>(
  read: Read<T>,
  otherwise: undefined,
  what: string,
): Read<T | undefined>;
export function defaulted<T>(
  read: Read<T>,
  otherwise: unknown,
  what: string,
): Read<T | undefined> {
  return (where, value, mends) =>
    mending(
      mends,
      { what, how: "default" },
      () => read(where, value, mends),
      () => (otherwise === undefined ? undefined : read(where, otherwise)),
    );
}

/** A key whose value is left out where it does not read: a note, never what something needs to run. */
export function lenient<T>(
  read: (value: unknown) => T | undefined,
): OptionalRead<T> {
  return Object.assign((_where: string, value: unknown) => read(value), {
    optional: true as const,
  });
}

/** What `read` reads, where it `holds` as well. */
export function checked<T, Held extends T>(
  read: Read<T>,
  holds: (value: T) => value is Held,
  expected: string,
): Read<Held>;
export function checked<T>(
  read: Read<T>,
  holds: (value: T) => boolean,
  expected: string,
): Read<T>;
export function checked<T>(
  read: Read<T>,
  holds: (value: T) => boolean,
  expected: string,
): Read<T> {
  return (where, value, mends) => {
    const found = read(where, value, mends);
    if (!holds(found)) refuse(where, expected, value);
    return found;
  };
}

/**
 * `checked`, of what may hold a key (a command, its arguments, its
 * environment): the refusal says which field and what it should be, never what
 * is in it.
 */
export function checkedUnsaid<T>(
  read: Read<T>,
  holds: (value: T) => boolean,
  expected: string,
): Read<T> {
  return (where, value, mends) => {
    const found = read(where, value, mends);
    if (!holds(found)) refuseState(`${where} should be ${expected}`);
    return found;
  };
}

/**
 * What an Agent, or its profile, is called (`agentNameProblem`). A longer one,
 * which an older DevHub took, is cut: a name is not worth the Agent.
 */
export const storedAgentName: Read<string> = (where, value, mends) => {
  const name = text(where, value);
  if (mends === undefined || agentNameProblem(name) !== "long")
    return checked(text, isAgentName, AGENT_NAME_RULE)(where, value);
  const cut = [...name.trimStart()].slice(0, AGENT_NAME_MAX).join("");
  mends.push({
    what: `名前「${cutTo(cut, 20)}」`,
    reason: shouldBe(where, AGENT_NAME_RULE, value),
    how: "cut",
  });
  return cut;
};

/** The profile an Agent was launched with, by its id. */
export const profileId = checked(text, isAgentProfileId, "a profile id");

/** A model, by the name its CLI has for it. */
export const modelName = checked(text, isModelName, "a model's name");

/** What the model's own reading makes of it; `undefined` refuses it. */
export function readAs<T>(
  read: (value: unknown) => T | undefined,
  expected: string,
): Read<T> {
  return (where, value) => read(value) ?? refuse(where, expected, value);
}

/** What `read` reads, where the domain makes something of it too. */
export function accepted<T>(
  read: Read<T>,
  make: (value: T) => unknown,
): Read<T> {
  return (where, value, mends) => {
    const found = read(where, value, mends);
    refuseRecord(where, () => make(found));
    return found;
  };
}
