/**
 * What a Workspace's own terminals are doing, in the Agents' vocabulary.
 *
 * A Workspace's terminals are the pages of its layout
 * (`layoutTree.ts`), one PTY each. The person types a command into one, goes
 * to another Workspace, and wants the row to say two things an Agent's row
 * already says: *something is still going there*, and *it finished while you
 * were away*. So the reading is an `AgentStatus` and the mark is an
 * `UnreadReason`, and the Sidebar draws them with the Agents' own
 * `StatusMark` — one vocabulary, not a second one that could drift from it.
 *
 * Only two of the statuses are ever used: `working` while any terminal is
 * working, `idle` otherwise. A terminal is working while a command (not the
 * shell) is in its foreground *and* it has printed within the last few
 * seconds; a command that exits and a command that goes quiet are the same
 * event here — it finished. There is deliberately no "finished" state of its
 * own: an idle terminal that has been seen draws nothing at all (no check
 * mark), and one that finished unseen draws the unread mark until it is seen.
 * Output resuming is working again.
 *
 * **Per terminal, then rolled up.** Unread belongs to the terminal whose
 * command finished, because "seen" is a fact about a terminal: looking at the
 * layout's first tab has not shown you what happened in its third. The row
 * is the roll-up — working if any terminal is, unread if any is.
 *
 * **What counts as working** is main's to decide from tmux's answer and its
 * output clock (`main/terminal/paneActivity.ts`); this module is handed a
 * boolean per terminal.
 *
 * **Seen** mirrors an Agent's rule (`AppModel.isAgentVisible`), and is the
 * model's alone (`AppModel.terminalsOnScreen`): DevHub is the window in
 * front, the Workspace's page host is on screen on its terminal tab, and the
 * terminal is in its layout's current tab — the zoomed one alone while one
 * is. It is re-applied whenever any of that changes, exactly where an Agent's
 * mark is cleared.
 *
 * Not persisted. It is a reading of live tmux state and is rebuilt by the first
 * round after a launch; a command that finished while DevHub was not running
 * was not watched finishing, so there is nothing to have missed.
 */

import { sameList } from "./sameList.js";
import type { PageId } from "./pageId.js";
import type { WorkspaceId } from "./ids.js";
import type { AgentStatus, UnreadReason } from "./agentStatus.js";

/** One terminal, as one round saw it. */
export interface TerminalPaneObservation {
  /** The page's id (its PTY's). */
  readonly id: PageId;
  /**
   * Working: a command other than the shell is in the foreground and has
   * printed recently. False once it exits or goes quiet.
   */
  readonly running: boolean;
  /**
   * The program a close of it would end, quiet or not
   * (`programRunning`, `main/terminal/paneActivity.ts`); absent: a shell at
   * its prompt, or nothing.
   */
  readonly program?: string;
}

/** A terminal with a program in it a close would end. */
export interface RunningProgram {
  /** The terminal's id. */
  readonly terminal: PageId;
  readonly program: string;
}

/** Every terminal of one Workspace, from one round. */
export interface WorkspaceTerminalObservation {
  readonly workspaceId: WorkspaceId;
  /** Empty when the Workspace has no terminal. */
  readonly panes: readonly TerminalPaneObservation[];
}

/** A Workspace's terminals, rolled up, in the Agents' types. */
export interface TerminalActivity {
  readonly status: Extract<AgentStatus, "working" | "idle">;
  readonly unread: UnreadReason | undefined;
}

export const TERMINALS_IDLE: TerminalActivity = {
  status: "idle",
  unread: undefined,
};

interface PaneState {
  readonly running: boolean;
  readonly unread: boolean;
  readonly program: string | undefined;
}

/**
 * One Workspace's terminals and the rule that moves them.
 *
 * working → finished (exited or quiet) unseen → unread → seen → read;
 * finished while seen is never unread; output again while unread is working
 * (the mark is drawn as working, and unread again when it settles); a
 * terminal that closes takes its state with it.
 */
export class TerminalPanes {
  private panes = new Map<PageId, PaneState>();

  /**
   * Take one round's reading. `onScreen` is the terminals being looked at
   * (`AppModel.terminalsOnScreen`). Returns whether the roll-up or what runs
   * (`programs`) changed.
   */
  observe(
    panes: readonly TerminalPaneObservation[],
    onScreen: ReadonlySet<PageId>,
  ): boolean {
    const before = this.activity;
    const ran = this.programs;
    const next = new Map<PageId, PaneState>();
    for (const pane of panes) {
      const previous = this.panes.get(pane.id);
      const finished = previous?.running === true && !pane.running;
      next.set(pane.id, {
        running: pane.running,
        program: pane.program,
        unread: onScreen.has(pane.id)
          ? false
          : (previous?.unread ?? false) || finished,
      });
    }
    // A terminal that is not in the reading has closed: there is nothing
    // left to look at, so there is nothing left unread.
    this.panes = next;
    return (
      !sameActivity(before, this.activity) || !samePrograms(ran, this.programs)
    );
  }

  /**
   * What is on screen changed: every terminal in `onScreen` is read. Returns
   * whether the roll-up changed.
   */
  read(onScreen: ReadonlySet<PageId>): boolean {
    const before = this.activity;
    for (const id of onScreen) {
      const pane = this.panes.get(id);
      if (pane?.unread === true) this.panes.set(id, { ...pane, unread: false });
    }
    return !sameActivity(before, this.activity);
  }

  /** The terminals with a program in them a close would end. */
  get programs(): readonly RunningProgram[] {
    return [...this.panes].flatMap(([terminal, { program }]) =>
      program === undefined ? [] : [{ terminal, program }],
    );
  }

  get activity(): TerminalActivity {
    let running = false;
    let unread = false;
    for (const pane of this.panes.values()) {
      running ||= pane.running;
      unread ||= pane.unread;
    }
    if (!running && !unread) return TERMINALS_IDLE;
    return {
      status: running ? "working" : "idle",
      unread: unread ? "idle" : undefined,
    };
  }
}

function samePrograms(
  a: readonly RunningProgram[],
  b: readonly RunningProgram[],
): boolean {
  return sameList(
    a,
    b,
    (one, other) =>
      one.terminal === other.terminal && one.program === other.program,
  );
}

function sameActivity(a: TerminalActivity, b: TerminalActivity): boolean {
  return a.status === b.status && a.unread === b.unread;
}
