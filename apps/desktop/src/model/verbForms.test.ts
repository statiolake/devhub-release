import { describe, expect, it } from "vitest";
import { flag, list, oneOf, positional, toggle } from "./tellArguments.js";
import {
  all,
  arg,
  as,
  below,
  either,
  lineOf,
  maybe,
  next,
  once,
  oneNeeded,
  oneWord,
  orVerb,
  synopsisOf,
  turn,
  typed,
  type VerbForm,
  words,
} from "./verbForms.js";

const VERB = {
  spelled: "tree plant",
  takes: {
    positionals: [
      positional("place", { shown: "<place>", brief: "<p>" }),
      positional("kinds", { optional: true, many: true }),
    ],
    flags: [
      flag("size", { reads: oneOf(["small", "tall"]) }),
      flag("note", { shown: "<text>", stdin: true, required: "--note" }),
      flag("near", { shown: "<tree>", gathers: list }),
      toggle("deep"),
      flag("old", { unsaid: "gone" }),
    ],
  },
} as const;
const OTHERS = {
  water: { spelled: "tree water", takes: { positionals: [positional("n")] } },
} as const;
const of = (form?: VerbForm) =>
  synopsisOf(VERB, form, (name) => OTHERS[name as keyof typeof OTHERS]);

describe("how a verb is typed", () => {
  it("is what it takes, in turn: each value's words, what may be left out, given again or piped in", () => {
    expect(of()).toBe(
      "tree plant <p> [<kinds>...] [--size small|tall] --note <text>|- [--near <tree>]... [--deep]",
    );
  });

  it("says how arguments go together, by their names", () => {
    expect(
      of([
        arg("place"),
        maybe(arg("size"), maybe(arg("near"))),
        oneNeeded(arg("deep"), arg("note")),
      ]),
    ).toBe(
      "tree plant <p> [--size small|tall [--near <tree>]...] (--deep | --note <text>|-)",
    );
    expect(of([oneWord(arg("deep"), arg("size")), all(arg("near"))])).toBe(
      "tree plant --deep|--size small|tall --near <tree>...",
    );
    expect(
      of([maybe(either(arg("deep"), arg("size"))), once("near", "oak")]),
    ).toBe("tree plant [--deep | --size small|tall] [--near oak]");
    expect(of([as("note", "<why>"), turn(4), words("now")])).toBe(
      "tree plant --note <why>\n    now",
    );
  });

  it("goes on with another form, and with another verb's", () => {
    expect(
      of([arg("place"), next(all(arg("deep"))), below(lineOf("water"))]),
    ).toBe("tree plant <p>\ntree plant --deep\ntree water <n>");
    expect(of([orVerb("water")])).toBe("tree plant | water");
  });

  it("refuses an argument the verb does not take", () => {
    expect(() => of([arg("age")])).toThrow('tree plant takes no "age"');
  });

  it("is one line for each form in a refusal", () => {
    expect(typed("a b\n    c\na --d")).toBe(
      "devhub --tell a b c か devhub --tell a --d",
    );
  });
});
