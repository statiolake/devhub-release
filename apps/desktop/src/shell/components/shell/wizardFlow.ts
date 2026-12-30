/**
 * A question that takes more than one answer: a chain of steps, each a function
 * that asks something and answers with the step that comes next (assigning an
 * Issue asks for the URL, which clone, which branch and which agent, and each
 * answer decides the next question). The runner keeps the chain it has walked,
 * and that is what Escape unwinds: the step before is run again from its top,
 * so nothing in a step knows where it sits.
 *
 * **A failure is answered where it happened.** One that arrives as words for
 * the person (a clone git refused, a worktree whose directory is in the way)
 * re-asks the step that caused it, with those words under the field. One
 * *without* words is a broken assumption in DevHub, and is thrown clear of the
 * wizard to where the shell shows failures it cannot explain.
 */

import type { ReactNode } from "react";
import { failureWords, spokenFailure } from "../../failure";
import type { PickerChoice, PickerItem, PickerProps } from "./Picker";

/** Escape: this step is done with, and the one before it is asked again. */
export const WIZARD_BACK = Symbol("wizard:back");
export const WIZARD_CANCELLED = Symbol("wizard:cancelled");
/**
 * Escape while something slow was running (`WizardInput.working`): stop
 * waiting. Not `WIZARD_BACK`, which is the question *before* this step's: the
 * person is still inside this step, so it is what is run again, where the slow
 * thing can be asked for differently.
 */
export const WIZARD_ABANDONED = Symbol("wizard:abandoned");

export interface WizardPrompt<I extends PickerItem = PickerItem>
  extends Pick<
    PickerProps<I>,
    | "title"
    | "placeholder"
    | "initialQuery"
    | "items"
    | "pinned"
    | "note"
    | "problem"
    | "emptyNoMatch"
    | "emptyNoItems"
  > {
  readonly question: string;
}

export interface WizardSheetControls<T> extends WizardAsking {
  readonly answer: (value: T) => void;
  /** Escape: the question before this one. */
  readonly back: () => void;
}

/**
 * A question whose sheet is more than a list of rows known when it is asked:
 * its rows arrive while it is up, or it previews the row the person is on.
 */
export type WizardSheet<T> = (controls: WizardSheetControls<T>) => ReactNode;

export interface WizardInput {
  /**
   * Rejects with `WIZARD_BACK` when the person escapes, which the runner reads
   * and nothing else has to.
   */
  ask<I extends PickerItem>(prompt: WizardPrompt<I>): Promise<PickerChoice<I>>;
  /** `ask` with a sheet of the step's own: the same question to the runner. */
  sheet<T>(draw: WizardSheet<T>): Promise<T>;
  /**
   * Something slow with the person watching (a clone, a worktree, a search);
   * `message` is what is being done, in the present tense. `signal` fires when
   * the person stops waiting, so abandoning the wait and abandoning the *work*
   * are the same event.
   */
  working<T>(
    message: string,
    task: (signal: AbortSignal) => Promise<T>,
  ): Promise<T>;
}

/** Answering with nothing ends the flow. */
export type WizardStep = (
  input: WizardInput,
) => Promise<WizardStep | undefined>;

export interface WizardAsking {
  /** Why the last attempt at this step failed, if there was one. */
  readonly failure: string | undefined;
  /**
   * Which question this is, counting from one: the depth of the stack, so going
   * back counts *down*, and a step that decided for itself is not counted.
   */
  readonly step: number;
}

export interface WizardPresenter extends Pick<WizardInput, "working"> {
  prompt<I extends PickerItem>(
    prompt: WizardPrompt<I>,
    asking: WizardAsking,
  ): Promise<PickerChoice<I>>;
  sheet<T>(draw: WizardSheet<T>, asking: WizardAsking): Promise<T>;
}

/**
 * Ends when the chain does, when the person escapes out of the first step, or
 * by throwing a failure it has no words for.
 */
export async function runWizard(
  start: WizardStep,
  presenter: WizardPresenter,
): Promise<void> {
  const walked: WizardStep[] = [];
  let step: WizardStep | undefined = start;
  let failure: string | undefined;

  while (step) {
    // Whether this step put a question on screen. One that decides for itself
    // ("there is exactly one clone, so use it") is not somewhere Escape can
    // come back *to*: run again it would decide the same way, and the person
    // would land on the question they were trying to leave. So it is off the
    // stack once it is done.
    let asked = false;
    const question = async <T>(
      present: (asking: WizardAsking) => Promise<T>,
    ): Promise<T> => {
      asked = true;
      // A step that asks twice over (a URL that did not parse) is still the
      // same question, at the same depth.
      const answer = await present({ failure, step: walked.length });
      // The reason belongs to the attempt that failed: carried on, it would
      // report a failure the next step never had.
      failure = undefined;
      return answer;
    };
    const input: WizardInput = {
      ask: (prompt) => question((asking) => presenter.prompt(prompt, asking)),
      sheet: (draw) => question((asking) => presenter.sheet(draw, asking)),
      working: (message, task) => presenter.working(message, task),
    };
    walked.push(step);
    try {
      const next = await step(input);
      if (!asked) walked.pop();
      step = next;
    } catch (error: unknown) {
      if (error === WIZARD_CANCELLED) return;
      if (error === WIZARD_ABANDONED) {
        // A step that asked and *then* did something slow is run again. One
        // that begins with the slow thing has no question to come back to, and
        // running it would start the very work the person escaped: that one
        // unwinds to the step before it.
        failure = undefined;
        if (!asked) walked.pop();
        step = walked.pop();
        continue;
      }
      if (error === WIZARD_BACK) {
        failure = undefined;
        walked.pop();
        step = walked.pop();
        continue;
      }
      const spoken = spokenFailure(error);
      // Not the person's mistake, so not one to answer again.
      if (!spoken) throw error;
      failure = failureWords(spoken);
      // A step that failed before asking anything has no question to show the
      // reason under, and would fail the same way again: the reason goes under
      // the question before it.
      if (!asked) walked.pop();
      step = walked.pop();
    }
  }
}
