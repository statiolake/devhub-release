/**
 * What DevHub says to the person (`docs/design-language.md`, "Content"):
 * one audience, the person at the screen. No CLI form of an answer and no
 * internal code stands in a sentence shown to them.
 *
 * Where those sentences are written is `said.testKit.ts`'s.
 */

import { readdirSync, readFileSync } from "node:fs";
import { join, sep } from "node:path";
import { describe, expect, it } from "vitest";
import { isTestSupport } from "../model/testSupport.testKit";
import {
  JAPANESE,
  madeForThePerson,
  misplacedParentheses,
  drawnSentenceFiles,
  saidFiles,
  madeSentenceFiles,
  type SaidFile,
} from "./said.testKit";

const SRC = join(__dirname, "..");

/** `devhub pane asks`, `devhub --tell open`: the CLI's form of an answer. */
const CLI_FORM = /devhub (?:--)?[a-z]{2,}/u;
/** `(retired_key)`, `（max_running）`: an internal code in brackets. */
const CODE = /[（(][a-z]+(?:_[a-z0-9]+)+[)）]/u;

/** The source with its comments gone. */
function uncommented(source: string): string {
  return source.replace(/\/\*[\s\S]*?\*\//gu, "").replace(/^\s*\/\/.*$/gmu, "");
}

function faults(source: string): string[] {
  return [
    ...uncommented(source).matchAll(
      /"(?:[^"\\\n]|\\.)*"|`(?:[^`\\]|\\.)*`|>[^<>{}\n]+</gu,
    ),
  ]
    .map((one) => one[0])
    .filter(
      (said) => JAPANESE.test(said) && (CLI_FORM.test(said) || CODE.test(said)),
    );
}

describe("what DevHub says to the person", () => {
  it("holds no CLI form and no internal code", () => {
    const wrong = saidFiles(SRC).flatMap(({ file, source }) =>
      faults(source).map((said) => `${file}: ${said}`),
    );
    expect(wrong).toEqual([]);
  });

  it("the guard sees what it guards", () => {
    expect(
      faults(
        'const a = "設定を開けません (retired_key)"; const b = `devhub pane asks で確認`; const c = <p>実行枠（max_running）の空き待ち</p>; const d = "devhub pane asks"; const e = "保存しました";',
      ),
    ).toEqual([
      '"設定を開けません (retired_key)"',
      "`devhub pane asks で確認`",
      ">実行枠（max_running）の空き待ち<",
    ]);
  });
});

/**
 * A parenthesis (`docs/ui-glossary.md`, "括弧"): full-width in a Japanese
 * sentence with no space outside it, half-width in code.
 */
describe("a parenthesis", () => {
  const wrong = (files: readonly SaidFile[]) =>
    files.flatMap(({ file, source, tree }) => [
      ...new Set(
        misplacedParentheses(source, file, tree).map(
          ({ said }) => `${file}: ${said}`,
        ),
      ),
    ]);

  it("is full-width in a sentence and half-width in code, in what the pages draw", () => {
    expect(wrong(drawnSentenceFiles(SRC))).toEqual([]);
  });

  it("is so in what is made elsewhere for the person", () => {
    expect(wrong(madeSentenceFiles(SRC))).toEqual([]);
  });

  it("is the rule's in `main` only where the text is made for the person", () => {
    const source = [
      'notices.report({ summary: "読めません (3 件)", detail: `待ちます (${n})` });',
      'throw new Refusal("読めません (3 件)");',
      'log("読めません （3 件）");',
      'throw new ConversationRefused("続けられません (CLI がない)");',
      'ask({ title: "t", question: "取り消しますか (戻せません)", rows: [{ label: "許可 (今回)", english: "Allow (Once)" }] });',
      'const line = { head: [], text: "答えました (下)" };',
    ].join("\n");
    expect([
      ...new Set(
        misplacedParentheses(madeForThePerson(source, "a.ts"), "a.ts").map(
          ({ said }) => said,
        ),
      ),
    ]).toEqual([
      "読めません (3 件)",
      "待ちます (…)",
      "続けられません (CLI がない)",
      "取り消しますか (戻せません)",
      "許可 (今回)",
    ]);
  });

  it("the guard sees what it guards", () => {
    const said = (source: string) =>
      misplacedParentheses(source, "a.tsx").map(({ to }) => to);
    // A sentence's own, and the space outside it.
    expect(said('const a = "閉じる (Esc)";')).toEqual(["（", "）", ""]);
    expect(said("const a = `${name} (${keys})`;")).toEqual(["（", "）", ""]);
    expect(said("const a = <p>選択をコピー ({count})</p>;")).toEqual([
      "（",
      "）",
      "",
    ]);
    // A pair is one width.
    expect(said('const a = "開けません（理由)";')).toEqual(["）"]);
    // Code: a call, a Markdown link, what stands between backquotes.
    expect(said('const a = "editor.language(…) で指定する";')).toEqual([]);
    expect(said('const a = "本文に ![説明](shot.png) と置く";')).toEqual([]);
    expect(said('const a = "番号 `2)` で始まる行";')).toEqual([]);
    // An English sentence that quotes a word.
    expect(said('const a = "the 待機 tasks (waiting) are kept";')).toEqual([]);
  });
});

/**
 * One spelling for a word (`docs/ui-glossary.md`, "用語"), in every text the
 * app holds, an Agent's and a command's answer included: the same thing is
 * called the same wherever it is read. What is not written, and what is.
 */
const SPELLINGS: readonly (readonly [string, string])[] = [
  ["ペイン", "ペーン"],
  ["ウィンドウ", "ウインドウ (the application's), ペーン (the Editor's)"],
  ["端末", "ターミナル"],
  ["フォルダー", "フォルダ"],
  ["読み取れませんでした", "読み込めませんでした"],
  ["ブラウザー", "ブラウザ"],
  ["エディター", "エディタ"],
  ["バッファー", "バッファ"],
  ["新規", "新しい, before what is made"],
  ["シークレットコンテナ", "プライベートコンテナ"],
  ["フルセッション", "Full Session"],
  ["保存モード", "Saving"],
  ["許可リクエスト", "許可の確認"],
  ["不具合の報告", "困りごと"],
  ["この Mac", "このマシン, or DevHub のあるマシン (read elsewhere)"],
  ["このコンピューター", "このマシン"],
  ["this Mac", "this machine"],
  ["Command-Q", "the prefix (プレフィックス): another key off a Mac"],
];

describe("a word", () => {
  it("is spelt one way", () => {
    const wrong: string[] = [];
    for (const name of readdirSync(SRC, {
      recursive: true,
      encoding: "utf8",
    })) {
      const file = name.split(sep).join("/");
      if (!/\.tsx?$/u.test(file) || isTestSupport(file)) continue;
      const text = uncommented(readFileSync(join(SRC, file), "utf8"));
      const found = SPELLINGS.filter(([variant]) => text.includes(variant));
      wrong.push(
        ...found.map(
          ([variant, word]) => `${file}: ${variant} is written ${word}`,
        ),
      );
    }
    expect(wrong).toEqual([]);
  });
});
