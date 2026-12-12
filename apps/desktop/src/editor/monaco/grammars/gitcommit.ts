/**
 * A Git commit message (`COMMIT_EDITMSG`, `MERGE_MSG`, ...), which Monaco
 * ships no language for: a minimal Monarch grammar registered by `load.ts`
 * under Vim's id `gitcommit` (`docs/editor-extensions.md` "Languages, roots
 * and feature switches"), so a message has a language of its own that
 * `[language.gitcommit.editor]` can give values to (`text_width = 72`, as
 * Vim's ftplugin does). The lines Git leaves out (`#`) are comments, which
 * is also the comment leader (Vim's `comments=:#`); the rest is text.
 */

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
