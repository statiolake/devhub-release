/**
 * How commands reach the session (`docs/editor.md` "Buffers, windows, tab
 * pages", the session port). The page owns the session and carries out
 * the effects; an engine is given a `SessionHost` (`createEngine`'s
 * `session`), and a command sees it as `ChangeContext.session`.
 */

import type { Direction, Rect } from "./layout";
import type { Effect, Session, Step } from "./model";

/**
 * Where the windows are laid and the size of their text (`CTRL-W h j k l`,
 * the resize keys, `:{N}sp`): the page's, in pixels, as `layoutRects` lays
 * the current tab page out. A window's rectangle is its text and its frame
 * (the status line under it, the separator right of it).
 */
export interface WindowGeometry {
  /** `pageFrames`' `windowArea`. */
  readonly area: Rect;
  /** One text line's height. */
  readonly lineHeight: number;
  /** One screen cell's width (a space). */
  readonly cellWidth: number;
  /** What a window takes besides its text: the status line's height, the separator's width. */
  readonly frame: { readonly height: number; readonly width: number };
}

/** What an engine is given: the session now, and a way to carry out a step. */
export interface SessionHost {
  /**
   * The session now. Each buffer's `modified` is its text's now, also
   * within a command line (`:s/a/b/ | x`, `… | qa`): the page's models are
   * read when the session is.
   */
  readonly state: Session;
  /** Take `step.session` and carry out `step.effects`, in order. Failing is the command's (`ChangeContext.session`). */
  apply(step: Step): void;
  /** The current tab page's geometry, as it is now (the tab line and the file tree change it). */
  geometry(): WindowGeometry;
  /**
   * `CTRL-W h j k l` found no window that way: whether something of the
   * page past the windows' edge takes the focus instead (the file tree on
   * the left, Wave P's FT1), once the command is done. False is a beep.
   */
  pastEdge(direction: Direction): boolean;
}

export interface SessionStoreOptions {
  /** The session with what only the page knows brought up to date (each buffer's `modified`, from its model). */
  readonly live?: (session: Session) => Session;
  /** `SessionHost.geometry`; without it, asking throws (a bug, as a missing session is). */
  readonly geometry?: () => WindowGeometry;
  /** `SessionHost.pastEdge`; default: nothing is past the edge. */
  readonly pastEdge?: (direction: Direction) => boolean;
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

  apply(step: Step): void {
    this.current = step.session;
    this.carry(step.effects);
  }

  /** Change the session without effects (`noteCursors`, `setModified`). */
  update(f: (session: Session) => Session): void {
    this.current = f(this.state);
  }

  geometry(): WindowGeometry {
    const geometry = this.options.geometry;
    if (!geometry) {
      throw new Error("session: no window geometry was given (SessionStore)");
    }
    return geometry();
  }

  pastEdge(direction: Direction): boolean {
    return this.options.pastEdge?.(direction) ?? false;
  }

  private carry(effects: readonly Effect[]): void {
    this.effects.push(...effects);
    this.onEffects?.(effects, this.state);
  }
}
