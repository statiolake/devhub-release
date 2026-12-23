/**
 * The languages DevHub colours in a conversation's code (`render/colourCode.ts`),
 * and which one a fence names.
 *
 * The set is closed — a language outside it is drawn as plain monospace,
 * which is what a fence with no language is drawn as too. Every grammar here
 * is MIT-licensed and named, with its source and licence, in
 * `distribution/licenses/Shiki-grammars-and-themes-NOTICE.txt` (which
 * `scripts/third_party.py` names in the notice); a grammar is added by
 * adding it here and there. A grammar that embeds another brings
 * that one into the bundle too, which is why neither Markdown (it embeds
 * sixty) nor C++ (it embeds a GLSL grammar with no stated licence) is here.
 * Each is its own chunk, fetched by the render worker on first use and kept.
 */

import type { LanguageRegistration } from "shiki/core";

type Grammar = () => Promise<{ default: LanguageRegistration[] }>;

export const GRAMMARS = {
  c: () => import("shiki/langs/c.mjs"),
  csharp: () => import("shiki/langs/csharp.mjs"),
  css: () => import("shiki/langs/css.mjs"),
  diff: () => import("shiki/langs/diff.mjs"),
  docker: () => import("shiki/langs/docker.mjs"),
  go: () => import("shiki/langs/go.mjs"),
  html: () => import("shiki/langs/html.mjs"),
  java: () => import("shiki/langs/java.mjs"),
  javascript: () => import("shiki/langs/javascript.mjs"),
  json: () => import("shiki/langs/json.mjs"),
  jsonc: () => import("shiki/langs/jsonc.mjs"),
  jsx: () => import("shiki/langs/jsx.mjs"),
  kotlin: () => import("shiki/langs/kotlin.mjs"),
  lua: () => import("shiki/langs/lua.mjs"),
  python: () => import("shiki/langs/python.mjs"),
  rust: () => import("shiki/langs/rust.mjs"),
  shellscript: () => import("shiki/langs/shellscript.mjs"),
  sql: () => import("shiki/langs/sql.mjs"),
  swift: () => import("shiki/langs/swift.mjs"),
  tsx: () => import("shiki/langs/tsx.mjs"),
  typescript: () => import("shiki/langs/typescript.mjs"),
  xml: () => import("shiki/langs/xml.mjs"),
} satisfies Record<string, Grammar>;

export type GrammarId = keyof typeof GRAMMARS;

/** What people write after the fence, for the grammars above. */
const ALIASES: Readonly<Record<string, GrammarId>> = {
  bash: "shellscript",
  cjs: "javascript",
  cs: "csharp",
  dockerfile: "docker",
  golang: "go",
  h: "c",
  htm: "html",
  js: "javascript",
  kt: "kotlin",
  kts: "kotlin",
  mjs: "javascript",
  patch: "diff",
  py: "python",
  rs: "rust",
  sh: "shellscript",
  shell: "shellscript",
  svg: "xml",
  ts: "typescript",
  zsh: "shellscript",
};

/**
 * The grammar for a fence's info string (`ts`, `Python`, `rust ignore`), or
 * `undefined` for a language this build does not colour.
 */
export function grammarFor(info: string | undefined): GrammarId | undefined {
  const word = info?.trim().split(/\s+/, 1)[0]?.toLowerCase();
  if (!word) return undefined;
  if (Object.hasOwn(GRAMMARS, word)) return word as GrammarId;
  return Object.hasOwn(ALIASES, word) ? ALIASES[word] : undefined;
}
