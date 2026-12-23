/**
 * What crosses between DevHub and a `browser run` script's page
 * (`docs/browser.md`, "How Agents drive it: a script"), on the page's one
 * port. What comes out of the page is the script's word: main reads it as
 * such (`fromScript`), whatever these types say.
 *
 * Pure.
 */

/**
 * The policy on each file of the page: nothing from the network, and scripts
 * from the page's own build alone. In the Worker text is evaluated as code
 * too, which is how the script itself runs (as it may evaluate its own).
 */
export const scriptPageCsp = (file: string): string =>
  `default-src 'none'; script-src 'self'${file === "worker.js" ? " 'unsafe-eval'" : ""}; worker-src 'self'; connect-src 'none'`;

/** What a text has to match: the string, or a `RegExp`, which does not cross as itself. */
export type TextMatch =
  | string
  | { readonly source: string; readonly flags: string };

/** A tab as the script's API knows it. */
export interface ScriptTab {
  readonly id: number;
  readonly url: string;
  readonly incognito: boolean;
}

/** The first message, with the port: the script, and the tabs as they are. */
export interface ScriptStart {
  readonly source: string;
  readonly filename: string;
  readonly tabs: readonly ScriptTab[];
  /** The tab `page` is, or none. */
  readonly current: number | null;
}

export type ToScript =
  | {
      readonly kind: "reply";
      readonly id: number;
      readonly ok: true;
      readonly value: unknown;
      readonly tabs: readonly ScriptTab[];
    }
  | {
      readonly kind: "reply";
      readonly id: number;
      readonly ok: false;
      readonly message: string;
      readonly tabs: readonly ScriptTab[];
    }
  | {
      /** A tab opened from another (`page.on('popup')`). */
      readonly kind: "popup";
      readonly page: number;
      readonly opener: number;
      readonly tabs: readonly ScriptTab[];
    };

export type FromScript =
  | {
      readonly kind: "call";
      readonly id: number;
      readonly op: string;
      /** The arguments, as JSON text. */
      readonly args: string;
    }
  | { readonly kind: "log"; readonly text: string }
  | {
      readonly kind: "done";
      readonly ok: true;
      /** What the script returned, as JSON text; absent for `undefined`. */
      readonly value?: string;
    }
  | {
      readonly kind: "done";
      readonly ok: false;
      readonly message: string;
      readonly stack?: string;
    };

/** A message out of the page, or `undefined` when it is none of these. */
export function fromScript(data: unknown): FromScript | undefined {
  if (typeof data !== "object" || data === null) return undefined;
  const said = data as Readonly<Record<string, unknown>>;
  const { id, op, args, text, value, message, stack } = said;
  if (said["kind"] === "call")
    return typeof id === "number" &&
      typeof op === "string" &&
      typeof args === "string"
      ? { kind: "call", id, op, args }
      : undefined;
  if (said["kind"] === "log")
    return typeof text === "string" ? { kind: "log", text } : undefined;
  if (said["kind"] !== "done") return undefined;
  if (said["ok"] === true)
    return {
      kind: "done",
      ok: true,
      ...(typeof value === "string" ? { value } : {}),
    };
  return typeof message === "string"
    ? {
        kind: "done",
        ok: false,
        message,
        ...(typeof stack === "string" ? { stack } : {}),
      }
    : undefined;
}

/**
 * The script as it is evaluated: the body of an async function, so it may
 * `await` and `return`, on one line with the script's first, so its line
 * numbers are the file's.
 */
export const wrapped = (source: string): string =>
  `(async () => {${source}\n})()`;
