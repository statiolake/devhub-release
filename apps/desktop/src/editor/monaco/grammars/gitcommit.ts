import type { monaco } from "../load";

export const conf: monaco.languages.LanguageConfiguration = {
  comments: { lineComment: "#" },
};

export const language: monaco.languages.IMonarchLanguage = {
  defaultToken: "",
  tokenPostfix: ".gitcommit",
  tokenizer: {
    root: [[/^#.*$/, "comment"]],
  },
};
