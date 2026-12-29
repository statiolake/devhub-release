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
 * One spelling for a word, in every text the app holds, an Agent's and a
 * command's answer included: the same thing is called the same wherever it is
 * read. The glossary (`docs/ui-glossary.md`) says what is not written, as
 * 「…」とは書かない, and is read here. An English word it names is for a
 * Japanese sentence only, which this does not read.
 */
function notWritten(): RegExp[] {
  const glossary = readFileSync(
    join(SRC, "../../../docs/ui-glossary.md"),
    "utf8",
  );
  return [...glossary.matchAll(/((?:「[^」]+」)+)とは書かない/gu)]
    .flatMap(([, words]) => [...words!.matchAll(/「([^」]+)」/gu)])
    .map(([, word]) => word!)
    .filter((word) => JAPANESE.test(word))
    .map(asWord);
}

/** `word` where no longer word holds it: ループ, not グループ; 常に, not 正常に. */
function asWord(word: string): RegExp {
  const more = (letter: string) =>
    /[ァ-ヺ]/u.test(letter)
      ? "[ァ-ヺ]"
      : /[一-鿿]/u.test(letter)
        ? "[一-鿿]"
        : "(?!)";
  return new RegExp(
    `(?<!${more(word[0]!)})${word}(?!${more(word.at(-1)!)})`,
    "u",
  );
}

/** What is not written either, and no row of the glossary says so. */
const SPELLINGS = [
  // 読み込めませんでした
  /読み取れませんでした/u,
  // プライベート…: シークレット is a key's or a password's.
  /シークレット(?:コンテナ|タブ)/u,
  // 困りごと
  /不具合の報告/u,
  // this machine
  /this Mac/u,
  // The prefix (プレフィックス): another key off a Mac.
  /Command-Q/u,
];

/**
 * Where such a word is right, being another thing's name; `verbCards.ts` and
 * `browserHost.ts` say theirs until those files are free to change.
 */
const ANOTHER_THING: Readonly<Record<string, RegExp>> = {
  "main/browser/browserHost.ts": /ウェブページ/gu,
  "main/browser/cdpEndpoint.ts": /新しいコンテキスト/gu,
  "main/browser/worlds.ts": /実行コンテキスト/gu,
  "main/orchestrator/memberMessages.ts": /オーケストレーター\(/gu,
  "main/secrets/ssh/sshSecrets.ts": /ログイン項目のウェブサイト/gu,
  "main/shell/githubHttp.ts": /GitHub の利用上限/gu,
  "main/shell/issueAssignments.ts": /Issue をアサイン/gu,
  "main/shell/repositoryStatus.ts": /GitHub の利用上限/gu,
  "model/agentActions.ts": /Issue をアサイン/gu,
  "model/injectedTexts.ts": /エージェントをアサイン/gu,
  "model/noticeWords.ts": /Issue をアサイン/gu,
  "model/verbCards.ts":
    /コンポーザー|コンテキスト|ディレクトリ|プランの上限|--by のループ/gu,
};

describe("a word", () => {
  const variants = [...notWritten(), ...SPELLINGS];

  it("is read from the glossary, and as a word of its own", () => {
    const found = (text: string) => variants.some((one) => one.test(text));
    expect(found("このコンピューターから")).toBe(true);
    expect(found("フォルダーを開く")).toBe(true);
    expect(found("ループを止める")).toBe(true);
    expect(found("グループを正常に閉じる、ループバック")).toBe(false);
  });

  it("is spelt one way", () => {
    const wrong: string[] = [];
    for (const name of readdirSync(SRC, {
      recursive: true,
      encoding: "utf8",
    })) {
      const file = name.split(sep).join("/");
      if (!/\.tsx?$/u.test(file) || isTestSupport(file)) continue;
      const text = uncommented(readFileSync(join(SRC, file), "utf8")).replace(
        ANOTHER_THING[file] ?? /(?!)/gu,
        "",
      );
      wrong.push(
        ...variants.flatMap((variant) => {
          const found = variant.exec(text);
          return found === null
            ? []
            : [`${file}: ${found[0]}, not written (docs/ui-glossary.md)`];
        }),
      );
    }
    expect(wrong).toEqual([]);
  });
});
