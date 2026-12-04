/**
 * TOML, which Monaco ships no grammar for (its `ini` is another language): a
 * minimal Monarch grammar registered by `load.ts` under the id `toml`
 * (`docs/editor-extensions.md` "Languages, roots and feature switches (LS16)"). Tables, keys, the four kinds
 * of string, numbers, booleans, dates and comments.
 */

import type { monaco } from "../load";

export const conf: monaco.languages.LanguageConfiguration = {
  comments: { lineComment: "#" },
  brackets: [
    ["{", "}"],
    ["[", "]"],
  ],
  autoClosingPairs: [
    { open: "{", close: "}" },
    { open: "[", close: "]" },
    { open: '"', close: '"', notIn: ["string", "comment"] },
    { open: "'", close: "'", notIn: ["string", "comment"] },
  ],
  surroundingPairs: [
    { open: "{", close: "}" },
    { open: "[", close: "]" },
    { open: '"', close: '"' },
    { open: "'", close: "'" },
  ],
};

export const language: monaco.languages.IMonarchLanguage = {
  defaultToken: "",
  tokenPostfix: ".toml",
  escapes: /\\(?:[btnfr"\\]|u[0-9A-Fa-f]{4}|U[0-9A-Fa-f]{8})/,
  tokenizer: {
    root: [
      [/\s+/, "white"],
      [/#.*$/, "comment"],
      [/^\s*\[\[[^\]]*\]\]/, "type"],
      [/^\s*\[[^\]]*\]/, "type"],
      [/[A-Za-z0-9_-]+(?=\s*(?:\.(?!\d)|=))/, "variable"],
      [/"(?=(?:[^"\\]|\\.)*"\s*(?:\.|=))/, "variable", "@keyString"],
      { include: "@values" },
      [/[{}[\]]/, "@brackets"],
      [/[=.,]/, "delimiter"],
    ],
    values: [
      [/"""/, "string", "@multiString"],
      [/'''/, "string", "@multiLiteral"],
      [/"/, "string", "@string"],
      [/'[^']*'/, "string"],
      [/\b(?:true|false)\b/, "keyword"],
      [
        /\d{4}-\d{2}-\d{2}(?:[Tt ]\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:[Zz]|[+-]\d{2}:\d{2})?)?/,
        "number",
      ],
      [/\d{2}:\d{2}:\d{2}(?:\.\d+)?/, "number"],
      [/[+-]?(?:inf|nan)\b/, "number"],
      [/0x[0-9A-Fa-f_]+|0o[0-7_]+|0b[01_]+/, "number"],
      [/[+-]?\d[\d_]*(?:\.\d[\d_]*)?(?:[eE][+-]?\d[\d_]*)?/, "number"],
    ],
    keyString: [
      [/[^\\"]+/, "variable"],
      [/\\./, "variable"],
      [/"/, "variable", "@pop"],
    ],
    string: [
      [/[^\\"]+/, "string"],
      [/@escapes/, "string.escape"],
      [/\\./, "string.escape.invalid"],
      [/"/, "string", "@pop"],
    ],
    multiString: [
      [/"""/, "string", "@pop"],
      [/[^\\"]+/, "string"],
      [/@escapes/, "string.escape"],
      [/\\$/, "string.escape"],
      [/\\./, "string.escape.invalid"],
      [/"/, "string"],
    ],
    multiLiteral: [
      [/'''/, "string", "@pop"],
      [/[^']+/, "string"],
      [/'/, "string"],
    ],
  },
};
