/**
 * What a text quotes in 「」 is not typed out where it has an owner: a text
 * that names a button, a row, a page, a menu item or a setting takes the
 * name from where that thing gets it (`「${RETRY_LABEL}」`), so the two never
 * come apart. A name has an owner where another text of the sources is that
 * name and nothing else.
 *
 * A document cannot take a name from its owner: the short ones it quotes are
 * words of the sources' texts, or listed here as no name of DevHub's.
 */

import ts from "typescript";
import { describe, expect, it } from "vitest";
import { isDocument, textAt, trackedFiles } from "./documents.testKit.js";
import {
  shippedSources,
  treeOf,
  type Source,
} from "./sourceImports.testKit.js";

/** What a source quotes that is no name of DevHub's, though a text of DevHub's is the same words. */
const NOT_NAMES: Readonly<Record<string, readonly string[]>> = {
  // What the person says or writes.
  "model/answerSifting.ts": ["OK"],
  "main/agent/devhubSkill.ts": ["ターミナル"],
  "main/orchestrator/orchestratorSkill.ts": ["完了"],
  // An example's words, and what stands where in a form.
  "model/figureGuide.ts": ["サーバー"],
  "model/injectedTexts.ts": ["後", "リーダー"],
  "main/orchestrator/orchestratorCharter.ts": ["後", "回答"],
  // A section of the `devhub` skill.
  "main/agent/conversation/linkInstructions.ts": ["SSH"],
  // macOS's folder, and its button.
  "model/macPrivacy.ts": ["ダウンロード"],
  "main/browser/cookieKeys.ts": ["許可"],
  // The buttons as they were called when the record was written.
  "model/tasksStorage/old/leftovers.ts": ["再試行", "閉じる"],
};

interface Text {
  readonly path: string;
  readonly line: number;
  /** What is typed out; a value put in is `\0`. */
  readonly words: string;
}

/** The texts of a source: strings, templates and what stands between tags. */
function textsOf(source: Source): readonly Text[] {
  const tree = treeOf(source);
  const found: Text[] = [];
  const visit = (node: ts.Node): void => {
    const words =
      ts.isStringLiteralLike(node) || ts.isJsxText(node)
        ? node.text
        : ts.isTemplateExpression(node)
          ? [
              node.head.text,
              ...node.templateSpans.map((span) => span.literal.text),
            ].join("\0")
          : undefined;
    if (words !== undefined)
      found.push({
        path: source.path,
        line: tree.getLineAndCharacterOfPosition(node.getStart()).line + 1,
        words,
      });
    ts.forEachChild(node, visit);
  };
  visit(tree);
  return found;
}

/**
 * What a text quotes, typed out whole. A mark alone is no name, and a
 * section of a document is `docSections.guard`'s.
 */
const quotedIn = (words: string): readonly string[] =>
  [...words.matchAll(/(?<!\.md の)「([^「」\0]*\p{L}[^「」\0]*)」/gu)].map(
    ([, name]) => name!,
  );

interface Typed {
  readonly at: string;
  readonly path: string;
  readonly name: string;
}

/** The names `sources` type out in 「」 though one of their texts is that name. */
function typedNames(sources: readonly Source[]): readonly Typed[] {
  const quoted = sources
    .filter(({ text }) => text.includes("「"))
    .flatMap(textsOf)
    .flatMap((text) => quotedIn(text.words).map((name) => ({ text, name })));
  const names = new Set(quoted.map(({ name }) => name));
  const owned = new Set(
    sources
      .filter(({ text }) => [...names].some((name) => text.includes(name)))
      .flatMap(textsOf)
      .map(({ words }) => words.trim())
      .filter((words) => names.has(words)),
  );
  return quoted
    .filter(({ name }) => owned.has(name))
    .map(({ text, name }) => ({
      at: `${text.path}:${String(text.line)} 「${name}」`,
      path: text.path,
      name,
    }));
}

/**
 * What a document quotes that no one text of the sources says, by why; as
 * it is compared (`packed`).
 */
const NOT_IN_A_TEXT: Readonly<Record<string, readonly string[]>> = {
  "put together from several texts, an example's values in it": [
    "researcherから:…",
    "mainをプッシュしました。",
    "このフォルダを信頼",
    "ホストからの貼り付け",

    "14:02にエージェントが更新·…",
    "←グラフ",
    "←タスク",
    "左に並べる",
    "Optionを押すと入れ替え",
    "buildに接続中…12:34時点の表示",
    "main.tsを読み込み中…",
    "メンバーn/m",
    "リーダーh/cap",
    "マスターn",
    "進行中3件（1件キュー待ち）",
    "%Nのメンバーに指示",
    "%Nのリーダーに指示",
    "↓さらにN件が回答待ち",
    "#123が閉じたら",
    "owner/nameのIssue",
  ],
  "in the window's page, before any source runs": ["DevHubを起動中…"],
  "what the person, a member or a team's own settings say": [
    "的外れ:強いモデルで見直させる",
    "的外れ—強いモデルで見直させて",
    "別のプロファイルでやり直す",
    "別のプロファイルでやり直して",
    "レビュー公開",
    "着手前・担当外",
    "レビュー中・担当外",
    "上記タスクで",
    "私にはすることがない",
    "レビュー待ちなので私にはすることがない",
    "#130のchecksが通ったら",
    "同じ種類の不具合通知がいっぱい来る",
    "問答無用で出す",
    "出てなかった",
    "もうされてないなら閉じる",
    "人側のサイドバーに表示されているなら残し",
    "ほぼ完了",
  ],
  "what is said not to be written": [
    "いまはマスターが答えるもの",
    "システム通知:",
    "(HH:MMUTCに…で読んだ)",
  ],
  "a form of words, and another program's": [
    "〜しますか？",
    "ご視聴ありがとうございました",
  ],
};

