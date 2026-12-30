/**
 * What a Workspace's own terminals are doing, in the Agents' vocabulary: the
 * person types a command into one, goes to another Workspace, and wants the row
 * to say what an Agent's row says, *something is still going there*, and *it
 * finished while you were away*. So the reading is an `AgentStatus` and the
 * mark is an `AgentStatus`, and the Sidebar draws them with the Agents' own
 * `StatusMark`.
 *
 * There is no "finished" state of its own: a command that exits and one that
 * goes quiet both finished (`main/terminal/paneActivity.ts` decides which
 * terminal is working), an idle terminal that has been seen draws nothing at
 * all, and one that finished unseen is unread until it is seen.
 *
 * Unread belongs to the terminal whose command finished, because "seen" is a
 * fact about a terminal (`AppModel.terminalsOnScreen`): looking at the layout's
 * first tab has not shown you what happened in its third.
 *
 * Not persisted: a command that finished while DevHub was not running was not
 * watched finishing, so there is nothing to have missed.
 */

import { sameList } from "./sameList.js";
import { type PtyId, type WorkspaceId } from "./ids.js";
import type { AgentStatus } from "./agentStatus.js";

/** One terminal, as one round saw it. */
export interface TerminalPaneObservation {
  readonly ptyId: PtyId;
  /** Working (`main/terminal/paneActivity.ts`). */
  readonly running: boolean;
  /** The program a close of it would end, quiet or not (`programRunning`). */
  readonly program?: string;
}

export type RunningProgram = Required<
  Pick<TerminalPaneObservation, "ptyId" | "program">
>;

/** Every terminal of one Workspace, from one round. */
export interface WorkspaceTerminalObservation {
  readonly workspaceId: WorkspaceId;
  readonly panes: readonly TerminalPaneObservation[];
}

/** A Workspace's terminals, rolled up, in the Agents' types. */
export interface TerminalActivity {
  readonly status: Extract<AgentStatus, "working" | "idle">;
  readonly unread: AgentStatus | undefined;
}

export const TERMINALS_IDLE: TerminalActivity = {
  status: "idle",
  unread: undefined,
};

interface PaneState extends TerminalPaneObservation {
  readonly unread: boolean;
}

export class TerminalPanes {
  private panes = new Map<PtyId, PaneState>();

  /**
   * Take one round's reading; a terminal not in it has closed, and takes its
   * state with it. Returns whether the roll-up or what runs (`programs`)
   * changed.
   */
  observe(
    panes: readonly TerminalPaneObservation[],
    onScreen: ReadonlySet<PtyId>,
  ): boolean {
    const before = this.activity;
    const ran = this.programs;
    const next = new Map<PtyId, PaneState>();
    for (const pane of panes) {
      const previous = this.panes.get(pane.ptyId);
      const finished = previous?.running === true && !pane.running;
      next.set(pane.ptyId, {
        ...pane,
        unread: onScreen.has(pane.ptyId)
          ? false
          : (previous?.unread ?? false) || finished,
      });
    }
    this.panes = next;
    return (
      !sameActivity(before, this.activity) || !samePrograms(ran, this.programs)
    );
  }

  /**
   * What is on screen changed: every terminal in `onScreen` is read. Returns
   * whether the roll-up changed.
   */
  read(onScreen: ReadonlySet<PtyId>): boolean {
    const before = this.activity;
    for (const id of onScreen) {
      const pane = this.panes.get(id);
      if (pane?.unread === true) this.panes.set(id, { ...pane, unread: false });
    }
    return !sameActivity(before, this.activity);
  }

  /** The terminals with a program in them a close would end. */
  get programs(): readonly RunningProgram[] {
    return [...this.panes].flatMap(([ptyId, { program }]) =>
      program === undefined ? [] : [{ ptyId, program }],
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
    (one, other) => one.ptyId === other.ptyId && one.program === other.program,
  );
}

function sameActivity(a: TerminalActivity, b: TerminalActivity): boolean {
  return a.status === b.status && a.unread === b.unread;
}
