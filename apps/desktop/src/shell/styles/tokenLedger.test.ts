/**
 * The tokens and the design language name the same things
 * (`docs/design-language.md`, "The guard"): a token nothing reads is not
 * kept, and a token the document names is one a page can read.
 */

import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { textAt } from "../../model/documents.testKit";
import { DIAGRAM_TOKENS } from "../conversation/diagramTheme";
import { isTestSupport } from "../../model/testSupport.testKit";

const SRC = join(__dirname, "..", "..");
const read = (path: string) => readFileSync(join(SRC, path), "utf8");
const uncommented = (css: string) => css.replace(/\/\*[\s\S]*?\*\//gu, "");

const files = readdirSync(SRC, { recursive: true, encoding: "utf8" });
const sheets = files.filter((one) => /\.css$/u.test(one));
const code = files.filter((one) => /\.tsx?$/u.test(one) && !isTestSupport(one));

/** The custom properties `tokens.css` declares. */
const declaredTokens = (css: string): string[] => [
  ...new Set(
    [...uncommented(css).matchAll(/(?:^|[;{\s])(--[a-z0-9-]+)\s*:/gu)].map(
      (one) => one[1]!,
    ),
  ),
];

/** The tokens of `tokens` that no sheet reads and no script names. */
function unread(
  tokens: readonly string[],
  css: readonly string[],
  scripts: readonly string[],
): string[] {
  const reads = new Set<string>();
  for (const sheet of css)
    for (const [, name] of uncommented(sheet).matchAll(/var\(\s*(--[\w-]+)/gu))
      reads.add(name!);
  for (const script of scripts)
    for (const [, name] of script.matchAll(/["'`](?:var\()?(--[\w-]+)/gu))
      reads.add(name!);
  return tokens.filter((name) => !reads.has(name));
}

/**
 * The names the document writes as a token: `--name` in code marks. A family
 * written with a placeholder (`--severity-<s>`) or as a prefix
 * (`--over-page-*`, `--dh-`) names no one token.
 */
function namedByDocument(document: string): string[] {
  return [
    ...new Set(
      [...document.matchAll(/`(--[a-z][a-z0-9-]*[a-z0-9])`/gu)].map(
        (one) => one[1]!,
      ),
    ),
  ];
}

/**
 * Where the document says what a token is worth, which is the sheet's to
 * say: a number in the brackets after its name, or in the next cell of a
 * table's row.
 */
function valuesInDocument(document: string): string[] {
  return [
    ...document.matchAll(
      /`--[a-z][a-z0-9-]*`(?: \(|\s*\|\s*)(?:0\.|[1-9])[\d.]*(?:px|ms|%)?(?=[\s,;)|]|:\s)/gu,
    ),
  ].map((one) => one[0]);
}

describe("the tokens and the design language", () => {
  const tokens = declaredTokens(read("shell/styles/tokens.css"));
  const css = sheets.map(read);
  const scripts = code.map(read);

  it("declare no token that nothing reads", () => {
    expect(unread(tokens, css, scripts)).toEqual([]);
  });

  // What a sheet declares, or what a script writes on the page under a
  // literal name (the window's `--titlebar-height`).
  it("name no token that nothing declares", () => {
    const declared = new Set<string>();
    for (const sheet of css)
      for (const [, name] of uncommented(sheet).matchAll(/(--[\w-]+)\s*:/gu))
        declared.add(name!);
    for (const script of scripts)
      for (const [, name] of script.matchAll(/["'`](--[\w-]+)["'`]/gu))
        declared.add(name!);
    const document = textAt("docs/design-language.md");
    expect(
      namedByDocument(document).filter(
        (name) => !declared.has(name) && !name.startsWith("--dh-"),
      ),
    ).toEqual([]);
  });

  // A diagram reads them by a probe, which says nothing of one that is not
  // declared: it answers with another colour.
  it("name no token a diagram is drawn in that the sheet does not declare", () => {
    expect(
      Object.values(DIAGRAM_TOKENS).filter((name) => !tokens.includes(name)),
    ).toEqual([]);
  });

  it("say what a token is worth in the sheet alone", () => {
    expect(valuesInDocument(textAt("docs/design-language.md"))).toEqual([]);
    expect(
      valuesInDocument("`--measure` (720), `--dim` (60%): | `--gap` | 2 |"),
    ).toHaveLength(3);
  });

  it("see a token that is not read, and a name that is no token", () => {
    expect(
      unread(
        ["--a", "--b", "--c"],
        [".x { color: var(--a); /* var(--b) */ }"],
        ['style.setProperty("--c", "1px")'],
      ),
    ).toEqual(["--b"]);
    expect(
      namedByDocument("`--line` and `--severity-<s>`, the `--over-page-*` set"),
    ).toEqual(["--line"]);
  });
});
