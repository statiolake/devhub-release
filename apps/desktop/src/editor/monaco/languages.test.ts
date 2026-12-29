// @vitest-environment jsdom
/**
 * The languages `load.ts` registers (`docs/language-servers.md`
 * "Languages, roots and feature switches"): a file's language by its name, the facts of DevHub's own
 * grammars once a model has them, their tokens, and large-file mode kept.
 */

import { afterEach, beforeAll, describe, expect, it } from "vitest";
import { monacoUnderJsdom } from "./jsdom.testKit";
import {
  foldingRules,
  languageFacts,
  languageForPath,
  resolveLanguage,
} from "./languageConfig";
import { monaco } from "./load";
import { LARGE_MODEL_LINES } from "./largeModel";

beforeAll(monacoUnderJsdom);

const made: monaco.editor.ITextModel[] = [];
afterEach(() => {
  for (const one of made.splice(0)) one.dispose();
});

function model(text: string, language: string): monaco.editor.ITextModel {
  const one = monaco.editor.createModel(text, language);
  made.push(one);
  return one;
}

/** Each line's tokens as `type:text`, the whitespace left out. */
function tokens(text: string, language: string): string[][] {
  const lines = text.split("\n");
  return monaco.editor.tokenize(text, language).map((row, line) =>
    row
      .map(
        (token, i) =>
          [
            token.type,
            lines[line]!.slice(token.offset, row[i + 1]?.offset),
          ] as const,
      )
      .filter(([, part]) => part.trim() !== "")
      .map(([type, part]) => `${type}:${part}`),
  );
}

describe("a file's language", () => {
  it.each([
    ["/w/src/main.ts", "typescript"],
    ["/w/x.d.ts", "typescript"],
    ["/w/init.lua", "lua"],
    ["/w/a.c", "c"],
    ["/w/a.h", "c"],
    ["/w/a.cpp", "cpp"],
    ["/w/Program.cs", "csharp"],
    ["/w/App.java", "java"],
    ["/w/build.gradle.kts", "kotlin"],
    ["/w/Gemfile", "ruby"],
    ["/w/index.php", "php"],
    ["/w/schema.sql", "sql"],
    ["/w/Dockerfile", "dockerfile"],
    ["/w/pom.xml", "xml"],
    ["/w/App.swift", "swift"],
    ["/w/Main.scala", "scala"],
    ["/w/plot.R", "r"],
    ["/w/a.pl", "perl"],
    ["/w/a.ps1", "powershell"],
    ["/w/setup.cfg.ini", "ini"],
    ["/w/main.tf", "terraform"],
    ["/w/prod.tfvars", "terraform-vars"],
    ["/w/config.hcl", "hcl"],
    ["/w/package.json", "json"],
    ["/w/tsconfig.json", "jsonc"],
    ["/w/a.jsonc", "jsonc"],
    ["/w/Cargo.toml", "toml"],
    ["/w/Cargo.lock", "toml"],
    ["/w/main.nim", "nim"],
    ["/w/config.nims", "nim"],
    ["/w/pkg.nimble", "nim"],
    ["/w/.git/COMMIT_EDITMSG", "gitcommit"],
    ["/w/.git/MERGE_MSG", "gitcommit"],
    ["/w/.git/TAG_EDITMSG", "gitcommit"],
    ["/w/notes.txt", "plaintext"],
    ["/w/LICENSE", "plaintext"],
  ])("%s is %s", (path, id) => {
    expect(languageForPath(path)).toBe(id);
  });

  it("a name is matched in any case, and editor.language takes the new ids and their aliases", () => {
    expect(languageForPath("/w/MAIN.NIM")).toBe("nim");
    expect(resolveLanguage("Nim")).toBe("nim");
    expect(resolveLanguage("tf")).toBe("terraform");
    expect(resolveLanguage("TOML")).toBe("toml");
  });
});

