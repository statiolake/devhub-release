/**
 * How commands reach the session (`docs/editor.md` "Buffers and windows",
 * the session port). The page owns the session and carries out the
 * effects; an engine is given a `SessionHost` (`createEngine`'s
 * `session`), and a command sees it as `ChangeContext.session`.
 *
 * A step's `pane` effect is a pane command of the Workspace's tree (a
 * split, a close, the keyboard to another place): the page sends it, and
 * the command that asked waits until the tree has answered and its reading
 * is the page's, so what is typed after it acts on the window that results
 * (`ChangeContext.session.apply`).
 */

import type { Pending } from "../core/pending";
import type { Effect, Session, Step } from "./model";
import { NO_TABS, type TreeTabs } from "./treeTabs";

/** What an engine is given: the session now, and a way to carry out a step. */
export interface SessionHost {
  /**
   * The session now. Each buffer's `modified` is its text's now, also
   * within a command line (`:s/a/b/ | x`, `… | qa`): the page's models are
   * read when the session is.
   */
  readonly state: Session;
  /**
   * Take `step.session` and carry out `step.effects`, in order. Failing is
   * the command's (`ChangeContext.session`). With a `pane` effect: its
   * answer, which the command waits for.
   */
  apply(step: Step): Pending<void> | undefined;
  /** The tree's tabs, as the page last heard them (`treeTabs.ts`). */
  tabs(): TreeTabs;
}

export interface SessionStoreOptions {
  /** The session with what only the page knows brought up to date (each buffer's `modified`, from its model). */
  readonly live?: (session: Session) => Session;
  /**
   * Send a pane command (`pane` effects): settled once the tree has
   * answered and the page has its reading. Without it a `pane` effect is
   * only recorded (the tests read `effects`).
   */
  readonly pane?: (words: readonly string[]) => Pending<void>;
  /** `SessionHost.tabs`; default: none. */
  readonly tabs?: () => TreeTabs;
}

/**
 * A `SessionHost` that keeps the session and hands each step's effects to
 * `onEffects`: the page's, and the tests' (which read `effects`).
 */
export class SessionStore implements SessionHost {
  private current: Session;
  /** Every effect carried out so far, in order. */
  readonly effects: Effect[] = [];

  constructor(
    initial: Step,
    private readonly onEffects?: (
      effects: readonly Effect[],
      session: Session,
    ) => void,
    private readonly options: SessionStoreOptions = {},
  ) {
    this.current = initial.session;
    this.carry(initial.effects);
  }

  get state(): Session {
    const live = this.options.live;
    if (live) this.current = live(this.current);
    return this.current;
  }

  apply(step: Step): Pending<void> | undefined {
    this.current = step.session;
    return this.carry(step.effects);
  }

  tabs(): TreeTabs {
    return this.options.tabs?.() ?? NO_TABS;
  }

  /** Change the session without effects (`noteCursors`, `setModified`). */
  update(f: (session: Session) => Session): void {
    this.current = f(this.state);
  }

  private carry(effects: readonly Effect[]): Pending<void> | undefined {
    this.effects.push(...effects);
    this.onEffects?.(effects, this.state);
    let answer: Pending<void> | undefined;
    for (const effect of effects) {
      if (effect.type !== "pane") continue;
      if (answer !== undefined)
        throw new Error("session: a step sends one pane command at most");
      answer = this.options.pane?.(effect.words);
    }
    return answer;
  }
}
