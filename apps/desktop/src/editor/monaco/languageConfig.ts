/**
 * Monaco's internal language configuration, the one file that reads it
 * (`docs/language-servers.md` "Language facts"): the folding rules
 * `viewFolding.ts` computes regions with, and the comment strings of
 * `CommandContext.language` (`core/languageFeatures.ts`), and the model's
 * language as `editor.language` (`OptionStore.bind`).
 *
 * Every Monarch language (`load.ts`) loads its configuration lazily: the
 * first time a model of it exists, an `import()` of its module and then
 * `setLanguageConfiguration`. Until that has run its facts are its id
 * alone, so right after `:set editor.language rust` (or a macro's `:set editor.language rust | normal
 * gqq`) `gq` takes Vim's default leaders. Monaco's own `comments` are
 * normalised here: `lineComment` may be a string or `{ comment, noIndent }`.
 */

import type { SettingValue } from "../../model/settingLayers";
import { baseName } from "../../model/pathNames";
import { vimError } from "../../model/vimErrors";
import type { Language, Languages } from "../core/languageFeatures";
import type { OptionBinding } from "../core/optionStore";
import { languageInternals, monaco } from "./load";

interface FoldingRules {
  readonly offSide?: boolean;
  readonly markers?: unknown;
}

/** What `ResolvedLanguageConfiguration` has, of what is read here. */
interface ResolvedConfiguration {
  readonly foldingRules?: FoldingRules;
  readonly comments: {
    readonly lineCommentToken?: string;
    readonly blockCommentStartToken?: string;
    readonly blockCommentEndToken?: string;
  } | null;
}

interface LanguageConfigurationService {
  getLanguageConfiguration(languageId: string): ResolvedConfiguration;
}

function configuration(languageId: string): ResolvedConfiguration {
  return (
    languageInternals.languageConfiguration() as LanguageConfigurationService
  ).getLanguageConfiguration(languageId);
}

/** The folding rules of a language (`viewFolding.ts`). */
export function foldingRules(languageId: string): FoldingRules | undefined {
  return configuration(languageId).foldingRules;
}

/** The facts of a language by id: its comment strings, once its configuration has loaded. */
export function languageFacts(id: string): Language {
  const comments = configuration(id).comments;
  const start = comments?.blockCommentStartToken;
  const end = comments?.blockCommentEndToken;
  return {
    id,
    ...(comments?.lineCommentToken
      ? { lineComment: comments.lineCommentToken }
      : {}),
    ...(start && end ? { blockComment: [start, end] as const } : {}),
  };
}

/** The page's `Languages` (`CreateEngine.language.languages`). */
export const monacoLanguages: Languages = { facts: languageFacts };

/**
 * The language a `:set editor.language` value names: an id, or an alias of one (any
 * case: `sh`, `Rust`); an empty value is plain text; `undefined` for a
 * name Monaco does not know.
 */
export function resolveLanguage(name: string): string | undefined {
  if (name === "") return "plaintext";
  const languages = monaco.languages.getLanguages();
  if (languages.some((l) => l.id === name)) return name;
  const lower = name.toLowerCase();
  return languages.find(
    (l) =>
      l.id.toLowerCase() === lower ||
      l.aliases?.some((a) => a.toLowerCase() === lower),
  )?.id;
}

/**
 * `editor.language` bound to a buffer's text model (`OptionStore.bind`):
 * `model` finds it by the buffer, or `undefined` for one with no model,
 * which reads as plain text and refuses a set.
 */
export function filetypeBinding(
  model: (buffer: {
    readonly id: number;
  }) => monaco.editor.ITextModel | undefined,
): OptionBinding {
  return {
    get: (buffer) => model(buffer)?.getLanguageId() ?? "plaintext",
    set: (buffer, value: SettingValue) => {
      const id = resolveLanguage(String(value));
      if (id === undefined)
        return vimError.argument(
          `editor.language ${String(value)} (その言語はありません)`,
        ).words;
      const m = model(buffer);
      if (!m) return "このバッファにはまだテキストがありません";
      monaco.editor.setModelLanguage(m, id);
      return undefined;
    },
  };
}

/**
 * The language of the file at `path` (a buffer's, the picker's preview, an
 * extension page's views), as Monaco guesses one: a language naming the
 * file exactly wins, else the one with the longest extension the name ends
 * in (`.d.ts` before `.ts`), the first registered on a tie; else plain text.
 * Names are matched in any case.
 */
export function languageForPath(path: string | undefined): string {
  if (path === undefined) return "plaintext";
  const name = baseName(path).toLowerCase();
  const languages = monaco.languages.getLanguages();
  const named = languages.find((language) =>
    language.filenames?.some((file) => file.toLowerCase() === name),
  );
  if (named) return named.id;
  let best: { readonly id: string; readonly length: number } | undefined;
  for (const language of languages)
    for (const ext of language.extensions ?? [])
      if (name.endsWith(ext.toLowerCase()) && ext.length > (best?.length ?? 0))
        best = { id: language.id, length: ext.length };
  return best?.id ?? "plaintext";
}
