/**
 * What a credential looks like, for everything that must not show one: a
 * failure's words and a log (`scrubSecrets`), a language server's trace, and
 * a value of an MCP server's settings shown for approval (`shapedAsSecret`).
 * A new vendor's token is one line of `TOKENS`.
 *
 * It finds what is shaped so, by two kinds of shape: what can be nothing but
 * a credential (`UNMISTAKABLE`), and what is likely one (`GUESSED`). A value DevHub handed out is known by value
 * and masked by it, whatever its shape (`redactions.ts`).
 *
 * A reference to a secret (`secretRef.ts`, `${NAME}`) is not one, and stays:
 * it is what the person mends a setting by.
 *
 * Pure: no import.
 */

/** What a secret is replaced with. */
export const REDACTED = "[redacted]";

/** Tokens known by how they begin: the beginning, then in running text at least so many of its characters. */
const TOKENS: readonly {
  readonly begins: string;
  readonly then: string;
  readonly least: number;
}[] = [
  { begins: "sk-ant-", then: "[A-Za-z0-9_-]", least: 1 },
  // Not the end of a word (`task-`, `disk_`).
  { begins: "(?<![A-Za-z0-9])sk[-_]", then: "[A-Za-z0-9_-]", least: 20 },
  { begins: "gh[opsur]_", then: "[A-Za-z0-9]", least: 16 },
  { begins: "github_pat_", then: "[A-Za-z0-9_]", least: 16 },
  { begins: "glpat-", then: "[A-Za-z0-9_-]", least: 16 },
  { begins: "xox[abposr]-", then: "[A-Za-z0-9-]", least: 10 },
  { begins: "AKIA", then: "[A-Z0-9]", least: 16 },
  { begins: "AIza", then: "[A-Za-z0-9_-]", least: 30 },
  // A JSON Web Token: base64 of `{"`.
  { begins: "eyJ", then: "[A-Za-z0-9_.-]", least: 16 },
];

/** Names whose value, after `=` or `:`, is a secret; a longer name ends so (`GITHUB_TOKEN`). */
const NAMES = "(?:token|secret|password|passwd|api[_-]?key|credentials?)";

/** `${NAME}`, `${env:NAME}`: names alone. One with a default (`${NAME:-…}`) may hold a value. */
const PLACEHOLDER =
  "\\$\\{(?:(?:env|input|config):)?[A-Za-z_][A-Za-z0-9_.-]*\\}";

/** Where a value stands, a reference: one of the two schemes, or a placeholder that is all of it. */
const REFERENCE = `(?:(?:op|devhub)://|${PLACEHOLDER}(?=["'\\s&,;]|[^\\w\\s]?(?:\\s|$)))`;

type Shape = readonly [RegExp, string];

/** A header's word for how the credential after it is read. */
const SCHEME = "(?:Bearer|Basic|token)";
const KEY_LINE = (end: "BEGIN" | "END") =>
  `-----${end} (?:[A-Z0-9]+ )*PRIVATE KEY-----`;

/**
 * What can be nothing but a credential, wherever it stands. No sentence of
 * DevHub's holds one, so it is cut on every path a failure is read by,
 * DevHub's own words included (`scrubCredentials`).
 */
const UNMISTAKABLE: readonly Shape[] = [
  ...TOKENS.map(
    ({ begins, then, least }): Shape => [
      new RegExp(`${begins}${then}{${String(least)},}`, "gu"),
      REDACTED,
    ],
  ),
  // A private key, to its end or, cut short, to the end of the text; its line
  // breaks may be JSON's. Its first line named alone is no key.
  [
    new RegExp(
      `${KEY_LINE("BEGIN")}(?:[\\s\\S]*?${KEY_LINE("END")}|\\s*(?:\\\\r|\\\\n|[\\r\\n])[\\s\\S]*)`,
      "gu",
    ),
    REDACTED,
  ],
  [/\b(Bearer)\s+[A-Za-z0-9._~+/=-]{16,}/giu, `$1 ${REDACTED}`],
  [
    new RegExp(
      `\\b(authorization\\s*:\\s*${SCHEME}\\s+)[A-Za-z0-9._~+/=-]{8,}`,
      "giu",
    ),
    `$1${REDACTED}`,
  ],
  // A URL's user and password: `https://me:pw@proxy:8080`.
  [
    new RegExp(
      `//(?!(?:[^\\s/@:$]*:)?${PLACEHOLDER}@)[^\\s/@:]*:[^\\s/@]+@`,
      "gu",
    ),
    `//${REDACTED}@`,
  ],
];

/**
 * What is likely a credential by the word before it: a guess, which is right
 * about a program's output and would eat a sentence of DevHub's
 * ("OPENAI_API_KEY: 1Password はまだ読めません"). For another's words only.
 */
const GUESSED: readonly Shape[] = [
  // In a sentence the word is followed by others, so a short run counts only
  // after the header's own spelling, and "Basic authentication" never does.
  [
    /\b(Bearer|Basic)\s+(?!auth(?:entication|orization)\b)[A-Za-z0-9._~+/=-]{8,}/gu,
    `$1 ${REDACTED}`,
  ],
  [/\b(Basic|token)\s+[A-Za-z0-9._~+/=-]{16,}/giu, `$1 ${REDACTED}`],
  [
    new RegExp(
      `\\b(authorization\\s*:\\s*)(?!\\s*(?:${SCHEME}\\s+)?${REFERENCE})[^\\r\\n]+`,
      "giu",
    ),
    `$1${REDACTED}`,
  ],
  // `--token=…`, `"apiKey":"…"`, `password: …`; a lone sign after the colon
  // is the sentence's ("unexpected token: }").
  [
    new RegExp(
      `(${NAMES}["']?\\s*[=:]\\s*["']?)(?!\\s*["']?${REFERENCE})(?:(?<=")[^"]+(?=")|(?<=')[^']+(?=')|(?![^\\sA-Za-z0-9](?:\\s|$))[^\\s"&,;]+)`,
      "giu",
    ),
    `$1${REDACTED}`,
  ],
];

function cut(text: string, shapes: readonly Shape[]): string {
  let out = text;
  for (const [shape, by] of shapes) out = out.replace(shape, by);
  return out;
}

/** `text`, whoever wrote it, without what can be nothing but a credential. */
export function scrubCredentials(text: string): string {
  return cut(text, UNMISTAKABLE);
}

/** Another's `text` without that and without what is likely one. */
export function scrubSecrets(text: string): string {
  return cut(scrubCredentials(text), GUESSED);
}

/** A whole value that is a credential: it begins as one, or is one long unbroken run. */
const WHOLE = new RegExp(
  `^(?:${TOKENS.map(({ begins }) => begins).join("|")}|Bearer\\s)|^[A-Za-z0-9+/_\\-=.:]{32,}$`,
  "u",
);

/** Whether `value`, whole, is shaped as a credential. */
export function shapedAsSecret(value: string): boolean {
  return WHOLE.test(value);
}
