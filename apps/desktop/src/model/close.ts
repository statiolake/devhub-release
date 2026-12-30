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

export interface CloseFailure {
  readonly step: CloseStep;
  readonly diagnostic: DiagnosticCode;
  /**
   * What the tool that refused said, in its own words: git's reason, an errno,
   * the machine that does not answer. The diagnostic can only say which kind of
   * thing went wrong; this is the sentence that tells a person what to do next,
   * and never one DevHub composed.
   */
  readonly detail?: string;
}

/**
 * What the close of a Workspace or of an Agent has to say: the one it is
 * running, or the last one that stopped. Never persisted, and no record of
 * progress: a close asked for again runs every step again (`CLOSE_STEPS`).
 */
export type Close =
  | { readonly kind: "idle" }
  | { readonly kind: "running" }
  | ({ readonly kind: "failed" } & CloseFailure);

interface Closing {
  readonly close: Pick<Close, "kind">;
}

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

export abstract class Closable {
  private closeValue: Close = CLOSE_IDLE;

  /** What a second close is refused as while one runs. */
  protected abstract readonly alreadyClosing: DomainErrorCode;

  get close(): Close {
    return this.closeValue;
  }

  /**
   * A close is starting: whatever the last one said is no longer the news.
   *
   * What is out of reach (a folder that is gone, an Agent's machine that does
   * not answer) can still be closed: closing is exactly what a person does with
   * what is not coming back.
   */
  beginClose(): boolean {
    if (this.closeValue.kind === "running") throw invalid(this.alreadyClosing);
    return this.setClose({ kind: "running" });
  }

  closeFailed(why: CloseFailure): boolean {
    return this.setClose({ kind: "failed", ...why });
  }

  private setClose(next: Close): boolean {
    if (sameClose(this.closeValue, next)) return false;
    this.closeValue = next;
    return true;
  }
}
