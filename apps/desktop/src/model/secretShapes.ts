/**
 * What a credential looks like, for everything that must not show one: a
 * failure's words and a log (`scrubSecrets`), a language server's trace, and
 * what a project's settings say (`shownOf`, `shownText`): an MCP server's,
 * a hook's. A new vendor's token is one line of `TOKENS`.
 *
 * It finds what is shaped so, by two kinds of shape: what can be nothing but
 * a credential (`UNMISTAKABLE`), and what is likely one (`GUESSED`). A value DevHub handed out is known by value
 * and masked by it, whatever its shape (`redactions.ts`).
 *
 * A reference to a secret (`secretRef.ts`, `${NAME}`) is not one, and stays:
 * it is what the person mends a setting by. What is written in it for when
 * the name is not set (`${NAME:-…}`) is a value, and is shown or cut as the
 * same value outside it would be.
 *
 * Pure.
 */

import { REFERENCE_START } from "./secretScheme.js";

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

/**
 * What the name of a secret has in it, and where it is read as one.
 *
 * - `text`: anywhere, so plain is it: in running text what follows it after
 *   `=` or `:` is one. A longer name ends so (`GITHUB_TOKEN`).
 * - `field`: also at the end of a message's field, whose names are a
 *   protocol's or a program's own.
 * - `name`: only where a value is given to a name (a variable, a flag, a
 *   header): "session: 3" is a sentence, and a field `key`, `private` or
 *   `signature` is mostly not one.
 */
const NAMES: readonly {
  readonly word: string;
  readonly in: "text" | "field" | "name";
}[] = [
  { word: "token", in: "text" },
  { word: "secret", in: "text" },
  { word: "password", in: "text" },
  { word: "passwd", in: "text" },
  { word: "passphrase", in: "text" },
  { word: "api[_-]?key", in: "text" },
  { word: "credentials?", in: "text" },
  {
    word: "(?:access|licen[cs]e|private|secret|signing|encryption)[_-]?key",
    in: "field",
  },
  { word: "auth(?:ori[sz]ation)?", in: "field" },
  { word: "cookie", in: "field" },
  { word: "bearer", in: "field" },
  // What a sign-in is finished with (OAuth's device flow).
  { word: "(?:device|user)[_-]?code", in: "field" },
  { word: "key", in: "name" },
  { word: "passw", in: "name" },
  { word: "pwd", in: "field" },
  { word: "session", in: "name" },
  { word: "private", in: "name" },
  { word: "signature", in: "name" },
];

const wordsIn = (...places: readonly (typeof NAMES)[number]["in"][]) =>
  `(?:${NAMES.filter((one) => places.includes(one.in))
    .map(({ word }) => word)
    .join("|")})`;

const NAMES_IN_TEXT = wordsIn("text");
const NAMES_SECRET = new RegExp(wordsIn("text", "field", "name"), "iu");
const FIELD_NAMES_SECRET = new RegExp(`${wordsIn("text", "field")}$`, "iu");

/** Whether what `name` (a variable, a flag, a header) is given is a secret. */
export function namesSecret(name: string): boolean {
  return NAMES_SECRET.test(name);
}

/**
 * The same of a field of a message: one that only has such a word in it
 * (`semanticTokens`, `tokenType`) is none.
 */
export function fieldNamesSecret(name: string): boolean {
  return FIELD_NAMES_SECRET.test(name);
}

/** What a placeholder names: a variable of the environment. */
const VARIABLE = "(?:env:)?[A-Za-z_][A-Za-z0-9_.]*";

/** `${NAME}`, `${env:NAME}`: names alone. */
const PLACEHOLDER = `\\$\\{(?:${VARIABLE}|(?:input|config):[A-Za-z_][A-Za-z0-9_.-]*)\\}`;

/** How a placeholder begins that says what to use when its variable is not set: `${NAME:-`. */
const WITH_DEFAULT = `\\$\\{(${VARIABLE})(:?[-=+?])`;

/** A default as `cutDefaults` leaves it, seen after the colon or the sign its name ends in. */
const DEFAULT_LEFT = `[-=+?]?(?:\\[redacted\\]\\}|\\}|${PLACEHOLDER}\\})`;

