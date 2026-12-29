/**
 * How a verb's line is shown to whoever types it — in `--help` and in the
 * refusals that say the form —, made from what the verb takes
 * (`TellSignature`): each argument's name, its value or the values it may
 * have, whether it may be left out or given again, whether `-` reads it from
 * stdin.
 *
 * What a signature does not say is how its arguments go together: which stand
 * for one another, which only go with another, which one of several forms has.
 * An entry says that (`VerbForm`), naming the arguments and never spelling them.
 * Pure.
 */

import { onOneLine } from "./cutText.js";
import type {
  TellFlag,
  TellPositional,
  TellSignature,
} from "./tellArguments.js";

/** A part of a form: an argument by its name, or how some stand together. */
export type Part =
  | string
  | { readonly all: readonly Part[] }
  | { readonly maybe: readonly Part[] }
  | { readonly either: readonly Part[]; readonly between: string }
  | { readonly oneNeeded: readonly Part[] }
  | {
      readonly argument: string;
      readonly shown?: string;
      readonly once?: true;
    }
  | { readonly again: Part }
  | { readonly words: string }
  | { readonly form: readonly Part[] }
  | { readonly below: Part }
  | { readonly verb: string }
  | { readonly orVerb: string }
  | { readonly turn: number };

/** What stands after the verb's words, in order. */
export type VerbForm = readonly Part[];

/** What must be given. Every argument in one of the groups below is one that must be, but in a `maybe`. */
export const all = (...parts: readonly Part[]): Part => ({ all: parts });
/** What may be left out, and is given together: `[--branch <b> --worktree-name <folder>]`. */
export const maybe = (...parts: readonly Part[]): Part => ({ maybe: parts });
/** One of them: `a | b`. */
export const either = (...parts: readonly Part[]): Part => ({
  either: parts,
  between: " | ",
});
/** One of them, written as one word: `--managed|--unmanaged`. */
export const oneWord = (...parts: readonly Part[]): Part => ({
  either: parts,
  between: "|",
});
/** One of them must be given: `(--task <t> | --no-task)`. */
export const oneNeeded = (...parts: readonly Part[]): Part => ({
  oneNeeded: parts,
});
/** An argument whose value is shown as `shown` here. */
export const as = (argument: string, shown: string): Part => ({
  argument,
  shown,
});
/** An argument given once here, though the verb takes it again. */
export const once = (argument: string, shown?: string): Part => ({
  argument,
  once: true,
  ...(shown === undefined ? {} : { shown }),
});
/** `part`, any number of times. */
export const again = (part: Part): Part => ({ again: part });
/** Words typed as they are, which the verb reads itself. */
export const words = (text: string): Part => ({ words: text });
/** The verb's own words once more, and `parts`. */
export const form = (...parts: readonly Part[]): Part => ({ form: parts });
/** On a line of its own. */
export const below = (part: Part): Part => ({ below: part });
/** Another form of the verb, on a line of its own. */
export const next = (...parts: readonly Part[]): Part => below(form(...parts));
/** Another verb's line, told of in this one's entry. */
export const lineOf = (verb: string): Part => ({ verb });
/** Another verb that differs in its last word only: `| resume`. */
export const orVerb = (verb: string): Part => ({ orVerb: verb });
/** The line goes on under itself, `columns` from its edge. */
export const turn = (columns: number): Part => ({ turn: columns });

/** A verb as its form is made: its words and what it takes. */
export interface FormedVerb {
  readonly spelled: string;
  readonly takes: TellSignature;
}

/** A signature as it is without a form: its positionals, then its flags, those `--help` says. */
function plainForm({ positionals = [], flags = [] }: TellSignature): VerbForm {
  return [
    ...positionals,
    ...flags.filter((one) => one.unsaid === undefined),
  ].map(({ name }) => name);
}

