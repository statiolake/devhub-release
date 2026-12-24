/**
 * A limit an Agent is told is the one DevHub holds to: the charter's, the
 * verbs' and the `/devhub` skill's words take it from its constant (`timeLength(…)`,
 * `formatInterval(…)`), so a changed constant cannot leave its words behind.
 *
 * Read from the source: a length of time, a size or a count of ten or more
 * typed out in one of these files' texts is found, whatever it means. One
 * that is no limit of DevHub's (an example of what may be typed) is named in
 * `EXAMPLES`.
 */

import ts from "typescript";
import { describe, expect, it } from "vitest";
import {
  type Source,
  shippedSources,
  treeOf,
} from "./sourceImports.testKit.js";

/** Where the words an Agent is given of the rules it works under are written. */
const WORDS = [
  "main/agent/devhubSkill.ts",
  "main/orchestrator/backgroundWait.ts",
  "main/orchestrator/orchestratorCharter.ts",
  "model/browserVerbCards.ts",
  "model/ruleCards.ts",
  "model/tellArguments.ts",
  "model/verbCards.ts",
];

/** Every file of the browser is one too: its verbs' answers and refusals are written where each is decided. */
const BROWSER = "main/browser/";

/** What stands typed out and is no limit of DevHub's: where, and in what words. */
const EXAMPLES: Readonly<Record<string, readonly string[]>> = {
  "main/agent/devhubSkill.ts": [
    "--every 30m",
    "同じ指示を 30 分ごとに送る",
    "--every 45m --times 1",
    "45 分後に 1 回だけ",
    "--every 10m",
    "# 10 分ごと",
    "loop next 20m",
    "次は 20 分後",
    "today|week|7d|12h",
  ],
  "model/tellArguments.ts": ["90m、2h、3d"],
  "model/verbCards.ts": [
    "5m、2h、1d",
    "--every 45m --times 1 なら 45 分後に 1 回",
    "7d、90m/12h/3d",
  ],
};

const NUMBER = String.raw`(?<![\w.,-])\d[\d,.]*`;
const TYPED = new RegExp(
  [
    `${NUMBER} ?(?:ミリ秒|秒|分|時間|日)`,
    // 「1 文字」 is a character, not a limit.
    `(?<![\\w.,-])(?!1 ?文字)\\d[\\d,.]* ?(?:文字|バイト|[KMG]B\\b)`,
    `(?<![\\w.,-])\\d[\\d,]+ ?(?:件|個|回|行|体|つ)`,
    `${NUMBER} ?(?:ms|milliseconds?|seconds?|minutes?|hours?|days?|characters?|chars|bytes)\\b`,
    `(?<![\\w.,-])\\d[\\d,]+ (?:items?|lines?|times|entries)\\b`,
    `${NUMBER}[smhd]\\b`,
  ].join("|"),
  "gu",
);

/** Each number typed out in the texts of `source`, with the words about it. */
function typedNumbers(source: Source): string[] {
  const found: string[] = [];
  const visit = (node: ts.Node): void => {
    if (
      ts.isStringLiteralLike(node) ||
      node.kind === ts.SyntaxKind.TemplateHead ||
      node.kind === ts.SyntaxKind.TemplateMiddle ||
      node.kind === ts.SyntaxKind.TemplateTail
    ) {
      let { text } = node as ts.LiteralLikeNode;
      for (const example of EXAMPLES[source.path] ?? [])
        text = text.replaceAll(example, "");
      for (const { 0: number, index } of text.matchAll(TYPED))
        found.push(
          `${source.path}: ${number} (${text.slice(Math.max(0, index - 20), index + number.length + 15)})`,
        );
    }
    ts.forEachChild(node, visit);
  };
  visit(treeOf(source));
  return found;
}

describe("the numbers an Agent is told", () => {
  const sources = shippedSources().filter(
    ({ path }) => WORDS.includes(path) || path.startsWith(BROWSER),
  );

  it("come from their constants", () => {
    const paths = sources.map(({ path }) => path);
    expect(paths.filter((path) => !path.startsWith(BROWSER)).sort()).toEqual(
      WORDS,
    );
    expect(paths.some((path) => path.startsWith(BROWSER))).toBe(true);
    expect(sources.flatMap(typedNumbers)).toEqual([]);
  });

  it("leaves out no example that is gone", () => {
    for (const { path, text } of sources)
      for (const example of EXAMPLES[path] ?? [])
        expect(text, path).toContain(example);
  });

  it("finds one typed out, and none that comes from a constant", () => {
    const found = (text: string) => typedNumbers({ path: "made.ts", text });
    for (const typed of [
      "30 分ごとに",
      "2,000 文字で",
      "20 件まで",
      "every=10m",
      "at most 5 minutes",
      "the last 20 items",
    ])
      expect(found(`const one = "${typed}";`), typed).toHaveLength(1);
    expect(found("const one = `${timeLength(MS)}ごとに、1 行で`;")).toEqual([]);
  });
});
