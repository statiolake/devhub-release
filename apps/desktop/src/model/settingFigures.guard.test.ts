/**
 * What a setting is without its key, how far its values go and which there are
 * is declared once (`configTables/`, `editorSettings.ts`).
 */

import { describe, expect, it } from "vitest";
import { ANY_ENTRY, ANY_NAME, settingsOf } from "./configTables/declare.js";
import { SETTINGS_FILE } from "./configTables/index.js";
import { EDITOR_SETTINGS, editorSetting } from "./editorSettings.js";
import { isDocument, textAt, trackedFiles } from "./documents.testKit.js";
import type { Schema } from "./schema.js";
import { shippedSources } from "./sourceImports.testKit.js";
import { DEFAULT_VOICE_MODEL } from "./voiceInput.js";

interface Declared {
  readonly schema: Schema;
  /** As JSON writes it; undefined: it may be unset. */
  readonly byDefault: string | undefined;
}

const DECLARED: readonly (Declared & { readonly path: readonly string[] })[] = [
  ...settingsOf(SETTINGS_FILE)
    // The Editor's are declared apart, with what each is by default.
    .filter(([path]) => editorSetting(path.join(".")) === undefined)
    .map(([path, { schema, default: value, unsaid }]) => ({
      path: path.filter((step) => step !== ANY_NAME && step !== ANY_ENTRY),
      schema,
      byDefault: JSON.stringify(value ?? unsaid),
    })),
  ...EDITOR_SETTINGS.map(({ key, schema, default: value }) => ({
    path: key.split("."),
    schema,
    byDefault: JSON.stringify(value),
  })),
];

/** The settings a text names that are something by default: by the end of the path, and by all of it where it says as much. */
function named(name: string): readonly Declared[] {
  const said = name.replace(/^\[+([^\]]*)\]+ /u, "$1.").split(".");
  return DECLARED.filter(
    ({ path, byDefault }) =>
      byDefault !== undefined &&
      said.length <= path.length &&
      said.every((step, at) => step === path[path.length - said.length + at]),
  );
}

const VALUE = String.raw`\d[\d,_]*(?:\.\d+)?|"[^"]*"|\[[^\]]*\]|true|false|on|off|none`;
const DEFAULT_SAID = [
  String.raw`^ ?(?:[a-z]+ )?\((${VALUE})[);:]`,
  String.raw`\bdefaults? (?:to |is )?(${VALUE})(?![\w-])`,
  String.raw`(?<![\w-])(${VALUE}) by default`,
  String.raw`(?<![\w-])(${VALUE}) (?:[a-z]+ )?unless\b`,
  String.raw`既定 ?(${VALUE})(?![\w-])`,
].map((one) => new RegExp(one, "u"));

/** `said`, a word of the text, as the file writes it. */
function valueOf(said: string): string {
  if (said === "on") return "true";
  if (said === "off") return "false";
  return /^\d/u.test(said) ? String(Number(said.replace(/[,_]/gu, ""))) : said;
}

/** Whether `said` is `byDefault`: a list with nothing in it is `none`, or `off` where each of it is a switch. */
const saysDefault = (said: string, byDefault: string | undefined): boolean =>
  said === byDefault ||
  (byDefault === "[]" && (said === "none" || said === "false"));

interface Figure {
  readonly at: string;
  readonly said: string;
  readonly right: boolean;
}