/** Where a value stands, a reference: one of its schemes, or a placeholder that is all of it, with no default or one that only names another. */
const REFERENCE = `(?:${REFERENCE_START}|(?:${PLACEHOLDER}|\\$\\{${VARIABLE}:?[-=+?](?:${PLACEHOLDER})?\\})(?=["'\\s&,;]|[^\\w\\s]?(?:\\s|$)))`;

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
      `(${NAMES_IN_TEXT}["']?\\s*[=:]\\s*["']?)(?!\\s*["']?${REFERENCE}|(?<=\\$\\{[A-Za-z0-9_.:=]*)${DEFAULT_LEFT})(?:(?<=")[^"]+(?=")|(?<=')[^']+(?=')|(?![^\\sA-Za-z0-9](?:\\s|$))[^\\s"&,;]+)`,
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
  return cut(cutDefaults(scrubCredentials(text)), GUESSED);
}

/** Where the placeholder whose inside begins at `from` ends: at its `}`; one never closed, at the end of the word. */
function insideEnds(text: string, from: number): number {
  let depth = 1;
  for (let at = from; at < text.length; at += 1) {
    if (text.startsWith("${", at)) depth += 1;
    else if (text[at] === "}" && --depth === 0) return at;
  }
  const word = text.slice(from).search(/[\s"'`]/u);
  return word === -1 ? text.length : from + word;
}

/** `text` with the default of each placeholder in it shown only as the same value outside one would be. */
function cutDefaults(text: string): string {
  const begins = new RegExp(WITH_DEFAULT, "gu");
  let out = "";
  let done = 0;
  for (;;) {
    begins.lastIndex = done;
    const found = begins.exec(text);
    if (found === null) return out + text.slice(done);
    const end = insideEnds(text, begins.lastIndex);
    const inside = text.slice(begins.lastIndex, end);
    out += text.slice(done, begins.lastIndex);
    out += inside === "" ? "" : (shownWhole(found[1]!, inside) ?? REDACTED);
    done = end;
  }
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

const ONLY_PLACEHOLDER = new RegExp(`^${PLACEHOLDER}$`, "u");
const ONLY_WITH_DEFAULT = new RegExp(`^${WITH_DEFAULT}`, "u");
const ONLY_REFERENCE = new RegExp(`^${REFERENCE_START}`, "u");

/**
 * Whether `value`, whole, only names where a value is: a reference, a
 * placeholder, `$NAME` as variables are written (a password may begin with a
 * dollar), or a placeholder whose default is no more than that.
 */
export function isReference(value: string): boolean {
  if (ONLY_PLACEHOLDER.test(value) || /^\$[A-Z_][A-Z0-9_]*$/u.test(value))
    return true;
  if (ONLY_REFERENCE.test(value)) return scrubCredentials(value) === value;
  const start = ONLY_WITH_DEFAULT.exec(value)?.[0].length;
  if (start === undefined || insideEnds(value, start) !== value.length - 1)
    return false;
  const inside = value.slice(start, -1);
  return inside === "" || isReference(inside);
}

/** `value`, given to `name`, or nothing of it: whether it is a secret as a whole. */
function shownWhole(name: string, value: string): string | undefined {
  if (isReference(value)) return value;
  if (namesSecret(name) || shapedAsSecret(value)) return undefined;
  return cutDefaults(value);
}

/**
 * What may be shown of `value`, which `name` is given (`""`: nothing says
 * what it is): all of it, it without the secrets in it, or, where it is one,
 * nothing (undefined). Every value of a project's settings that is shown or
 * stored goes through here.
 */
export function shownOf(name: string, value: string): string | undefined {
  const shown = shownWhole(name, value);
  return shown === undefined || isReference(value) ? shown : shownText(value);
}

const ADDRESS = /\b([a-z][a-z0-9+.-]*:\/\/[^\s/?#"'`]*)([^\s"'`]*)/giu;

/**
 * `text` of a project's settings (a command, an address) without the secrets
 * in it: as `scrubSecrets`, and in an address also a part of its path shaped
 * as one, and what a parameter named as one is given.
 */
export function shownText(text: string): string {
  return scrubSecrets(text).replace(
    ADDRESS,
    (whole, host: string, rest: string) => {
      if (ONLY_REFERENCE.test(whole)) return whole;
      const [, path = "", after = ""] = /^([^?#]*)(.*)$/su.exec(rest) ?? [];
      return `${host}${path
        .split("/")
        .map((part) => (shapedAsSecret(part) ? REDACTED : part))
        .join("/")}${after.replace(
        /([?&#;])([^=&#;]+)=([^&#;]+)/gu,
        (given, sign: string, name: string, value: string) =>
          shownWhole(name, value) === undefined
            ? `${sign}${name}=${REDACTED}`
            : given,
      )}`;
    },
  );
}
