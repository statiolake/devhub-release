/**
 * The one place an unknown failure becomes something the shell can show.
 *
 * Everything that can fail — a rejected request to main, a push that arrived
 * malformed, a surface that would not start — arrives here and leaves as an
 * `AppError`, so no caller has to decide what a failure looks like. What
 * it says is decided where main's failures are (`model/failure.ts`): a page
 * and main word one failure alike, on the desktop and on the phone.
 *
 * What a page declines or could not do for a reason of its own it throws as a
 * `Refusal` (`model/refusal.ts`), as main does; one that needs a title or
 * buttons of its own is `operationFailed`. Any other error is the program's,
 * and the person is not drawn its words.
 */

import { Listeners } from "../model/listeners";
import type { AppErrorAction, AppError } from "../model/appError";
import {
  drawnFailure,
  errorWire,
  errorWireAt,
  failureLine,
  failureText,
  fileNotFound,
  isUnexpected,
  wireIn,
  withDetail,
  withSummary,
  failureTitle,
} from "../model/failure";
import type { Wording } from "../model/notice";
import { Refusal } from "../model/refusal";

/**
 * Something this page did not manage, under a title of its own: a value to
 * report or to throw, with why in the person's terms and the buttons it
 * offers. `cause`: what it came of, whose own words are `technical` where
 * they say more.
 */
export function operationFailed(
  summary: string,
  detail = "",
  more: {
    readonly actions?: readonly AppErrorAction[];
    readonly cause?: unknown;
  } = {},
): AppError {
  const technical = more.cause === undefined ? detail : failureText(more.cause);
  return {
    ...withDetail(
      withSummary(errorWireAt("operation_failed"), summary),
      detail,
    ),
    ...(technical === detail ? {} : { technical }),
    actions: more.actions ?? [],
  };
}

/** A file the page was asked to open that is not there, as main says it. */
export function fileNotFoundError(path: string, detail = ""): AppError {
  return fileNotFound(path, detail).wire;
}

/** Any failure as the shell shows it. */
export function toAppError(error: unknown): AppError {
  return wireIn(error) ?? errorWire(error);
}

/**
 * Raise a failure to main, unless main already drew it: a refused request,
 * handed back marked `reported`, did not begin here.
 */
export function raise(
  bridge: { readonly raiseFailure: (error: AppError) => void },
  error: unknown,
): void {
  const wire = toAppError(error);
  if (wire.reported !== true) bridge.raiseFailure(wire);
}

/**
 * A page that stopped because one of its own components threw.
 *
 * Not `toAppError`'s catch-all: that one answers something that was asked.
 * A component that threw is a bug in this page, and its title says so. A
 * failure that carries its own words still says them.
 */
export const PAGE_CRASH_SUMMARY = "このページでエラーが発生しました。";

export function toPageCrashError(error: unknown): AppError {
  return (
    spokenFailure(error) ?? withSummary(toAppError(error), PAGE_CRASH_SUMMARY)
  );
}

/**
 * The failure as its raiser worded it, or nothing when it has no words.
 *
 * The difference matters wherever a failure can be answered on the spot. "That
 * folder already exists" and git's own complaint about a URL were written for
 * the person who is about to correct the field they are looking at; a
 * `TypeError` from a bug, here or in main, was not, and putting it under the
 * field would teach the person to retype a URL that was never the problem. So
 * a caller that shows a failure in place shows only these, and hands
 * everything else to the root — where an unexplained failure is exactly what
 * a person needs to see to know the app, and not their typing, is what went
 * wrong, and can copy what it was.
 */
export function spokenFailure(error: unknown): AppError | undefined {
  const wire =
    wireIn(error) ?? (error instanceof Refusal ? errorWire(error) : undefined);
  return wire === undefined || isUnexpected(wire) ? undefined : wire;
}

/**
 * A failure as one line of text for a page that shows it in place: the
 * person's words of it, whoever worded it, and for one nobody did the one
 * sentence that says so.
 */
export function failureWords(error: unknown): string {
  return failureLine(toAppError(error));
}

/**
 * A failure as a page's notice or its `Failure` says it, under `summary`
 * where the page knows what it was that failed: the person's words of it are
 * why then, and what the program said goes with them to be copied. So named
 * it is a failure, a refusal too; one said alone has its code's level.
 */
export function failureNotice(error: unknown, summary?: string): Wording {
  const wire = toAppError(error);
  const drawn = drawnFailure(wire);
  return summary === undefined
    ? drawn
    : {
        summary,
        detail: failureLine(wire),
        technical: drawn.technical,
      };
}

/** What heads a failure whose detail is drawn under it (`failureTitle`), of any thrown value. */
export function failureHeadline(error: unknown): string {
  return failureTitle(toAppError(error));
}

/**
 * What was asked of main for something that is handed only a message to say
 * (the Editor's message row, which draws an error's own): its failure is a
 * `Refusal` in the person's words.
 */
export function worded<T>(asked: Promise<T>): Promise<T> {
  return asked.catch((error: unknown) => {
    throw new Refusal(failureWords(error), undefined, { cause: error });
  });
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

const unhandledListeners = new Listeners<UnhandledListener>();

export function reportUnhandled(reason: unknown): void {
  const error = toAppError(reason);
  unhandledListeners.tell(error);
}

export function subscribeToUnhandled(listener: UnhandledListener): () => void {
  return unhandledListeners.add(listener);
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
