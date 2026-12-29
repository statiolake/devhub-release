/**
 * The conversations one act can show next, made ready while the page is idle:
 * the answers each would open on are formatted ahead, so it is complete in the
 * frame it is shown in (`entryChunks.tsx`). Nothing else of it is made: no
 * drawing, no colouring, and nothing before what it opens on.
 *
 * They are the conversations whose panes are in the document and not on view:
 * the other tabs and panes of the Workspace on view first, then those of the
 * Workspaces kept live. It reads what the page holds already, so it asks
 * nothing of an Agent, awake or asleep.
 *
 * It is never in the way. One answer is formatted at a time, in a render
 * worker, once the page has been quiet for `PREPARE_QUIET_MS` and is idle. A key, a
 * press, a turned wheel, or anything arriving in any conversation ends that:
 * nothing more is asked for until the page is quiet again. Each conversation
 * is gone through once for each time it changed, never to see whether its
 * trees are still kept, and all of them together ask for `AHEAD_TREES` at
 * most.
 */

import { ANSWERS_KEPT } from "./render/answersKept";
import { HELD_MS } from "../../model/hand";
import { whenIdle } from "../whenIdle";
import { PERSON_ACTS } from "../personActs";

/** How long nothing has happened before anything is made ready. */
export const PREPARE_QUIET_MS = HELD_MS;

/**
 * How many answers are formatted ahead at most, of every conversation
 * together: half of what the render service keeps, so what is on view stays
 * kept.
 */
export const AHEAD_TREES = ANSWERS_KEPT / 2;

/** A conversation, as it is made ready. */
export interface AheadConversation {
  /** Whether it is of the Workspace on view. */
  readonly near: () => boolean;
  /** The answers it would open on now, the last first; none while it is on view. */
  readonly answers: () => readonly string[];
  /** Formats one: nothing to wait for when it is kept already. */
  readonly format: (answer: string) => unknown;
}

/** What is left to do for one. */
interface Job {
  readonly conversation: AheadConversation;
  /** How many answers it opens on. */
  size: number;
  /** The answers not asked for yet; undefined: it changed, and they are read again. */
  left: string[] | undefined;
}

const LISTENING = { capture: true, passive: true } as const;

export class PrepareAhead {
  readonly #jobs = new Set<Job>();
  #disturbedAt = -Infinity;
  /** Waiting for quiet, or for the answer being formatted. */
  #working = false;

  /** `conversation` is in the document; nothing is made of it before `changed`. */
  add(conversation: AheadConversation): {
    /** What it would open on is not what it was. */
    readonly changed: () => void;
    readonly remove: () => void;
  } {
    const job: Job = { conversation, size: 0, left: [] };
    this.#jobs.add(job);
    return {
      changed: () => {
        job.left = undefined;
        this.#begin();
      },
      remove: () => {
        this.#jobs.delete(job);
      },
    };
  }

  /** Something happened: nothing is made ready until it has been quiet again. */
  readonly disturb = (): void => {
    this.#disturbedAt = performance.now();
  };

  #next(): Job | undefined {
    const due = [...this.#jobs].filter((job) => job.left?.length !== 0);
    return due.find((job) => job.conversation.near()) ?? due[0];
  }

  #begin(): void {
    if (this.#working) return;
    this.#working = true;
    this.disturb();
    for (const act of PERSON_ACTS)
      window.addEventListener(act, this.disturb, LISTENING);
    this.#wait();
  }

  #rest(): void {
    this.#working = false;
    for (const act of PERSON_ACTS)
      window.removeEventListener(act, this.disturb, LISTENING);
  }

  /** How long until the page has been quiet for long enough. */
  #untilQuiet(): number {
    return this.#disturbedAt + PREPARE_QUIET_MS - performance.now();
  }

  readonly #wait = (): void => {
    if (this.#next() === undefined) return this.#rest();
    const wait = this.#untilQuiet();
    if (wait > 0) setTimeout(this.#wait, wait);
    else whenIdle(this.#formatOne);
  };

  readonly #formatOne = (): void => {
    const job = this.#untilQuiet() > 0 ? undefined : this.#next();
    if (job === undefined) return this.#wait();
    if (job.left === undefined) {
      job.size = 0;
      const others = [...this.#jobs].reduce((sum, { size }) => sum + size, 0);
      const answers = job.conversation.answers().slice(0, AHEAD_TREES - others);
      job.size = answers.length;
      job.left = [...answers];
    }
    while (job.left.length > 0) {
      const made = job.conversation.format(job.left.shift()!);
      // One that fails says so where it is drawn, and is asked for again there.
      if (made instanceof Promise)
        return void made.then(this.#wait, this.#wait);
    }
    this.#wait();
  };
}

/** The document's one. */
export const prepareAhead = new PrepareAhead();