/** The longest name; what is quoted longer is a sentence somebody said. */
const NAME_LENGTH = 20;

/** Words as they are compared: a line's end in a document is no space. */
const packed = (words: string): string => words.replace(/[\s`]+/gu, "");

/** What stands in a name for a value, and the marks two texts are put together with. */
const BETWEEN =
  /…|<[^>]*>|\{[^}]*\}|\d+|(?<![A-Za-z])N(?![A-Za-z])|[!()（）#%/:：·—、。]/u;

/**
 * The names `text` quotes that are not in `said`, the sources' texts packed.
 * The glossary quotes the words that are not used.
 */
function unsaidNames(text: string, said: string): readonly string[] {
  return [...text.matchAll(/(?<!\.md の)「([^「」]+)」/gu)]
    .map(([, name]) => packed(name!))
    .filter(
      (name) =>
        name.length <= NAME_LENGTH &&
        name
          .split(BETWEEN)
          .some((part) => /\p{L}.*\p{L}/u.test(part) && !said.includes(part)),
    );
}

const sources = shippedSources();
const typed = typedNames(sources);

describe("what a text quotes in 「」", () => {
  it("comes from its owner where it has one", () => {
    expect(
      typed
        .filter(({ path, name }) => NOT_NAMES[path]?.includes(name) !== true)
        .map(({ at }) => at),
    ).toEqual([]);
  });

  it("is left out here only while it is so", () => {
    expect(
      Object.entries(NOT_NAMES).flatMap(([path, names]) =>
        names
          .filter(
            (name) =>
              !typed.some((one) => one.path === path && one.name === name),
          )
          .map((name) => `${path} 「${name}」`),
      ),
    ).toEqual([]);
  });

  it("is told by a text that is the name whole, a string or between tags", () => {
    const names = (...texts: readonly string[]) =>
      typedNames(
        texts.map((text, n) => ({ path: `${String(n)}.tsx`, text })),
      ).map(({ at }) => at);
    const button = "const b = <button>\n  再試行\n</button>;";
    expect(names("say(`「再試行」を押す`);", button)).toEqual([
      "0.tsx:1 「再試行」",
    ]);
    expect(names("say(`${a}の「再試行」`);", 'label("再試行")')).toEqual([
      "0.tsx:1 「再試行」",
    ]);
    // From its owner; nobody's; not whole; a comment; a document's section.
    expect(names("say(`「${RETRY}」`);", button)).toEqual([]);
    expect(names('say("「やり直す」");', button)).toEqual([]);
    expect(names('say("「再試行」");', 'say("再試行できます")')).toEqual([]);
    expect(names("// 「再試行」\nsay();", button)).toEqual([]);
    expect(names('say("docs/a.md の「再試行」");', button)).toEqual([]);
  });
});

describe("what a document quotes in 「」", () => {
  const said = packed(
    sources
      .filter(({ text }) => /[\u3040-\u30ff\u4e00-\u9fff]/u.test(text))
      .flatMap(textsOf)
      .map(({ words }) => words)
      .join("\0"),
  );
  const unsaid = trackedFiles()
    .filter(
      (path) =>
        isDocument(path) &&
        !/^docs\/(?:research|design)\//u.test(path) &&
        path !== "docs/ui-glossary.md" &&
        path !== "CLAUDE.md",
    )
    .flatMap((path) =>
      unsaidNames(textAt(path), said).map((name) => ({ path, name })),
    );
  const left = Object.values(NOT_IN_A_TEXT).flat();

  it("is said by a text of the sources", () => {
    expect(
      unsaid
        .filter(({ name }) => !left.includes(name))
        .map(({ path, name }) => `${path} 「${name}」`),
    ).toEqual([]);
  });

  it("is left out here only while it is so", () => {
    expect(
      left.filter((one) => !unsaid.some(({ name }) => name === one)),
    ).toEqual([]);
  });

  it("is told by its parts, without the values in it", () => {
    const names = (text: string) => unsaidNames(text, "件を再試行\0閉じる");
    expect(names("「閉じ\n  る」、「3 件を再試行…」")).toEqual([]);
    expect(names("「やり直す」")).toEqual(["やり直す"]);
    expect(names("docs/a.md の「やり直す」")).toEqual([]);
  });
});