describe("DevHub's own grammars", () => {
  it.each([
    ["nim", { id: "nim", lineComment: "#", blockComment: ["#[", "]#"] }],
    ["toml", { id: "toml", lineComment: "#" }],
    ["gitcommit", { id: "gitcommit", lineComment: "#" }],
    ["json", { id: "json" }],
    ["jsonc", { id: "jsonc", lineComment: "//", blockComment: ["/*", "*/"] }],
    [
      "terraform",
      { id: "terraform", lineComment: "#", blockComment: ["/*", "*/"] },
    ],
  ])("%s's comments are its facts once a model has it", (id, facts) => {
    model("", id);
    expect(languageFacts(id)).toEqual(facts);
  });

  it("nim folds by indentation", () => {
    model("", "nim");
    expect(foldingRules("nim")?.offSide).toBe(true);
  });

  it("tokenises Nim", () => {
    model("", "nim");
    expect(
      tokens(
        [
          "proc greet*(name: string): int {.inline.} = ## doc",
          '  let s = r"a\\b" & """x"y""" # note',
          "  result = 0x1F'u8 + 3.5e2 #[ nested #[ c ]# ]#",
        ].join("\n"),
        "nim",
      ),
    ).toEqual([
      [
        "keyword.nim:proc",
        "identifier.nim:greet",
        "operator.nim:*",
        "delimiter.parenthesis.nim:(",
        "identifier.nim:name",
        "operator.nim::",
        "type.nim:string",
        "delimiter.parenthesis.nim:)",
        "operator.nim::",
        "type.nim:int",
        "annotation.nim:{.inline.}",
        "operator.nim:=",
        "comment.doc.nim:## doc",
      ],
      [
        "keyword.nim:let",
        "identifier.nim:s",
        "operator.nim:=",
        'string.nim:r"a\\b"',
        "operator.nim:&",
        'string.nim:"""x"y"""',
        "comment.nim:# note",
      ],
      [
        "constant.nim:result",
        "operator.nim:=",
        "number.hex.nim:0x1F'u8",
        "operator.nim:+",
        "number.nim:3.5e2",
        "comment.nim:#[ nested #[ c ]# ]#",
      ],
    ]);
  });

  it("tokenises a commit message: the lines Git leaves out are comments", () => {
    expect(
      tokens("Fix it\n\nThe # here is text.\n# Please enter", "gitcommit"),
    ).toEqual([
      [":Fix it"],
      [],
      [":The # here is text."],
      ["comment.gitcommit:# Please enter"],
    ]);
  });

  it("tokenises TOML and JSON with comments", () => {
    expect(
      tokens('[server]\nname = "a" # c\nport = 8080\npi = 3.14', "toml"),
    ).toEqual([
      ["type.toml:[server]"],
      [
        "variable.toml:name",
        "delimiter.toml:=",
        'string.toml:"a"',
        "comment.toml:# c",
      ],
      ["variable.toml:port", "delimiter.toml:=", "number.toml:8080"],
      ["variable.toml:pi", "delimiter.toml:=", "number.toml:3.14"],
    ]);
    expect(tokens('{ "a": [1, true] // c\n}', "jsonc")).toEqual([
      [
        "delimiter.curly.json:{",
        'string.key.json:"a"',
        "delimiter.json::",
        "delimiter.square.json:[",
        "number.json:1",
        "delimiter.json:,",
        "keyword.json:true",
        "delimiter.square.json:]",
        "comment.json:// c",
      ],
      ["delimiter.curly.json:}"],
    ]);
  });

  it("a large file of a new language is still in Monaco's large-file mode", () => {
    const large = model(
      "echo 1\n".repeat(LARGE_MODEL_LINES + 1),
      languageForPath("/w/big.nim"),
    );
    expect(large.getLanguageId()).toBe("nim");
    // eslint-disable-next-line no-restricted-syntax -- Monaco's own, in none of its types
    const held = large as unknown as { isTooLargeForTokenization(): boolean };
    expect(held.isTooLargeForTokenization()).toBe(true);
  });
});
