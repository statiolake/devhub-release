/**
 * The one legend of the semantic tokens the page takes
 * (`docs/language-servers.md`, "Semantic tokens").
 */
export const SEMANTIC_TOKEN_TYPES = [
  "namespace",
  "type",
  "class",
  "enum",
  "interface",
  "struct",
  "typeParameter",
  "parameter",
  "variable",
  "property",
  "enumMember",
  "event",
  "function",
  "method",
  "macro",
  "keyword",
  "modifier",
  "comment",
  "string",
  "number",
  "regexp",
  "operator",
  "decorator",
] as const;

/**
 * Those the theme styles first: Monaco joins them to the type in this order for
 * the theme's rule (`variable.readonly`).
 */
export const SEMANTIC_TOKEN_MODIFIERS = [
  "readonly",
  "defaultLibrary",
  "declaration",
  "definition",
  "static",
  "deprecated",
  "abstract",
  "async",
  "modification",
  "documentation",
] as const;

/** A token as Monaco's rule for it is named. */
export type SemanticTokenName =
  | (typeof SEMANTIC_TOKEN_TYPES)[number]
  | `${(typeof SEMANTIC_TOKEN_TYPES)[number]}.${(typeof SEMANTIC_TOKEN_MODIFIERS)[number]}`;
