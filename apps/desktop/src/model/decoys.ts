/**
 * Named wrong turns (`docs/orchestrator.md`, "Named wrong turns"): the
 * tempting wrong move offered explicitly, by name, as a choice of its own —
 * a *decoy* — and answered with guidance that corrects the misunderstanding
 * behind it. Nothing is carried out. A decoy is listed with the right
 * choices (in `--help`, the charter, the verdict table), its answer is a
 * refusal with the right move in it, logged (`decoy <name>`), and repeated
 * choices of the same decoy by the same role are counted (`DecoyCounts`),
 * as a sign the instructions need work.
 *
 * One place: each decoy's trigger is here, its answer an injected text
 * (`decoy_<name>`), overridable as the others are (`[orchestrator.texts]`).
 *
 * Pure.
 */

import { injected, type InjectedTextName } from "./injectedTexts.js";

export const DECOY_NAMES = [
  "screen_incomplete",
  "done_not_allowed",
  "done_follow_up",
  "kind_question",
  "wait_background",
  "second_issue",
  "to_master",
] as const;

export type DecoyName = (typeof DECOY_NAMES)[number];

export interface Decoy {
  readonly name: DecoyName;
  /** The verb or flag that chooses it, as `--help` lists it. */
  readonly trigger: string;
  /** Who is tempted, and why. */
  readonly why: string;
  /** Its answer (an injected text, so the person may reword it). */
  readonly text: InjectedTextName;
}

export const DECOYS: Readonly<Record<DecoyName, Decoy>> = {
  screen_incomplete: {
    name: "screen_incomplete",
    trigger: "escalation screen N release --incomplete",
    why: "the screening leader cannot judge and wants the person to",
    text: "decoy_screen_incomplete",
  },
  done_not_allowed: {
    name: "done_not_allowed",
    trigger: "task done T (in a workflow state without done_allowed)",
    why: "the member or leader thinks the work is finished",
    text: "decoy_done_not_allowed",
  },
  done_follow_up: {
    name: "done_follow_up",
    trigger: "task done T --follow-up TEXT",
    why: "the member wants to hand on the rest",
    text: "decoy_done_follow_up",
  },
  kind_question: {
    name: "kind_question",
    trigger: "escalation new --kind question",
    why: "the member wants the person to choose",
    text: "decoy_kind_question",
  },
  wait_background: {
    name: "wait_background",
    trigger: "agent wait-background",
    why: "waiting looks like progress",
    text: "decoy_wait_background",
  },
  second_issue: {
    name: "second_issue",
    trigger: "task link T <an Issue>",
    why: "the work seems to span two Issues, or the task seems to need its Issue after it was made",
    text: "decoy_second_issue",
  },
  to_master: {
    name: "to_master",
    trigger: "escalation new --to-master",
    why: "the member thinks only the person can help",
    text: "decoy_to_master",
  },
};

export function isDecoyName(value: string): value is DecoyName {
  return (DECOY_NAMES as readonly string[]).includes(value);
}

/** A decoy's answer, its placeholders filled. */
export function decoyAnswer(
  name: DecoyName,
  values: Readonly<Record<string, string>> = {},
): string {
  return injected(DECOYS[name].text, values);
}

/** How often each decoy was chosen, by the role that chose it. */
export type DecoyCounts = Readonly<Record<string, number>>;

/** The key a decoy's count is kept under: `screen_incomplete by handler`. */
export function decoyKey(name: DecoyName, role: string): string {
  return `${name} by ${role}`;
}

/** `counts` with one more choice of `name` by `role`. */
export function countDecoy(
  counts: DecoyCounts,
  name: DecoyName,
  role: string,
): DecoyCounts {
  const key = decoyKey(name, role);
  return { ...counts, [key]: (counts[key] ?? 0) + 1 };
}