/** Whether what is shown says itself that there may be more. */
function saysMore(shown: string): boolean {
  return /\.\.\.\]?$/u.test(shown);
}

/** What an argument's value is shown as. */
function valueOf(one: TellFlag | TellPositional): string {
  const allowed = one.values ?? one.reads?.allowed;
  const value =
    ("brief" in one ? one.brief : undefined) ??
    one.shown ??
    allowed?.join("|") ??
    `<${one.name}>`;
  return "stdin" in one && one.stdin === true ? `${value}|-` : value;
}

/** A flag as it is typed, with its `value`. */
export function typedFlag(
  one: TellFlag | TellPositional,
  value = valueOf(one),
): string {
  return one.schema === undefined ? `--${one.name}` : `--${one.name} ${value}`;
}

/** How `verb` is typed, by `form`; each line of it from its edge. */
export function synopsisOf(
  verb: FormedVerb,
  form: VerbForm | undefined,
  verbs: (name: string) => FormedVerb,
): string {
  const { spelled, takes } = verb;
  const argument = (
    name: string,
    needed: boolean,
    here: Omit<Extract<Part, { readonly argument: string }>, "argument"> = {},
  ): string => {
    const positional = takes.positionals?.find((it) => it.name === name);
    const one = positional ?? takes.flags?.find((it) => it.name === name);
    if (one === undefined)
      throw new Error(`${spelled} takes no ${JSON.stringify(name)}`);
    const flag = positional === undefined;
    const value = here.shown ?? valueOf(one);
    const text = !flag ? value : typedFlag(one, value);
    const more = one.many === true && here.once !== true && !saysMore(value);
    const must =
      needed || (flag ? "required" in one : positional.optional !== true);
    if (must)
      return !more
        ? text
        : flag || needed
          ? `${text}...`
          : `${text} [${text}...]`;
    if (!more) return `[${text}]`;
    return flag ? `[${text}]...` : `[${text}...]`;
  };
  const line = (parts: readonly Part[], needed: boolean, between = " ") =>
    parts.reduce<string>((made, part) => {
      if (typeof part === "object" && "turn" in part)
        return `${made}\n${" ".repeat(part.turn)}`;
      const text = said(part, needed);
      if (typeof part === "object" && "below" in part)
        return `${made}\n${text}`;
      if (made === "") return text;
      return `${made}${/\n *$/u.test(made) ? between.trimStart() : between}${text}`;
    }, "");
  const said = (part: Part, needed: boolean): string => {
    if (typeof part === "string") return argument(part, needed);
    if ("argument" in part) return argument(part.argument, needed, part);
    if ("all" in part) return line(part.all, true);
    if ("maybe" in part) {
      const [only, ...more] = part.maybe;
      // One alone is what it is where nothing says that it must be given.
      return typeof only === "string" && more.length === 0
        ? argument(only, false)
        : `[${line(part.maybe, true)}]`;
    }
    if ("either" in part) return line(part.either, true, part.between);
    if ("oneNeeded" in part) return `(${line(part.oneNeeded, true, " | ")})`;
    if ("again" in part) return `${said(part.again, needed)}...`;
    if ("words" in part) return part.words;
    if ("form" in part) return whole(verb, part.form);
    if ("below" in part) return said(part.below, needed);
    if ("verb" in part) return synopsisOf(verbs(part.verb), undefined, verbs);
    if ("orVerb" in part)
      return `| ${verbs(part.orVerb).spelled.split(" ").at(-1)!}`;
    return "";
  };
  const whole = (of: FormedVerb, parts: VerbForm): string =>
    line([words(of.spelled), ...parts], false);
  return whole(verb, form ?? plainForm(takes));
}

/** `synopsis` as a refusal says it: each form it has whole, on one line. */
export function typed(synopsis: string): string {
  return synopsis
    .split(/\n(?!\s)/u)
    .map((one) => `devhub --tell ${onOneLine(one)}`)
    .join(" か ");
}
