import { type DomainErrorCode, invalid } from "./domainError.js";

/**
 * Why a Workspace is unavailable, or cannot finish cleanup. These are the only
 * diagnostics the UI ever renders.
 */
export const DIAGNOSTIC_CODES = [
  "root_missing",
  "root_inaccessible",
  "close_agents_unknown",
  "close_terminal_unknown",
  "close_editor_unresponsive",
  "close_commits_unknown",
  "cleanup_failed",
  "runtime_unavailable",
] as const;

export type DiagnosticCode = (typeof DIAGNOSTIC_CODES)[number];

/** Why a Workspace's folder cannot be read. */
export const ROOT_UNREADABLE = [
  "root_missing",
  "root_inaccessible",
] as const satisfies readonly DiagnosticCode[];
export type RootUnreadable = (typeof ROOT_UNREADABLE)[number];

/**
 * The steps a close is made of, in the order they run.
 *
 * `editor` writes the unsaved files, where that was the answer, and it comes
 * first because every question is resolved before the first destructive step.
 * The rest are destructive and idempotent: each treats
 * "already gone" as success, so the next attempt simply repeats them.
 *
 * A step names a failure: which one stopped, and that is all a failed close
 * has to remember, because there is nothing to resume.
 */
export const CLOSE_STEPS = [
  "editor",
  "agents",
  "terminal",
  "worktree",
  "state",
] as const;

export type CloseStep = (typeof CLOSE_STEPS)[number];

/** Why a close stopped. */
export interface CloseFailure {
  readonly step: CloseStep;
  readonly diagnostic: DiagnosticCode;
  /**
   * What the tool that refused actually said: git's own reason, an errno, the
   * machine that does not answer.
   *
   * The diagnostic is a closed set, so it can only ever say which *kind*
   * of thing went wrong; "A cleanup step did not finish" is true of every
   * `git worktree remove` failure there is. The one sentence that tells a
   * person what to do next is the one git wrote, so it travels instead of
   * being replaced by a category. Nothing is invented here: this is only
   * ever the tool's own words, never a sentence DevHub composed at the
   * raising site.
   */
  readonly detail?: string;
}

/**
 * What the close of a Workspace or of an Agent has to say: the one it is
 * running, or the last one that stopped.
 *
 * Never persisted, and deliberately not a progress record. A close is a fixed
 * sequence of idempotent steps run in one go (`AppCoordinator.closeWorkspace`,
 * `AppCoordinator.closeAgent`); there is no midpoint worth writing down, because
 * repeating a step that already ran finds it already done. What survives a
 * failure is *what to say*: which step stopped, and why. Trying it again is the
 * same close, asked for again.
 */
export type Close =
  | { readonly kind: "idle" }
  | { readonly kind: "running" }
  | ({ readonly kind: "failed" } & CloseFailure);

/** A Workspace or an Agent, as far as whether it is being closed. */
interface Closing {
  readonly close: Pick<Close, "kind">;
}

/** Whether it is closing now: the close it was asked for runs. */
export function isClosing(it: Closing | undefined): boolean {
  return it?.close.kind === "running";
}

/**
 * Whether it is on its way out: its close runs, or failed and is to be asked
 * for again. An Agent so is given no work, and nothing is asked about it.
 */
export function beingClosed(it: Closing): boolean {
  return it.close.kind !== "idle";
}

const CLOSE_IDLE: Close = { kind: "idle" };

function sameClose(left: Close, right: Close): boolean {
  if (left.kind === "failed" && right.kind === "failed") {
    return (
      left.step === right.step &&
      left.diagnostic === right.diagnostic &&
      left.detail === right.detail
    );
  }
  return left.kind === right.kind;
}

/** What a person closes, and what its close has to say (`Close`). */
export abstract class Closable {
  /** In memory only; a start of DevHub starts every close idle. */
  private closeValue: Close = CLOSE_IDLE;

  /** What a second close is refused as while one runs. */
  protected abstract readonly alreadyClosing: DomainErrorCode;

  get close(): Close {
    return this.closeValue;
  }

  /**
   * A close is starting. Whatever the last one said is no longer the news.
   *
   * What is out of reach (a folder that is gone, an Agent's machine that does
   * not answer) can still be closed: closing is exactly what a person does with
   * what is not coming back, and every step of a close treats "already gone" as
   * success.
   */
  beginClose(): boolean {
    if (this.closeValue.kind === "running") throw invalid(this.alreadyClosing);
    return this.setClose({ kind: "running" });
  }

  /** The close stopped, and why. Final for that attempt. */
  closeFailed(why: CloseFailure): boolean {
    return this.setClose({ kind: "failed", ...why });
  }

  private setClose(next: Close): boolean {
    if (sameClose(this.closeValue, next)) return false;
    this.closeValue = next;
    return true;
  }
}
