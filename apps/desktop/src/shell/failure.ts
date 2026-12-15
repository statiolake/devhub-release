/**
 * The one place an unknown failure becomes something the shell can show.
 *
 * Everything that can fail — a rejected request to main, a push that arrived
 * malformed, a surface that would not start — arrives here and leaves as an
 * `AppError`, so no caller has to decide what a failure looks like. A caller
 * that formats its own is how a shell ends up with two ways of saying the same
 * thing and no way to say the useful one.
 */

import type { AppError, AppErrorActionWire } from "../ipc/appShell";
import { describeFailure } from "../model/describeFailure";

/**
 * A failure whose message is meant for the person using the app.
 *
 * Most failures are transport failures, and the shell answers those with a
 * stable sentence and the actions that go with it — an internal message tells
 * the reader nothing they can act on. A few are conditions this app raises
 * deliberately and has words for. This is how those say so, without every
 * raising site inventing its own presentation.
 */
export class UserFacingFailure extends Error {
  constructor(
    message: string,
    readonly detail?: string,
    /** The buttons it offers; the generic one when it does not say. */
    readonly actions?: readonly AppErrorActionWire[],
  ) {
    super(message);
    this.name = "UserFacingFailure";
  }
}

export const FALLBACK_ERROR: AppError = {
  code: "unexpected_failure",
  summary: "DevHub は処理を完了できませんでした。",
  module: "app",
  timestampMs: 0,
  runtimeVersion: "unknown",
  // No button: Settings fixes none of what the catch-all stands for
  // (`errorWireAt`, `model/wire.ts`, says the same for main's).
  actions: [],
};

/**
 * A file the page was asked to open that is not there, in the words main says
 * the same thing with (`fileNotFound` in `model/wire.ts`): its own code, so it
 * is never the catch-all, and nothing to try again.
 */
export function fileNotFoundError(path: string, detail?: string): AppError {
  return {
    ...FALLBACK_ERROR,
    code: "file_not_found",
    module: "editor",
    summary: `ファイルが見つかりません: ${path}`,
    ...(detail === undefined ? {} : { detail }),
    timestampMs: Date.now(),
    actions: [],
  };
}

function isAppError(value: unknown): value is AppError {
  if (typeof value !== "object" || value === null) {
    return false;
  }
  const candidate = value as Partial<AppError>;
  return (
    typeof candidate.code === "string" &&
    typeof candidate.summary === "string" &&
    typeof candidate.module === "string" &&
    Array.isArray(candidate.actions)
  );
}

/**
 * Electron carries a rejection across the IPC boundary as an `Error` whose
 * message is the serialised original, so the structured error can arrive
 * either as itself or wrapped in a message. Both are unwrapped here, once.
 */
export function toAppError(error: unknown): AppError {
  return spokenFailure(error) ?? unspokenFailure(error);
}

/**
 * A page that stopped because one of its own components threw.
 *
 * Not `toAppError`'s fallback: that one answers a request to main that went
 * unanswered. A component that threw is a bug in this page, and its title says
 * so. A failure that carries its own words (an `AppError`, a
 * `UserFacingFailure`) still says them.
 */
export const PAGE_CRASH_SUMMARY = "このページでエラーが発生しました。";

export function toPageCrashError(error: unknown): AppError {
  const spoken = spokenFailure(error);
  if (spoken !== undefined) return spoken;
  return { ...unspokenFailure(error), summary: PAGE_CRASH_SUMMARY };
}

/**
 * Electron's wrapper around a rejection main did not word: "Error invoking
 * remote method 'devhub:x': Error: why". The channel says what failed, the
 * rest is the cause.
 */
const REMOTE_METHOD =
  /^Error invoking remote method '([^']+)':\s*(?:Error:\s*)?/u;