/** The figures `text` says of a setting right after it names it, in the same sentence. */
function figuresIn(path: string, text: string): Figure[] {
  const found: Figure[] = [];
  const add = (
    at: number,
    said: string,
    settings: readonly Declared[],
    right: (one: Declared) => boolean,
  ) =>
    found.push({
      at: `${path}:${String(text.slice(0, at).split("\n").length)}`,
      said,
      right: settings.some(right),
    });
  for (const match of text.matchAll(
    /`((?:\[+[\w.<>-]+\]+ )?[a-z_]+(?:\.[a-z_]+)*)`/gu,
  )) {
    const name = match[1]!;
    // A bare word is any word.
    const settings = /[._]/u.test(name) ? named(name) : [];
    if (settings.length === 0) continue;
    const from = match.index + match[0].length;
    // To the end of the sentence or of the parenthesis it is in, or the next setting.
    const rest = text
      .slice(from, from + 200)
      .replace(/\n[ \t]*(?:\*|\/\/|#)?/gu, " ")
      .replaceAll("`", " ")
      .replace(/ +/gu, " ")
      .replace(/^\*\*/u, "")
      .split(/\. |。|(?<=.)\b[a-z]+_[a-z_]+\b/u)[0]!
      .replace(/^((?:[^()]|\([^()]*\))*)\).*$/u, "$1");
    const value = DEFAULT_SAID.map((one) => one.exec(rest)?.[1]).find(
      (one) => one !== undefined,
    );
    if (value !== undefined)
      add(match.index, `${name}: ${value}`, settings, ({ byDefault }) =>
        saysDefault(valueOf(value), byDefault),
      );
    const range = /^ ?\((\d+)[–〜-](\d+)\)/u.exec(rest);
    if (range !== null)
      add(
        match.index,
        `${name}: ${range[0]}`,
        settings,
        ({ schema }) =>
          schema.type === "number" &&
          schema.minimum === Number(range[1]) &&
          schema.maximum === Number(range[2]),
      );
  }
  // A line of an example of the file: it is the default, or its comment says which is.
  for (const [line, name, written, said] of text.matchAll(
    /^([a-z_]+) = (\S.*?) +# [^\n]*?\b(the default\b|default (?:[\d"[]\S*|true|false)|on by default|off by default)[^\n]*$/gmu,
  )) {
    const settings = named(name!);
    if (settings.length === 0) continue;
    const value =
      said === "the default"
        ? written!.replaceAll(", ", ",")
        : valueOf(
            said!
              .replace(/^default | by default$/gu, "")
              .replace(/[:;,]$/u, ""),
          );
    add(text.indexOf(line), line, settings, ({ byDefault }) =>
      saysDefault(value, byDefault),
    );
  }
  return found;
}

describe("a figure of a setting", () => {
  it("is as it is declared, in a document and in a comment", () => {
    const texts = [
      ...trackedFiles()
        .filter(isDocument)
        .map((path) => ({ path, text: textAt(path) })),
      ...shippedSources(),
    ];
    expect(texts.map(({ path }) => path)).toEqual(
      expect.arrayContaining(["README.md", "docs/terminal-mode.md"]),
    );
    const figures = texts.flatMap(({ path, text }) => figuresIn(path, text));
    expect(figures.filter(({ right }) => !right)).toEqual([]);
  });

  // The documents may come to say none, so that one is read is seen here.
  it.each([
    ["`terminal.history_lines` (", ")"],
    ["`terminal.history_lines`: the default is ", "."],
    ["`terminal.history_lines` keeps ", " by default."],
    ["`terminal.history_lines` keeps ", " lines unless set."],
    ["`terminal.history_lines` は既定 ", "。"],
    ["history_lines = 5 # default ", ""],
  ])("is read in %j…%j", (before, after) => {
    const read = (figure: string) =>
      figuresIn("a.md", `${before}${figure}${after}`).map(({ right }) => right);
    expect(read("10000")).toEqual([true]);
    expect(read("20000")).toEqual([false]);
  });

  it("is read in a range", () => {
    const read = (range: string) =>
      figuresIn("a.md", `\`terminal.history_lines\` (${range})`).map(
        ({ right }) => right,
      );
    expect(read("0–50000")).toEqual([true]);
    expect(read("0–60000")).toEqual([false]);
  });

  it("is not given again where a setting is read", () => {
    const again =
      /\.([a-z]+(?:_[a-z]+)+) (?:\?\?|\|\|)\s*(?:"[^"]*"|\d[\d_.]*|true|false|\[)/gu;
    expect(
      shippedSources().flatMap(({ path, text }) =>
        [...text.matchAll(again)]
          .filter(([, name]) => named(name!).length > 0)
          .map(([line]) => `${path}: ${line}`),
      ),
    ).toEqual([]);
  });

  it("is the same to the build of the recogniser", () => {
    expect(textAt("scripts/build_whisper.py")).toContain(
      `DEFAULT_MODEL = PRODUCT["whisperModels"]["${DEFAULT_VOICE_MODEL}"]["file"]`,
    );
  });
});
