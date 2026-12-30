/**
 * A path that names a date: `~/workspace/daily/YYYY/MMDD`.
 *
 * A template rather than a program that prints today's folder: a default has to
 * mean something on a computer that has only just run DevHub for the first
 * time.
 *
 * The tokens are moment/dayjs's rather than `strftime`'s on purpose: they are
 * the ones the sibling extension `vscode-project-picker` takes in its
 * `formatDate` entries, so one person's daily folder is written the same way in
 * both places. `[...]` passes text through verbatim, which is the only way to
 * have a literal `DD` in a path.
 *
 * The day is the *local* day, because a daily folder is named after the day the
 * person having it is living in. Whoever pins an instant writes it in local
 * time too (`new Date(year, monthIndex, day, …)`), and then the answer is the
 * same in every timezone.
 */

/**
 * Longest first, which is the matching order: `MMDD` before `MM`, so the
 * two-part day stamp is one token.
 */
export const TOKEN_NAMES = [
  "YYYY",
  "YY",
  "MMDD",
  "MM",
  "DD",
  "HH",
  "mm",
  "ss",
] as const;

type TokenName = (typeof TOKEN_NAMES)[number];

function tokensFor(now: Date): readonly (readonly [string, string])[] {
  const pad = (value: number, width: number): string =>
    String(value).padStart(width, "0");
  const stands_for: Record<TokenName, string> = {
    YYYY: pad(now.getFullYear(), 4),
    YY: pad(now.getFullYear() % 100, 2),
    MMDD: pad(now.getMonth() + 1, 2) + pad(now.getDate(), 2),
    MM: pad(now.getMonth() + 1, 2),
    DD: pad(now.getDate(), 2),
    HH: pad(now.getHours(), 2),
    mm: pad(now.getMinutes(), 2),
    ss: pad(now.getSeconds(), 2),
  };
  return TOKEN_NAMES.map((name) => [name, stands_for[name]] as const);
}

function bracketEnd(template: string, open: number): number {
  return template.indexOf("]", open + 1);
}

/**
 * An unclosed `[` is refused when the config is read
 * (`dateTemplateBracketsBalance`). If one arrives anyway the rest of the
 * template is taken literally, which is the reading that loses the least.
 */
export function expandDateTemplate(template: string, now: Date): string {
  const tokens = tokensFor(now);
  let out = "";
  let index = 0;
  while (index < template.length) {
    if (template[index] === "[") {
      const end = bracketEnd(template, index);
      if (end === -1) {
        out += template.slice(index + 1);
        break;
      }
      out += template.slice(index + 1, end);
      index = end + 1;
      continue;
    }
    const matched = tokens.find(([token]) => template.startsWith(token, index));
    if (matched) {
      out += matched[1];
      index += matched[0].length;
      continue;
    }
    out += template[index];
    index += 1;
  }
  return out;
}

export function dateTemplateBracketsBalance(template: string): boolean {
  let index = 0;
  while (index < template.length) {
    if (template[index] === "]") return false;
    if (template[index] !== "[") {
      index += 1;
      continue;
    }
    const end = bracketEnd(template, index);
    if (end === -1) return false;
    index = end + 1;
  }
  return true;
}

/** A path segment that reads as a word but expands as a date. */
export interface DateTemplateAmbiguity {
  /** The segment as it is written, e.g. `summaries`. */
  readonly segment: string;
  /** The token hiding in it, e.g. `mm`. */
  readonly token: string;
  /** The segment written so it means itself, e.g. `[summaries]`. */
  readonly escaped: string;
}

function isWordCharacter(character: string): boolean {
  return /[A-Za-z0-9]/.test(character);
}

/**
 * `expandDateTemplate` replaces tokens *everywhere*, so
 * `~/Documents/summaries/YYYY` expands to `~/Documents/su09aries/2026`. Nobody
 * sees that happen: the picker offers a folder that does not exist, which looks
 * exactly like a folder that has not been made yet.
 *
 * The rule is about one path segment at a time, because a segment is the unit a
 * person names: one that is only tokens and punctuation (`YYYY-MM-DD`) is meant
 * to be a date, and one where a token sits among letters or digits
 * (`summaries`, `logsYYYY`) is a word.
 */
export function dateTemplateAmbiguity(
  template: string,
): DateTemplateAmbiguity | undefined {
  // Segments end at a `/` outside brackets only: a bracket is literal text
  // to its `]`, a `/` in it included, as `expandDateTemplate` reads it. Split
  // on every `/` first and a bracket that spans one (a whole literal
  // directory, `/[home/me/tmp-ss1]/YYYYMMDD`) would leave its middle read as
  // tokens hiding in words.
  let start = 0;
  let token: string | undefined;
  let word = false;
  let index = 0;
  const ended = (): DateTemplateAmbiguity | undefined => {
    const segment = template.slice(start, index);
    const found =
      token !== undefined && word
        ? { segment, token, escaped: `[${segment}]` }
        : undefined;
    token = undefined;
    word = false;
    start = index + 1;
    return found;
  };
  while (index < template.length) {
    const character = template[index] ?? "";
    if (character === "[") {
      const end = bracketEnd(template, index);
      // An unclosed bracket is a different mistake, reported on its own by
      // `dateTemplateBracketsBalance`. Nothing past it is a token.
      if (end === -1) {
        index = template.length;
        break;
      }
      index = end + 1;
      continue;
    }
    if (character === "/") {
      const found = ended();
      if (found) return found;
      index += 1;
      continue;
    }
    const matched = TOKEN_NAMES.find((name) =>
      template.startsWith(name, index),
    );
    if (matched) {
      token ??= matched;
      index += matched.length;
      continue;
    }
    if (isWordCharacter(character)) word = true;
    index += 1;
  }
  return ended();
}
