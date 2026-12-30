/**
 * What crosses between DevHub and a `browser run` script's page
 * (`docs/browser.md`, "How Agents drive it: a script"), on the page's one
 * port. What comes out of the page is the script's word: main reads it as
 * such (`fromScript`), whatever these types say.
 *
 * Pure.
 */

import { type SCREENSHOT_TYPES } from "../model/screenshotTypes.js";
import type { PageId } from "../model/ids.js";

/**
 * The policy on each file of the page. The Worker evaluates text as code: that
 * is how the script itself runs.
 */
export const scriptPageCsp = (file: string): string =>
  `default-src 'none'; script-src 'self'${file === "worker.js" ? " 'unsafe-eval'" : ""}; worker-src 'self'; connect-src 'none'`;

/** What a text has to match. A `RegExp` does not cross as itself. */
export type TextMatch =
  | string
  | { readonly source: string; readonly flags: string };

export type PictureType = (typeof SCREENSHOT_TYPES)[number];

export interface ScriptTab {
  readonly id: PageId;
  readonly url: string;
  readonly incognito: boolean;
}

/** How long a call waits when the script names no `timeout`, and `wait-for`: Playwright's own. */
export const WAIT_MS = 30_000;

/** A call that waited out its time, in Playwright's words: scripts read them. `waiting`: for what, or how the page is. */
export const timedOut = (call: string, ms: number, waiting = ""): string =>
  `${call}: Timeout ${String(ms)}ms exceeded${waiting}.`;

/** How the elements it matches are found in those of the step before. */
export interface LocatorStep {
  readonly kind: "css" | "role" | "text" | "label" | "nth";
  readonly selector?: string;
  readonly role?: string;
  readonly name?: TextMatch;
  readonly text?: TextMatch;
  readonly exact?: boolean;
  readonly index?: number;
  readonly includeHidden?: boolean;
  readonly checked?: boolean;
  readonly disabled?: boolean;
  readonly level?: number;
}

/**
 * What a script can ask of DevHub: each operation, what it takes and what it
 * answers. The API (`worker.ts`) asks by this, and main (`main/browser/script.ts`)
 * answers by it. A member the script gives as it likes is `unknown`: main says
 * what of it there is.
 */
interface Operation<Takes extends object, Answers> {
  readonly takes: Takes;
  readonly answers: Answers;
}
type Nothing = Readonly<Record<never, never>>;
type Done = null;

export interface RunOperations {
  readonly tabs: Operation<Nothing, Done>;
  readonly sleep: Operation<{ readonly ms: number }, Done>;
  readonly newTab: Operation<
    {
      readonly url: string;
      readonly incognito: boolean;
      readonly container?: string | undefined;
    },
    ScriptTab
  >;
  readonly cookies: Operation<
    { readonly urls: readonly unknown[] },
    readonly object[]
  >;
}

interface Loading {
  readonly waitUntil: unknown;
  readonly timeout: number;
}

export interface PageOperations {
  readonly url: Operation<Nothing, string>;
  readonly title: Operation<Nothing, string>;
  readonly goto: Operation<{ readonly url: string } & Loading, Done>;
  readonly reload: Operation<Loading, Done>;
  readonly loadState: Operation<
    { readonly state: unknown; readonly timeout: number },
    Done
  >;
  readonly content: Operation<Nothing, unknown>;
  readonly ariaSnapshot: Operation<Nothing, string>;
  readonly evaluate: Operation<
    {
      readonly expression: string;
      readonly isFunction: boolean;
      readonly arg: unknown;
      readonly hasArg: boolean;
    },
    unknown
  >;
  readonly screenshot: Operation<
    {
      readonly path: unknown;
      readonly fullPage: boolean;
      readonly type: PictureType;
    },
    string
  >;
  readonly bringToFront: Operation<Nothing, Done>;
  readonly close: Operation<Nothing, Done>;
  readonly fillLogin: Operation<
    { readonly user: string | undefined; readonly otp: boolean },
    object
  >;
  readonly locator: Operation<
    {
      readonly action: LocatorAction;
      readonly steps: readonly LocatorStep[];
      /** How the script wrote it, for what is said of it. */
      readonly description: string;
      readonly args: object;
    },
    unknown
  >;
}

export interface LocatorOperations {
  readonly count: Operation<Nothing, number>;
  readonly click: Operation<
    {
      readonly button: unknown;
      readonly clickCount: unknown;
      readonly modifiers: unknown;
    },
    Done
  >;
  readonly hover: Operation<Nothing, Done>;
  readonly fill: Operation<{ readonly value: string }, Done>;
  readonly type: Operation<{ readonly text: string }, Done>;
  readonly press: Operation<{ readonly key: string }, Done>;
  readonly check: Operation<{ readonly checked: boolean }, Done>;
  readonly selectOption: Operation<
    { readonly values: readonly unknown[] },
    readonly string[]
  >;
  readonly textContent: Operation<Nothing, unknown>;
  readonly innerText: Operation<Nothing, unknown>;
  readonly inputValue: Operation<Nothing, unknown>;
  readonly getAttribute: Operation<{ readonly name: string }, unknown>;
  readonly isVisible: Operation<Nothing, unknown>;
  readonly isChecked: Operation<Nothing, unknown>;
  readonly waitFor: Operation<
    { readonly state: unknown; readonly timeout: number },
    Done
  >;
}

export type RunOperation = keyof RunOperations;
export type PageOperation = keyof PageOperations;
export type ScriptOperation = RunOperation | PageOperation;
export type LocatorAction = keyof LocatorOperations;

type Takes<Table, Name extends keyof Table> = Table[Name] extends {
  readonly takes: infer Taken extends object;
}
  ? Taken
  : never;
export type Answer<Table, Name extends keyof Table> = Table[Name] extends {
  readonly answers: infer Answered;
}
  ? Answered
  : never;
export type RunTakes<Op extends RunOperation> = Takes<RunOperations, Op>;
export type PageTakes<Op extends PageOperation> = Takes<PageOperations, Op>;
export type LocatorTakes<Action extends LocatorAction> = Takes<
  LocatorOperations,
  Action
>;
export interface OnPage {
  readonly page: PageId;
}

/** `Taken` as main has it, from the script: each member there is, of any value. */
type Said<Taken> = { readonly [Key in keyof Taken]?: unknown };

export type AskedOfRun = {
  [Op in RunOperation]: { readonly op: Op; readonly args: Said<RunTakes<Op>> };
}[RunOperation];
export type AskedOfPage = {
  [Op in PageOperation]: {
    readonly op: Op;
    readonly args: Said<PageTakes<Op> & OnPage>;
  };
}[PageOperation];
export type AskedOfLocator = {
  [Action in LocatorAction]: {
    readonly action: Action;
    readonly args: Said<LocatorTakes<Action>>;
  };
}[LocatorAction];

/** The first message, with the port. */
export interface ScriptStart {
  readonly source: string;
  readonly filename: string;
  readonly tabs: readonly ScriptTab[];
  readonly current: PageId | null;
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
      readonly kind: "popup";
      readonly page: PageId;
      readonly opener: PageId;
      readonly tabs: readonly ScriptTab[];
    };

export type FromScript =
  | {
      readonly kind: "call";
      readonly id: number;
      /** A `ScriptOperation`, or whatever the script says. */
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
