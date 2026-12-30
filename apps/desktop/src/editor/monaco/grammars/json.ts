/**
 * Both ids' one grammar: comments are tokenised in `json` too, where a server
 * says that they are wrong.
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
