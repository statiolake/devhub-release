/**
 * JSON and JSON with comments, which Monaco has only as a language service
 * with a worker of its own (`monaco-editor/languages/features/json`, which
 * the Editor does not load: `load.ts`): a minimal Monarch grammar shared by
 * the ids `json` and `jsonc` (`docs/editor-extensions.md` "Languages, roots and feature switches (LS16)").
 * Comments are tokenised in both (a server says when they are wrong); only
 * `jsonc`'s configuration names them, for `gc` and `gq`.
 */

import type { monaco } from "../load";

const pairs = {
  brackets: [
    ["{", "}"],
    ["[", "]"],
  ] as monaco.languages.CharacterPair[],
  autoClosingPairs: [
    { open: "{", close: "}", notIn: ["string"] },
    { open: "[", close: "]", notIn: ["string"] },
    { open: '"', close: '"', notIn: ["string"] },
  ],
  surroundingPairs: [
    { open: "{", close: "}" },
    { open: "[", close: "]" },
    { open: '"', close: '"' },
  ],
};

export const jsonConf: monaco.languages.LanguageConfiguration = pairs;

export const jsoncConf: monaco.languages.LanguageConfiguration = {
  ...pairs,
  comments: { lineComment: "//", blockComment: ["/*", "*/"] },
};

export const language: monaco.languages.IMonarchLanguage = {
  defaultToken: "invalid",
  tokenPostfix: ".json",
  escapes: /\\(?:["\\/bfnrt]|u[0-9A-Fa-f]{4})/,
  tokenizer: {
    root: [
      [/\s+/, "white"],
      [/\/\/.*$/, "comment"],
      [/\/\*/, "comment", "@comment"],
      [/"(?=(?:[^"\\]|\\.)*"\s*:)/, "string.key", "@key"],
      [/"/, "string", "@string"],
      [/-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?/, "number"],
      [/\b(?:true|false)\b/, "keyword"],
      [/\bnull\b/, "keyword"],
      [/[{}[\]]/, "@brackets"],
      [/[,:]/, "delimiter"],
    ],
    comment: [
      [/[^*/]+/, "comment"],
      [/\*\//, "comment", "@pop"],
      [/[*/]/, "comment"],
    ],
    key: [
      [/[^\\"]+/, "string.key"],
      [/@escapes/, "string.escape"],
      [/\\./, "string.escape.invalid"],
      [/"/, "string.key", "@pop"],
    ],
    string: [
      [/[^\\"]+/, "string"],
      [/@escapes/, "string.escape"],
      [/\\./, "string.escape.invalid"],
      [/"/, "string", "@pop"],
    ],
  },
};
