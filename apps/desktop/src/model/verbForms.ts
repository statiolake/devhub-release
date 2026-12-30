/**
 * How a verb's line is shown to whoever types it — in `--help` and in the
 * refusals that say the form —, made from what the verb takes
 * (`TellSignature`).
 *
 * What a signature does not say is how its arguments go together: which stand
 * for one another, which only go with another, which one of several forms has.
 * An entry says that (`VerbForm`), naming the arguments and never spelling
 * them.
 */

import { onOneLine } from "./cutText.js";
import type {
  TellFlag,
  TellPositional,
  TellSignature,
} from "./tellArguments.js";

/** A part of a form: an argument, or how some stand together. */
export type Part =
  | {
      readonly kind: "argument";
      readonly name: string;
      readonly shown?: string;
      readonly once?: true;
    }
  | { readonly kind: "all"; readonly parts: readonly Part[] }
  | { readonly kind: "maybe"; readonly parts: readonly Part[] }
  | {
      readonly kind: "either";
      readonly parts: readonly Part[];
      readonly between: string;
    }
  | { readonly kind: "one-needed"; readonly parts: readonly Part[] }
  | { readonly kind: "again"; readonly part: Part }
  | { readonly kind: "words"; readonly text: string }
  | { readonly kind: "form"; readonly parts: readonly Part[] }
  | { readonly kind: "below"; readonly part: Part }
  | { readonly kind: "line-of"; readonly verb: string }
  | { readonly kind: "or-verb"; readonly verb: string }
  | { readonly kind: "turn"; readonly columns: number };

/** What stands after the verb's words, in order. */
export type VerbForm = readonly Part[];

/** What must be given. Every argument in one of the groups below is one that must be, but in a `maybe`. */
export const all = (...parts: readonly Part[]): Part => ({
  kind: "all",
  parts,
});
/** What may be left out, and is given together: `[--branch <b> --worktree-name <folder>]`. */
export const maybe = (...parts: readonly Part[]): Part => ({
  kind: "maybe",
  parts,
});
/** One of them: `a | b`. */
export const either = (...parts: readonly Part[]): Part => ({
  kind: "either",
  parts,
  between: " | ",
});
/** One of them, written as one word: `--managed|--unmanaged`. */
export const oneWord = (...parts: readonly Part[]): Part => ({
  kind: "either",
  parts,
  between: "|",
});
/** One of them must be given: `(--task <t> | --no-task)`. */
export const oneNeeded = (...parts: readonly Part[]): Part => ({
  kind: "one-needed",
  parts,
});
/** An argument by its name. */
export const arg = (name: string): Part => ({ kind: "argument", name });
/** An argument whose value is shown as `shown` here. */
export const as = (argument: string, shown: string): Part => ({
  kind: "argument",
  name: argument,
  shown,
});
/** An argument given once here, though the verb takes it again. */
export const once = (argument: string, shown?: string): Part => ({
  kind: "argument",
  name: argument,
  once: true,
  ...(shown === undefined ? {} : { shown }),
});
/** `part`, any number of times. */
export const again = (part: Part): Part => ({ kind: "again", part });
/** Words typed as they are, which the verb reads itself. */
export const words = (text: string): Part => ({ kind: "words", text });
/** The verb's own words once more, and `parts`. */
export const form = (...parts: readonly Part[]): Part => ({
  kind: "form",
  parts,
});
/** On a line of its own. */
export const below = (part: Part): Part => ({ kind: "below", part });
/** Another form of the verb, on a line of its own. */
export const next = (...parts: readonly Part[]): Part => below(form(...parts));
/** Another verb's line, told of in this one's entry. */
export const lineOf = (verb: string): Part => ({ kind: "line-of", verb });
/** Another verb that differs in its last word only: `| resume`. */
export const orVerb = (verb: string): Part => ({ kind: "or-verb", verb });
/** The line goes on under itself, `columns` from its edge. */
export const turn = (columns: number): Part => ({ kind: "turn", columns });

export interface FormedVerb {
  readonly spelled: string;
  readonly takes: TellSignature;
}

/** Without a form: its positionals, then its flags, those `--help` says. */
function plainForm({ positionals = [], flags = [] }: TellSignature): VerbForm {
  return [
    ...positionals,
    ...flags.filter((one) => one.unsaid === undefined),
  ].map(({ name }) => arg(name));
}

/** Whether what is shown says itself that there may be more. */
function saysMore(shown: string): boolean {
  return /\.\.\.\]?$/u.test(shown);
}

function valueOf(one: TellFlag | TellPositional): string {
  const allowed = one.values ?? one.reads?.allowed;
  const value =
    ("brief" in one ? one.brief : undefined) ??
    one.shown ??
    allowed?.join("|") ??
    `<${one.name}>`;
  return "stdin" in one && one.stdin === true ? `${value}|-` : value;
}

export function typedFlag(
  one: TellFlag | TellPositional,
  value = valueOf(one),
): string {
  return one.schema === undefined ? `--${one.name}` : `--${one.name} ${value}`;
}

/** How `verb` is typed; each line of it from its edge. */
export function synopsisOf(
  verb: FormedVerb,
  form: VerbForm | undefined,
  verbs: (name: string) => FormedVerb,
): string {
  const { spelled, takes } = verb;
  const argument = (
    name: string,
    needed: boolean,
    here: { readonly shown?: string; readonly once?: true } = {},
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
      if (part.kind === "turn") return `${made}\n${" ".repeat(part.columns)}`;
      const text = said(part, needed);
      if (part.kind === "below") return `${made}\n${text}`;
      if (made === "") return text;
      return `${made}${/\n *$/u.test(made) ? between.trimStart() : between}${text}`;
    }, "");
  const said = (part: Part, needed: boolean): string => {
    switch (part.kind) {
      case "argument":
        return argument(part.name, needed, part);
      case "all":
        return line(part.parts, true);
      case "maybe": {
        const [only, ...more] = part.parts;
        // One alone is what it is where nothing says that it must be given.
        return only?.kind === "argument" &&
          only.shown === undefined &&
          only.once === undefined &&
          more.length === 0
          ? argument(only.name, false)
          : `[${line(part.parts, true)}]`;
      }
      case "either":
        return line(part.parts, true, part.between);
      case "one-needed":
        return `(${line(part.parts, true, " | ")})`;
      case "again":
        return `${said(part.part, needed)}...`;
      case "words":
        return part.text;
      case "form":
        return whole(verb, part.parts);
      case "below":
        return said(part.part, needed);
      case "line-of":
        return synopsisOf(verbs(part.verb), undefined, verbs);
      case "or-verb":
        return `| ${verbs(part.verb).spelled.split(" ").at(-1)!}`;
      case "turn":
        return "";
    }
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
