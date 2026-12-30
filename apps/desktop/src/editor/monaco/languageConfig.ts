/**
 * Monaco's language configuration, an internal of its that this file alone
 * reads: `docs/language-servers.md` "Language facts".
 */

import type { SettingValue } from "../../model/settingLayers";
import { baseName } from "../../model/pathNames";
import { vimError } from "../../model/vimErrors";
import type { Language, Languages } from "../core/languageFeatures";
import type { OptionBinding } from "../core/optionStore";
import { languageInternals, monaco } from "./load";
import { PLAIN_TEXT } from "../../model/editorSettings";

interface FoldingRules {
  readonly offSide?: boolean;
  readonly markers?: unknown;
}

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

export function foldingRules(languageId: string): FoldingRules | undefined {
  return configuration(languageId).foldingRules;
}

/** The id alone until its configuration has loaded. */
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

export const monacoLanguages: Languages = { facts: languageFacts };

/**
 * An alias names its language, in any case (`sh`, `Rust`); `undefined`: Monaco
 * knows none by it.
 */
export function resolveLanguage(name: string): string | undefined {
  if (name === "") return PLAIN_TEXT;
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
 * `editor.language`, for `OptionStore.bind`. A buffer with no model reads as
 * plain text and refuses a set.
 */
export function filetypeBinding(
  model: (buffer: {
    readonly id: number;
  }) => monaco.editor.ITextModel | undefined,
): OptionBinding {
  return {
    get: (buffer) => model(buffer)?.getLanguageId() ?? PLAIN_TEXT,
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

export function languageForPath(path: string | undefined): string {
  if (path === undefined) return PLAIN_TEXT;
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
  return best?.id ?? PLAIN_TEXT;
}
