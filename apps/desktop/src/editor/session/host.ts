/**
 * How commands reach the session: `docs/editor.md` "Buffers, windows, tab
 * pages", the session port.
 */

import type { SessionPort } from "../core/context";
import type { PendingAnswer } from "../core/pending";
import type { SessionEffect, Session, SessionStep } from "./model";
import { NO_TABS, type TreeTabs } from "./treeTabs";

export interface SessionHost extends Pick<SessionPort, "tabs"> {
  readonly state: Session;
  /**
   * Failing is the command's (`SessionPort.apply`). With a `pane` effect: its
   * answer, which the command waits for.
   */
  apply(step: SessionStep): PendingAnswer<void> | undefined;
}

export interface SessionStoreOptions {
  /**
   * The session with what only the page knows: which buffers are being written.
   */
  readonly live?: (session: Session) => Session;
  /** Without it a `pane` effect is only recorded (`effects`). */
  readonly pane?: (words: readonly string[]) => PendingAnswer<void>;
  readonly tabs?: () => TreeTabs;
}

/** The page's, and the tests', which read `effects`. */
export class SessionStore implements SessionHost {
  private current: Session;
  readonly effects: SessionEffect[] = [];

  constructor(
    initial: SessionStep,
    private readonly onEffects?: (
      effects: readonly SessionEffect[],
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

  apply(step: SessionStep): PendingAnswer<void> | undefined {
    this.current = step.session;
    return this.carry(step.effects);
  }

  tabs(): TreeTabs {
    return this.options.tabs?.() ?? NO_TABS;
  }

  /** Without effects. */
  update(f: (session: Session) => Session): void {
    this.current = f(this.state);
  }

  private carry(
    effects: readonly SessionEffect[],
  ): PendingAnswer<void> | undefined {
    this.effects.push(...effects);
    this.onEffects?.(effects, this.state);
    let answer: PendingAnswer<void> | undefined;
    for (const effect of effects) {
      if (effect.type !== "pane") continue;
      if (answer !== undefined)
        throw new Error("session: a step sends one pane command at most");
      answer = this.options.pane?.(effect.words);
    }
    return answer;
  }
}