/** A rejection's own words, without Electron's wrapper around one main did not word. */
export function remoteWords(error: unknown): string {
  const said = error instanceof Error ? error.message : String(error);
  const remote = REMOTE_METHOD.exec(said);
  return remote === null ? said : said.slice(remote[0].length);
}

function unspokenFailure(error: unknown): AppError {
  const said = describeFailure(error);
  const remote = REMOTE_METHOD.exec(said);
  const detail =
    remote === null
      ? said
      : `${said.slice(remote[0].length) || "理由は示されていません"}（リクエスト: ${remote[1] ?? "unknown"}）`;
  return { ...FALLBACK_ERROR, detail };
}

/**
 * The failure as its raiser worded it, or nothing when it has no words.
 *
 * The difference matters wherever a failure can be answered on the spot. "That
 * folder already exists" and git's own complaint about a URL were written for
 * the person who is about to correct the field they are looking at; a
 * `TypeError` from a bug here was not, and putting it under the field would
 * teach the person to retype a URL that was never the problem. So a caller
 * that shows a failure in place shows only these, and hands everything else to
 * the root — where an unexplained failure is exactly what a person needs to
 * see to know the app, and not their typing, is what went wrong.
 */
export function spokenFailure(error: unknown): AppError | undefined {
  if (error instanceof UserFacingFailure) {
    return {
      ...FALLBACK_ERROR,
      summary: error.message,
      detail: error.detail,
      actions: error.actions ?? FALLBACK_ERROR.actions,
    };
  }
  if (isAppError(error)) return error;
  if (error instanceof Error && error.message.length > 0) {
    const start = error.message.indexOf("{");
    if (start < 0) return undefined;
    try {
      const decoded: unknown = JSON.parse(error.message.slice(start));
      if (isAppError(decoded)) return decoded;
    } catch {
      // Not a structured payload, so the message is internal: it is not this
      // function's to speak, and `toAppError` puts it in a detail instead.
    }
  }
  return undefined;
}

/**
 * A failure as one line of text for a page that shows it in place: a failure
 * main worded (`spokenFailure`) as its title and detail, never as the wire it
 * crossed IPC in, and anything else as its own message.
 */
export function failureWords(error: unknown): string {
  const spoken = spokenFailure(error);
  if (spoken !== undefined)
    return spoken.detail === undefined ||
      spoken.detail === null ||
      spoken.detail === ""
      ? spoken.summary
      : `${spoken.summary} ${spoken.detail}`;
  return error instanceof Error ? error.message : String(error);
}

/**
 * The root handler.
 *
 * Nothing in the App Shell catches its own errors to explain them. A render
 * that threw, a rejected promise nobody awaited, an event handler that blew up
 * — all of it arrives here, and the shell draws it in the one place it draws
 * every other failure. Installed once, from the page's entry point.
 */
type UnhandledListener = (error: AppError) => void;

const unhandledListeners = new Set<UnhandledListener>();

export function reportUnhandled(reason: unknown): void {
  const error = toAppError(reason);
  for (const listener of unhandledListeners) {
    listener(error);
  }
}

export function subscribeToUnhandled(listener: UnhandledListener): () => void {
  unhandledListeners.add(listener);
  return () => {
    unhandledListeners.delete(listener);
  };
}

const RESIZE_OBSERVER_DEFERRED =
  "ResizeObserver loop completed with undelivered notifications.";

export function installRootFailureHandler(): void {
  window.addEventListener("error", (event) => {
    // Chromium's notice that a ResizeObserver delivered some notifications a
    // frame later, because a callback changed an observed box. It carries no
    // error object and nothing failed: the layout is right one frame on. The
    // observers that cause it are fixed where they are; this exact message is
    // not a failure to draw. Every other error is reported.
    if (event.error == null && event.message === RESIZE_OBSERVER_DEFERRED)
      return;
    reportUnhandled(event.error ?? event.message);
  });
  window.addEventListener("unhandledrejection", (event) => {
    reportUnhandled(event.reason);
  });
}
